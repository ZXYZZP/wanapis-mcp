#!/usr/bin/env node
/**
 * WanAPIs 生图/生视频 CLI —— 零依赖，只用 Node 内置模块。
 *
 * 存在的意义:各家模型参数体系互不相同(Seedance 的 resolution、Kling 的 mode、
 * Midjourney 塞在 prompt 里的 --q)，让 agent 逐个记住不现实。这里对外只暴露
 * quality / aspect / seconds 三个语义参数，由脚本翻译成各家真实字段。
 *
 * 用法见 --help。
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BlockList } from 'node:net';
import { pathToFileURL } from 'node:url';

const BASE = (process.env.WANAPIS_BASE_URL || process.env.WANAPI_BASE_URL || 'https://api.wanapis.com')
  .replace(/\/+$/, '').replace(/\/v1$/, '');
const KEY = process.env.WANAPIS_API_KEY || process.env.WANAPI_API_KEY;

// BEGIN GENERATED MEDIA HELPERS
// Source: src/media-urls.js

// Parse without including a possibly signed URL in an exception.
function mediaUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return null;
  try { return new URL(value); } catch { return null; }
}

const apiOrigins = new Set(['https://api.wanapis.com', 'https://api.wanapi.ai']);
const gatewayOrigins = new Set([...apiOrigins, 'https://console.wanapis.com', 'https://console.wanapi.ai']);

function isTaskResult(path, taskId) {
  if (typeof taskId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(taskId)) return false;
  if (path === `/v1/videos/${taskId}/content`) return true;
  const route = `/api/task-media/${taskId}?`;
  return path.startsWith(route) && /^(?:kind=(?:image|video)&index=\d+|index=\d+&kind=(?:image|video))$/.test(path.slice(route.length));
}

// A result is untrusted even when it arrived in an authenticated task response.
// Bind to the polled ID, never to an ID asserted by the payload or a file name.
function resultTarget(value, baseUrl, taskId) {
  const source = mediaUrl(value);
  const base = new URL(baseUrl);
  if (!source) throw new Error('Invalid media download URL');
  const sameOrigin = source.origin === base.origin;
  const path = source.pathname + source.search;
  // Do not authorize paths that only match after URL normalization (e.g. ../).
  const canonical = value === source.origin + path;
  const prefix = base.pathname.replace(/\/+$/, '');
  const matches = canonical && isTaskResult(path, taskId);
  if (matches && apiOrigins.has(source.origin) && gatewayOrigins.has(base.origin) && !prefix) {
    return { url: base.origin + path, authenticated: true };
  }
  // Keep community gateways' existing same-origin media routes under their
  // configured prefix. A known task route must still match the polled ID.
  const relative = path.startsWith(prefix + '/') ? path.slice(prefix.length) : null;
  const communityRoute = relative && !gatewayOrigins.has(base.origin) &&
    !/^\/(?:api\/task-media|v1\/videos)(?:\/|$)/.test(relative);
  const authenticated = sameOrigin && canonical && Boolean(matches || communityRoute || (relative && isTaskResult(relative, taskId)));
  return { url: value, authenticated, unbound: matches && gatewayOrigins.has(source.origin) && !authenticated };
}

function taskMedia(urls, baseUrl, taskId, saveOption) {
  const results = urls.map((url) => resultTarget(url, baseUrl, taskId));
  let note;
  if (results.some(r => r.unbound)) {
    note = 'Gateway results need authentication. Check the API base URL. The key cannot be sent to another origin.';
  } else if (results.some(r => r.authenticated)) {
    note = `Gateway image and video URLs need the WanAPIs key (browser access returns 401). Use ${saveOption} to download before expiry.`;
  }
  return { urls: [...new Set(results.map(r => r.url))], note };
}

async function fetchMedia(value, baseUrl, apiKey, taskId) {
  const { url, authenticated } = resultTarget(value, baseUrl, taskId);
  if (authenticated && !apiKey) throw new Error('Gateway media requires a WanAPIs API key');
  let res;
  try {
    res = await fetch(url, authenticated ? {
      headers: { Authorization: `Bearer ${apiKey}` }, redirect: 'error',
    } : {});
    if (res.ok) {
      const type = (res.headers.get('content-type') || '').split(';')[0].trim();
      return { buffer: Buffer.from(await res.arrayBuffer()), type };
    }
  } catch {
    // Transport errors can contain the full signed URL or redirect location.
    throw new Error('Media download failed. Check the connection and retry the existing task.');
  }
  if (res.status === 401) throw new Error('Media download failed (HTTP 401). Check the configured gateway and API key.');
  throw new Error(`Media download failed (HTTP ${res.status})`);
}

// URL normalizes alternate IPv4 spellings. BlockList also handles IPv4-mapped IPv6.
// This is a local preflight only. DNS and redirect checks belong at fetch time.
const nonpublic = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
  ['::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) nonpublic.addSubnet(address, bits, address.includes(':') ? 'ipv6' : 'ipv4');

function nonpublicHost(hostname) {
  const host = hostname.replace(/\.+$/, '');
  if (host.startsWith('[')) return nonpublic.check(host.slice(1, -1), 'ipv6');
  if (/^[\d.]+$/.test(host)) return nonpublic.check(host);
  return !host.includes('.') || /\.(?:localhost|local|internal|localdomain|lan|home\.arpa)$/.test(host);
}

function validateReferenceUrl(value, httpsOnly = false) {
  const url = value.length <= 8192 && mediaUrl(value);
  if (!url || nonpublicHost(url.hostname) ||
      (httpsOnly && (url.protocol !== 'https:' || /^\/v1\/media(?:\/|$)/.test(url.pathname)))) {
    throw new Error(httpsOnly ? 'This model requires public HTTPS references' :
      'Use a publicly reachable HTTP(S) reference URL without embedded credentials');
  }
}

// Source: src/models.js

/** Verified adapters: a catalog entry alone does not establish its request protocol. */
const QUALITY = {
  seedance: { low: '480p', medium: '720p', high: '1080p' },
  seedance_flash: { low: '480p', medium: '720p', high: '720p' },
  veo: { low: '720p', medium: '1080p', high: '4k' },
  kling: { low: 'std', medium: 'pro', high: '4k' },
  vidu: { low: '540p', medium: '720p', high: '1080p' },
  wan: { low: '720p', medium: '720p', high: '1080p' },
  seedream: { low: '1K', medium: '1K', high: '2K' },
  nanobanana: { low: '1K', medium: '2K', high: '4K' },
  gptimage: { low: '1K', medium: '2K', high: '4K' },
};

const VIDEO_MODELS = {
  'gemini-omni-1.2-flash': {
    family: 'native-video', billing: 'per-second', note: '3–15 秒；视频参考须搭配参考图',
    resolution: ['720p', '1080p', '4k'], aspect: ['16:9', '9:16'], minSeconds: 3,
    defaults: { seconds: 5, resolution: '720p' }, maxImages: 10, maxVideos: 3, videoRequiresImage: true,
  },
  'minimax-h3-normal': {
    family: 'native-video', billing: 'per-second', note: '5–15 秒；支持临时媒体上传和可选 seed',
    resolution: ['480p', '768p', '1080p'], aspect: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], minSeconds: 5,
    defaults: { seconds: 5, resolution: '768p' }, maxImages: 4, maxVideos: 1, seed: true, maxSeed: 4294967295,
  },
  'muse-video-2': { family: 'muse_v2', billing: 'per-second', note: '720p 视频；4–30 秒；最多 20 张图、5 个视频、5 段音频，媒体总数最多 20' },
  'muse-video-ext': { family: 'muse', billing: 'per-second', note: '720p 有声视频；2–10 秒，默认 10 秒；支持最多 9 张参考图' },
  'seedance-2.6': { family: 'seedance26', billing: 'per-second', note: 'Seedance 2.6，720p/1080p/4k，4–30 秒；支持本地临时媒体' },
  'seedance-2.6-flash': { family: 'seedance26_flash', billing: 'per-second', note: 'Seedance 2.6 Flash，720p/1080p，4–30 秒；支持本地临时媒体' },
  'seedance-2.6-beta': { family: 'seedance26', billing: 'per-second', note: 'Seedance 2.6 Beta，支持本地临时媒体' },
  'seedance-2.6-flash-beta': { family: 'seedance26_flash', billing: 'per-second', note: 'Seedance 2.6 Flash Beta，支持本地临时媒体' },
  'seedance-2-5-flash': { family: 'seedance_flash', billing: 'per-second', note: 'Seedance 2.5 极速版，480p/720p，4–30秒，支持 10 图/5 视频/5 音频参考' },
  'seedance-2.5': { family: 'seedance', billing: 'per-second', note: '最新一代，画质与一致性最好' },
  'seedance-2.0': { family: 'seedance', billing: 'per-second', note: '标准版，质量优先' },
  'seedance-2.0-fast': { family: 'seedance', billing: 'per-second', note: '速度版，适合草稿' },
  'seedance-2.0-mini': { family: 'seedance', billing: 'per-second', note: '最便宜，适合大批量试稿' },
  'veo3.1-quality': { family: 'veo', billing: 'per-call', note: 'Google Veo 3.1，4K + 同步音频' },
  'veo3.1-fast': { family: 'veo', billing: 'per-call', note: 'Veo 3.1 速度档' },
  'veo3.1-lite': { family: 'veo', billing: 'per-call', note: 'Veo 3.1 最低价' },
  'kling-v3': { family: 'kling', billing: 'per-second', note: '可灵 v3，人物动作最自然' },
  'kling-v2-6': { family: 'kling', billing: 'per-second', note: '可灵 2.6，性价比档' },
  'kling-v4': { family: 'reference-video', billing: 'per-second', note: '可灵 v4，支持图像、视频和音频参考' },
  'kling-v4-flash': { family: 'reference-video', billing: 'per-second', note: '可灵 v4 Flash，支持图像和视频参考' },
  'kling-v4.5-preview': { family: 'reference-video', billing: 'per-second', note: '可灵 v4.5 Preview，支持首尾帧图像参考' },
  viduq3: { family: 'vidu', billing: 'per-second', note: 'Vidu Q3' },
  'happyhorse-1.0': { family: 'wan', billing: 'per-second', note: '阿里 ATH' },
  happywan: { family: 'reference-video', billing: 'per-second', note: 'Happywan，支持图像、视频和音频参考' },
  'happywan-prime': { family: 'reference-video', billing: 'per-second', note: 'Happywan Prime，支持图像、视频和音频参考' },
  'happywan-beta': { family: 'reference-video', billing: 'per-second', note: 'Happywan Beta，支持图像、视频和音频参考' },
  'grok-video': { family: 'seedance', billing: 'per-second', note: 'xAI，固定 6 秒' },
  'minimax-h3': { family: 'h3', billing: 'per-second', note: '4–30秒；2K至多15秒；默认4秒768P、IR开启' },
};

const IMAGE_MODELS = {
  'muse-image-2': {
    family: 'aspect-image', async: true, note: '支持临时媒体上传，最多 10 张参考图',
    aspect: ['auto', '1:1', '16:9', '9:16', '4:3', '3:4'], maxImages: 10,
  },
  'grok-imagine-image-2.0': {
    family: 'aspect-image', async: true, note: '最多 5 张参考图；auto 仅适用于有参考图的请求',
    aspect: ['auto', '1:1', '2:3', '3:2', '16:9', '9:16'], maxImages: 5, autoRequiresImage: true,
  },
  'kling-image-v4': { family: 'temporary-image', async: true, note: '可灵图像 v4，支持临时媒体上传' },
  'flux-3.1-image': { family: 'temporary-image', async: true, note: 'Flux 3.1 Image，支持临时媒体上传' },
  'minimax-h3-image': { family: 'temporary-image', async: true, note: 'MiniMax H3 Image，支持临时媒体上传' },
  'minimax-h3-image-highspeed': { family: 'temporary-image', async: true, note: 'MiniMax H3 Image Highspeed，支持临时媒体上传' },
  'mj-v9': { family: 'temporary-image', async: true, note: 'MJ v9，支持临时媒体上传' },
  'seedream-5-5-beta': { family: 'temporary-image', async: true, note: 'Seedream 5.5 Beta，支持临时媒体上传' },
  'gpt-image-2': { family: 'gptimage', async: false, note: '主力模型，同步返回' },
  'gpt-image-2-official': { family: 'gptimage', async: true, note: '异步高清，支持 quality/resolution 分档' },
  'seedream-5-5': { family: 'seedream', async: true, note: 'Seedream 5.5，1K/2K，支持透明背景与分层' },
  'seedream-5-0-pro': { family: 'seedream', async: true, note: 'Seedream 最强，1K/2K 分档' },
  'seedream-5-0-lite': { family: 'seedream', async: true, note: 'Seedream 轻量' },
  'seedream-4-5': { family: 'seedream', async: true, note: 'Seedream 4.5' },
  'nano-banana-pro': { family: 'nanobanana', async: false, note: 'Gemini 3 Pro Image，1K/2K/4K' },
  'nano-banana-2': { family: 'nanobanana', async: false, note: 'Gemini 3.1 Flash Image' },
  midjourney: { family: 'midjourney', async: true, note: '一次出 4 张(2x2 四宫格拆分)' },
  'gpt-image-2.5-flare': { family: 'gptimage25', async: true, note: '异步；独立质量/分辨率；默认low/1k/1张，按实际消耗结算' },
  'gpt-image-2.5-sunburst': { family: 'gptimage25', async: true, note: '异步编辑；支持参考图；默认low/1k/1张，按实际消耗结算' },
  'gpt-image-2.6-flare': { family: 'gptimage25', async: true, note: '异步；独立质量/分辨率；默认low/1k/1张，按实际消耗结算' },
  'gpt-image-2.6-sunburst': { family: 'gptimage25', async: true, note: '异步编辑；支持参考图；默认low/1k/1张，按实际消耗结算' },
};

const IMAGE25_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max'];
const IMAGE25_RESOLUTIONS = ['1k', '2k', '4k'];
const H3_RESOLUTIONS = ['480p', '768P', '1080p', '2K'];
const H3_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
const H3_MAX_IMAGES = 9;
const H3_MAX_REFERENCE_VIDEOS = 3;
const H3_MAX_REFERENCE_AUDIO = 3;
const TEMPORARY_MEDIA_VIDEO_MODELS = [
  'gemini-omni-1.2-flash', 'minimax-h3-normal',
  'muse-video-2', 'seedance-2.6', 'seedance-2.6-flash', 'seedance-2.6-beta',
  'seedance-2.6-flash-beta', 'seedance-2.5', 'seedance-2-5-flash', 'seedance-2.0',
  'seedance-2.0-fast', 'seedance-2.0-mini', 'kling-v4', 'kling-v4-flash',
  'kling-v4.5-preview', 'happywan', 'happywan-prime', 'happywan-beta',
];
const TEMPORARY_MEDIA_IMAGE_MODELS = [
  'muse-image-2', 'grok-imagine-image-2.0',
  'kling-image-v4', 'flux-3.1-image', 'minimax-h3-image',
  'minimax-h3-image-highspeed', 'mj-v9', 'seedream-5-5-beta',
];
const TEMPORARY_MEDIA_MODELS = new Set([...TEMPORARY_MEDIA_VIDEO_MODELS, ...TEMPORARY_MEDIA_IMAGE_MODELS]);
function supportsTemporaryMediaUpload(model) {
  return typeof model === 'string' && TEMPORARY_MEDIA_MODELS.has(model);
}

// An owner-authenticated gateway URL cannot serve as a public reference.
const PUBLIC_HTTPS_MODELS = new Set([
  'pixverse-v7', 'flux-3.1-video', 'Bach-1.0-Pro-Film', 'Bach-1.0-Pro-Ads',
  'kling-v4-long-image', 'hy-image-v3.5-preview', 'mai-image-2.7', 'mai-image-2.7-flash',
]);
const LEGACY_QUALITIES = ['low', 'medium', 'high'];

function choice(value, allowed, field) {
  if (!allowed.includes(value)) throw new Error(`${field} must be one of ${allowed.join(', ')}`);
  return value;
}

function unsupported(options, fields, model) {
  for (const field of fields) {
    if (options[field] !== undefined) throw new Error(`${field} is not supported for ${model}`);
  }
}

function text(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} must be a non-empty string`);
  return value;
}

function boolean(value, fallback, field) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${field} must be a boolean`);
  return value;
}

function positiveInteger(value, field) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${field} must be a positive integer`);
  return value;
}

// Only inspect reference fields. Inline data, local file names, asset IDs and
// text prompts are handled by the individual adapters.
function validateReferenceOptions(options) {
  for (const field of ['imageUrl', 'firstFrame', 'lastFrame', 'referenceImages', 'referenceVideos', 'referenceAudio']) {
    const value = options[field];
    if (value === undefined) continue;
    const refs = field.startsWith('reference') && Array.isArray(value) ? value : [value];
    for (const ref of refs) {
      if (typeof ref !== 'string') throw new Error('Invalid media reference');
      if (/^\s*https?:/i.test(ref)) validateReferenceUrl(ref);
    }
  }
}

function imageReferences(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('reference_images must be an array of URLs');
  return value.map((url) => text(url, 'reference image URL'));
}

function mediaList(value, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  return value.map((item) => text(item, field));
}

function mediaSource(value) {
  return value.startsWith('asset_') ? { asset_id: value } : { url: value };
}

const isSeedanceModel = (model) => model.startsWith('seedance-');
const isSeedanceFlash = (model) => model === 'seedance-2-5-flash';

function seedanceLimits(model) {
  return isSeedanceFlash(model)
    ? { maxImages: 10, maxVideos: 5, maxAudios: 5, maxSeconds: 30, resolutions: ['480p', '720p'] }
    : { maxImages: 9, maxVideos: 3, maxAudios: 3, maxSeconds: 15, resolutions: ['480p', '720p', '1080p'] };
}

function seedanceMedia(options = {}, model = 'seedance-2.0') {
  const limits = seedanceLimits(model);
  const referenceImages = mediaList(options.referenceImages, 'reference_images');
  const referenceVideos = mediaList(options.referenceVideos, 'reference_videos');
  const referenceAudio = mediaList(options.referenceAudio, 'reference_audio');
  const firstFrame = options.firstFrame === undefined ? undefined : text(options.firstFrame, 'first_frame');
  const lastFrame = options.lastFrame === undefined ? undefined : text(options.lastFrame, 'last_frame');
  const imageCount = referenceImages.length + Number(Boolean(firstFrame)) + Number(Boolean(lastFrame));
  if (imageCount > limits.maxImages) throw new Error(`Seedance accepts at most ${limits.maxImages} images including frames`);
  if (referenceVideos.length > limits.maxVideos) throw new Error(`Seedance accepts at most ${limits.maxVideos} reference videos`);
  if (referenceAudio.length > limits.maxAudios) throw new Error(`Seedance accepts at most ${limits.maxAudios} audio clips`);
  if (firstFrame && lastFrame && firstFrame === lastFrame) throw new Error('first_frame and last_frame must be different media');
  if (options.imageUrl !== undefined && imageCount > 0) throw new Error('image_url cannot be combined with reference_images or frame roles');
  if (referenceAudio.length && !referenceImages.length && !firstFrame && !lastFrame && !referenceVideos.length) {
    throw new Error('audio references require an image or video reference');
  }
  if ((firstFrame || lastFrame) && (referenceVideos.length || referenceAudio.length)) {
    throw new Error('first/last-frame mode cannot be combined with video or audio references');
  }
  return { referenceImages, referenceVideos, referenceAudio, firstFrame, lastFrame, imageCount };
}

function modernReferenceMedia(options = {}, { maxImages, maxVideos, maxAudios, maxCombined = Infinity }) {
  const referenceImages = mediaList(options.referenceImages, 'reference_images');
  const referenceVideos = mediaList(options.referenceVideos, 'reference_videos');
  const referenceAudio = mediaList(options.referenceAudio, 'reference_audio');
  if (referenceImages.length > maxImages) throw new Error(`Model accepts at most ${maxImages} reference images`);
  if (referenceVideos.length > maxVideos) throw new Error(`Model accepts at most ${maxVideos} reference videos`);
  if (referenceAudio.length > maxAudios) throw new Error(`Model accepts at most ${maxAudios} audio clips`);
  if (referenceImages.length + referenceVideos.length + referenceAudio.length > maxCombined) {
    throw new Error(`Model accepts at most ${maxCombined} reference media items combined`);
  }
  return { referenceImages, referenceVideos, referenceAudio };
}

function seedanceBoolean(value, field) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error(`${field} must be a boolean`);
  return value;
}

function videoSeed(value) {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('seed must be a non-negative integer');
  return value;
}

// Shared by the fallback adapters, v1 descriptors and preflight checks before file uploads.
function validateTemporaryMediaOptions(model, options) {
  const image = IMAGE_MODELS[model];
  if (image?.family === 'aspect-image') {
    unsupported(options, ['quality', 'resolution', 'size', 'count', 'ratio'], model);
    if (options.aspect !== undefined) choice(options.aspect, image.aspect, 'aspect');
    const count = options.referenceImages?.length ?? 0;
    if (count > image.maxImages) throw new Error(`${model} accepts at most ${image.maxImages} reference images`);
    if (image.autoRequiresImage && options.aspect === 'auto' && !count) {
      throw new Error('aspect auto requires reference_images');
    }
  }
  const video = VIDEO_MODELS[model];
  if (video?.family === 'native-video') {
    unsupported(options, ['quality', 'size', 'count', 'fast_mode', 'context_ir_enabled', 'firstFrame', 'lastFrame',
      'generateAudio', 'referenceAudio', 'returnLastFrame'], model);
    if (!video.seed) unsupported(options, ['seed'], model);
    if (options.seed !== undefined) {
      const seed = videoSeed(options.seed);
      if (video.maxSeed !== undefined && seed > video.maxSeed) {
        throw new Error(`seed must be an integer from 0 to ${video.maxSeed}`);
      }
    }
    if (options.seconds !== undefined) {
      const seconds = positiveInteger(options.seconds, 'seconds');
      if (seconds < video.minSeconds || seconds > 15) throw new Error(`${model} seconds must be ${video.minSeconds}–15`);
    }
    if (options.resolution !== undefined) choice(options.resolution, video.resolution, 'resolution');
    if (options.ratio !== undefined && options.aspect !== undefined && options.ratio !== options.aspect) throw new Error('ratio and aspect conflict');
    const aspect = options.aspect ?? options.ratio;
    if (aspect !== undefined) choice(aspect, video.aspect, 'aspect');
    if (options.imageUrl !== undefined && options.referenceImages?.length) throw new Error('image_url cannot be combined with reference_images');
    const imageCount = (options.referenceImages?.length ?? 0) + (options.imageUrl !== undefined ? 1 : 0);
    if (video.maxImages !== undefined && imageCount > video.maxImages) {
      throw new Error(`${model} accepts at most ${video.maxImages} reference images`);
    }
    const videoCount = options.referenceVideos?.length ?? 0;
    if (video.maxVideos !== undefined && videoCount > video.maxVideos) {
      throw new Error(`${model} accepts at most ${video.maxVideos} reference videos`);
    }
    if (video.videoRequiresImage && videoCount > 0 && !imageCount) {
      throw new Error('reference_videos requires reference_images');
    }
  }
}

function h3MediaContent(options = {}) {
  const referenceImages = mediaList(options.referenceImages, 'reference_images');
  const referenceVideos = mediaList(options.referenceVideos, 'reference_videos');
  const referenceAudio = mediaList(options.referenceAudio, 'reference_audio');
  const firstFrame = options.firstFrame === undefined ? undefined : text(options.firstFrame, 'first_frame');
  const lastFrame = options.lastFrame === undefined ? undefined : text(options.lastFrame, 'last_frame');
  const imageCount = referenceImages.length + Number(Boolean(firstFrame)) + Number(Boolean(lastFrame));
  if (imageCount > H3_MAX_IMAGES) throw new Error(`minimax-h3 accepts at most ${H3_MAX_IMAGES} images including frames`);
  if (referenceVideos.length > H3_MAX_REFERENCE_VIDEOS) throw new Error(`minimax-h3 accepts at most ${H3_MAX_REFERENCE_VIDEOS} reference videos`);
  if (referenceAudio.length > H3_MAX_REFERENCE_AUDIO) throw new Error(`minimax-h3 accepts at most ${H3_MAX_REFERENCE_AUDIO} reference audio clips`);
  if (firstFrame && lastFrame && firstFrame === lastFrame) throw new Error('first_frame and last_frame must be different media');
  if (options.imageUrl !== undefined && imageCount > 0) throw new Error('image_url cannot be combined with reference_images or frame roles');
  const content = [];
  if (firstFrame) content.push({ type: 'image_url', role: 'first_frame', image_url: mediaSource(firstFrame) });
  if (lastFrame) content.push({ type: 'image_url', role: 'last_frame', image_url: mediaSource(lastFrame) });
  for (const value of referenceImages) content.push({ type: 'image_url', role: 'reference_image', image_url: mediaSource(value) });
  for (const value of referenceVideos) content.push({ type: 'video_url', role: 'reference_video', video_url: mediaSource(value) });
  for (const value of referenceAudio) content.push({ type: 'audio_url', role: 'reference_audio', audio_url: mediaSource(value) });
  return { content, referenceImages, referenceVideos, referenceAudio, firstFrame, lastFrame, imageCount };
}

/** Shared by request building and pricing; it never makes network requests. */
function normalizeImageOptions(model, options = {}) {
  validateReferenceOptions(options);
  const spec = IMAGE_MODELS[model];
  if (!spec) throw new Error(`unknown image model: ${model}`);
  unsupported(options, ['seconds', 'ratio', 'fast_mode', 'context_ir_enabled', 'imageUrl'], model);
  const refs = imageReferences(options.referenceImages);
  if (spec.family === 'aspect-image') {
    validateTemporaryMediaOptions(model, options);
    return {
      ...(options.aspect !== undefined ? { aspect: options.aspect } : {}),
      ...(refs?.length ? { referenceImages: refs } : {}),
    };
  }
  if (spec.family === 'temporary-image') {
    unsupported(options, ['seconds', 'ratio', 'fast_mode', 'context_ir_enabled', 'imageUrl'], model);
    if (options.count !== undefined && options.count !== 1) throw new Error(`count is not supported for ${model}; use 1`);
    if (options.quality !== undefined) text(options.quality, 'quality');
    if (options.resolution !== undefined) text(options.resolution, 'resolution');
    if (options.aspect !== undefined) text(options.aspect, 'aspect');
    return {
      ...(options.quality !== undefined ? { quality: options.quality } : {}),
      ...(options.resolution !== undefined ? { resolution: options.resolution } : {}),
      ...(options.aspect !== undefined ? { aspect: options.aspect } : {}),
      ...(refs !== undefined ? { referenceImages: refs } : {}),
    };
  }
  if (spec.family === 'gptimage25') {
    if (options.aspect !== undefined && options.size !== undefined && options.aspect !== options.size) {
      throw new Error('size and aspect conflict; supply only one image size');
    }
    const size = options.size ?? options.aspect;
    if (size !== undefined) text(size, 'size');
    return {
      quality: choice(options.quality ?? 'low', IMAGE25_QUALITIES, 'quality'),
      resolution: choice(options.resolution ?? '1k', IMAGE25_RESOLUTIONS, 'resolution'),
      count: positiveInteger(options.count ?? 1, 'count'),
      ...(size !== undefined ? { size } : {}),
      ...(refs !== undefined ? { referenceImages: refs } : {}),
    };
  }
  unsupported(options, ['resolution', 'size'], model);
  if (options.count !== undefined && options.count !== 1) throw new Error(`count is not supported for ${model}; use 1`);
  return {
    quality: choice(options.quality ?? 'medium', LEGACY_QUALITIES, 'quality'),
    ...(options.aspect !== undefined ? { aspect: options.aspect } : {}),
    ...(refs !== undefined ? { referenceImages: refs } : {}),
  };
}

const MUSE_ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'];
const MUSE_IMAGE_LIMIT = 11 * 1024 * 1024;

function museReferences(options) {
  const refs = imageReferences(options.referenceImages) ?? [];
  if (options.imageUrl !== undefined) {
    if (refs.length) throw new Error('Use either image_url or reference_images for Muse');
    refs.push(text(options.imageUrl, 'image_url'));
  }
  if (refs.length > 9) throw new Error('Muse accepts up to 9 reference images');
  let bytes = 0;
  for (const ref of refs) {
    if (/^https?:\/\//i.test(ref) && new URL(ref).hostname) continue;
    const data = ref.replace(/^data:image\/[\w.+-]+;base64,/i, '').replace(/[\r\n]/g, '');
    if (data.length > Math.ceil((MUSE_IMAGE_LIMIT - bytes) / 3) * 4) throw new Error('Muse references exceed 11 MiB');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.replace(/=+$/, '').length % 4 === 1 || (data.endsWith('=') && data.length % 4 !== 0)) {
      throw new Error('Muse references must be HTTP(S) URLs, image data URIs, or base64 images');
    }
    bytes += Buffer.from(data, 'base64').length;
    if (bytes > MUSE_IMAGE_LIMIT) throw new Error('Muse references exceed 11 MiB');
  }
  return refs;
}

function normalizeVideoOptions(model, options = {}) {
  validateReferenceOptions(options);
  const spec = VIDEO_MODELS[model];
  if (!spec) throw new Error(`unknown video model: ${model}`);
  if (spec.family === 'native-video') {
    validateTemporaryMediaOptions(model, options);
    const seconds = options.seconds ?? spec.defaults.seconds;
    const resolution = options.resolution ?? spec.defaults.resolution;
    const aspect = options.aspect ?? options.ratio;
    const referenceImages = mediaList(options.referenceImages, 'reference_images');
    if (options.imageUrl !== undefined) referenceImages.push(text(options.imageUrl, 'image_url'));
    const referenceVideos = mediaList(options.referenceVideos, 'reference_videos');
    return { seconds, resolution, referenceImages, referenceVideos,
      ...(aspect !== undefined ? { aspect } : {}),
      ...(options.seed !== undefined ? { seed: options.seed } : {}) };
  }
  if (spec.family === 'muse') {
    unsupported(options, ['quality', 'size', 'count', 'fast_mode', 'context_ir_enabled', 'firstFrame', 'lastFrame', 'referenceVideos', 'referenceAudio', 'returnLastFrame', 'seed'], model);
    const seconds = positiveInteger(options.seconds ?? 10, 'seconds');
    if (seconds < 2 || seconds > 10) throw new Error('Muse seconds must be 2–10');
    const resolution = choice(options.resolution ?? '720p', ['720p'], 'resolution');
    if (options.generateAudio !== undefined && options.generateAudio !== true) throw new Error('Muse always generates audio');
    if (options.ratio !== undefined && options.aspect !== undefined && options.ratio !== options.aspect) throw new Error('ratio and aspect conflict');
    const aspect = options.aspect ?? options.ratio;
    const referenceImages = museReferences(options);
    return { seconds, resolution, ...(aspect !== undefined ? { aspect: choice(aspect, MUSE_ASPECTS, 'aspect') } : {}),
      ...(referenceImages.length ? { referenceImages } : {}) };
  }
  if (spec.family === 'muse_v2') {
    unsupported(options, ['quality', 'size', 'count', 'fast_mode', 'context_ir_enabled', 'firstFrame', 'lastFrame', 'imageUrl', 'returnLastFrame', 'seed'], model);
    const seconds = positiveInteger(options.seconds ?? 10, 'seconds');
    if (seconds < 4 || seconds > 30) throw new Error('Muse Video 2 seconds must be 4–30');
    const resolution = choice(options.resolution ?? '720p', ['720p'], 'resolution');
    const media = modernReferenceMedia(options, { maxImages: 20, maxVideos: 5, maxAudios: 5, maxCombined: 20 });
    if (options.ratio !== undefined && options.aspect !== undefined && options.ratio !== options.aspect) throw new Error('ratio and aspect conflict');
    const aspect = options.aspect ?? options.ratio;
    return {
      seconds, resolution, ...(aspect !== undefined ? { aspect: text(aspect, 'aspect') } : {}), ...media,
      ...(options.generateAudio !== undefined ? { generateAudio: seedanceBoolean(options.generateAudio, 'generate_audio') } : {}),
    };
  }
  if (spec.family === 'h3') {
    if (options.quality !== undefined) throw new Error('minimax-h3 uses resolution, not quality');
    if (options.aspect !== undefined && options.ratio !== undefined && options.aspect !== options.ratio) {
      throw new Error('ratio and aspect conflict; supply only one video ratio');
    }
    const resolution = choice(options.resolution ?? '768P', H3_RESOLUTIONS, 'resolution');
    const seconds = positiveInteger(options.seconds ?? 4, 'seconds');
    if (seconds < 4 || seconds > (resolution === '2K' ? 15 : 30)) {
      throw new Error(`minimax-h3 seconds must be 4–${resolution === '2K' ? 15 : 30} at ${resolution}`);
    }
    if (options.imageUrl !== undefined) text(options.imageUrl, 'image_url');
    const media = h3MediaContent(options);
    return {
      resolution, seconds, ratio: choice(options.ratio ?? options.aspect ?? '9:16', H3_RATIOS, 'ratio'),
      fast_mode: boolean(options.fast_mode, false, 'fast_mode'),
      context_ir_enabled: boolean(options.context_ir_enabled, true, 'context_ir_enabled'),
      ...(options.imageUrl !== undefined ? { imageUrl: options.imageUrl } : {}),
      ...(media.referenceImages.length ? { referenceImages: media.referenceImages } : {}),
      ...(media.firstFrame ? { firstFrame: media.firstFrame } : {}),
      ...(media.lastFrame ? { lastFrame: media.lastFrame } : {}),
      ...(media.referenceVideos.length ? { referenceVideos: media.referenceVideos } : {}),
      ...(media.referenceAudio.length ? { referenceAudio: media.referenceAudio } : {}),
    };
  }
  if (spec.family === 'seedance26' || spec.family === 'seedance26_flash') {
    unsupported(options, ['quality', 'ratio', 'fast_mode', 'context_ir_enabled'], model);
    const resolutions = spec.family === 'seedance26_flash' ? ['720p', '1080p'] : ['720p', '1080p', '4k'];
    const resolution = choice(options.resolution ?? '720p', resolutions, 'resolution');
    const seconds = options.seconds === undefined ? 5 : positiveInteger(options.seconds, 'seconds');
    if (seconds < 4 || seconds > 30) throw new Error(`${model} seconds must be 4–30`);
    const media = modernReferenceMedia(options, { maxImages: spec.family === 'seedance26_flash' ? 10 : 16, maxVideos: 5, maxAudios: 5, maxCombined: 20 });
    let aspect = options.aspect;
    if (options.size !== undefined) {
      if (aspect !== undefined && aspect !== options.size) throw new Error('size and aspect conflict');
      aspect = options.size;
    }
    if (aspect !== undefined) text(aspect, 'aspect');
    return { resolution, seconds, ...(aspect !== undefined ? { aspect } : {}), ...media,
      ...(options.generateAudio !== undefined ? { generateAudio: seedanceBoolean(options.generateAudio, 'generate_audio') } : {}),
      ...(options.returnLastFrame !== undefined ? { returnLastFrame: seedanceBoolean(options.returnLastFrame, 'return_last_frame') } : {}),
      ...(options.seed !== undefined ? { seed: videoSeed(options.seed) } : {}) };
  }
  if (isSeedanceModel(model) && spec.family !== 'seedance26' && spec.family !== 'seedance26_flash') {
    unsupported(options, ['resolution', 'ratio', 'fast_mode', 'context_ir_enabled'], model);
    const limits = seedanceLimits(model);
    const media = seedanceMedia(options, model);
    const quality = choice(options.quality ?? 'medium', LEGACY_QUALITIES, 'quality');
    const seconds = options.seconds === undefined ? 5 : positiveInteger(options.seconds, 'seconds');
    if (seconds < 4 || seconds > limits.maxSeconds) throw new Error(`Seedance seconds must be 4–${limits.maxSeconds}`);
    let aspect = options.aspect;
    if (options.size !== undefined) {
      if (aspect !== undefined && aspect !== options.size) throw new Error('size and aspect conflict');
      aspect = options.size;
    }
    if (aspect !== undefined) text(aspect, 'aspect');
    return {
      quality, seconds,
      ...(aspect !== undefined ? { aspect } : {}),
      ...(media.referenceImages.length ? { referenceImages: media.referenceImages } : {}),
      ...(media.firstFrame ? { firstFrame: media.firstFrame } : {}),
      ...(media.lastFrame ? { lastFrame: media.lastFrame } : {}),
      ...(media.referenceVideos.length ? { referenceVideos: media.referenceVideos } : {}),
      ...(media.referenceAudio.length ? { referenceAudio: media.referenceAudio } : {}),
      ...(options.imageUrl !== undefined ? { imageUrl: options.imageUrl } : {}),
      ...(options.generateAudio !== undefined ? { generateAudio: seedanceBoolean(options.generateAudio, 'generate_audio') } : {}),
      ...(options.returnLastFrame !== undefined ? { returnLastFrame: seedanceBoolean(options.returnLastFrame, 'return_last_frame') } : {}),
      ...(options.seed !== undefined ? { seed: videoSeed(options.seed) } : {}),
    };
  }
  if (spec.family === 'reference-video') {
    unsupported(options, ['resolution', 'ratio', 'fast_mode', 'context_ir_enabled', 'firstFrame', 'lastFrame'], model);
    const media = modernReferenceMedia(options, { maxImages: 20, maxVideos: 5, maxAudios: 5, maxCombined: 20 });
    const quality = choice(options.quality ?? 'medium', LEGACY_QUALITIES, 'quality');
    const seconds = options.seconds === undefined ? 5 : positiveInteger(options.seconds, 'seconds');
    if (seconds < 1 || seconds > 30) throw new Error(`${model} seconds must be 1–30`);
    let aspect = options.aspect;
    if (options.size !== undefined) {
      if (aspect !== undefined && aspect !== options.size) throw new Error('size and aspect conflict');
      aspect = options.size;
    }
    if (aspect !== undefined) text(aspect, 'aspect');
    return { quality, seconds, ...(aspect !== undefined ? { aspect } : {}), ...media,
      ...(options.imageUrl !== undefined ? { imageUrl: text(options.imageUrl, 'image_url') } : {}) };
  }
  unsupported(options, ['count', 'size', 'referenceImages', 'firstFrame', 'lastFrame', 'referenceVideos', 'referenceAudio'], model);
  unsupported(options, ['resolution', 'ratio', 'fast_mode', 'context_ir_enabled'], model);
  return {
    quality: choice(options.quality ?? 'medium', LEGACY_QUALITIES, 'quality'),
    seconds: options.seconds ?? 5,
    ...(options.aspect !== undefined ? { aspect: options.aspect } : {}),
    ...(options.imageUrl !== undefined ? { imageUrl: options.imageUrl } : {}),
  };
}

function buildVideoBody(model, options = {}) {
  const settings = normalizeVideoOptions(model, options);
  const spec = VIDEO_MODELS[model];
  if (spec.family === 'muse') {
    return { model, prompt: text(options.prompt, 'prompt'), duration: settings.seconds, resolution: settings.resolution,
      ...(settings.aspect ? { aspect_ratio: settings.aspect } : {}),
      ...(settings.referenceImages ? { image_urls: settings.referenceImages } : {}) };
  }
  if (spec.family === 'muse_v2' || spec.family === 'native-video') {
    return { model, prompt: text(options.prompt, 'prompt'), duration: settings.seconds, resolution: settings.resolution,
      ...(settings.aspect ? { aspect_ratio: settings.aspect } : {}),
      ...(settings.seed !== undefined ? { seed: settings.seed } : {}),
      ...(settings.generateAudio !== undefined ? { generate_audio: settings.generateAudio } : {}),
      ...(settings.referenceImages.length ? { reference_images: settings.referenceImages } : {}),
      ...(settings.referenceVideos.length ? { reference_videos: settings.referenceVideos } : {}),
      ...(settings.referenceAudio?.length ? { reference_audios: settings.referenceAudio } : {}) };
  }
  if (spec.family === 'h3') {
    text(options.prompt, 'prompt');
    const { imageUrl, referenceImages, firstFrame, lastFrame, referenceVideos, referenceAudio, ...native } = settings;
    const media = h3MediaContent({ referenceImages, firstFrame, lastFrame, referenceVideos, referenceAudio });
    if (media.content.length) {
      return { model, content: [{ type: 'text', text: options.prompt }, ...media.content], ...native };
    }
    return { model, prompt: options.prompt, ...native,
      ...(imageUrl !== undefined ? { input_reference: { image_url: imageUrl } } : {}) };
  }
  if (isSeedanceModel(model) && spec.family !== 'seedance26' && spec.family !== 'seedance26_flash') {
    text(options.prompt, 'prompt');
    const body = {
      model,
      prompt: options.prompt,
      resolution: QUALITY[spec.family]?.[settings.quality] ?? '720p',
      duration: settings.seconds,
    };
    if (settings.aspect) body.size = settings.aspect;
    const images = [];
    if (settings.firstFrame) images.push({ url: settings.firstFrame, role: 'first_frame' });
    if (settings.lastFrame) images.push({ url: settings.lastFrame, role: 'last_frame' });
    for (const url of settings.referenceImages ?? []) images.push({ url, role: 'reference_image' });
    if (images.length) {
      if (images.some((image) => image.role !== 'reference_image')) body.image_with_roles = images;
      else body.image_urls = images.map((image) => image.url);
    }
    if (settings.imageUrl) body.image_urls = [settings.imageUrl];
    if (settings.referenceVideos?.length) body.video_urls = settings.referenceVideos;
    if (settings.referenceAudio?.length) body.audio_urls = settings.referenceAudio;
    if (settings.generateAudio !== undefined) body.generate_audio = settings.generateAudio;
    if (settings.returnLastFrame !== undefined) body.return_last_frame = settings.returnLastFrame;
    if (settings.seed !== undefined) body.seed = settings.seed;
    return body;
  }
  if (spec.family === 'seedance26' || spec.family === 'seedance26_flash') {
    text(options.prompt, 'prompt');
    const body = { model, prompt: options.prompt, resolution: settings.resolution, duration: settings.seconds };
    if (settings.aspect) body.size = settings.aspect;
    if (settings.referenceImages.length) body.reference_images = settings.referenceImages;
    if (settings.referenceVideos.length) body.reference_videos = settings.referenceVideos;
    if (settings.referenceAudio.length) body.reference_audios = settings.referenceAudio;
    if (settings.generateAudio !== undefined) body.generate_audio = settings.generateAudio;
    if (settings.returnLastFrame !== undefined) body.return_last_frame = settings.returnLastFrame;
    if (settings.seed !== undefined) body.seed = settings.seed;
    return body;
  }
  if (spec.family === 'reference-video') {
    const body = { model, prompt: text(options.prompt, 'prompt'), resolution: QUALITY.seedance[settings.quality], duration: settings.seconds };
    if (settings.aspect) body.aspect_ratio = settings.aspect;
    if (settings.imageUrl) body.image_urls = [settings.imageUrl];
    if (settings.referenceImages.length) body.reference_images = settings.referenceImages;
    if (settings.referenceVideos.length) body.reference_videos = settings.referenceVideos;
    if (settings.referenceAudio.length) body.reference_audios = settings.referenceAudio;
    return body;
  }
  const body = { model, prompt: options.prompt };
  const q = QUALITY[spec.family]?.[settings.quality];
  if (spec.family === 'kling') {
    if (q) body.mode = q;
    if (settings.aspect) body.aspect_ratio = settings.aspect;
  } else {
    if (q) body.resolution = q;
    if (settings.aspect) body.size = settings.aspect;
  }
  if (settings.seconds) body.duration = settings.seconds;
  if (settings.imageUrl) body.image_urls = [settings.imageUrl];
  return body;
}

function buildRegenerationBody(options = {}) {
  validateReferenceOptions(options);
  const mode = options.mode ?? 'content';
  if (mode !== 'source' && mode !== 'content') throw new Error('mode must be source or content');
  if (options.imageUrl !== undefined) throw new Error('regeneration requires typed media, not image_url');
  if (mode === 'source') {
    for (const field of ['prompt', 'referenceImages', 'firstFrame', 'lastFrame', 'referenceVideos', 'referenceAudio']) {
      if (options[field] !== undefined) throw new Error('source mode must not include prompt or reference media');
    }
    return { mode: 'source', resolution: '2K' };
  }
  text(options.prompt, 'prompt');
  const media = h3MediaContent(options);
  return { mode: 'content', resolution: '2K', content: [{ type: 'text', text: options.prompt }, ...media.content] };
}

function buildPromptOptimizationBody(options = {}) {
  text(options.prompt, 'prompt');
  const seconds = options.seconds === undefined ? 4 : positiveInteger(options.seconds, 'seconds');
  if (seconds < 4 || seconds > 15) throw new Error('prompt optimization seconds must be 4–15');
  const ratio = choice(options.ratio ?? '9:16', H3_RATIOS, 'ratio');
  return { model: 'minimax-h3', content: [{ type: 'text', text: options.prompt }], duration: seconds, ratio };
}

function buildImageBody(model, options = {}) {
  const settings = normalizeImageOptions(model, options);
  const spec = IMAGE_MODELS[model];
  const body = { model, prompt: options.prompt };
  if (spec.family === 'gptimage25') {
    text(options.prompt, 'prompt');
    body.quality = settings.quality;
    body.resolution = settings.resolution;
    body.n = settings.count;
    if (settings.size !== undefined) body.size = settings.size;
  } else if (spec.family === 'midjourney') {
    const flags = [];
    if (settings.aspect) flags.push(`--ar ${settings.aspect}`);
    if (settings.quality === 'low') flags.push('--q .25');
    if (flags.length) body.prompt = `${options.prompt} ${flags.join(' ')}`;
  } else if (spec.family === 'aspect-image') {
    text(options.prompt, 'prompt');
    if (settings.aspect !== undefined) body.aspect_ratio = settings.aspect;
  } else if (spec.family === 'temporary-image') {
    if (settings.quality !== undefined) body.quality = settings.quality;
    if (settings.resolution !== undefined) body.resolution = settings.resolution;
    if (settings.aspect !== undefined) body.size = settings.aspect;
  } else {
    const q = QUALITY[spec.family]?.[settings.quality];
    if (q) body.resolution = q;
    if (settings.aspect) body.size = settings.aspect;
  }
  if (settings.referenceImages?.length) body.image_urls = settings.referenceImages;
  return body;
}

function submitPath(kind, model) {
  if (kind === 'video') return '/v1/video/generations';
  return IMAGE_MODELS[model]?.async ? '/v1/images/tasks' : '/v1/images/generations';
}

function modelCapabilities(model) {
  const image = IMAGE_MODELS[model];
  const video = VIDEO_MODELS[model];
  if (image?.family === 'aspect-image') return {
    aspect: image.aspect, max_reference_images: image.maxImages, references: true, reference_fields: ['reference_images'],
    ...(image.autoRequiresImage ? { auto_requires_image: true } : {}),
    upload: true, async: true, billing: 'per_image', defaults: {},
  };
  if (video?.family === 'native-video') return {
    resolution: video.resolution, aspect: video.aspect, seconds: { minimum: video.minSeconds, maximum: 15 },
    reference_fields: ['reference_images', 'reference_videos'], upload: true, billing: 'per_second', defaults: video.defaults,
    ...(video.videoRequiresImage ? { reference_videos_require_images: true } : {}),
    ...(video.seed ? { seed: true } : {}),
  };
  if (image?.family === 'gptimage25') return {
    quality: IMAGE25_QUALITIES, resolution: IMAGE25_RESOLUTIONS, count: { minimum: 1 },
    references: true, defaults: { quality: 'low', resolution: '1k', count: 1 },
    billing: 'tier_precharge_with_actual_usage_settlement',
  };
  if (video?.family === 'muse') return {
    resolution: ['720p'], aspect: MUSE_ASPECTS, seconds: { minimum: 2, maximum: 10 },
    max_reference_images: 9, max_reference_image_bytes_total: MUSE_IMAGE_LIMIT, audio: 'always_on',
    billing: 'per_second', defaults: { resolution: '720p', seconds: 10 },
  };
  if (video?.family === 'muse_v2') return {
    resolution: ['720p'], seconds: { minimum: 4, maximum: 30 },
    max_reference_images: 20, max_reference_videos: 5, max_reference_audios: 5,
    max_reference_media: 20, reference_fields: ['reference_images', 'reference_videos', 'reference_audios'],
    generate_audio: true, upload: true, billing: 'per_second', defaults: { resolution: '720p', seconds: 10 },
  };
  if (video?.family === 'seedance26' || video?.family === 'seedance26_flash') {
    const resolutions = video.family === 'seedance26_flash' ? ['720p', '1080p'] : ['720p', '1080p', '4k'];
    const maxImages = video.family === 'seedance26_flash' ? 10 : 16;
    return {
      resolution: resolutions, seconds: { minimum: 4, maximum: 30 },
      max_reference_images: maxImages, max_reference_videos: 5, max_reference_audios: 5,
      max_reference_media: 20, reference_fields: ['reference_images', 'reference_videos', 'reference_audios'],
      frame_roles: ['first_frame', 'last_frame'], generate_audio: true, return_last_frame: true, seed: true,
      upload: true, billing: 'per_second', defaults: { resolution: '720p', seconds: 5 },
    };
  }
  if (video?.family === 'h3') return {
    resolution: H3_RESOLUTIONS, ratio: H3_RATIOS, seconds: { minimum: 4, maximum: 30, maximum_at_2K: 15 },
    max_reference_images: H3_MAX_IMAGES, max_reference_videos: H3_MAX_REFERENCE_VIDEOS,
    max_reference_audio: H3_MAX_REFERENCE_AUDIO, frame_roles: ['first_frame', 'last_frame'],
    upload: true, regeneration: ['content'], prompt_optimization: true,
    fast_mode: true, context_ir_enabled: true,
    billing: 'reservation_then_actual_usage_settlement',
    defaults: { resolution: '768P', seconds: 4, ratio: '9:16', fast_mode: false, context_ir_enabled: true },
  };
  if (video && isSeedanceModel(model)) {
    const limits = seedanceLimits(model);
    return {
      quality: LEGACY_QUALITIES, resolution: limits.resolutions,
      seconds: { minimum: 4, maximum: limits.maxSeconds },
      max_reference_images: limits.maxImages, max_reference_videos: limits.maxVideos, max_reference_audios: limits.maxAudios,
      frame_roles: ['first_frame', 'last_frame'], image_roles: ['reference_image', 'first_frame', 'last_frame'],
      generate_audio: true, return_last_frame: true, seed: true,
      billing: 'per_second',
      defaults: { quality: 'medium', seconds: 5 },
    };
  }
  if (video?.family === 'reference-video') return {
    quality: LEGACY_QUALITIES, seconds: { minimum: 1, maximum: 30 },
    max_reference_images: 20, max_reference_videos: 5, max_reference_audios: 5,
    max_reference_media: 20, reference_fields: ['reference_images', 'reference_videos', 'reference_audios'],
    upload: true, billing: 'per_second', defaults: { quality: 'medium', seconds: 5 },
  };
  if (image?.family === 'temporary-image') return {
    references: true, reference_fields: ['reference_images'], upload: true,
    async: true, defaults: {}, billing: 'per_image',
  };
  return { quality: LEGACY_QUALITIES, defaults: { quality: 'medium', ...(video ? { seconds: 5 } : {}) } };
}

// Source: src/media-contract.js

// Catalog data selects from these native fields and local routes; it cannot define a
// request URL, authentication, executable code, body template, or arbitrary mapping.
const MEDIA_ROUTES = {
  'video-task': '/v1/video/generations', 'image-task': '/v1/images/tasks', 'image-sync': '/v1/images/generations',
};
const MEDIA_FIELDS = {
  seconds: ['integer', 'seconds', 'duration'], resolution: ['enum', 'resolution'],
  aspect: ['enum', 'aspect_ratio', 'ratio', 'size'], quality: ['enum', 'quality', 'mode'],
  count: ['integer', 'n'], reference_images: ['images', 'image_urls', 'reference_images'],
  generate_audio: ['boolean', 'generate_audio', 'audio'], seed: ['integer', 'seed'],
};
const MEDIA_INPUTS = {
  seconds: 'seconds', quality: 'quality', resolution: 'resolution', count: 'count', aspect: 'aspect',
  size: 'aspect', ratio: 'aspect', imageUrl: 'reference_images', referenceImages: 'reference_images', generateAudio: 'generate_audio',
  referenceVideos: 'reference_videos', referenceAudio: 'reference_audios', seed: 'seed',
};
const MEDIA_IMAGE_MAX = 16;
const MEDIA_BYTE_MAX = 32 * 1024 * 1024;
const mediaOwn = (obj, key) => obj != null && Object.hasOwn(obj, key);
const mediaRecord = (obj) => obj !== null && typeof obj === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(obj));
const mediaKind = (kind) => kind === 'video' || kind === 'image';
const mediaInteger = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const mediaToken = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,63}$/.test(s) && !mediaOwn(Object.prototype, s) && s !== 'prototype';

function mediaRequire(ok) {
  if (!ok) throw new Error('upgrade-required: unsupported or invalid media capability descriptor');
}
function mediaKeys(obj, allowed) {
  mediaRequire(mediaRecord(obj) && Object.keys(obj).every((key) => allowed.includes(key)));
}
function mediaParameter(name, p) {
  mediaRequire(mediaRecord(p) && mediaOwn(MEDIA_FIELDS, name));
  const [type, ...fields] = MEDIA_FIELDS[name];
  mediaRequire(mediaOwn(p, 'type') && p.type === type && mediaOwn(p, 'field') && fields.includes(p.field));
  const keys = ['type', 'field'];
  const spec = { type, field: p.field };
  if (type === 'integer' || type === 'images') {
    keys.push('min', 'max');
    const low = type === 'images' || name === 'seed' ? 0 : 1;
    const high = name === 'seed' ? Number.MAX_SAFE_INTEGER : name === 'seconds' ? 600 : MEDIA_IMAGE_MAX;
    spec.min = mediaOwn(p, 'min') ? p.min : low;
    spec.max = mediaOwn(p, 'max') ? p.max : high;
    mediaRequire(mediaInteger(spec.min, low, high) && mediaInteger(spec.max, Math.max(1, spec.min), high));
    if (type === 'images') {
      keys.push('max_bytes');
      spec.max_bytes = mediaOwn(p, 'max_bytes') ? p.max_bytes : MEDIA_BYTE_MAX;
      mediaRequire(mediaInteger(spec.max_bytes, 1, MEDIA_BYTE_MAX));
    }
  }
  if (type === 'enum' || (type === 'boolean' && mediaOwn(p, 'values'))) {
    keys.push('values');
    mediaRequire(mediaOwn(p, 'values') && Array.isArray(p.values) && p.values.length > 0 && p.values.length <= (type === 'enum' ? 64 : 2));
    spec.values = [...p.values];
    mediaRequire(spec.values.every((v) => type === 'enum' ? mediaToken(v) : typeof v === 'boolean') && new Set(spec.values).size === spec.values.length);
  }
  if (type !== 'images') {
    keys.push('default');
    if (mediaOwn(p, 'default')) {
      mediaRequire(type === 'integer' ? mediaInteger(p.default, spec.min, spec.max) :
        type === 'enum' ? spec.values.includes(p.default) : typeof p.default === 'boolean' && (!spec.values || spec.values.includes(p.default)));
      spec.default = p.default;
    }
  }
  mediaKeys(p, keys);
  return spec;
}

function mediaBuiltin(model, kind, profile) {
  mediaRequire(typeof profile === 'string' && mediaOwn(kind === 'image' ? IMAGE_MODELS : VIDEO_MODELS, profile));
  // A profile alias must never opt a public-URL-only model into a file upload.
  mediaRequire(!PUBLIC_HTTPS_MODELS.has(model));
  if (model === 'minimax-h3' || model === 'minimax-h3-normal') mediaRequire(profile === model);
  const path = submitPath(kind, profile);
  return { model, kind, adapter: 'builtin', profile, path, async: path !== MEDIA_ROUTES['image-sync'] };
}

function resolveMediaAdapter(catalog, kind, model) {
  if (!mediaKind(kind)) throw new Error('kind must be image or video');
  const entry = catalog.entries.get(model);
  if (!entry) throw new Error(`Model is absent from the public pricing catalog: ${model}`);
  if (model === 'kling-v4-long-image') throw new Error('Direct API only: kling-v4-long-image requires skill');
  if (!mediaOwn(catalog, 'media_capability_version')) {
    if (!mediaOwn(kind === 'image' ? IMAGE_MODELS : VIDEO_MODELS, model)) throw new Error(`No verified ${kind} adapter for ${model}`);
    return mediaBuiltin(model, kind, model);
  }
  if (!mediaOwn(entry, 'media_capabilities') || entry.media_capabilities === null) throw new Error(`No published media capability for ${model}`);
  mediaRequire(catalog.media_capability_version === 1);
  const cap = entry.media_capabilities;
  mediaRequire(mediaRecord(cap) && ['version', 'kind', 'adapter'].every((key) => mediaOwn(cap, key)) && cap.version === 1 && mediaKind(cap.kind));
  if (cap.kind !== kind) throw new Error(`Not a ${kind} model: ${model}`);
  if (cap.adapter === 'builtin') {
    mediaKeys(cap, ['version', 'kind', 'adapter', 'profile']);
    mediaRequire(mediaOwn(cap, 'profile'));
    return mediaBuiltin(model, kind, cap.profile);
  }
  mediaKeys(cap, ['version', 'kind', 'adapter', 'billing', 'parameters']);
  mediaRequire(kind === 'video' ? cap.adapter === 'video-task' && cap.billing === 'per_second' :
    ['image-task', 'image-sync'].includes(cap.adapter) && ['per_image', 'image_tiers'].includes(cap.billing));
  mediaRequire(mediaOwn(cap, 'billing') && mediaOwn(cap, 'parameters') && mediaRecord(cap.parameters));
  const parameters = {};
  for (const name of Object.keys(cap.parameters)) {
    mediaRequire(kind === 'image' ? !['seconds', 'generate_audio', 'seed'].includes(name) : name !== 'count');
    parameters[name] = mediaParameter(name, cap.parameters[name]);
  }
  if (IMAGE_MODELS[model]?.family === 'aspect-image') {
    mediaRequire(kind === 'image' && !parameters.resolution && !parameters.count && !parameters.quality && parameters.aspect?.field !== 'size');
  }
  if (VIDEO_MODELS[model]?.family === 'native-video') {
    mediaRequire(kind === 'video' && !parameters.generate_audio && !parameters.quality);
    if (VIDEO_MODELS[model].seed) parameters.seed ??= mediaParameter('seed', { type: 'integer', field: 'seed', max: VIDEO_MODELS[model].maxSeed ?? Number.MAX_SAFE_INTEGER });
    else mediaRequire(!parameters.seed);
  }
  mediaRequire(cap.billing !== 'per_second' || mediaOwn(parameters, 'seconds'));
  return { model, kind, adapter: cap.adapter, billing: cap.billing, parameters, entry,
    path: MEDIA_ROUTES[cap.adapter], async: cap.adapter !== 'image-sync' };
}

function genericReferences(refs, spec, model) {
  if (!Array.isArray(refs) || !mediaInteger(refs.length, spec.min, spec.max)) {
    throw new Error(`reference_images must contain ${spec.min}–${spec.max} images`);
  }
  const out = [];
  const publicOnly = PUBLIC_HTTPS_MODELS.has(model);
  let remaining = spec.max_bytes;
  for (const ref of refs) {
    if (typeof ref !== 'string' || !ref.length) throw new Error('Invalid reference image');
    if (publicOnly && !/^https:\/\//i.test(ref)) throw new Error(`${model} requires public HTTPS references`);
    if (/^https?:\/\//i.test(ref)) {
      validateReferenceUrl(ref, publicOnly);
    } else {
      // Bound input before copying or decoding it. Base64 length determines decoded size.
      const limit = Math.ceil(remaining / 3) * 4;
      if (ref.length > limit + Math.ceil(limit / 32) + 128) throw new Error('Reference images exceed byte limit');
      const data = ref.replace(/^data:image\/[\w.+-]{1,64};base64,/i, '').replace(/[\r\n]/g, '');
      if (data.length > limit) throw new Error('Reference images exceed byte limit');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.replace(/=+$/, '').length % 4 === 1 || (data.endsWith('=') && data.length % 4 !== 0)) {
        throw new Error('reference_images must be HTTP(S) URLs or base64 image data');
      }
      remaining -= Buffer.byteLength(data, 'base64');
      if (remaining < 0) throw new Error('Reference images exceed byte limit');
    }
    out.push(ref);
  }
  return out;
}

/** Uses semantic names in the result, independently of the gateway's native field spelling. */
function normalizeCatalogOptions(resolved, options = {}) {
  if (!mediaRecord(options)) throw new Error('Media options must be a plain object');
  validateTemporaryMediaOptions(resolved.model, options);
  const { parameters } = resolved;
  const settings = {};
  for (const [option, raw] of Object.entries(options)) {
    if (raw === undefined || option === 'prompt') continue;
    const temporaryReference = resolved.kind === 'video' && supportsTemporaryMediaUpload(resolved.model) && (
      (option === 'referenceVideos' && resolved.model !== 'kling-v4.5-preview') ||
      (option === 'referenceAudio' && resolved.model !== 'kling-v4-flash' && resolved.model !== 'kling-v4.5-preview')
    );
    if (!mediaOwn(MEDIA_INPUTS, option) || (!temporaryReference && !mediaOwn(parameters, MEDIA_INPUTS[option]))) {
      throw new Error(`${option} is not supported for ${resolved.model}`);
    }
    // Some clients always include the multi-image option as []. It does not compete
    // with the single image_url alias, irrespective of the object's property order.
    if (option === 'referenceImages' && Array.isArray(raw) && raw.length === 0 && mediaOwn(options, 'imageUrl') && options.imageUrl !== undefined) continue;
    const name = MEDIA_INPUTS[option];
    const value = option === 'imageUrl' ? [raw] : raw;
    if (mediaOwn(settings, name) && settings[name] !== value) throw new Error(`Conflicting options for ${name}`);
    if (temporaryReference) {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
        throw new Error(`${option} must be an array of non-empty strings`);
      }
      for (const item of value) {
        if (/^\s*https?:/i.test(item)) validateReferenceUrl(item);
      }
    }
    settings[name] = value;
  }
  for (const [name, p] of Object.entries(parameters)) {
    const value = mediaOwn(settings, name) ? settings[name] : (mediaOwn(p, 'default') ? p.default : undefined);
    // An implicit auto aspect applies only when a reference can supply the framing.
    if (name === 'aspect' && value === 'auto' && IMAGE_MODELS[resolved.model]?.autoRequiresImage && !settings.reference_images?.length) continue;
    if (value === undefined) {
      if (p.type === 'images' && p.min > 0) throw new Error(`reference_images requires at least ${p.min} images`);
      continue;
    }
    if (p.type === 'integer' && !mediaInteger(value, p.min, p.max)) throw new Error(`${name} must be an integer from ${p.min} to ${p.max}`);
    if (p.type === 'boolean' && typeof value !== 'boolean') throw new Error(`${name} must be a boolean`);
    if (p.values && !p.values.includes(value)) throw new Error(`${name} must be one of ${p.values.join(', ')}`);
    settings[name] = p.type === 'images' ? genericReferences(value, p, resolved.model) : value;
  }
  return settings;
}

// Exact decimal arithmetic for retail rates (one half-up rounding at 500000 quota/CNY).
function mediaDecimal(value) {
  if (typeof value === 'object') return value;
  const [mantissa, exponent = '0'] = String(value).split(/e/i);
  const [whole, fraction = ''] = mantissa.split('.');
  const scale = fraction.length - Number(exponent);
  const units = BigInt(whole + fraction);
  return scale >= 0 ? { units, scale } : { units: units * 10n ** BigInt(-scale), scale: 0 };
}
function product(...values) {
  return values.map(mediaDecimal).reduce((a, b) => ({ units: a.units * b.units, scale: a.scale + b.scale }), { units: 1n, scale: 0 });
}
function sum(a, b) {
  a = mediaDecimal(a); b = mediaDecimal(b);
  const scale = Math.max(a.scale, b.scale);
  return { units: a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale), scale };
}
function mediaQuoteQuota(...factors) {
  const { units, scale } = product(...factors, 500000);
  const denominator = 10n ** BigInt(scale);
  const rounded = (2n * units + denominator) / (2n * denominator);
  return units >= 0n && rounded <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(rounded) : null;
}
const mediaRate = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
function mediaTier(table, tier, wildcard = false) {
  if (!mediaRecord(table)) return undefined;
  if (tier !== undefined && mediaOwn(table, tier)) return table[tier];
  if (wildcard) {
    for (const key of ['default', '*']) if (mediaOwn(table, key)) return table[key];
  }
}

// Go publishes resolution keys in image_pricing uppercased. Prefer the exact key if supplied.
function mediaImageRate(table, resolution) {
  if (resolution === undefined) return undefined;
  const tier = mediaOwn(table, resolution) ? resolution : resolution.toUpperCase();
  return mediaTier(table, tier);
}

// A flat image descriptor can omit resolution entirely. Never select an
// arbitrary resolution tier when there is no parameter to select it with.
function perImageRate(entry, parameters, resolution) {
  const table = entry.image_pricing;
  if (!mediaOwn(entry, 'image_pricing')) return entry.model_price;
  if (parameters.resolution) return mediaImageRate(table, resolution);
  if (table == null || (mediaRecord(table) && !Object.keys(table).length)) return entry.model_price;
  return mediaTier(table, undefined, true);
}

/** All generic submits and estimates check the exact selected price on the same catalog row. */
function catalogQuote(resolved, settings, groupRatio) {
  const { entry, billing, parameters } = resolved;
  let factors, breakdown, basis;
  if (billing === 'per_second') {
    const rate = mediaTier(entry.video_pricing, settings.resolution, true);
    if (!mediaRate(rate) || !settings.seconds) return null;
    if (!settings.resolution && Object.keys(entry.video_pricing).some((k) => k !== '*' && k !== 'default')) return null;
    factors = [rate, settings.seconds]; breakdown = { price_per_second: rate, seconds: settings.seconds };
    basis = `${rate}/s × ${settings.seconds}s`;
  } else {
    const count = parameters.count ? settings.count : 1;
    if (!count) return null;
    const table = entry.image_tier_ratios;
    const tierKeys = mediaRecord(table) ? Object.keys(table) : [];
    if (mediaOwn(entry, 'image_tier_ratios') && (!mediaRecord(table) || tierKeys.length > 128 || tierKeys.some((key) => {
      const match = /^(quality|resolution):(.+)$/.exec(key);
      return !match || !mediaToken(match[2]) || !mediaRate(table[key]);
    }))) return null;
    if (billing === 'per_image') {
      // A flat per-image contract cannot account for non-unit async quality/resolution multipliers.
      if (tierKeys.some((key) => table[key] !== 1)) return null;
      const rate = perImageRate(entry, parameters, settings.resolution);
      if (!mediaRate(rate)) return null;
      factors = [rate, count]; breakdown = { price_per_image: rate, count }; basis = `${rate} × ${count} images`;
    } else {
      if (!tierKeys.length || !mediaRate(entry.model_price)) return null;
      // Go omits implicit low/1k multipliers, but an explicit price always wins.
      const ratio = (name, base) => {
        if (!parameters[name]) return tierKeys.some((key) => key.startsWith(`${name}:`)) ? undefined : 1;
        const value = settings[name];
        if (value === undefined) return undefined;
        const key = `${name}:${value}`;
        return mediaOwn(table, key) ? table[key] : (value === base ? 1 : undefined);
      };
      const quality = ratio('quality', 'low'), resolution = ratio('resolution', '1k');
      if (!mediaRate(quality) || !mediaRate(resolution)) return null;
      if (mediaOwn(entry, 'image_pricing')) {
        // This second table is an absolute price per resolution, before quality. Both views
        // must cover and agree on the selected tier; allow only float serialization noise.
        const rate = mediaImageRate(entry.image_pricing, settings.resolution);
        const expected = entry.model_price * resolution;
        if (!mediaRate(rate) || !mediaRate(expected) || Math.abs(rate - expected) > Number.EPSILON * Math.max(rate, expected)) return null;
      }
      factors = [entry.model_price, quality, resolution, count];
      breakdown = { base_image_price: entry.model_price, quality_multiplier: quality, resolution_multiplier: resolution, count };
      basis = `${entry.model_price} × quality ${quality} × resolution ${resolution} × ${count} images`;
    }
  }
  const quota = mediaQuoteQuota(...factors, groupRatio);
  if (quota === null) return null;
  return { estimated_quota: quota, estimate: quota / 500000, basis: `${basis} × group ${groupRatio}`, breakdown,
    estimate_kind: billing === 'image_tiers' ? 'tier_precharge' : 'specification_budget' };
}

function buildCatalogBody(resolved, model, options = {}) {
  if (model !== resolved.model) throw new Error('Model does not match the resolved media adapter');
  if (!mediaRecord(options) || typeof options.prompt !== 'string' || !options.prompt.trim()) throw new Error('prompt must be a non-empty string');
  if (resolved.adapter === 'builtin') {
    const build = resolved.kind === 'image' ? buildImageBody : buildVideoBody;
    return { ...build(resolved.profile, options), model };
  }
  const settings = normalizeCatalogOptions(resolved, options);
  if (!catalogQuote(resolved, settings, 1)) throw new Error('Cannot submit: selected media price is missing or invalid');
  const body = { model, prompt: options.prompt };
  for (const [semantic, value] of Object.entries(settings)) {
    if (semantic === 'reference_videos' || semantic === 'reference_audios') body[semantic] = value;
    else body[resolved.parameters[semantic].field] = value;
  }
  return body;
}

// Source: src/catalog.js

/** The marker's *presence* is authoritative: malformed/new versions never fall back to local adapters. */
function parseCatalog(payload) {
  if (!payload || ![null, Object.prototype].includes(Object.getPrototypeOf(payload)) || payload.success === false ||
      !Object.hasOwn(payload, 'data') || !Array.isArray(payload.data) || payload.data.length > 20000) {
    throw new Error('Invalid pricing catalog: expected a successful data array');
  }
  const entries = new Map();
  for (const row of payload.data) {
    if (!row || ![null, Object.prototype].includes(Object.getPrototypeOf(row)) || !Object.hasOwn(row, 'model_name') ||
        typeof row.model_name !== 'string' || !row.model_name.trim() || row.model_name.length > 512 || /[\x00-\x1f\x7f]/.test(row.model_name)) {
      throw new Error('Invalid pricing catalog model entry');
    }
    if (entries.has(row.model_name)) throw new Error(`Ambiguous pricing catalog entry: ${row.model_name}`);
    entries.set(row.model_name, row);
  }
  return {
    entries, pricing_version: payload.pricing_version ?? null,
    ...(Object.hasOwn(payload, 'media_capability_version') ? { media_capability_version: payload.media_capability_version } : {}),
    group_ratio: payload.group_ratio ?? {}, usable_group: payload.usable_group ?? {},
    auto_groups: payload.auto_groups ?? [],
  };
}

function catalogRow(id, kind, entry, resolved) {
  const directOnly = id === 'kling-v4-long-image';
  const spec = (kind === 'image' ? IMAGE_MODELS : VIDEO_MODELS)[resolved?.profile ?? id];
  const capabilities = resolved?.profile ? modelCapabilities(resolved.profile) : resolved ? {
    parameters: resolved.parameters, billing: resolved.billing,
    ...(supportsTemporaryMediaUpload(id) ? { upload: true } : {}),
    ...(PUBLIC_HTTPS_MODELS.has(id) ? { upload: false } : {}),
    ...(spec?.autoRequiresImage ? { auto_requires_image: true } : {}),
    ...(spec?.videoRequiresImage ? { reference_videos_require_images: true } : {}),
    defaults: Object.fromEntries(Object.entries(resolved.parameters).filter(([, p]) => Object.hasOwn(p, 'default')).map(([k, p]) => [k, p.default])),
  } : null;
  let note = 'Uses the gateway media descriptor.';
  if (directOnly) note = 'Direct API only. Supply skill and omit size and aspect_ratio.';
  else if (!resolved) note = 'Upgrade required: unsupported or invalid media descriptor.';
  else if (PUBLIC_HTTPS_MODELS.has(id)) note = 'Reference media must use public HTTPS URLs.';
  else if (resolved.profile || spec?.autoRequiresImage || spec?.videoRequiresImage) note = spec.note;
  return {
    model: id, kind, generatable: Boolean(resolved), status: resolved ? 'supported' : directOnly ? 'direct-api-only' : 'upgrade-required',
    adapter: resolved?.adapter ?? null, note,
    price: entry.model_price ?? null, tiers: entry.video_pricing ?? entry.image_pricing ?? null,
    image_tier_ratios: entry.image_tier_ratios ?? null, video_pricing_meta: entry.video_pricing_meta ?? null,
    video_input_meta: entry.video_input_meta ?? null, enable_groups: entry.enable_groups ?? [], capabilities,
  };
}

function listCatalogModels(catalog, kind = 'all') {
  if (!['image', 'video', 'all'].includes(kind)) throw new Error('kind must be image, video or all');
  const rows = [];
  if (Object.hasOwn(catalog, 'media_capability_version')) {
    for (const [id, entry] of catalog.entries) {
      if (!Object.hasOwn(entry, 'media_capabilities') || entry.media_capabilities === null) continue;
      const k = ['image', 'video'].includes(entry.media_capabilities?.kind) ? entry.media_capabilities.kind : 'unknown';
      if (kind !== 'all' && kind !== k) continue;
      let resolved;
      try { resolved = resolveMediaAdapter(catalog, k, id); } catch { /* Advertised, not executable by this client. */ }
      rows.push(catalogRow(id, k, entry, resolved));
    }
  } else {
    for (const [models, k] of [[VIDEO_MODELS, 'video'], [IMAGE_MODELS, 'image']]) {
      if (kind !== 'all' && kind !== k) continue;
      for (const id of Object.keys(models)) {
        const entry = catalog.entries.get(id);
        if (entry) rows.push(catalogRow(id, k, entry, resolveMediaAdapter(catalog, k, id)));
      }
    }
  }
  return rows;
}

// Source: src/pricing.js

const QUOTA_PER_CNY = 500000;
const PRICE_NOTE = 'Public catalog budget with an assumed group multiplier; the API key route and final charge are not established by this estimate.';
const finiteRate = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Validate native parameters before loading a catalog, just as generation does. */
function normalizeEstimateOptions(model, options = {}) {
  const groupRatio = options.group_ratio ?? 1;
  if (!finiteRate(groupRatio)) throw new Error('group_ratio must be a finite non-negative number');
  let settings;
  if (['gptimage25', 'aspect-image'].includes(IMAGE_MODELS[model]?.family)) settings = normalizeImageOptions(model, options);
  else if (VIDEO_MODELS[model]?.family === 'muse') {
    const { referenceImages, ...spec } = normalizeVideoOptions(model, options);
    settings = { ...spec, reference_image_count: referenceImages?.length ?? 0 };
  } else if (['h3', 'native-video'].includes(VIDEO_MODELS[model]?.family)) settings = normalizeVideoOptions(model, options);
  else {
    if (options.quality !== undefined && !['low', 'medium', 'high'].includes(options.quality)) throw new Error('quality must be low, medium or high for this model');
    for (const field of ['resolution', 'ratio', 'fast_mode', 'context_ir_enabled', 'referenceImages', 'firstFrame', 'lastFrame', 'referenceVideos', 'referenceAudio']) {
      if (options[field] !== undefined) throw new Error(`${field} is not supported for ${model}`);
    }
    if (options.count !== undefined && (!Number.isSafeInteger(options.count) || options.count < 1)) throw new Error('count must be a positive integer');
    settings = { ...options, quality: options.quality ?? 'medium' };
    delete settings.group_ratio;
  }
  return { settings, groupRatio };
}

// Never echo prompts, reference URLs, data URIs, local filenames or asset IDs in a quote, even on failure.
function estimateSettings(settings) {
  const out = {};
  for (const key of ['seconds', 'count', 'resolution', 'quality', 'aspect', 'ratio', 'size', 'fast_mode', 'context_ir_enabled', 'generate_audio', 'generateAudio', 'returnLastFrame', 'seed', 'reference_image_count']) {
    if (Object.hasOwn(settings, key) && ['string', 'number', 'boolean'].includes(typeof settings[key])) out[key] = settings[key];
  }
  const images = settings.referenceImages ?? settings.reference_images;
  const frames = Number(Boolean(settings.firstFrame)) + Number(Boolean(settings.lastFrame)) + Number(Boolean(settings.imageUrl));
  if (images || frames) out.reference_image_count = (images?.length ?? 0) + frames;
  const videos = settings.referenceVideos ?? settings.reference_videos;
  if (videos) out.reference_video_count = videos.length;
  if (settings.referenceAudio) out.reference_audio_count = settings.referenceAudio.length;
  return out;
}

function unavailable(model, groupRatio, note, settings) {
  return { model, estimate: null, currency: 'CNY', group_ratio: groupRatio,
    group_ratio_source: 'user_assumption', settings: estimateSettings(settings), note };
}

function estimateMediaRate(resolved, settings, groupRatio, pricingVersion) {
  const { model, billing } = resolved;
  const quote = catalogQuote(resolved, settings, groupRatio);
  if (!quote) return unavailable(model, groupRatio, 'Selected media pricing or billing defaults are missing or invalid', settings);
  return { model, ...quote, settings: estimateSettings(settings), currency: 'CNY', group_ratio: groupRatio,
    group_ratio_source: 'user_assumption', pricing_version: pricingVersion,
    note: billing === 'image_tiers' ? `${PRICE_NOTE} Tier precharge only; actual usage can change the final charge.` : PRICE_NOTE };
}

function quoted(model, rawAmount, groupRatio, details) {
  const quota = mediaQuoteQuota(rawAmount, groupRatio);
  if (quota === null) {
    return unavailable(model, groupRatio, 'Price calculation is outside the supported numeric range', details.settings);
  }
  return { model, estimate: quota / QUOTA_PER_CNY, estimated_quota: quota,
    currency: 'CNY', group_ratio: groupRatio, group_ratio_source: 'user_assumption',
    ...details, settings: estimateSettings(details.settings) };
}

function legacyPrice(model, entry, { quality, seconds, count }) {
  const tier = { low: '480p', medium: '720p', high: '1080p' };
  const imageTier = { low: '1K', medium: '2K', high: '4K' };
  const video = entry.video_pricing;
  if (video && seconds > 0) {
    const videoTier = QUALITY[VIDEO_MODELS[model]?.family]?.[quality] ?? tier[quality];
    const rate = video[videoTier] ?? video['*'] ?? Object.values(video)[0];
    if (finiteRate(rate) && rate > 0) return { amount: rate * seconds, basis: `${rate}/s × ${seconds}s` };
  }
  const image = entry.image_pricing;
  if (image) {
    const rate = image[imageTier[quality]];
    if (finiteRate(rate) && rate > 0) return { amount: rate * (count ?? 1), basis: `${rate} × ${count ?? 1}` };
  }
  if (finiteRate(entry.model_price) && entry.model_price > 0) {
    if (seconds > 0) return { amount: entry.model_price * seconds, basis: `${entry.model_price}/s × ${seconds}s` };
    return { amount: entry.model_price * (count ?? 1), basis: `${entry.model_price} × ${count ?? 1}` };
  }
  return null;
}

function estimateCost(catalog, model, options = {}) {
  if (options === null || typeof options !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(options))) throw new Error('Media options must be a plain object');
  const { group_ratio: groupRatio = 1, ...inputs } = options;
  if (!finiteRate(groupRatio)) throw new Error('group_ratio must be a finite non-negative number');
  const entry = catalog.entries.get(model);
  if (!entry) return unavailable(model, groupRatio, 'Model is absent from the public pricing catalog', {});
  const modern = Object.hasOwn(catalog, 'media_capability_version');
  let profile = model, settings, kind;
  if (modern) {
    let resolved;
    try {
      kind = entry.media_capabilities?.kind;
      if (!Object.hasOwn(entry, 'media_capabilities') || entry.media_capabilities === null) return unavailable(model, groupRatio, 'No published media capability', {});
      if (!['video', 'image'].includes(kind)) return unavailable(model, groupRatio, 'upgrade-required: unknown media kind', {});
      resolved = resolveMediaAdapter(catalog, kind, model);
    } catch (e) { return unavailable(model, groupRatio, e.message, {}); }
    if (resolved.adapter !== 'builtin') {
      settings = normalizeCatalogOptions(resolved, inputs);
      return estimateMediaRate(resolved, settings, groupRatio, catalog.pricing_version);
    }
    profile = resolved.profile;
    settings = (kind === 'image' ? normalizeImageOptions : normalizeVideoOptions)(profile, inputs);
  } else if (VIDEO_MODELS[profile]?.family === 'seedance_flash' && inputs.referenceVideos !== undefined) {
    settings = normalizeVideoOptions(profile, inputs);
  } else {
    settings = normalizeEstimateOptions(profile, options).settings;
  }
  if (VIDEO_MODELS[profile]?.family === 'native-video' || IMAGE_MODELS[profile]?.family === 'aspect-image') {
    const billing = VIDEO_MODELS[profile] ? 'per_second' : 'per_image';
    return estimateMediaRate({ model, entry, billing, parameters: {} }, settings, groupRatio, catalog.pricing_version);
  }
  if (VIDEO_MODELS[profile]?.family === 'seedance_flash' && settings.referenceVideos?.length) {
    return unavailable(model, groupRatio, 'Seedance Flash reference-video input pricing and reservation cannot be determined from the output rates', settings);
  }
  if (IMAGE_MODELS[profile]?.family === 'gptimage25') {
    const ratios = entry.image_tier_ratios;
    const multiplier = (key, base) => ratios && Object.hasOwn(ratios, key) ? ratios[key] : (base ? 1 : undefined);
    const quality = multiplier(`quality:${settings.quality}`, settings.quality === 'low');
    const resolution = multiplier(`resolution:${settings.resolution}`, settings.resolution === '1k');
    if (!ratios || !Object.keys(ratios).length || ![entry.model_price, quality, resolution].every((v) => finiteRate(v) && v > 0)) {
      return unavailable(model, groupRatio, 'Image tier pricing is missing or invalid', settings);
    }
    return quoted(model, product(entry.model_price, quality, resolution, settings.count), groupRatio, {
      basis: `${entry.model_price} × quality ${quality} × resolution ${resolution} × ${settings.count} images × group ${groupRatio}`,
      estimate_kind: 'tier_precharge', pricing_version: catalog.pricing_version, settings,
      breakdown: { base_image_price: entry.model_price, quality_multiplier: quality, resolution_multiplier: resolution, count: settings.count },
      note: `${PRICE_NOTE} Image tasks settle on actual usage; references, dimensions and prompt content can increase the charge beyond this tier precharge.`,
    });
  }
  if (VIDEO_MODELS[profile]?.family === 'muse') {
    const rate = entry.video_pricing?.[settings.resolution];
    if (!finiteRate(rate) || rate === 0) return unavailable(model, groupRatio, 'Muse 720p per-second pricing is missing or invalid', settings);
    return quoted(model, product(rate, settings.seconds), groupRatio, {
      basis: `${rate}/s × ${settings.seconds}s × group ${groupRatio}`, settings, pricing_version: catalog.pricing_version,
      estimate_kind: 'specification_budget', breakdown: { price_per_second: rate, seconds: settings.seconds }, note: PRICE_NOTE,
    });
  }
  if (VIDEO_MODELS[profile]?.family === 'h3') {
    const meta = entry.video_pricing_meta;
    const rate = entry.video_pricing?.[settings.resolution];
    if (!meta || typeof meta.version !== 'string' || !Array.isArray(meta.resolutions) || !meta.resolutions.includes(settings.resolution) ||
        !Array.isArray(meta.ratios) || !meta.ratios.includes(settings.ratio) ||
        !Number.isSafeInteger(meta.long_from) || meta.long_from < 1 ||
        ![rate, meta.long_multiplier, meta.fast_mode?.multiplier, meta.context_ir?.price].every(finiteRate) ||
        meta.long_multiplier < 1 || meta.fast_mode.multiplier < 1 || meta.context_ir.unit !== 'request') {
      return unavailable(model, groupRatio, 'H3 pricing metadata is missing or incompatible', settings);
    }
    const maximum = meta.max_seconds_by_resolution?.[settings.resolution];
    if (!Number.isSafeInteger(meta.min_seconds) || !Number.isSafeInteger(meta.max_seconds) || !Number.isSafeInteger(maximum) ||
        settings.seconds < meta.min_seconds || settings.seconds > Math.min(meta.max_seconds, maximum)) {
      return unavailable(model, groupRatio, 'H3 pricing metadata does not cover this duration', settings);
    }
    const long = settings.seconds >= meta.long_from ? meta.long_multiplier : 1;
    const fast = settings.fast_mode ? meta.fast_mode.multiplier : 1;
    const ir = settings.context_ir_enabled ? meta.context_ir.price : 0;
    const video = rate * settings.seconds * long * fast;
    const imageCount = (settings.referenceImages?.length ?? 0) + Number(Boolean(settings.firstFrame)) + Number(Boolean(settings.lastFrame)) + Number(Boolean(settings.imageUrl));
    const videoCount = settings.referenceVideos?.length ?? 0;
    const audioCount = settings.referenceAudio?.length ?? 0;
    const mediaRequested = imageCount > 0 || videoCount > 0 || audioCount > 0;
    if (mediaRequested) {
      const advanced = meta.advanced;
      const caps = advanced?.capabilities;
      const input = advanced?.input_pricing;
      const limits = advanced?.limits;
      if (!advanced || !caps || !input || !limits) {
        return unavailable(model, groupRatio, 'Advanced H3 pricing metadata is missing; this media configuration cannot be priced', settings);
      }
      if ((imageCount > 0 && !caps.multi_image) || (videoCount > 0 && !caps.reference_video) || (audioCount > 0 && !caps.reference_audio)) {
        return unavailable(model, groupRatio, 'The current H3 configuration does not enable this reference media', settings);
      }
      if (imageCount > (limits.max_images ?? 0) || videoCount > (limits.max_reference_videos ?? 0) || audioCount > (limits.max_reference_audios ?? 0)) {
        return unavailable(model, groupRatio, 'Reference media exceeds the published H3 limits', settings);
      }
      const freeImages = Number.isSafeInteger(input.free_images) ? input.free_images : 5;
      const extraImages = Math.max(0, imageCount - freeImages);
      const extraPrice = input.extra_image_price;
      if (extraImages > 0 && !finiteRate(extraPrice)) {
        return unavailable(model, groupRatio, 'H3 extra-image pricing is missing', settings);
      }
      let referenceSeconds = 0;
      let referenceRate = 0;
      if (videoCount > 0) {
        referenceRate = input.reference_video_price_per_second?.[settings.resolution];
        referenceSeconds = videoCount === 1 ? input.reserved_input_video_seconds_single : input.reserved_input_video_seconds_multiple;
        if (!finiteRate(referenceRate) || !Number.isSafeInteger(referenceSeconds) || referenceSeconds <= 0) {
          return unavailable(model, groupRatio, 'H3 reference-video pricing or its reservation bound is missing', settings);
        }
      }
      const videoFee = video;
      const referenceFee = referenceRate * referenceSeconds * long * fast;
      const imageFee = extraImages > 0 ? extraPrice * extraImages * long * fast : 0;
      const mediaFees = sum(product(referenceRate, referenceSeconds), product(extraImages, extraImages ? extraPrice : 0));
      const amount = sum(product(sum(product(rate, settings.seconds), mediaFees), long, fast), ir);
      return quoted(model, amount, groupRatio, {
        basis: `(${rate}/s × ${settings.seconds}s + ref ${referenceRate}/s × reserved ${referenceSeconds}s + extra img ${extraPrice} × ${extraImages}) × long ${long} × fast ${fast} + IR ${ir}; × group ${groupRatio}`,
        estimate_kind: 'reservation_upper_bound', pricing_version: meta.version, settings,
        breakdown: { price_per_second: rate, seconds: settings.seconds, long_multiplier: long, fast_multiplier: fast,
          video_fee: videoFee, reference_video_reserved_seconds: referenceSeconds, reference_video_fee: referenceFee,
          image_count: imageCount, free_images: freeImages, extra_image_fee: imageFee, ir_fee: ir, audio_count: audioCount },
        note: `${PRICE_NOTE} Reference-video seconds are reserved at the protocol upper bound (${referenceSeconds}s) and settle to verified input usage; a successful task can refund the difference.`,
      });
    }
    return quoted(model, sum(product(rate, settings.seconds, long, fast), ir), groupRatio, {
      basis: `(${rate}/s × ${settings.seconds}s × long ${long} × fast ${fast} + IR ${ir}) × group ${groupRatio}`,
      estimate_kind: 'specification_budget', pricing_version: meta.version, settings,
      breakdown: { price_per_second: rate, seconds: settings.seconds, long_multiplier: long, fast_multiplier: fast, video_fee: video, ir_fee: ir },
      note: PRICE_NOTE,
    });
  }
  if (modern) {
    // Legacy profiles still translate quality locally. Price the native tier actually sent;
    // do not pick the first available rate or confuse a per-call base with a per-second rate.
    const spec = kind === 'image' ? IMAGE_MODELS[profile] : VIDEO_MODELS[profile];
    const tier = QUALITY[spec.family]?.[settings.quality];
    const table = kind === 'image' ? entry.image_pricing : entry.video_pricing;
    let rate = entry.model_price, units = 1;
    if (table !== undefined || (kind === 'video' && spec.billing === 'per-second')) {
      const keys = kind === 'video' ? [tier, 'default', '*'] : [tier];
      const selected = keys.find((key) => key !== undefined && table && Object.hasOwn(table, key));
      rate = selected === undefined ? undefined : table[selected];
      if (kind === 'video') units = settings.seconds;
    } else if (kind === 'image' && Object.hasOwn(entry, 'image_tier_ratios')) {
      const ratios = entry.image_tier_ratios;
      const key = `resolution:${tier?.toLowerCase()}`;
      const r = ratios && Object.hasOwn(ratios, key) ? ratios[key] : tier === '1K' ? 1 : undefined;
      if (!ratios || !Object.keys(ratios).length || !finiteRate(r) || r <= 0) rate = undefined;
      else units = r;
    }
    if (!finiteRate(rate) || rate <= 0 || !finiteRate(units) || units <= 0) return unavailable(model, groupRatio, 'Selected native tier pricing is missing or invalid', settings);
    return quoted(model, product(rate, units), groupRatio, { settings, basis: `${rate} × ${units} × group ${groupRatio}`,
      estimate_kind: 'specification_budget', pricing_version: catalog.pricing_version, note: PRICE_NOTE });
  }
  const price = legacyPrice(model, entry, settings);
  if (!price) return unavailable(model, groupRatio, 'No price configured for this model', settings);
  // Preserve the legacy four-decimal display while identifying it as a budget.
  return { model, estimate: Number((price.amount * groupRatio).toFixed(4)), currency: 'CNY',
    basis: `${price.basis} × group ${groupRatio}`, settings: estimateSettings(settings), group_ratio: groupRatio,
    group_ratio_source: 'user_assumption', estimate_kind: 'budget', pricing_version: catalog.pricing_version, note: PRICE_NOTE };
}

// END GENERATED MEDIA HELPERS

// ── HTTP ───────────────────────────────────────────────────────
function requireKey() {
  if (!KEY) die('缺少 API Key。请设置 WANAPIS_API_KEY 或 WANAPI_API_KEY，并确认密钥与站点匹配。');
}

async function api(pathname, { method = 'GET', body, timeoutMs = 420000, authenticated = true } = {}) {
  if (authenticated) requireKey();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(BASE + pathname, {
      method,
      redirect: authenticated ? 'error' : 'follow',
      headers: { ...(authenticated ? { Authorization: `Bearer ${KEY}` } : {}), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { throw new Error(`非 JSON 响应 (${res.status}): ${text.slice(0, 200)}`); }
    if (!res.ok) throw new Error(`${res.status}: ${json?.error?.message || json?.message || text.slice(0, 200)}`);
    return json;
  } finally { clearTimeout(timer); }
}

// ── 结果解析 ───────────────────────────────────────────────────
function extractMediaUrls(payload) {
  const d = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  const urls = [];
  const push = (u) => { if (typeof u === 'string' && u && !urls.includes(u)) urls.push(u); };
  push(d?.result_url);
  if (d?.properties?.origin_model_name === 'muse-video-ext' && urls.length) return urls;
  const inner = d?.data && typeof d.data === 'object' ? d.data : null;
  push(inner?.content?.video_url);
  push(inner?.content?.image_url);
  const result = inner?.result ?? inner?.data?.result ?? d?.result;
  for (const item of result?.videos ?? result?.images ?? []) {
    const u = item?.url;
    if (Array.isArray(u)) u.forEach(push); else push(u);
  }
  return urls;
}

const DONE_OK = new Set(['success', 'succeeded', 'completed']);
const DONE_BAD = new Set(['failed', 'failure', 'error']);

async function loadCatalog() {
  return parseCatalog(await api('/api/pricing', { timeoutMs: 30000, authenticated: false }));
}

async function requireH3Workflow() {
  const resolved = resolveMediaAdapter(await loadCatalog(), 'video', 'minimax-h3');
  if (resolved.profile !== 'minimax-h3') throw new Error('网关未声明 H3 工作流');
}

// ── 任务轮询 ───────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollTask(kind, taskId, { quiet } = {}) {
  const p = kind === 'prompt'
    ? `/v1/videos/prompt-optimizations/${encodeURIComponent(taskId)}`
    : kind === 'video'
      ? `/v1/video/generations/${encodeURIComponent(taskId)}`
      : `/v1/images/tasks/${encodeURIComponent(taskId)}`;
  for (let i = 0; i < 80; i++) {
    await sleep(i < 4 ? 5000 : 15000);
    const payload = await api(p);
    const d = payload?.data ?? payload ?? {};
    const status = String(d.status ?? '').toLowerCase();
    if (!quiet) process.stderr.write(`  ${status} ${d.progress ?? ''}\n`);
    if (DONE_OK.has(status)) return { payload, d };
    if (DONE_BAD.has(status)) die(`生成失败: ${d.fail_reason || d.error?.message || status}`);
  }
  die('轮询超时(20 分钟)。任务可能仍在跑，用 task 子命令查:\n  ' +
      `node wanapis.mjs task ${taskId} --kind ${kind}`);
}

async function report(d, results, dest, taskId) {
  const { urls, note } = taskMedia(results, BASE, taskId, '--out');
  const saved = await saveAll(urls, dest, taskId);
  const out = { status: 'success', media: urls, media_note: note };
  const cny = (value) => typeof value === 'number' ? value / QUOTA_PER_CNY : null;
  if (d.billing) {
    out.billing = {
      status: d.billing.status ?? null,
      reservedCny: cny(d.billing.reserved_quota),
      chargedCny: Number.isInteger(d.billing.charged_quota) ? cny(d.billing.charged_quota) : null,
      refundedCny: cny(d.billing.refunded_quota),
    };
    if (out.billing.chargedCny != null) out.chargedCny = out.billing.chargedCny;
    else out.costNote = 'reserved amount; awaiting verified usage settlement';
  } else if (typeof d.quota === 'number') out.chargedCny = cny(d.quota);
  if (typeof d.result?.text === 'string') out.text = d.result.text;
  const inner = d.data ?? {};
  if (inner.duration || inner.resolution) {
    out.actual = { duration: inner.duration ?? null, resolution: inner.resolution ?? null };
  }
  if (saved) out.saved = saved;
  console.log(JSON.stringify(out, null, 2));
}

// ── 命令 ───────────────────────────────────────────────────────
function die(msg) { console.error(msg); process.exit(1); }

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const known = new Set(['model', 'quality', 'resolution', 'seconds', 'count', 'aspect', 'size', 'ratio', 'image', 'first-frame', 'last-frame', 'reference-image', 'reference-video', 'reference-audio', 'fast-mode', 'context-ir-enabled', 'generate-audio', 'return-last-frame', 'seed', 'group-ratio', 'out', 'kind', 'media-type', 'binding', 'mode', 'prompt']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const name = arg.slice(2);
    if (!known.has(name)) throw new Error(`Unknown option --${name}`);
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`--${name} needs a value`);
    if (['reference-image', 'reference-video', 'reference-audio'].includes(name)) (flags[name] ??= []).push(argv[++i]);
    else flags[name] = argv[++i];
  }
  return { positional, flags };
}

function numericFlag(value, name) {
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(Number(value))) throw new Error(`--${name} needs a finite number`);
  return Number(value);
}

function boolFlag(value, name) {
  if (value !== 'true' && value !== 'false') throw new Error(`--${name} needs true or false`);
  return value === 'true';
}

function flagOptions(flags) {
  const options = {};
  for (const name of ['quality', 'resolution', 'aspect', 'size', 'ratio']) if (flags[name] !== undefined) options[name] = flags[name];
  for (const name of ['seconds', 'count']) if (flags[name] !== undefined) options[name] = numericFlag(flags[name], name);
  if (flags.image !== undefined) options.imageUrl = flags.image;
  if (flags['reference-image'] !== undefined) options.referenceImages = flags['reference-image'];
  if (flags['first-frame'] !== undefined) options.firstFrame = flags['first-frame'];
  if (flags['last-frame'] !== undefined) options.lastFrame = flags['last-frame'];
  if (flags['reference-video'] !== undefined) options.referenceVideos = flags['reference-video'];
  if (flags['reference-audio'] !== undefined) options.referenceAudio = flags['reference-audio'];
  for (const [flag, field] of Object.entries({ 'fast-mode': 'fast_mode', 'context-ir-enabled': 'context_ir_enabled', 'generate-audio': 'generateAudio', 'return-last-frame': 'returnLastFrame' })) {
    if (flags[flag] !== undefined) options[field] = boolFlag(flags[flag], flag);
  }
  if (flags.seed !== undefined) {
    const seed = numericFlag(flags.seed, 'seed');
    if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('--seed needs a non-negative integer');
    options.seed = seed;
  }
  return options;
}

const isRemoteMedia = (value) => /^(https?:|data:)/i.test(value);

/** Upload local media once and replace it with the returned opaque asset ID. */
async function apiUpload(filePath, mediaType, bindingAssetId) {
  if (!['image', 'video', 'audio'].includes(mediaType)) throw new Error('media type must be image, video or audio');
  const { readFile } = await import('node:fs/promises');
  const filename = path.basename(filePath);
  const buffer = await readFile(filePath);
  const ext = path.extname(filename).toLowerCase();
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac' }[ext] || 'application/octet-stream';
  const form = new FormData();
  form.append('model', 'minimax-h3');
  form.append('media_type', mediaType);
  if (bindingAssetId) form.append('binding_asset_id', bindingAssetId);
  form.append('file', new Blob([buffer], { type: mime }), filename);
  const res = await fetch(BASE + '/v1/videos/assets', {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${KEY}` },
    body: form,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`上传返回非 JSON (${res.status})`); }
  if (!res.ok) throw new Error(`${res.status}: ${json?.error?.message || json?.message || '上传失败'}`);
  if (typeof json?.id !== 'string' || !json.id.startsWith('asset_')) throw new Error('上传响应缺少 asset_id');
  return json;
}

async function resolveMediaValue(value, mediaType, state) {
  if (value.startsWith('asset_')) { state.binding ??= value; return value; }
  if (isRemoteMedia(value)) return value;
  const asset = await apiUpload(value, mediaType, state.binding);
  state.binding ??= asset.id;
  return asset.id;
}

async function resolveMediaList(values, mediaType, state) {
  if (values === undefined) return [];
  const out = [];
  for (const value of values) out.push(await resolveMediaValue(value, mediaType, state));
  return out;
}

/** Models using temporary media receive an owner-authenticated gateway URL. */
async function apiUploadTemporary(filePath, mediaType, model) {
  if (!['image', 'video', 'audio'].includes(mediaType)) throw new Error('media type must be image, video or audio');
  if (model === 'minimax-h3') throw new Error('minimax-h3 uses /v1/videos/assets, not /v1/media');
  if (model !== undefined && model !== '' && !supportsTemporaryMediaUpload(model)) throw new Error(`model does not support /v1/media temporary uploads: ${model}`);
  const { readFile } = await import('node:fs/promises');
  const filename = path.basename(filePath);
  const buffer = await readFile(filePath);
  const ext = path.extname(filename).toLowerCase();
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac' }[ext] || 'application/octet-stream';
  const form = new FormData();
  if (model !== undefined && model !== '') form.append('model', model);
  form.append('media_type', mediaType);
  form.append('file', new Blob([buffer], { type: mime }), filename);
  const res = await fetch(BASE + '/v1/media', {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${KEY}` },
    body: form,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`上传返回非 JSON (${res.status})`); }
  if (!res.ok) throw new Error(`${res.status}: ${json?.error?.message || json?.message || '上传失败'}`);
  if (typeof json?.id !== 'string' || !json.id) throw new Error('上传响应缺少 media id');
  if (typeof json?.url !== 'string' || !/^https?:\/\//i.test(json.url)) throw new Error('上传响应缺少网关 URL');
  return json;
}

async function getTemporaryMedia(mediaId) {
  if (typeof mediaId !== 'string' || !/^media_[0-9a-f]{32}$/.test(mediaId)) throw new Error('media_id must match media_[0-9a-f]{32}');
  return api(`/v1/media/${encodeURIComponent(mediaId)}`);
}

async function deleteTemporaryMedia(mediaId) {
  if (typeof mediaId !== 'string' || !/^media_[0-9a-f]{32}$/.test(mediaId)) throw new Error('media_id must match media_[0-9a-f]{32}');
  const json = await api(`/v1/media/${encodeURIComponent(mediaId)}`, { method: 'DELETE' });
  if (json?.id !== mediaId || json?.deleted !== true) throw new Error('temporary media delete response was not confirmed');
  return json;
}

async function resolveTemporaryMediaValue(value, mediaType, model) {
  if (typeof value !== 'string' || !value) throw new Error('media must be a non-empty string');
  if (value.startsWith('asset_')) throw new Error(`${model} 不接受 H3 asset_id；请用 URL 或本地文件`);
  if (isRemoteMedia(value)) return value;
  return (await apiUploadTemporary(value, mediaType, model)).url;
}

async function resolveTemporaryMediaList(values, mediaType, model) {
  if (values === undefined) return undefined;
  const out = [];
  for (const value of values) out.push(await resolveTemporaryMediaValue(value, mediaType, model));
  return out;
}

const HELP = `WanAPIs 生图/生视频 CLI

  estimate --model <m> [--quality <tier>] [--resolution <tier>] [--seconds N]
           [--count N] [--group-ratio N] [--fast-mode true|false]
           [--context-ir-enabled true|false] [--image N]
           [--reference-image M] [--reference-video N] [--reference-audio N]
      公共价格预算，group-ratio 默认为1，不代表令牌实际分组。图片实际消耗可能更高。
      H3 带参考素材时返回预留上界（参考视频按协议上限预留，成功后退差）。

  image "<prompt>" [--model gpt-image-2] [--quality low] [--aspect 1:1] [--out FILE]
      Image 2.5: --model gpt-image-2.5-flare|gpt-image-2.5-sunburst
        --quality low|medium|high|xhigh|max --resolution 1k|2k|4k --count N
        --reference-image <URL> (可重复)；默认显式low/1k/1张，提交异步任务。
  video "<prompt>" [--model seedance-2.0-mini] [--quality low] [--seconds 5]
                   [--aspect 16:9] [--image <首帧图>] [--out FILE]
      Muse: --model muse-video-ext --seconds 2..10 --aspect 16:9
        固定 720p 有声，默认 10 秒。--reference-image 可重复，最多 9 张，原图合计 11 MiB。
        支持公网 URL、图像 data URI 或 base64。省略 --aspect 可自动构图。
      H3: --model minimax-h3 --resolution 480p|768P|1080p|2K
        --seconds 4..30 (2K最多15秒) --ratio 16:9
        --reference-image <URL|本地路径> (可重复，最多9张含帧)
        --first-frame <图> --last-frame <图>
        --reference-video <URL|本地路径> (可重复，最多3个)
        --reference-audio <URL|本地路径> (可重复，最多3个)
        --fast-mode true|false --context-ir-enabled true|false
        默认4秒/768P/9:16/fast=false/IR=true；不用quality。本地文件自动上传为 asset_id。
      Seedance: --quality low|medium|high (=480p/720p/1080p) --seconds 4..15
        --aspect 16:9 --reference-image <URL|本地路径> (可重复，最多9张含帧)
        --first-frame <图> --last-frame <图>
        --reference-video <URL|本地路径> (可重复，最多3个)
        --reference-audio <URL|本地路径> (可重复，最多3个)
        --generate-audio true|false --return-last-frame true|false --seed N
      本地文件会先上传为需要 Bearer key 的临时网关 URL，再由推理服务读取。

  upload <本地文件> --media-type image|video|audio [--model <m>] [--binding <asset_id>]
      默认 H3，返回 asset_id；支持的视频/图片模型返回 owner-authenticated gateway URL。
      上传免费，不创建任务；默认 TTL 六小时。verify-media 做 $0 readiness 检查，delete-media 立即撤销。
      临时视频模型: ${TEMPORARY_MEDIA_VIDEO_MODELS.join(', ')}
      临时图片模型: ${TEMPORARY_MEDIA_IMAGE_MODELS.join(', ')}
      仅接受公网 HTTPS 参考素材: ${[...PUBLIC_HTTPS_MODELS].join(', ')}
      kling-v4-long-image 仅支持直接调用 API，必须提供 skill，禁止传 size 和 aspect_ratio。
  verify-media <media_id>
      GET /v1/media/<id>，返回 ready 元数据并验证仍归当前 key 所有。
  delete-media <media_id>
      DELETE /v1/media/<id>，立即撤销临时媒体句柄。

  regenerate <source_task_id> [--mode source|content] [--prompt "<原最终提示词>"]
             [--reference-image ...] [--first-frame ...] [--last-frame ...]
             [--reference-video ...] [--reference-audio ...] [--out FILE]
      2K再生成。content模式必须原样重传原最终提示词和全部原始素材。

  optimize "<prompt>" [--seconds 4..15] [--ratio 16:9]
      独立提示词优化（文本任务，单独计费）。拿到结果后用于生成时加 --context-ir-enabled false。

  task <task_id> --kind video|image|prompt [--out FILE]
      查已提交的任务(轮询中断后用它接回来)。网关图片和视频链接需要密钥，用 --out 保存。

  models [--kind video|image]
      从网关读取可用模型、参数与默认值。使用 generatable=true 的条目。

生成与查询任务需设置 WANAPIS_API_KEY 或 WANAPI_API_KEY。模型列表与估价无需密钥。
全球站设置 WANAPIS_BASE_URL=https://api.wanapi.ai/v1，也可用 WANAPI_BASE_URL。
未指定地址时默认使用中国大陆站 https://api.wanapis.com。每项均优先使用非空的 WANAPIS_*。

注意:客户端中断【不会】取消上游任务，照样计费。宁可等，别重试。H3账单可能先 pending_usage，预留不是最终消费。`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);

  if (!cmd || cmd === '--help' || cmd === '-h') { console.log(HELP); return; }

  if (cmd === 'models') {
    const catalog = await loadCatalog();
    console.log(JSON.stringify(listCatalogModels(catalog, flags.kind ?? 'all'), null, 2));
    return;
  }

  if (cmd === 'estimate') {
    if (!flags.model) die('需要 --model');
    const options = flagOptions(flags);
    if (flags['group-ratio'] !== undefined) options.group_ratio = numericFlag(flags['group-ratio'], 'group-ratio');
    const result = estimateCost(await loadCatalog(), flags.model, options);
    console.log(JSON.stringify({ ...result, estimateCny: result.estimate }, null, 2));
    return;
  }

  if (cmd === 'image') {
    if (flags['group-ratio'] !== undefined) throw new Error('--group-ratio is only an estimate assumption, not a generation option');
    const prompt = positional.join(' ');
    if (!prompt) die('需要提示词');
    const model = flags.model ?? 'gpt-image-2';
    const resolved = resolveMediaAdapter(await loadCatalog(), 'image', model);
    let options = flagOptions(flags);
    const temporaryModel = supportsTemporaryMediaUpload(model) ? model :
      (supportsTemporaryMediaUpload(resolved.profile) ? resolved.profile : null);
    if (temporaryModel) {
      validateTemporaryMediaOptions(temporaryModel, options);
      const referenceImages = await resolveTemporaryMediaList(options.referenceImages, 'image', temporaryModel);
      options = { ...options, ...(referenceImages !== undefined ? { referenceImages } : {}) };
    }
    const body = buildCatalogBody(resolved, model, { prompt, ...options });
    process.stderr.write(`提交 ${model}…(生图通常 25 秒~5 分钟)\n`);
    const res = await api(resolved.path, { method: 'POST', body });

    if (resolved.async) {
      const taskId = res?.task_id ?? (Array.isArray(res?.data) ? res.data[0]?.task_id : res?.data?.task_id);
      if (!taskId) die(`响应里没有 task_id: ${JSON.stringify(res).slice(0, 200)}`);
      const { d } = await pollTask('image', taskId);
      const urls = extractMediaUrls({ data: d });
      await report(d, urls, flags.out, taskId);
      return;
    }
    const urls = (res?.data ?? []).map((x) => x?.url).filter((u) => typeof u === 'string');
    if (!urls.length) die('模型返回了内联数据而非 URL,已跳过(避免撑爆上下文)');
    await report({}, urls, flags.out);
    return;
  }

  if (cmd === 'video') {
    if (flags['group-ratio'] !== undefined) throw new Error('--group-ratio is only an estimate assumption, not a generation option');
    const prompt = positional.join(' ');
    if (!prompt) die('需要提示词');
    const model = flags.model ?? 'seedance-2.0-mini';
    let options = flagOptions(flags);
    const resolved = resolveMediaAdapter(await loadCatalog(), 'video', model);
    if (resolved.profile === 'minimax-h3') {
      const state = {};
      const referenceImages = await resolveMediaList(options.referenceImages, 'image', state);
      const firstFrame = options.firstFrame === undefined ? undefined : await resolveMediaValue(options.firstFrame, 'image', state);
      const lastFrame = options.lastFrame === undefined ? undefined : await resolveMediaValue(options.lastFrame, 'image', state);
      const referenceVideos = await resolveMediaList(options.referenceVideos, 'video', state);
      const referenceAudio = await resolveMediaList(options.referenceAudio, 'audio', state);
      let imageUrl = options.imageUrl;
      if (imageUrl !== undefined) {
        if (imageUrl.startsWith('asset_')) { referenceImages.unshift(imageUrl); imageUrl = undefined; }
        else if (!isRemoteMedia(imageUrl)) { referenceImages.unshift(await resolveMediaValue(imageUrl, 'image', state)); imageUrl = undefined; }
      }
      options = {
        ...options, imageUrl,
        ...(referenceImages.length ? { referenceImages } : {}),
        ...(firstFrame ? { firstFrame } : {}),
        ...(lastFrame ? { lastFrame } : {}),
        ...(referenceVideos.length ? { referenceVideos } : {}),
        ...(referenceAudio.length ? { referenceAudio } : {}),
      };
    }
    const temporaryModel = supportsTemporaryMediaUpload(model) ? model :
      (supportsTemporaryMediaUpload(resolved.profile) ? resolved.profile : null);
    if (temporaryModel) {
      validateTemporaryMediaOptions(temporaryModel, options);
      const referenceImages = await resolveTemporaryMediaList(options.referenceImages, 'image', temporaryModel);
      const referenceVideos = await resolveTemporaryMediaList(options.referenceVideos, 'video', temporaryModel);
      const referenceAudio = await resolveTemporaryMediaList(options.referenceAudio, 'audio', temporaryModel);
      const firstFrame = options.firstFrame === undefined ? undefined : await resolveTemporaryMediaValue(options.firstFrame, 'image', temporaryModel);
      const lastFrame = options.lastFrame === undefined ? undefined : await resolveTemporaryMediaValue(options.lastFrame, 'image', temporaryModel);
      const imageUrl = options.imageUrl === undefined ? undefined : await resolveTemporaryMediaValue(options.imageUrl, 'image', temporaryModel);
      options = {
        ...options,
        imageUrl,
        ...(referenceImages !== undefined ? { referenceImages } : {}),
        ...(firstFrame !== undefined ? { firstFrame } : {}),
        ...(lastFrame !== undefined ? { lastFrame } : {}),
        ...(referenceVideos !== undefined ? { referenceVideos } : {}),
        ...(referenceAudio !== undefined ? { referenceAudio } : {}),
      };
    }
    const body = buildCatalogBody(resolved, model, { prompt, ...options });
    process.stderr.write(`提交 ${model}…(生视频通常 60~150 秒)\n`);
    const res = await api(resolved.path, { method: 'POST', body });
    const taskId = res?.task_id ?? res?.id ?? (Array.isArray(res?.data) ? res.data[0]?.task_id : res?.data?.task_id);
    if (!taskId) die(`响应里没有 task_id: ${JSON.stringify(res).slice(0, 200)}`);
    const { d } = await pollTask('video', taskId);
    const urls = extractMediaUrls({ data: d });
    await report(d, urls, flags.out, taskId);
    return;
  }

  if (cmd === 'upload') {
    const file = positional[0];
    if (!file) die('需要本地文件路径');
    const mediaType = flags['media-type'];
    if (!mediaType) die('需要 --media-type image|video|audio');
    const targetModel = flags.model ?? 'minimax-h3';
    const catalog = await loadCatalog();
    let resolved;
    for (const kind of ['video', 'image']) {
      try { resolved = resolveMediaAdapter(catalog, kind, targetModel); break; } catch { /* try the other media kind */ }
    }
    if (!resolved) die(`无法为模型 ${targetModel} 找到视频或图片上传适配器`);
    if (resolved.profile === 'minimax-h3') {
      const asset = await apiUpload(file, mediaType, flags.binding);
      console.log(JSON.stringify({ asset_id: asset.id, media_type: asset.media_type, status: asset.status, bytes: asset.bytes }, null, 2));
      return;
    }
    const temporaryModel = supportsTemporaryMediaUpload(targetModel) ? targetModel :
      (supportsTemporaryMediaUpload(resolved.profile) ? resolved.profile : null);
    if (temporaryModel) {
      if (flags.binding) die('--binding 仅适用于 H3');
      const media = await apiUploadTemporary(file, mediaType, temporaryModel);
      console.log(JSON.stringify({ id: media.id, url: media.url, media_type: media.media_type, mime_type: media.mime_type, bytes: media.bytes, status: media.status, expires_at: media.expires_at }, null, 2));
      return;
    }
    die('--model 必须是 minimax-h3 或支持临时媒体的视频/图片模型');
  }

  if (cmd === 'verify-media') {
    const mediaId = positional[0];
    if (!mediaId) die('需要 media_id');
    console.log(JSON.stringify({ ...(await getTemporaryMedia(mediaId)), note: 'GET/HEAD readiness verification costs $0 and requires the owner Bearer key.' }, null, 2));
    return;
  }

  if (cmd === 'delete-media') {
    const mediaId = positional[0];
    if (!mediaId) die('需要 media_id');
    console.log(JSON.stringify(await deleteTemporaryMedia(mediaId), null, 2));
    return;
  }

  if (cmd === 'regenerate') {
    const sourceTaskId = positional[0];
    if (!sourceTaskId) die('需要源任务 ID');
    await requireH3Workflow();
    const state = {};
    const options = flagOptions(flags);
    const body = buildRegenerationBody({
      mode: flags.mode ?? 'content',
      prompt: flags.prompt ?? (positional.slice(1).join(' ') || undefined),
      ...(options.referenceImages?.length ? { referenceImages: await resolveMediaList(options.referenceImages, 'image', state) } : {}),
      ...(options.firstFrame ? { firstFrame: await resolveMediaValue(options.firstFrame, 'image', state) } : {}),
      ...(options.lastFrame ? { lastFrame: await resolveMediaValue(options.lastFrame, 'image', state) } : {}),
      ...(options.referenceVideos?.length ? { referenceVideos: await resolveMediaList(options.referenceVideos, 'video', state) } : {}),
      ...(options.referenceAudio?.length ? { referenceAudio: await resolveMediaList(options.referenceAudio, 'audio', state) } : {}),
    });
    process.stderr.write('提交 2K 再生成…\n');
    const res = await api(`/v1/videos/${encodeURIComponent(sourceTaskId)}/regenerations`, { method: 'POST', body });
    const taskId = res?.task_id ?? res?.id ?? (Array.isArray(res?.data) ? res.data[0]?.task_id : res?.data?.task_id);
    if (!taskId) die(`响应里没有 task_id: ${JSON.stringify(res).slice(0, 200)}`);
    const { d } = await pollTask('video', taskId);
    const urls = extractMediaUrls({ data: d });
    await report(d, urls, flags.out, taskId);
    return;
  }

  if (cmd === 'optimize') {
    const prompt = positional.join(' ');
    if (!prompt) die('需要提示词');
    const body = buildPromptOptimizationBody({ prompt, seconds: flags.seconds === undefined ? undefined : numericFlag(flags.seconds, 'seconds'), ratio: flags.ratio });
    await requireH3Workflow();
    process.stderr.write('提交提示词优化(文本任务)…\n');
    const res = await api('/v1/videos/prompt-optimizations', { method: 'POST', body });
    const taskId = res?.task_id ?? res?.id ?? (Array.isArray(res?.data) ? res.data[0]?.task_id : res?.data?.task_id);
    if (!taskId) die(`响应里没有 task_id: ${JSON.stringify(res).slice(0, 200)}`);
    const { d } = await pollTask('prompt', taskId);
    await report(d, []);
    return;
  }

  if (cmd === 'task') {
    const taskId = positional[0];
    if (!taskId) die('需要 task_id');
    const kind = flags.kind ?? 'video';
    const p = kind === 'prompt'
      ? `/v1/videos/prompt-optimizations/${encodeURIComponent(taskId)}`
      : kind === 'video'
        ? `/v1/video/generations/${encodeURIComponent(taskId)}`
        : `/v1/images/tasks/${encodeURIComponent(taskId)}`;
    const payload = await api(p);
    const d = payload?.data ?? payload ?? {};
    const status = String(d.status ?? '').toLowerCase();
    if (!DONE_OK.has(status)) { console.log(JSON.stringify({ status, progress: d.progress ?? null }, null, 2)); return; }
    if (kind === 'prompt') { await report(d, []); return; }
    const urls = extractMediaUrls(payload);
    await report(d, urls, flags.out, taskId);
    return;
  }

  die(`未知命令: ${cmd}\n\n${HELP}`);
}

async function saveAll(urls, out, taskId) {
  if (!out || !urls.length) return undefined;
  const saved = [];
  for (const [i, url] of urls.entries()) {
    const dest = urls.length > 1
      ? path.join(path.dirname(out), `${path.basename(out, path.extname(out))}-${i + 1}${path.extname(out)}`)
      : out;
    process.stderr.write(`  下载 → ${dest}\n`);
    const { buffer } = await fetchMedia(url, BASE, KEY, taskId);
    await writeFile(dest, buffer);
    saved.push({ path: dest, bytes: buffer.length });
  }
  return saved;
}

export { VIDEO_MODELS, IMAGE_MODELS, QUALITY, buildVideoBody, buildImageBody, buildRegenerationBody, buildPromptOptimizationBody, normalizeImageOptions, normalizeVideoOptions, modelCapabilities, parseCatalog, listCatalogModels, normalizeEstimateOptions, estimateCost, extractMediaUrls, flagOptions };

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => die(String(e?.message ?? e)));
}
