import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const preload = fileURLToPath(new URL('./helpers/mock-gateway.cjs', import.meta.url));

async function startServer(t, extraEnv = {}) {
  const child = fork('src/index.js', [], {
    cwd: root,
    execArgv: ['--require', preload],
    env: {
      PATH: process.env.PATH,
      WANAPIS_API_KEY: 'sk-offline-fixture',
      WANAPIS_BASE_URL: 'https://offline.example',
      ...extraEnv,
    },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  const closed = once(child, 'close');
  const pending = new Map();
  const controls = new Map();
  const requests = [];
  let sequence = 0;
  let buffer = '';
  let stderr = '';

  child.stderr.setEncoding('utf8');
  child.stdout.setEncoding('utf8');
  child.stderr.on('data', (data) => { stderr += data; });
  child.stdout.on('data', (data) => {
    buffer += data;
    while (buffer.includes('\n')) {
      const at = buffer.indexOf('\n');
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      const waiter = pending.get(message.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        pending.delete(message.id);
        waiter.resolve(message);
      }
    }
  });
  child.on('message', (message) => {
    if (message.type === 'http-request') requests.push(message);
    const resolve = controls.get(message.type);
    if (resolve) { controls.delete(message.type); resolve(); }
  });
  child.on('exit', (code) => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`MCP child exited ${code}: ${stderr}`));
    }
    pending.clear();
  });
  t.after(async () => { child.kill(); await closed; });

  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out waiting for ${method}: ${stderr}`));
    }, 5000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await rpc('initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'offline-regression', version: '1' },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const control = (type, data, expected) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { controls.delete(expected); reject(new Error(`Missing control ${expected}`)); }, 5000);
    controls.set(expected, () => { clearTimeout(timer); resolve(); });
    child.send({ type, ...data });
  });

  return {
    requests,
    async tools() { return (await rpc('tools/list', {})).result.tools; },
    get operations() { return requests.filter((request) => request.path !== '/api/pricing'); },
    async call(name, args) {
      const message = await rpc('tools/call', { name, arguments: args });
      assert.equal(message.error, undefined, JSON.stringify(message.error));
      // stdout and IPC arrive independently; wait until every request is observed.
      await control('flush-requests', {}, 'requests-flushed');
      return { ...message.result, data: JSON.parse(message.result.content[0].text) };
    },
    control,
  };
}

const invalidCalls = [
  ['video missing prompt', 'wanapis_generate_video', {}],
  ['image missing prompt', 'wanapis_generate_image', {}],
  ['prompt has wrong type', 'wanapis_generate_video', { prompt: 42 }],
  ['quality is unavailable on selected model', 'wanapis_generate_video', { prompt: 'demo', quality: 'ultra' }],
  ['seconds has wrong type', 'wanapis_generate_video', { prompt: 'demo', seconds: '5' }],
  ['reference image has wrong type', 'wanapis_generate_image', { prompt: 'demo', reference_images: [42] }],
  ['unknown model', 'wanapis_generate_video', { prompt: 'demo', model: 'does-not-exist' }],
  ['task kind outside enum', 'wanapis_check_task', { task_id: 'task-demo', kind: 'audio' }],
  ['estimate missing model', 'wanapis_estimate_cost', {}],
  ['model-list kind outside enum', 'wanapis_list_models', { kind: 'audio' }],
];

for (const [label, name, args] of invalidCalls) {
  test(`invalid tool input: ${label} never calls a generation endpoint`, async (t) => {
    const server = await startServer(t);
    const result = await server.call(name, args);
    assert.equal(result.isError, true);
    assert.equal(server.operations.length, 0, JSON.stringify(server.requests));
  });
}

test('Muse two-second quote, authenticated generation and single MP4 download match the settled charge', async (t) => {
  const server = await startServer(t, { WANAPIS_BASE_URL: 'https://offline.example/v1/' });
  const model = 'muse-video-ext';
  const spec = { model, seconds: 2, resolution: '720p', ratio: '3:2', reference_images: ['https://media.example/ref.jpg'] };
  const estimate = await server.call('wanapis_estimate_cost', spec);
  assert.equal(estimate.data.estimated_quota, 21385);
  assert.equal(estimate.data.estimate, 0.04277);
  const submit = await server.call('wanapis_generate_video', { ...spec, prompt: 'red toy car' });
  assert.equal(submit.data.task_id, 'muse-offline');
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-muse-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = await server.call('wanapis_check_task', { kind: 'video', task_id: submit.data.task_id, save_dir: dir });
  assert.equal(result.data.status, 'success');
  assert.equal(result.data.costCny, estimate.data.estimate);
  assert.equal(result.data.saved.length, 1);
  assert.equal(await readFile(result.data.saved[0].path, 'utf8'), 'offline Muse MP4');
  assert.deepEqual(server.requests.map(r => [r.method, r.path]), [
    ['GET', '/api/pricing'], ['GET', '/api/pricing'], ['POST', '/v1/video/generations'],
    ['GET', '/v1/video/generations/muse-offline'], ['GET', '/v1/videos/muse-offline/content'],
  ]);
  assert.deepEqual(JSON.parse(server.operations[0].body), {
    model, prompt: 'red toy car', duration: 2, resolution: '720p', aspect_ratio: '3:2', image_urls: spec.reference_images,
  });
});

test('Muse rejects incompatible tool options before submission', async (t) => {
  const server = await startServer(t);
  for (const options of [{ generate_audio: false }, { quality: 'high' }, { first_frame: 'x' }, { seed: 1 }, { reference_videos: ['x'] }, { seconds: 1 }, { seconds: 11 }, { seconds: 2.5 }]) {
    const result = await server.call('wanapis_generate_video', { model: 'muse-video-ext', prompt: 'test', ...options });
    assert.equal(result.isError, true, JSON.stringify(options));
  }
  assert.equal(server.operations.length, 0);
});

test('valid video input is submitted once with existing defaults', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_generate_video', { prompt: 'a quiet landscape' });
  assert.equal(result.isError, undefined);
  assert.equal(result.data.task_id, 'video-offline-1');
  assert.equal(server.operations.length, 1);
  assert.deepEqual(JSON.parse(server.operations[0].body), {
    model: 'seedance-2.0', prompt: 'a quiet landscape', resolution: '720p', duration: 5,
  });
});

test('H3 advanced media builds one typed content request with frames and references', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_generate_video', {
    model: 'minimax-h3', prompt: 'scene', resolution: '768P', seconds: 4, ratio: '16:9',
    context_ir_enabled: false,
    reference_images: ['https://cdn.example/r1.png', 'https://cdn.example/r2.png'],
    first_frame: 'https://cdn.example/first.png',
    last_frame: 'https://cdn.example/last.png',
    reference_videos: ['https://cdn.example/ref.mp4'],
    reference_audio: ['https://cdn.example/ref.mp3'],
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(result.data.task_id, 'video-offline-1');
  const body = JSON.parse(server.operations[0].body);
  assert.equal(body.prompt, undefined);
  assert.equal(body.input_reference, undefined);
  assert.deepEqual(body.content.map((item) => [item.type, item.role]), [
    ['text', undefined],
    ['image_url', 'first_frame'], ['image_url', 'last_frame'],
    ['image_url', 'reference_image'], ['image_url', 'reference_image'],
    ['video_url', 'reference_video'], ['audio_url', 'reference_audio'],
  ]);
  assert.deepEqual(body.content[1].image_url, { url: 'https://cdn.example/first.png' });
});

test('H3 local media is uploaded to an opaque asset before one generation submit', async (t) => {
  const server = await startServer(t);
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-mcp-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'reference.png');
  await writeFile(file, Buffer.from('offline image bytes'));
  const result = await server.call('wanapis_generate_video', {
    model: 'minimax-h3', prompt: 'scene', context_ir_enabled: false, reference_images: [file],
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(server.operations.length, 2);
  assert.equal(server.operations[0].path, '/v1/videos/assets');
  assert.equal(server.operations[0].body.model, 'minimax-h3');
  assert.equal(server.operations[0].body.media_type, 'image');
  assert.equal(server.operations[1].path, '/v1/video/generations');
  const body = JSON.parse(server.operations[1].body);
  assert.deepEqual(body.content[1].image_url, { asset_id: 'asset_offline_1' });
  assert.equal(JSON.stringify(body).includes(file), false);
});

test('Seedance local media is uploaded to an authenticated temporary gateway URL before one submit', async (t) => {
  const server = await startServer(t);
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-mcp-seedance-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'reference.png');
  await writeFile(file, Buffer.from('offline image bytes'));
  const result = await server.call('wanapis_generate_video', {
    model: 'seedance-2.0-mini', prompt: 'scene', seconds: 4, reference_images: [file],
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(server.operations.length, 2);
  assert.equal(server.operations[0].path, '/v1/media');
  assert.equal(server.operations[0].body.model, 'seedance-2.0-mini');
  assert.equal(server.operations[0].body.media_type, 'image');
  assert.equal(server.operations[1].path, '/v1/video/generations');
  const body = JSON.parse(server.operations[1].body);
  assert.deepEqual(body.image_urls, ['https://offline.example/v1/media/media_00000000000000000000000000000001']);
  assert.equal(JSON.stringify(body).includes(file), false);
});

test('upload_media with a Seedance model returns a temporary gateway URL', async (t) => {
  const server = await startServer(t);
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-mcp-seedance-upload-tool-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'motion.mp4');
  await writeFile(file, Buffer.from('offline video bytes'));
  const result = await server.call('wanapis_upload_media', { path: file, media_type: 'video', model: 'seedance-2.0' });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(result.data.url, 'https://offline.example/v1/media/media_00000000000000000000000000000001');
  assert.equal(server.operations[0].path, '/v1/media');
  assert.equal(server.operations[0].body.model, 'seedance-2.0');
  assert.equal(server.operations[0].body.media_type, 'video');
});

test('upload_media returns the opaque asset and reuses a binding', async (t) => {
  const server = await startServer(t);
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-mcp-upload-tool-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'motion.mp4');
  await writeFile(file, Buffer.from('offline video bytes'));
  const result = await server.call('wanapis_upload_media', { path: file, media_type: 'video', binding_asset_id: 'asset_existing_1' });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(result.data.asset_id, 'asset_offline_1');
  assert.equal(server.operations[0].body.binding_asset_id, 'asset_existing_1');
});

test('muse-video-2 uploads local PNG and WAV through temporary media and verifies/deletes a handle', async (t) => {
  const server = await startServer(t, { CATALOG_SCENARIO: 'media-upload' });
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-muse2-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const image = path.join(dir, 'character.png');
  const audio = path.join(dir, 'rain.wav');
  await writeFile(image, Buffer.from('png fixture'));
  await writeFile(audio, Buffer.from('wav fixture'));
  const uploadedImage = await server.call('wanapis_upload_media', { path: image, media_type: 'image', model: 'muse-video-2' });
  const uploadedAudio = await server.call('wanapis_upload_media', { path: audio, media_type: 'audio', model: 'muse-video-2' });
  assert.equal(uploadedImage.isError, undefined, JSON.stringify(uploadedImage.data));
  assert.match(uploadedImage.data.id, /^media_[0-9a-f]{32}$/);
  assert.equal(uploadedImage.data.mime_type, 'image/png');
  assert.equal(uploadedAudio.data.mime_type, 'audio/wav');
  const verified = await server.call('wanapis_upload_media', { action: 'verify', media_id: uploadedImage.data.id });
  assert.equal(verified.data.status, 'ready');
  assert.match(verified.data.note, /\$0/);
  const deleted = await server.call('wanapis_upload_media', { action: 'delete', media_id: uploadedImage.data.id });
  assert.deepEqual(deleted.data, { id: uploadedImage.data.id, deleted: true });
  assert.deepEqual(server.operations.map((r) => [r.method, r.path]), [
    ['POST', '/v1/media'], ['POST', '/v1/media'], ['GET', `/v1/media/${uploadedImage.data.id}`], ['DELETE', `/v1/media/${uploadedImage.data.id}`],
  ]);
});

test('muse-video-2 auto-uploads local image and audio references', async (t) => {
  const server = await startServer(t, { CATALOG_SCENARIO: 'media-upload' });
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-muse2-generation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const image = path.join(dir, 'character.png');
  const audio = path.join(dir, 'rain.wav');
  await writeFile(image, Buffer.from('png fixture'));
  await writeFile(audio, Buffer.from('wav fixture'));
  const result = await server.call('wanapis_generate_video', {
    model: 'muse-video-2', prompt: '@Image1 moves with @Audio1', seconds: 4,
    reference_images: [image], reference_audio: [audio],
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  const body = JSON.parse(server.operations.at(-1).body);
  assert.deepEqual(body.reference_images, ['https://offline.example/v1/media/media_00000000000000000000000000000001']);
  assert.deepEqual(body.reference_audios, ['https://offline.example/v1/media/media_00000000000000000000000000000002']);
});

test('flux-3.1-image uploads a local reference for upload_media and image generation', async (t) => {
  const server = await startServer(t, { CATALOG_SCENARIO: 'media-upload' });
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-flux-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const image = path.join(dir, 'reference.png');
  await writeFile(image, Buffer.from('png fixture'));
  const uploaded = await server.call('wanapis_upload_media', { path: image, media_type: 'image', model: 'flux-3.1-image' });
  assert.equal(uploaded.isError, undefined, JSON.stringify(uploaded.data));
  const generated = await server.call('wanapis_generate_image', { model: 'flux-3.1-image', prompt: 'edit', reference_images: [image] });
  assert.equal(generated.isError, undefined, JSON.stringify(generated.data));
  assert.equal(server.operations.filter((r) => r.path === '/v1/media').length, 2);
  const body = JSON.parse(server.operations.at(-1).body);
  assert.equal(body.image_urls[0], 'https://offline.example/v1/media/media_00000000000000000000000000000002');
});

test('expanded catalog keeps 12 tools and routes local references only for the four supported models', async (t) => {
  const server = await startServer(t, { CATALOG_SCENARIO: 'expanded' });
  const tools = await server.tools();
  assert.equal(tools.length, 12);
  assert.equal(new Set(tools.map(tool => tool.name)).size, 12);
  const { models } = (await server.call('wanapis_list_models', {})).data;
  assert.equal(models.filter(row => row.generatable).length, 11);
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-catalog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'reference.png');
  await writeFile(file, 'png fixture');
  for (const row of models.filter(r => r.generatable)) {
    const { model, kind } = row;
    const name = `wanapis_generate_${kind}`;
    const args = { model, prompt: 'example', reference_images: [file] };
    const before = server.operations.length;
    if (!row.capabilities.upload) {
      assert.equal((await server.call(name, args)).isError, true);
      assert.equal((await server.call('wanapis_upload_media', { model, media_type: 'image', path: file })).isError, true);
      assert.equal(server.operations.length, before);
      args.reference_images = ['https://cdn.example/ref.png'];
    }
    if (model === 'minimax-h3-normal') args.seed = 0;
    if (model === 'pixverse-v7') args.resolution = '2k';
    const result = await server.call(name, args);
    assert.ok(result.data.task_id, JSON.stringify(result.data));
    const ops = server.operations.slice(before);
    assert.equal(ops.at(-1).path, kind === 'image' ? '/v1/images/tasks' : '/v1/video/generations');
    const body = JSON.parse(ops.at(-1).body);
    assert.equal(body.model, model);
    if (model === 'minimax-h3-normal') assert.equal(body.seed, 0);
    if (model === 'pixverse-v7') assert.equal(body.audio, false);
    if (row.capabilities.upload) {
      assert.equal(ops.length, 2);
      assert.equal(ops[0].path, '/v1/media');
      assert.equal(ops[0].body.model, model);
      assert.match((body.reference_images ?? body.image_urls)[0], /^https:\/\/offline\.example\/v1\/media\/media_/);
    } else {
      assert.equal(ops.length, 1);
      assert.deepEqual(body.reference_images, args.reference_images);
    }
  }
  const before = server.operations.length;
  for (const [kind, args] of [
    ['video', { model: 'gemini-omni-1.2-flash', reference_videos: [file] }],
    ['video', { model: 'minimax-h3-normal', reference_audio: [file] }],
    ['image', { model: 'muse-image-2', reference_images: [file], size: '1:1' }],
    ['image', { model: 'kling-v4-long-image', reference_images: [file] }],
  ]) {
    assert.equal((await server.call(`wanapis_generate_${kind}`, { prompt: 'invalid', ...args })).isError, true);
  }
  assert.equal(server.operations.length, before);
});

test('content regeneration submits the original prompt and references to the source path', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_regenerate_video', {
    source_task_id: 'video-offline-1', mode: 'content', prompt: 'original prompt',
    reference_images: ['https://cdn.example/r1.png'],
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(result.data.task_id, 'regen-offline-1');
  assert.equal(server.operations[0].path, '/v1/videos/video-offline-1/regenerations');
  const body = JSON.parse(server.operations[0].body);
  assert.equal(body.mode, 'content');
  assert.equal(body.resolution, '2K');
  assert.deepEqual(body.content.map((item) => item.type), ['text', 'image_url']);
});

test('standalone prompt optimization is a text task with billing', async (t) => {
  const server = await startServer(t);
  const submitted = await server.call('wanapis_optimize_prompt', { prompt: 'make it cinematic' });
  assert.equal(submitted.isError, undefined, JSON.stringify(submitted.data));
  assert.equal(submitted.data.task_id, 'ir-offline-1');
  assert.equal(server.operations[0].path, '/v1/videos/prompt-optimizations');
  const checked = await server.call('wanapis_check_task', { task_id: 'ir-offline-1', kind: 'prompt' });
  assert.equal(checked.data.status, 'completed');
  assert.equal(checked.data.text, 'Improved offline prompt');
  assert.equal(checked.data.billing.status, 'settled');
  assert.equal(checked.data.costCny, 0.065);
});

test('H3 pending settlement is not reported as a final cost', async (t) => {
  const server = await startServer(t, { TASK_PENDING: '1' });
  const result = await server.call('wanapis_check_task', { task_id: 'video-offline-1' });
  assert.equal(result.data.billing.status, 'pending_usage');
  assert.equal(result.data.costCny, null);
  assert.match(result.data.costNote, /reserved amount/);
});

test('H3 media estimate uses the reference-video reservation upper bound', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_estimate_cost', {
    model: 'minimax-h3', seconds: 4, resolution: '768P', context_ir_enabled: false,
    reference_videos: ['https://cdn.example/ref.mp4'],
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(result.data.estimate_kind, 'reservation_upper_bound');
  assert.equal(result.data.estimated_quota, 1170000);
  assert.equal(result.data.breakdown.reference_video_reserved_seconds, 16);
});

test('Seedance media request uses the canonical reference fields', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_generate_video', {
    model: 'seedance-2.0-mini', prompt: 'scene', quality: 'low', seconds: 4, aspect: '16:9',
    reference_images: ['https://cdn.example/ref.png'],
    reference_videos: ['https://cdn.example/ref.mp4'],
    reference_audio: ['https://cdn.example/ref.mp3'],
    generate_audio: false, return_last_frame: true, seed: 7,
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(result.data.task_id, 'video-offline-1');
  const body = JSON.parse(server.operations[0].body);
  assert.equal(body.resolution, '480p');
  assert.equal(body.duration, 4);
  assert.equal(body.size, '16:9');
  assert.deepEqual(body.image_urls, ['https://cdn.example/ref.png']);
  assert.deepEqual(body.video_urls, ['https://cdn.example/ref.mp4']);
  assert.deepEqual(body.audio_urls, ['https://cdn.example/ref.mp3']);
  assert.equal(body.generate_audio, false);
  assert.equal(body.return_last_frame, true);
  assert.equal(body.seed, 7);
});

test('Seedance rejects H3 asset IDs before uploading or submitting', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_generate_video', {
    model: 'seedance-2.0-mini', prompt: 'scene', reference_images: ['asset_0123456789abcdef0123456789abcdef'],
  });
  assert.equal(result.isError, true);
  assert.match(result.data.error, /H3 asset IDs/);
  assert.equal(server.operations.length, 0);
});

test('finished image job can be checked again to download without generating twice', async (t) => {
  const server = await startServer(t);
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-mcp-repeat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const created = await server.call('wanapis_generate_image', { prompt: 'offline demo' });
  assert.equal(created.data.status, 'running');
  await server.control('finish-image', {}, 'image-finished');
  const first = await server.call('wanapis_check_task', { task_id: created.data.job_id });
  assert.equal(first.data.status, 'success');
  const second = await server.call('wanapis_check_task', { task_id: created.data.job_id, save_dir: dir });
  assert.equal(second.isError, undefined, JSON.stringify(second.data));
  assert.equal(second.data.status, 'success');
  assert.equal(second.data.saved.length, 1);
  assert.equal(await readFile(second.data.saved[0].path, 'utf8'), 'offline image fixture');
  assert.equal(server.requests.filter((r) => r.path === '/v1/images/generations').length, 1);
});

test('failed image download can be retried using the same finished job', async (t) => {
  const server = await startServer(t, { FAIL_FIRST_DOWNLOAD: '1' });
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-mcp-retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const created = await server.call('wanapis_generate_image', { prompt: 'offline demo' });
  await server.control('finish-image', {}, 'image-finished');
  const failed = await server.call('wanapis_check_task', { task_id: created.data.job_id, save_dir: dir });
  assert.match(failed.data.saved[0].error, /download failed/i);
  assert.doesNotMatch(JSON.stringify(failed.data.saved), /https?:|fixture download interrupted/);
  const retried = await server.call('wanapis_check_task', { task_id: created.data.job_id, save_dir: dir });
  assert.equal(retried.isError, undefined, JSON.stringify(retried.data));
  assert.equal(retried.data.saved.length, 1);
  assert.equal(retried.data.saved[0].error, undefined);
  assert.equal(server.requests.filter((r) => r.path === '/v1/images/generations').length, 1);
});

test('documented async image envelope is downloaded after a successful task poll', async (t) => {
  const server = await startServer(t);
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-mcp-async-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const created = await server.call('wanapis_generate_image', {
    model: 'gpt-image-2-official', prompt: 'offline fixture', quality: 'low',
  });
  assert.equal(created.data.task_id, 'image-offline-1');
  const result = await server.call('wanapis_check_task', {
    task_id: created.data.task_id, kind: 'image', save_dir: dir,
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.data));
  assert.equal(result.data.status, 'success');
  assert.deepEqual(result.data.media, ['https://cdn.example/image.png']);
  assert.equal(result.data.saved.length, 1);
  assert.equal(await readFile(result.data.saved[0].path, 'utf8'), 'offline image fixture');
  assert.equal(server.requests.filter((r) => r.method === 'POST' && r.path === '/v1/images/tasks').length, 1);
  assert.equal(server.requests.filter((r) => r.path === '/v1/images/tasks/image-offline-1').length, 1);
  assert.equal(server.requests.filter((r) => r.path === '/image.png').length, 1);
});

test('finished image job is unavailable after its existing TTL', async (t) => {
  const server = await startServer(t);
  const created = await server.call('wanapis_generate_image', { prompt: 'offline demo' });
  await server.control('finish-image', {}, 'image-finished');
  await server.control('advance-clock', { ms: 30 * 60_000 + 1 }, 'clock-advanced');
  const expired = await server.call('wanapis_check_task', { task_id: created.data.job_id });
  assert.equal(expired.isError, true);
  assert.match(expired.data.error, /unknown job/);
  assert.equal(server.requests.filter((r) => r.path === '/v1/images/generations').length, 1);
});

for (const model of ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']) {
  test(`${model}: independent tiers, image references and async download`, async (t) => {
    const server = await startServer(t);
    const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-25-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const created = await server.call('wanapis_generate_image', {
      model, prompt: 'offline edit', quality: 'xhigh', resolution: '2k', count: 2,
      aspect: '3:2', reference_images: ['https://cdn.example/reference.png'],
    });
    assert.equal(created.isError, undefined, JSON.stringify(created.data));
    assert.equal(created.data.task_id, 'image-offline-1');
    assert.deepEqual(JSON.parse(server.operations[0].body), {
      model, prompt: 'offline edit', quality: 'xhigh', resolution: '2k', n: 2,
      size: '3:2', image_urls: ['https://cdn.example/reference.png'],
    });
    const result = await server.call('wanapis_check_task', { task_id: created.data.task_id, kind: 'image', save_dir: dir });
    assert.equal(result.data.status, 'success');
    assert.equal(await readFile(result.data.saved[0].path, 'utf8'), 'offline image fixture');
    assert.equal(server.requests.filter((r) => r.method === 'POST').length, 1);
  });
}

test('Image 2.5 defaults explicitly use low, 1k and one image', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_generate_image', { model: 'gpt-image-2.5-flare', prompt: 'fixture' });
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(server.operations[0].body), {
    model: 'gpt-image-2.5-flare', prompt: 'fixture', quality: 'low', resolution: '1k', n: 1,
  });
});

test('H3 defaults and reference image use native fields, then download once', async (t) => {
  const server = await startServer(t);
  const dir = await mkdtemp(path.join(tmpdir(), 'wanapis-h3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const created = await server.call('wanapis_generate_video', {
    model: 'minimax-h3', prompt: 'fixture', image_url: 'https://cdn.example/frame.png', context_ir_enabled: false,
  });
  assert.equal(created.isError, undefined, JSON.stringify(created.data));
  assert.deepEqual(JSON.parse(server.operations[0].body), {
    model: 'minimax-h3', prompt: 'fixture', resolution: '768P', ratio: '9:16', seconds: 4,
    fast_mode: false, context_ir_enabled: false, input_reference: { image_url: 'https://cdn.example/frame.png' },
  });
  const result = await server.call('wanapis_check_task', { task_id: created.data.task_id, kind: 'video', save_dir: dir });
  assert.equal(result.data.status, 'success');
  assert.equal(await readFile(result.data.saved[0].path, 'utf8'), 'offline video fixture');
  assert.equal(server.requests.filter((r) => r.method === 'POST').length, 1);
  assert.match(server.requests.at(-1).headers.authorization, /^Bearer /);
});

test('failed H3 task reports its error without downloading', async (t) => {
  const server = await startServer(t, { TASK_FAILURE: '1' });
  const result = await server.call('wanapis_check_task', { task_id: 'video-offline-1', save_dir: '/unused' });
  assert.equal(result.data.status, 'failure');
  assert.equal(result.data.failReason, 'offline render failed');
  assert.equal(server.operations.length, 1);
});

for (const [name, args] of [
  ['wanapis_generate_video', { model: 'minimax-h3', prompt: 'p', seconds: 4.5 }],
  ['wanapis_generate_video', { model: 'minimax-h3', prompt: 'p', resolution: '2K', seconds: 16 }],
  ['wanapis_generate_video', { model: 'minimax-h3', prompt: 'p', quality: 'high' }],
  ['wanapis_generate_video', { model: 'minimax-h3', prompt: 'p', fast_mode: 'false' }],
  ['wanapis_generate_video', { model: 'minimax-h3', prompt: 'p', reference_images: Array.from({ length: 10 }, (_, i) => `https://cdn.example/${i}.png`) }],
  ['wanapis_generate_video', { model: 'minimax-h3', prompt: 'p', reference_videos: ['https://cdn.example/1.mp4', 'https://cdn.example/2.mp4', 'https://cdn.example/3.mp4', 'https://cdn.example/4.mp4'] }],
  ['wanapis_generate_video', { model: 'minimax-h3', prompt: 'p', first_frame: 'https://cdn.example/a.png', last_frame: 'https://cdn.example/a.png' }],
  ['wanapis_regenerate_video', { source_task_id: 'task-1', mode: 'source', prompt: 'p' }],
  ['wanapis_optimize_prompt', { prompt: 'p', seconds: 3 }],
  ['wanapis_generate_image', { model: 'gpt-image-2.5-flare', prompt: 'p', n: 2 }],
  ['wanapis_generate_video', { model: 'seedance-2.0', prompt: 'p', context_ir_enabled: false }],
  ['wanapis_generate_image', { model: 'gpt-image-2', prompt: 'p', quality: 'max' }],
  ['wanapis_generate_image', { model: 'gpt-image-2.5-flare', prompt: 'p', count: 1.5 }],
  ['wanapis_generate_image', { model: 'gpt-image-2.5-flare', prompt: 'p', resolution: '8k' }],
  ['wanapis_estimate_cost', { model: 'minimax-h3', seconds: 3 }],
]) {
  test(`model-specific invalid input makes no upload or submission: ${JSON.stringify(args)}`, async (t) => {
    const server = await startServer(t);
    const result = await server.call(name, args);
    assert.equal(result.isError, true);
    assert.equal(server.operations.length, 0);
  });
}

test('live models intersect the verified adapters and fetch prices without key', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_list_models', {});
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.data.models.map((r) => r.model).sort(), [
    'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'minimax-h3', 'muse-video-ext', 'seedance-2.0', 'seedance-2.0-mini', 'gpt-image-2', 'gpt-image-2-official',
  ].sort());
  assert.equal(server.requests[0].headers.authorization, undefined);
  assert.ok(result.data.models.find((r) => r.model === 'minimax-h3').capabilities);
});

for (const scenario of ['empty', 'malformed', 'http-error', 'abort']) {
  test(`catalog ${scenario} is explicit`, async (t) => {
    const server = await startServer(t, { CATALOG_SCENARIO: scenario });
    const result = await server.call('wanapis_list_models', {});
    if (scenario === 'empty') assert.deepEqual(result.data.models, []);
    else assert.equal(result.isError, true);
  });
}

for (const [args, amount] of [
  [{}, 0.533], [{ context_ir_enabled: false }, 0.468], [{ seconds: 16 }, 3.809],
  [{ seconds: 16, fast_mode: true }, 7.553], [{ seconds: 16, fast_mode: true, group_ratio: 0.5 }, 3.7765],
]) {
  test(`H3 estimator follows native rules: ${JSON.stringify(args)}`, async (t) => {
    const server = await startServer(t);
    const result = await server.call('wanapis_estimate_cost', { model: 'minimax-h3', ...args });
    assert.equal(result.isError, undefined, JSON.stringify(result.data));
    assert.equal(result.data.estimate, amount);
    assert.equal(result.data.currency, 'CNY');
    assert.equal(result.data.settings.seconds, args.seconds ?? 4);
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].headers.authorization, undefined);
  });
}

test('H3 missing metadata is not estimated using the old base model price', async (t) => {
  const server = await startServer(t, { CATALOG_SCENARIO: 'missing-h3-meta' });
  const result = await server.call('wanapis_estimate_cost', { model: 'minimax-h3' });
  assert.equal(result.data.estimate, null);
  assert.match(result.data.note, /metadata/i);
});

test('Image 2.5 estimate multiplies independent tiers and count, labelled precharge', async (t) => {
  const server = await startServer(t);
  const result = await server.call('wanapis_estimate_cost', {
    model: 'gpt-image-2.5-sunburst', quality: 'max', resolution: '4k', count: 2,
  });
  assert.equal(result.data.estimate, 10.6488);
  assert.equal(result.data.estimate_kind, 'tier_precharge');
  assert.match(result.data.note, /actual usage/i);
});

test('wanapis_check_task media_note distinguishes gateway proxy URLs from direct CDN image URLs', async (t) => {
  const server = await startServer(t);
  const img = await server.call('wanapis_check_task', { task_id: 'image-offline-1', kind: 'image' });
  assert.deepEqual(img.data.media, ['https://cdn.example/image.png']);
  assert.match(img.data.media_note, /do not require an API key/i);

  const vid = await server.call('wanapis_check_task', { task_id: 'video-offline-1', kind: 'video' });
  assert.deepEqual(vid.data.media, ['https://offline.example/v1/videos/video-offline-1/content']);
  assert.match(vid.data.media_note, /need the WanAPIs key.*401/i);
});


test('one running MCP server follows gateway additions, changes and removals without a release', async t => {
  const server = await startServer(t, { CATALOG_SCENARIO: 'contract' });
  const model = 'catalog-only-video';
  const invoke = (tool, options) => server.call(`wanapis_${tool}`, options);
  const list = await invoke('list_models', {});
  assert.equal(list.isError, undefined, JSON.stringify(list.data));
  assert(list.data.models.some(row => row.model === model && row.generatable));
  assert(list.data.models.some(row => row.model === 'catalog-future-video' && !row.generatable));
  assert.equal((await invoke('estimate_cost', { model })).data.estimate, 0.096);
  const video = await invoke('generate_video', { model, prompt: 'new clip', aspect: '2:1' });
  assert.equal(video.isError, undefined, JSON.stringify(video.data));
  assert.deepEqual(JSON.parse(server.operations.at(-1).body), { model, prompt: 'new clip', duration: 3, resolution: '540p', aspect_ratio: '2:1' });
  const image = await invoke('generate_image', { model: 'catalog-only-image', prompt: 'new image', count: 2 });
  assert.equal(image.data.task_id, 'image-offline-1');
  assert.equal(server.operations.at(-1).path, '/v1/images/tasks');
  const initialPosts = server.operations.length;
  await server.control('set-catalog', { revision: 2 }, 'catalog-set');
  assert.equal((await invoke('estimate_cost', { model })).data.estimate, 0.16);
  assert.equal((await invoke('generate_video', { model, prompt: 'p', seconds: 7 })).isError, true);
  await server.control('set-catalog', { revision: 3 }, 'catalog-set');
  for (const name of [model, 'catalog-future-video', 'muse-video-ext']) {
    assert.equal((await invoke('generate_video', { model: name, prompt: 'p' })).isError, true);
  }
  const oldJob = await invoke('check_task', { kind: 'video', task_id: 'video-offline-1' });
  assert.equal(oldJob.data.status, 'success');
  assert.equal(server.operations.length, initialPosts + 1);
  assert.equal(server.operations.at(-1).method, 'GET');
});


test('new submissions fail closed when catalog is unavailable, while public tools work without a key', async t => {
  const server = await startServer(t, { CATALOG_SCENARIO: 'http-error' });
  const result = await server.call('wanapis_generate_video', { model: 'muse-video-ext', prompt: 'fixture' });
  assert.equal(result.isError, true);
  assert.deepEqual(server.operations, []);
  const anonymous = await startServer(t, { WANAPIS_API_KEY: '', CATALOG_SCENARIO: 'contract' });
  assert.equal((await anonymous.call('wanapis_estimate_cost', { model: 'catalog-only-video' })).data.estimate, 0.096);
  const denied = await anonymous.call('wanapis_generate_video', { model: 'catalog-only-video', prompt: 'fixture' });
  assert.equal(denied.isError, true);
  assert.deepEqual(anonymous.operations, []);
});
