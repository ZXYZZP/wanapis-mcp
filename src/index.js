#!/usr/bin/env node
/**
 * WanAPIs MCP server —— 让 Claude Code / Codex / Cursor 等 agent 用同一个
 * WanAPIs key 直接出图、出视频。
 *
 * 设计取舍:
 *
 * 1. **非阻塞**。视频生成要 100 秒以上，MCP 工具不能干等 —— 提交后立刻返回
 *    task_id，由 agent 调 check_task 轮询。这也是 kie-ai / mcp-video-gen 的
 *    成熟做法。
 *
 * 2. **只返回 URL，不返回 base64**。同步图片接口会返回 b64_json，直接塞进
 *    agent 上下文会把窗口撑爆。
 *
 * 3. **统一语义参数**。agent 只说 quality / aspect / seconds，各家真实字段
 *    (Kling 的 mode、Seedance 的 resolution)由 models.js 翻译。
 *
 * 4. **生成前可估价**。estimate_cost 是竞品都没有的 —— 按量付费场景下，
 *    让 agent 先知道这次要花多少钱很实在。
 */
import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema, ReadResourceRequestSchema,
  ListPromptsRequestSchema, GetPromptRequestSchema, ErrorCode, McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { WanApisClient, extractMediaUrls, taskStatus } from './client.js';
import {
  buildRegenerationBody,
  buildPromptOptimizationBody,
  supportsTemporaryMediaUpload,
  validateTemporaryMediaOptions,
} from './models.js';
import { parseCatalog, listCatalogModels } from './catalog.js';
import { buildCatalogBody, resolveMediaAdapter } from './media-contract.js';
import { estimateCost } from './pricing.js';
import { AgentError, PROFILE_NAME, ProfileStore, assertPublic } from './profiles.js';
import { ORDER_ID } from './agent-client.js';
import { runAgentTool } from './agent-operations.js';
import {
  renderOnboardingGuide, renderHttp402Guide, renderBootstrapPrompt, renderRecoveryPrompt,
} from './agent-docs.js';

const client = new WanApisClient({
  apiKey: process.env.WANAPIS_API_KEY || process.env.WANAPI_API_KEY,
  baseUrl: process.env.WANAPIS_BASE_URL || process.env.WANAPI_BASE_URL,
});

const isRemoteMedia = (value) => /^(https?:|data:)/i.test(value);

/**
 * A media string may be a public URL/data URI, an existing platform asset, or a
 * local file. Local files are uploaded once and replaced with an opaque asset
 * ID; subsequent uploads bind to the first asset so one request uses one
 * credential. The MCP server never forwards a local path to the gateway.
 */
async function resolveMediaValue(value, mediaType, state) {
  if (typeof value !== 'string' || !value) throw new Error('media must be a non-empty string');
  if (value.startsWith('asset_')) {
    state.binding ??= value;
    return value;
  }
  if (isRemoteMedia(value)) return value;
  const asset = await client.uploadAsset(value, mediaType, state.binding);
  state.binding ??= asset.id;
  return asset.id;
}

async function resolveMediaList(values, mediaType, state) {
  if (values === undefined) return [];
  if (!Array.isArray(values)) throw new Error('media list must be an array');
  const out = [];
  for (const value of values) out.push(await resolveMediaValue(value, mediaType, state));
  return out;
}

/**
 * Models backed by the temporary media gateway receive an owner-authenticated
 * gateway URL. The MCP server never forwards a local path or an H3 asset ID.
 */
async function resolveTemporaryMediaValue(value, mediaType, model) {
  if (typeof value !== 'string' || !value) throw new Error('media must be a non-empty string');
  if (value.startsWith('asset_')) throw new Error(`${model} does not accept H3 asset IDs; use a URL or a local file`);
  if (isRemoteMedia(value)) return value;
  return (await client.uploadTemporaryMedia(value, mediaType, model)).url;
}

async function resolveTemporaryMediaList(values, mediaType, model) {
  if (values === undefined) return undefined;
  if (!Array.isArray(values)) throw new Error('media list must be an array');
  const out = [];
  for (const value of values) out.push(await resolveTemporaryMediaValue(value, mediaType, model));
  return out;
}

/** 各家上游对"成功"的叫法不统一，全部归一到这里。 */
const DONE_OK = new Set(['success', 'succeeded', 'completed']);

/**
 * 生图作业登记表(仅内存)。
 *
 * 为什么图片也要异步:网关的 /v1/images/generations 是同步接口，但实测生图
 * 要 1–5 分钟(慢的渠道均值 288 秒)，而 **MCP 客户端自己的工具超时通常只有
 * 60 秒** —— 同步阻塞必然在客户端侧先断。更糟的是断开不会取消上游:实测客户
 * 端 180 秒放弃后，网关依然跑完并照扣了 ¥0.12。
 *
 * 所以这里先给一个短窗口等它自然完成(多数模型够用)，超时就把 fetch 留在
 * 后台继续跑、返回 job_id 让 agent 去轮询。请求只发一次，不会重复计费。
 *
 * 进程重启会丢作业 —— 可接受，重启意味着 agent 会话本身也没了。
 */
const jobs = new Map();
const FAST_WINDOW_MS = 50_000;
const JOB_TTL_MS = 30 * 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startImageJob(path, body) {
  const id = `img-${Math.random().toString(36).slice(2, 10)}`;
  const rec = { status: 'running', startedAt: Date.now() };
  rec.promise = client
    .submitSync(path, body)
    .then((res) => { rec.status = 'done'; rec.result = res; })
    .catch((e) => { rec.status = 'error'; rec.error = String(e?.message ?? e); });
  jobs.set(id, rec);

  pruneJobs();
  return { id, rec };
}

// 完成结果保留到 TTL，允许先查状态再下载；查询时也清理，避免过期结果仍可读。
function pruneJobs() {
  for (const [id, rec] of jobs) {
    if (rec.status !== 'running' && Date.now() - rec.startedAt > JOB_TTL_MS) jobs.delete(id);
  }
}

/** 从同步生图响应里取 URL;拿不到 URL(返回 b64)时不塞进上下文。 */
function syncImageUrls(res) {
  return (res?.data ?? []).map((d) => d?.url).filter((u) => typeof u === 'string');
}

// The tool schema describes the input vocabulary; each gateway model supplies its own limits.
function mediaOptions(args) {
  const { model, reference_images, image_url, first_frame, last_frame, reference_videos, reference_audio,
    generate_audio, return_last_frame, ...options } = args;
  return { ...options, referenceImages: reference_images, imageUrl: image_url,
    firstFrame: first_frame, lastFrame: last_frame, referenceVideos: reference_videos,
    referenceAudio: reference_audio, generateAudio: generate_audio, returnLastFrame: return_last_frame };
}

const profileName = { type: 'string', pattern: PROFILE_NAME.source };
const AGENT_TOOLS = [
  {
    name: 'provision_api_key',
    description: 'Create and verify a new local WanAPI profile. Credentials stay private. Never overwrite a profile.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['site', 'profile'],
      properties: {
        site: { type: 'string', enum: ['global', 'cn'] }, profile: profileName,
        client_name: { type: 'string', pattern: PROFILE_NAME.source },
        email: { type: 'string', format: 'email', maxLength: 50 },
      },
    },
  },
  {
    name: 'create_topup',
    description: 'Create a hosted checkout for human confirmation only. Never collect card details or pay automatically.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['profile', 'amount', 'currency'],
      properties: {
        profile: profileName, currency: { type: 'string', enum: ['USD', 'CNY'] },
        amount: { type: 'integer', description: 'Global USD cents (510, 1050, 1950) or mainland CNY fen (1000, 3000, 5000).' },
      },
    },
  },
  {
    name: 'check_payment_status',
    description: 'Check one order once with its original profile. Respect retry_after_seconds while pending.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['profile', 'order_id'],
      properties: { profile: profileName, order_id: { type: 'string', pattern: ORDER_ID.source } },
    },
  },
  {
    name: 'list_models',
    description: 'List models accessible to a local profile. Join public pricing where available unless include_pricing is false.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['profile'],
      properties: { profile: profileName, include_pricing: { type: 'boolean' } },
    },
  },
];

const TOOLS = [
  {
    name: 'wanapis_generate_image',
    description:
      'Generate an image with WanAPIs. Returns image URLs directly if it finishes quickly, ' +
      'otherwise a job_id to poll with wanapis_check_task (generation can take 1-5 minutes). ' +
      'Use wanapis_list_models for current image model IDs, options and defaults.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to generate.' },
        model: { type: 'string', minLength: 1, default: 'gpt-image-2' },
        quality: { type: 'string', description: 'Quality tier accepted by the selected model.' },
        aspect: { type: 'string', description: 'Aspect ratio supported by the selected model.' },
        size: { type: 'string', description: 'Image size where supported.' },
        resolution: { type: 'string', description: 'Resolution from the model capabilities.' },
        count: { type: 'integer', minimum: 1, description: 'Number of images where supported.' },
        reference_images: {
          type: 'array',
          items: { type: 'string' },
          description: 'Image URLs or local paths for image-to-image. Temporary-media image models upload local paths automatically.',
        },
      },
      additionalProperties: false,
      required: ['prompt'],
    },
  },
  {
    name: 'wanapis_generate_video',
    description:
      'Start a video generation. Returns a task_id immediately — video takes ~100s, ' +
      'so poll wanapis_check_task until status is completed. ' +
      'Use wanapis_list_models for current video model IDs, options and reference-media limits.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        model: { type: 'string', minLength: 1, default: 'seedance-2.0' },
        quality: { type: 'string', description: 'Quality tier where supported.' },
        seconds: { type: 'number', description: 'Requested video duration. Use the bounds and default from wanapis_list_models.' },
        aspect: { type: 'string', description: 'Output aspect ratio.' },
        ratio: { type: 'string', description: 'Alias for aspect when supported by the model.' },
        resolution: { type: 'string', description: 'Resolution from the model capabilities.' },
        fast_mode: { type: 'boolean', description: 'H3 priority mode, default false; doubles the video fee.' },
        context_ir_enabled: { type: 'boolean', description: 'H3 IR, default true; adds a per-request fee.' },
        generate_audio: { type: 'boolean', description: 'Audio toggle where supported. pixverse-v7 defaults to false. Omit for gemini-omni-1.2-flash and minimax-h3-normal.' },
        return_last_frame: { type: 'boolean', description: 'Seedance: include the last frame URL in the result.' },
        seed: { type: 'integer', minimum: 0, description: 'Optional random seed for minimax-h3-normal and supported Seedance models.' },
        image_url: { type: 'string', description: 'Legacy single opening-frame/reference image URL. Use reference_images for multiple inputs.' },
        reference_images: { type: 'array', items: { type: 'string' }, description: 'Reference images. Muse ext accepts up to 9 image data inputs, Muse Video 2 accepts up to 20 combined media items, and temporary-media models accept local paths.' },
        first_frame: { type: 'string', description: 'H3/Seedance explicit first-frame image (URL/data/local path).' },
        last_frame: { type: 'string', description: 'H3/Seedance explicit last-frame image (URL/data/local path).' },
        reference_videos: { type: 'array', items: { type: 'string' }, description: 'Reference videos where supported. gemini-omni-1.2-flash also requires reference_images.' },
        reference_audio: { type: 'array', items: { type: 'string' }, description: 'Reference audio where supported. Omit for gemini-omni-1.2-flash and minimax-h3-normal.' },
      },
      additionalProperties: false,
      required: ['prompt'],
    },
  },
  {
    name: 'wanapis_upload_media',
    description:
      'Upload, verify, or delete owner-authenticated temporary media, or upload an H3 asset. ' +
      'Temporary media uses a six-hour default TTL, costs $0 to verify with GET/HEAD, and can be revoked with DELETE. ' +
      'Uploading is free and does not create a generation task.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['upload', 'verify', 'delete'], default: 'upload' },
        path: { type: 'string', description: 'Local file path.' },
        media_type: { type: 'string', enum: ['image', 'video', 'audio'] },
        media_id: { type: 'string', pattern: '^media_[0-9a-f]{32}$', description: 'Temporary media handle for verify or delete.' },
        model: { type: 'string', description: 'Target model; default minimax-h3. Supported video and image models use temporary gateway media.' },
        binding_asset_id: { type: 'string', description: 'H3 only: optional existing asset_id whose channel/credential this upload should reuse.' },
      },
      additionalProperties: false,
      allOf: [
        { if: { required: ['action'], properties: { action: { const: 'verify' } } }, then: { required: ['media_id'] } },
        { if: { required: ['action'], properties: { action: { const: 'delete' } } }, then: { required: ['media_id'] } },
        { if: { required: ['action'], properties: { action: { enum: ['upload'] } } }, then: { required: ['path', 'media_type'] } },
        { if: { not: { required: ['action'] } }, then: { required: ['path', 'media_type'] } },
      ],
    },
  },
  {
    name: 'wanapis_regenerate_video',
    description:
      'Create a 2K regeneration from one of your successful 768P MiniMax H3 source tasks. ' +
      'mode=source uses the source task directly when the account/channel enables it. ' +
      'mode=content requires the original final prompt and every original reference material, exactly as submitted; ' +
      'local paths are uploaded automatically. Regeneration is a new paid task; the original generation remains billed.',
    inputSchema: {
      type: 'object',
      properties: {
        source_task_id: { type: 'string', description: 'Your public WanAPIs task ID of a successful 768P minimax-h3 original.' },
        mode: { type: 'string', enum: ['source', 'content'], default: 'content' },
        prompt: { type: 'string', description: 'content mode only: the original final prompt.' },
        reference_images: { type: 'array', items: { type: 'string' }, description: 'content mode: the original reference images.' },
        first_frame: { type: 'string' }, last_frame: { type: 'string' },
        reference_videos: { type: 'array', items: { type: 'string' } },
        reference_audio: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
      required: ['source_task_id'],
    },
  },
  {
    name: 'wanapis_optimize_prompt',
    description:
      'Create a standalone H3 prompt-optimization task. The result is text, not a video; ' +
      'poll wanapis_check_task with kind="prompt". It is a separate paid request. ' +
      'When using the returned prompt for a video, set context_ir_enabled=false to avoid a second IR charge.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        seconds: { type: 'number', description: 'Planned video duration 4–15, default 4.' },
        ratio: { type: 'string', enum: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], description: 'Planned video ratio, default 9:16.' },
      },
      additionalProperties: false,
      required: ['prompt'],
    },
  },
  {
    name: 'wanapis_check_task',
    description:
      'Check an async generation task. Returns status, progress, billing (reserved/charged/refunded CNY), ' +
      'the real cost once settled, and media URLs or prompt text when done. ' +
      'IMPORTANT: gateway video proxy URLs (/v1/videos/.../content) require your WanAPIs key — opening one in a browser returns 401 — ' +
      'whereas async image tasks return public upstream CDN URLs directly. Pass save_dir to download files locally before upstream links expire (~24h). ' +
      'H3 billing may remain pending_usage after the result succeeds; the reserved amount is not the final charge.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string' },
        kind: { type: 'string', enum: ['image', 'video', 'prompt'], default: 'video' },
        save_dir: {
          type: 'string',
          description:
            'Directory to download finished media into. Use this to give the user a real file — ' +
            'the URLs alone are not shareable.',
        },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'wanapis_estimate_cost',
    description:
      'Estimate a generation budget using public live pricing and an assumed group multiplier. ' +
      'This does not determine your key\'s billing route or final charge. Image 2.5 estimates are tier precharges. ' +
      'H3 with reference media returns a reservation upper bound (reference-video seconds are reserved before verified usage).',
    inputSchema: {
      type: 'object',
      properties: {
        model: { type: 'string' },
        quality: { type: 'string', description: 'Quality tier where supported.' },
        resolution: { type: 'string', description: 'Resolution from the model capabilities.' },
        seconds: { type: 'number', description: 'Requested video duration in seconds.' },
        count: { type: 'integer', minimum: 1, description: 'Number of images where supported.' },
        generate_audio: { type: 'boolean', description: 'Generate audio where supported.' },
        seed: { type: 'integer', minimum: 0, description: 'Optional random seed where supported.' },
        aspect: { type: 'string' }, size: { type: 'string' }, ratio: { type: 'string' },
        reference_images: { type: 'array', items: { type: 'string' }, description: 'Muse reference images, up to 9. H3 images/frames for the reservation estimate. Image 2.5 references can increase actual usage.' },
        first_frame: { type: 'string' }, last_frame: { type: 'string' },
        reference_videos: { type: 'array', items: { type: 'string' }, description: 'H3 reference videos; the estimate reserves the protocol input upper bound.' },
        reference_audio: { type: 'array', items: { type: 'string' }, description: 'H3 reference audio; no material fee.' },
        image_url: { type: 'string', description: 'Legacy single image; H3 sends one input_reference object.' },
        fast_mode: { type: 'boolean', description: 'H3 only, default false.' },
        context_ir_enabled: { type: 'boolean', description: 'H3 only, default true.' },
        group_ratio: { type: 'number', minimum: 0, description: 'Budget assumption only; default 1. Does not change the generation group or billing.' },
      },
      additionalProperties: false,
      required: ['model'],
    },
  },
  {
    name: 'wanapis_list_models',
    description: 'List gateway-published media models, execution support, parameters and live prices.',
    inputSchema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['image', 'video', 'all'], default: 'all' } },
    },
  },
  ...AGENT_TOOLS,
];

// 低层 Server 只验证 tools/call 信封，不会执行工具声明的 inputSchema。
const schemaValidator = new AjvJsonSchemaValidator();
const inputValidators = new Map(TOOLS.map((tool) => [tool.name, schemaValidator.getValidator(tool.inputSchema)]));

const ok = (obj) => {
  assertPublic(obj, [client.apiKey]);
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] };
};
const fail = (msg) => {
  let error = String(msg);
  try { assertPublic(error, [client.apiKey]); } catch { error = 'Unsafe response withheld'; }
  return { content: [{ type: 'text', text: JSON.stringify({ error }, null, 2) }], isError: true };
};

// Keep profile configuration lazy and isolated from the environment-key media tools.
let profiles;
const updatingProfiles = new Set();
const paymentNotice = '付款必须由人类在托管收银台手动确认。聊天场景展示付款链接和国内二维码图片，终端优先打印 qr_ascii。禁止代填卡号或自动扣款。';

async function callAgentTool(name, args) {
  // Prevent two simultaneous calls from creating different accounts for one alias.
  const mutating = name !== 'list_models';
  if (mutating && updatingProfiles.has(args.profile)) return fail('Profile operation in progress. Retry later.');
  if (mutating) updatingProfiles.add(args.profile);
  try {
    profiles ??= new ProfileStore({
      storePath: process.env.WANAPIS_PROFILES_PATH, encryptionKey: process.env.WANAPIS_PROFILE_ENCRYPTION_KEY,
    });
    const result = await runAgentTool(profiles, name, args);
    const response = ok(result);
    response.structuredContent = result;
    if (name === 'create_topup') response.content.push({ type: 'text', text: paymentNotice });
    return response;
  } catch (e) {
    return fail(e instanceof AgentError ? e.message : 'Agent operation failed');
  } finally {
    if (mutating) updatingProfiles.delete(args.profile);
  }
}

async function loadCatalog() {
  return parseCatalog(await client.pricing());
}

async function requireH3Workflow() {
  const resolved = resolveMediaAdapter(await loadCatalog(), 'video', 'minimax-h3');
  if (resolved.profile !== 'minimax-h3') throw new Error('The gateway does not advertise the H3 workflow');
}

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const server = new Server(
  { name: 'wanapis-mcp', version },
  { capabilities: { tools: {}, resources: {}, prompts: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

const resources = [
  {
    uri: 'wanapi://docs/onboarding-guide', name: 'WanAPI agent onboarding', mimeType: 'text/markdown',
    render: renderOnboardingGuide,
  },
  {
    uri: 'wanapi://docs/http-402-protocol', name: 'WanAPI HTTP 402 protocol', mimeType: 'text/markdown',
    render: renderHttp402Guide,
  },
];
const prompts = [
  {
    name: 'bootstrap_wanapi', description: 'Set up a WanAPI profile and guide a human through hosted checkout.',
    arguments: [
      { name: 'site', required: true, description: 'global or cn' },
      { name: 'profile', required: false, description: 'Fresh local profile name' },
    ],
    render: renderBootstrapPrompt,
  },
  {
    name: 'handle_insufficient_balance', description: 'Recover safely from insufficient balance or HTTP 402.',
    arguments: [
      { name: 'profile', required: true, description: 'Original local profile name' },
      { name: 'order_id', required: false, description: 'Existing order, ord_ plus 32 lowercase hex digits' },
    ],
    render: renderRecoveryPrompt,
  },
];
const describe = ({ render, ...metadata }) => metadata;
server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: resources.map(describe) }));
server.setRequestHandler(ReadResourceRequestSchema, async ({ params: { uri } }) => {
  const resource = resources.find((entry) => entry.uri === uri);
  if (!resource) throw new McpError(-32002, 'Unknown WanAPI resource URI');
  const text = resource.render({ site: 'all' });
  assertPublic(text);
  return { contents: [{ uri, mimeType: resource.mimeType, text }] };
});
server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: prompts.map(describe) }));
// SDK validation errors can include untrusted argument names in their paths.
const promptRequest = GetPromptRequestSchema.extend({ params: GetPromptRequestSchema.shape.params.catch(null) });
server.setRequestHandler(promptRequest, async ({ params }) => {
  const prompt = prompts.find((entry) => entry.name === params?.name);
  if (!prompt) throw new McpError(ErrorCode.InvalidParams, 'Unknown WanAPI prompt or invalid parameters');
  const args = params.arguments ?? {};
  if (Object.keys(args).some((key) => !prompt.arguments.some((arg) => arg.name === key))) {
    throw new McpError(ErrorCode.InvalidParams, 'Unexpected prompt argument');
  }
  try {
    const text = prompt.render(args);
    return { description: prompt.description, messages: [{ role: 'user', content: { type: 'text', text } }] };
  } catch {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid prompt arguments. Check site, profile and order_id.');
  }
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: a = {} } = req.params;
  try {
    const validate = inputValidators.get(name);
    if (!validate) return fail(`unknown tool: ${name}`);
    const validation = validate(a);
    if (AGENT_TOOLS.some((tool) => tool.name === name)) {
      if (!validation.valid) return fail('Invalid arguments for ' + name + '. Check the tool input schema.');
      return callAgentTool(name, a);
    }
    if (!validation.valid) return fail(`invalid arguments: ${validation.errorMessage}`);
    pruneJobs();

    if (name === 'wanapis_generate_image') {
      const model = a.model ?? 'gpt-image-2';
      const resolved = resolveMediaAdapter(await loadCatalog(), 'image', model);
      let options = mediaOptions(a);
      const temporaryModel = supportsTemporaryMediaUpload(model) ? model :
        (supportsTemporaryMediaUpload(resolved.profile) ? resolved.profile : null);
      if (temporaryModel) {
        validateTemporaryMediaOptions(temporaryModel, options);
        const referenceImages = await resolveTemporaryMediaList(a.reference_images, 'image', temporaryModel);
        options = { ...options, ...(referenceImages !== undefined ? { referenceImages } : {}) };
      }
      const body = buildCatalogBody(resolved, model, options);
      const path = resolved.path;
      if (resolved.async) {
        const { taskId, raw } = await client.submit(path, body);
        if (!taskId) return fail(`no task_id in response: ${JSON.stringify(raw).slice(0, 300)}`);
        return ok({
          task_id: taskId,
          status: 'submitted',
          next: 'poll wanapis_check_task with kind="image"',
        });
      }
      const { id, rec } = startImageJob(path, body);
      await Promise.race([rec.promise, sleep(FAST_WINDOW_MS)]);

      if (rec.status === 'error') return fail(rec.error);
      if (rec.status === 'running') {
        return ok({
          job_id: id,
          status: 'running',
          note: `still generating after ${FAST_WINDOW_MS / 1000}s; it keeps running in the background`,
          next: `poll wanapis_check_task with task_id="${id}"`,
        });
      }

      const urls = syncImageUrls(rec.result);
      jobs.delete(id);
      if (!urls.length) {
        return ok({
          note: 'model returned inline data rather than URLs; omitted to protect context',
          raw_keys: Object.keys(rec.result ?? {}),
        });
      }
      return ok({ images: urls });
    }

    if (name === 'wanapis_generate_video') {
      const model = a.model ?? 'seedance-2.0';
      const resolved = resolveMediaAdapter(await loadCatalog(), 'video', model);
      let options = mediaOptions(a);
      if (resolved.profile === 'minimax-h3') {
        const state = {};
        const referenceImages = await resolveMediaList(a.reference_images, 'image', state);
        const firstFrame = a.first_frame === undefined ? undefined : await resolveMediaValue(a.first_frame, 'image', state);
        const lastFrame = a.last_frame === undefined ? undefined : await resolveMediaValue(a.last_frame, 'image', state);
        const referenceVideos = await resolveMediaList(a.reference_videos, 'video', state);
        const referenceAudio = await resolveMediaList(a.reference_audio, 'audio', state);
        let imageUrl = a.image_url;
        if (imageUrl !== undefined) {
          if (imageUrl.startsWith('asset_')) {
            referenceImages.unshift(imageUrl);
            imageUrl = undefined;
          } else if (!isRemoteMedia(imageUrl)) {
            referenceImages.unshift(await resolveMediaValue(imageUrl, 'image', state));
            imageUrl = undefined;
          }
        }
        options = {
          ...options, imageUrl,
          ...(referenceImages.length ? { referenceImages } : {}),
          ...(firstFrame ? { firstFrame } : {}),
          ...(lastFrame ? { lastFrame } : {}),
          ...(referenceVideos.length ? { referenceVideos } : {}),
          ...(referenceAudio.length ? { referenceAudio } : {}),
        };
      } else {
        const temporaryModel = supportsTemporaryMediaUpload(model) ? model :
          (supportsTemporaryMediaUpload(resolved.profile) ? resolved.profile : null);
        if (temporaryModel) {
          validateTemporaryMediaOptions(temporaryModel, options);
          const referenceImages = await resolveTemporaryMediaList(a.reference_images, 'image', temporaryModel);
          const referenceVideos = await resolveTemporaryMediaList(a.reference_videos, 'video', temporaryModel);
          const referenceAudio = await resolveTemporaryMediaList(a.reference_audio, 'audio', temporaryModel);
          const firstFrame = a.first_frame === undefined ? undefined : await resolveTemporaryMediaValue(a.first_frame, 'image', temporaryModel);
          const lastFrame = a.last_frame === undefined ? undefined : await resolveTemporaryMediaValue(a.last_frame, 'image', temporaryModel);
          const imageUrl = a.image_url === undefined ? undefined : await resolveTemporaryMediaValue(a.image_url, 'image', temporaryModel);
          options = {
            ...options,
            imageUrl,
            ...(referenceImages !== undefined ? { referenceImages } : {}),
            ...(firstFrame !== undefined ? { firstFrame } : {}),
            ...(lastFrame !== undefined ? { lastFrame } : {}),
            ...(referenceVideos !== undefined ? { referenceVideos } : {}),
            ...(referenceAudio !== undefined ? { referenceAudio } : {}),
            ...(a.generate_audio !== undefined ? { generateAudio: a.generate_audio } : {}),
            ...(a.return_last_frame !== undefined ? { returnLastFrame: a.return_last_frame } : {}),
            ...(a.seed !== undefined ? { seed: a.seed } : {}),
          };
        }
      }
      const body = buildCatalogBody(resolved, model, options);
      const { taskId, raw } = await client.submit(resolved.path, body);
      if (!taskId) return fail(`no task_id in response: ${JSON.stringify(raw).slice(0, 300)}`);
      return ok({
        task_id: taskId,
        status: 'submitted',
        note: resolved.profile === 'minimax-h3'
          ? 'H3 reserves the maximum input allowance before submission; successful usage settles lower and refunds the difference. Reference-video metering may keep billing pending_usage.'
          : 'video usually takes 60-150s',
        next: 'poll wanapis_check_task with kind="video"',
      });
    }

    if (name === 'wanapis_upload_media') {
      const action = a.action ?? 'upload';
      if (action === 'verify') {
        const media = await client.getTemporaryMedia(a.media_id);
        return ok({
          id: media.id, url: media.url, media_type: media.media_type, mime_type: media.mime_type,
          bytes: media.bytes, status: media.status, expires_at: media.expires_at,
          note: 'GET/HEAD readiness verification costs $0 and requires the owner Bearer key.',
        });
      }
      if (action === 'delete') {
        const media = await client.deleteTemporaryMedia(a.media_id);
        return ok({ id: media.id, deleted: true });
      }
      if (action !== 'upload') return fail('action must be upload, verify or delete');
      const targetModel = a.model ?? 'minimax-h3';
      const catalog = await loadCatalog();
      let resolved;
      for (const kind of ['video', 'image']) {
        try { resolved = resolveMediaAdapter(catalog, kind, targetModel); break; } catch { /* try the other media kind */ }
      }
      if (!resolved) return fail(`model is not an upload-capable video or image model: ${targetModel}`);
      if (resolved.profile === 'minimax-h3') {
        const asset = await client.uploadAsset(a.path, a.media_type, a.binding_asset_id);
        return ok({
          asset_id: asset.id,
          media_type: asset.media_type,
          status: asset.status,
          bytes: asset.bytes,
          note: 'Reuse this asset_id in reference_images/reference_videos/reference_audio. Uploading is free.',
        });
      }
      const temporaryModel = supportsTemporaryMediaUpload(targetModel) ? targetModel :
        (supportsTemporaryMediaUpload(resolved.profile) ? resolved.profile : null);
      if (temporaryModel) {
        if (a.binding_asset_id) return fail('binding_asset_id is H3-only');
        const media = await client.uploadTemporaryMedia(a.path, a.media_type, temporaryModel);
        return ok({
          id: media.id,
          url: media.url,
          media_type: media.media_type,
          mime_type: media.mime_type,
          bytes: media.bytes,
          status: media.status,
          expires_at: media.expires_at,
          note: 'Pass this owner-authenticated gateway URL in reference_images/reference_videos/reference_audio. GET/HEAD readiness verification costs $0 and DELETE revokes it. The default TTL is six hours.',
        });
      }
      return fail('model must be minimax-h3 or a supported temporary-media video/image model');
    }

    if (name === 'wanapis_regenerate_video') {
      await requireH3Workflow();
      const state = {};
      const referenceImages = await resolveMediaList(a.reference_images, 'image', state);
      const firstFrame = a.first_frame === undefined ? undefined : await resolveMediaValue(a.first_frame, 'image', state);
      const lastFrame = a.last_frame === undefined ? undefined : await resolveMediaValue(a.last_frame, 'image', state);
      const referenceVideos = await resolveMediaList(a.reference_videos, 'video', state);
      const referenceAudio = await resolveMediaList(a.reference_audio, 'audio', state);
      const body = buildRegenerationBody({
        mode: a.mode ?? 'content',
        prompt: a.prompt,
        ...(referenceImages.length ? { referenceImages } : {}),
        ...(firstFrame ? { firstFrame } : {}),
        ...(lastFrame ? { lastFrame } : {}),
        ...(referenceVideos.length ? { referenceVideos } : {}),
        ...(referenceAudio.length ? { referenceAudio } : {}),
      });
      const { taskId, raw } = await client.submitRegeneration(a.source_task_id, body);
      if (!taskId) return fail(`no task_id in response: ${JSON.stringify(raw).slice(0, 300)}`);
      return ok({
        task_id: taskId,
        status: 'submitted',
        mode: a.mode ?? 'content',
        note: 'Regeneration is a new paid 2K task; the original generation remains billed. Content mode requires the original final prompt and every original reference material. Billing may remain pending_usage until usage is verified.',
        next: 'poll wanapis_check_task with kind="video"',
      });
    }

    if (name === 'wanapis_optimize_prompt') {
      const body = buildPromptOptimizationBody({ prompt: a.prompt, seconds: a.seconds, ratio: a.ratio });
      await requireH3Workflow();
      const { taskId, raw } = await client.submitPromptOptimization(body);
      if (!taskId) return fail(`no task_id in response: ${JSON.stringify(raw).slice(0, 300)}`);
      return ok({
        task_id: taskId,
        status: 'submitted',
        object: 'prompt_optimization',
        note: 'Text task, not a video. Poll wanapis_check_task with kind="prompt". This is a separate paid request.',
        next: 'poll wanapis_check_task with kind="prompt"',
      });
    }

    if (name === 'wanapis_check_task') {
      // 没有 id 就直说。否则 undefined 会被拼进 URL 打给上游，换回一个
      // 看着像服务端故障的 "task_not_exist"，把排查带偏。
      if (typeof a.task_id !== 'string' || !a.task_id) {
        return fail('task_id is required — use the task_id or job_id returned by the generate tool');
      }

      // 本地生图作业:同步接口没有 task_id，所以用自己发的 img-xxx 代号。
      if (a.task_id.startsWith('img-')) {
        const rec = jobs.get(a.task_id);
        if (!rec) return fail(`unknown job ${a.task_id} (expired, or the server restarted)`);
        if (rec.status === 'running') {
          return ok({
            status: 'running',
            elapsed_s: Math.round((Date.now() - rec.startedAt) / 1000),
            note: 'image generation typically takes 1-5 minutes',
          });
        }
        if (rec.status === 'error') { jobs.delete(a.task_id); return fail(rec.error); }
        const urls = syncImageUrls(rec.result);
        let saved;
        if (a.save_dir && urls.length) {
          saved = [];
          for (const [i, url] of urls.entries()) {
            const base = urls.length > 1 ? `${a.task_id}-${i + 1}` : a.task_id;
            try { saved.push(await client.download(url, a.save_dir, base)); }
            catch (e) { saved.push({ url, error: String(e?.message ?? e) }); }
          }
        }
        return ok({ status: 'success', images: urls, saved });
      }

      if (a.kind === 'prompt') {
        const payload = await client.fetchTask('prompt', a.task_id);
        const st = taskStatus(payload);
        return ok({
          ...st,
          text: payload?.result?.text ?? st.text ?? null,
          note: st.billing?.status === 'pending_usage'
            ? 'The prompt text is available, but billing is still awaiting verified usage.'
            : undefined,
        });
      }

      const payload = await client.fetchTask(a.kind ?? 'video', a.task_id);
      const st = taskStatus(payload);
      const urls = extractMediaUrls(payload);

      // 只在任务真的成功后才下载 —— 失败/进行中的 result_url 取回来是错误页。
      let saved;
      if (a.save_dir && urls.length && DONE_OK.has(st.status)) {
        saved = [];
        for (const [i, url] of urls.entries()) {
          const base = urls.length > 1 ? `${a.task_id}-${i + 1}` : a.task_id;
          try {
            saved.push(await client.download(url, a.save_dir, base));
          } catch (e) {
            saved.push({ url, error: String(e.message ?? e) });
          }
        }
      }

      const gatewayHost = new URL(client.baseUrl).host;
      const needsKey = urls.some((u) => {
        try { return new URL(u).host === gatewayHost; } catch { return false; }
      });

      return ok({
        ...st,
        media: urls,
        saved,
        media_note: urls.length
          ? (needsKey
            ? 'Gateway proxy URLs (/v1/videos/.../content) need the WanAPIs key (browser access returns 401) and expire with the upstream result. Pass save_dir to download.'
            : 'Direct upstream media URLs do not require an API key, but expire with the upstream result (~24h). Pass save_dir to download locally.')
          : undefined,
      });
    }

    if (name === 'wanapis_estimate_cost') {
      return ok(estimateCost(await loadCatalog(), a.model, mediaOptions(a)));
    }

    if (name === 'wanapis_list_models') {
      const catalog = await loadCatalog();
      return ok({
        models: listCatalogModels(catalog, a.kind ?? 'all'), pricing_version: catalog.pricing_version,
        group_ratio: catalog.group_ratio,
        note: 'Use generatable models. The gateway checks key permissions and channel availability at submission.',
      });
    }

    return fail(`unknown tool: ${name}`);
  } catch (e) {
    return fail(e?.message ?? e);
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
