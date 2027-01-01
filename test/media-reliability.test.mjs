import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCatalog, listCatalogModels } from '../src/catalog.js';
import { buildCatalogBody, resolveMediaAdapter } from '../src/media-contract.js';
import { buildVideoBody } from '../src/models.js';

const cn = 'https://api.wanapis.com';
const globalApi = 'https://api.wanapi.ai';
const image = '/api/task-media/task_123?kind=image&index=0';
const video = '/v1/videos/task_123/content';
const cdn = 'https://cdn.example/img.png?signature=private';
const cli = 'plugins/wanapis-media/skills/wanapis-media/scripts/wanapis.mjs';

// Exercise the actual stdio server and zero-dependency script, including the
// same task command used to recover downloads without resubmitting.
function run(t, client, { base = globalApi, urls = [cdn], failure, refs, kind = 'image' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'media-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const args = refs ? ['video', 'fixture', '--model', model, ...refs.flatMap(r => ['--reference-image', r])]
    : ['task', 'task_123', '--kind', kind, '--out', join(dir, 'out.png')];
  const params = refs ? { name: 'wanapis_generate_video', arguments: { model, prompt: 'fixture', reference_images: refs } }
    : { name: 'wanapis_check_task', arguments: { kind, task_id: 'task_123', save_dir: dir } };
  const mcp = client === 'MCP';
  const child = spawnSync(process.execPath, ['--require', './test/helpers/media-gateway.cjs',
    ...(mcp ? ['src/index.js'] : [cli, ...args])], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    input: mcp ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) + '\n' : '',
    env: { PATH: process.env.PATH, WANAPIS_API_KEY: 'synthetic', WANAPIS_BASE_URL: base + '/v1/',
      MEDIA_FIXTURE: JSON.stringify({ urls, failure, catalog: wanCatalog }) },
  });
  assert.ifError(child.error);
  const requests = child.output[3].trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  if (!mcp && child.status === 1) return { requests, error: child.stderr };
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  const data = mcp ? JSON.parse(result.result.content[0].text) : result;
  return { requests, data, error: mcp && result.result.isError ? data.error : data.saved?.[0]?.error };
}

for (const client of ['MCP', 'CLI']) {
  test(`${client} binds official image and video results to the configured origin and leaves CDN images public`, t => {
    for (const base of [globalApi, 'https://console.wanapi.ai', cn]) {
      const { requests, data } = run(t, client, { base, urls: [cn + image, base + image, cn + video,
        cn + '/api/task-media/task_123?kind=video&index=12', cdn] });
      const targets = [base + image, base + video, base + '/api/task-media/task_123?kind=video&index=12', cdn];
      assert.deepEqual(data.media, targets);
      assert.match(data.media_note, /key.*401/);
      assert.deepEqual(requests.slice(1).map(r => r.url), targets);
      assert.deepEqual(requests.map(r => r.auth), ['key', 'key', 'key', 'key', 'none']);
      assert.ok(requests.filter(r => r.auth === 'key').every(r => r.redirect === 'error'));
      assert.equal(data.saved.length, 4);
      for (const file of data.saved) assert.equal(readFileSync(file.path, 'utf8'), 'fixture');
    }
  });

  test(`${client} never rebinds a wrong task, extra query, lookalike, port, scheme or unrelated route`, t => {
    const urls = [
      cn + image.replace('123', '1234'), cn + video.replace('123', '456'), globalApi + video.replace('123', '456'),
      cn + image + '&index=1', cn + image + '&signature=private', cn + image.replace('image', 'other'),
      cn + video + '#fragment', cn + '/v1/videos/task_123/content/extra', cn + '/other/..' + video,
      cn + '/api/task-media/task_123%2Fother?kind=image&index=0', cn + '/api/pricing', globalApi + '/other',
      cn + '.evil.example' + image, cn + ':8443' + video, globalApi + ':8443' + image,
      'http://api.wanapi.ai' + video, 'http://api.wanapis.com' + image, cdn,
    ];
    const { data, requests } = run(t, client, { urls });
    assert.deepEqual(data.media, urls);
    assert.deepEqual(requests.slice(1).map(r => r.url), urls);
    assert.ok(requests.slice(1).every(r => r.auth === 'none'));
    const invalid = run(t, client, { urls: ['https://user@api.wanapis.com' + image] });
    assert.equal(invalid.requests.length, 1);
    assert.match(invalid.error, /invalid media/i);
  });

  test(`${client} retains custom base paths without granting cross-origin access`, t => {
    const base = 'https://community.example:8443/team';
    const urls = [base + video, base + '/result.mp4', 'https://community.example:8443/elsewhere', cn + video, cdn];
    const { data, requests } = run(t, client, { base, urls, kind: 'video' });
    assert.deepEqual(data.media, urls);
    assert.deepEqual(requests.map(r => r.url), [base + '/v1/video/generations/task_123', ...urls]);
    assert.deepEqual(requests.map(r => r.auth), ['key', 'key', 'key', 'none', 'none', 'none']);
    assert.match(data.media_note, /cannot be sent to another origin/);
  });

  test(`${client} refuses authenticated redirects and keeps signed URLs out of download errors`, t => {
    for (const failure of ['redirect', 'http', 'transport']) {
      const urls = [failure === 'redirect' ? cn + image : cdn];
      const { data, requests, error } = run(t, client, { urls, failure });
      assert.equal(requests.length, 2);
      if (failure === 'redirect') assert.equal(requests[1].redirect, 'error');
      assert.match(error, /download failed/i);
      assert.doesNotMatch(JSON.stringify(data?.saved ?? error), /signature|private|https?:\/\//);
    }
  });
}

const model = 'wan3.0-video';
const wanCatalog = { success: true, media_capability_version: 1, data: [{
  model_name: model, video_pricing: { '720p': 0.1, '1080p': 0.2 },
  media_capabilities: { version: 1, kind: 'video', adapter: 'video-task', billing: 'per_second', parameters: {
    seconds: { type: 'integer', field: 'duration', min: 3, max: 15, default: 5 },
    resolution: { type: 'enum', field: 'resolution', values: ['720p', '1080p'], default: '720p' },
    aspect: { type: 'enum', field: 'aspect_ratio', values: ['16:9', '9:16'] },
    reference_images: { type: 'images', field: 'reference_images', max: 2 },
  } },
}] };

test('discovered wan3.0-video checks single and multiple references without narrowing valid inline data', () => {
  const catalog = parseCatalog(wanCatalog);
  assert.equal(listCatalogModels(catalog, 'video')[0].generatable, true);
  const adapter = resolveMediaAdapter(catalog, 'video', model);
  const body = options => buildCatalogBody(adapter, model, { prompt: 'fixture', ...options });
  for (const host of ['localhost.', 'a.localhost', 'host.local', 'metadata.google.internal', '0.0.0.0',
    '127.1', '0x7f000001', '2130706433', '10.1.1.1', '172.31.0.2', '192.168.1.1', '100.64.0.1', '169.254.169.254',
    '[::]', '[::1]', '[fe80::1]', '[fd12::1]', '[::ffff:127.0.0.1]', '[::ffff:c0a8:1]', 'user:pass@cdn.example']) {
    const ref = 'https://' + host + '/ref?signature=private';
    assert.throws(() => body({ imageUrl: ref }), /publicly reachable/);
    assert.throws(() => body({ referenceImages: [cdn, ref] }), /publicly reachable/);
  }
  assert.throws(() => body({ referenceImages: [[cdn, 'http://localhost/']] }), /Invalid reference/);
  for (const ref of ['http://cdn.example/ref.jpg', 'https://[2606:4700:4700::1111]/ref', 'YQ==', 'data:image/png;base64,YQ==']) {
    assert.deepEqual(body({ imageUrl: ref }).reference_images, [ref]);
  }
  for (const options of [{ referenceAudio: ['http://localhost/x'] }, { firstFrame: 'https://[::1]/x' },
    { referenceVideos: [cdn, 'https://192.168.0.1/x'] }]) {
    assert.throws(() => buildVideoBody('minimax-h3', { prompt: 'fixture', ...options }), /publicly reachable/);
  }
});

for (const client of ['MCP', 'CLI']) {
  test(`${client} rejects a private Wan reference before submission and accepts a public image plus inline data`, t => {
    const rejected = run(t, client, { refs: [cdn, 'http://[::ffff:127.0.0.1]/ref?signature=private'] });
    assert.match(rejected.error, /publicly reachable/);
    assert.doesNotMatch(rejected.error, /private/);
    assert.deepEqual(rejected.requests.map(r => [r.url, r.auth]), [[globalApi + '/api/pricing', 'none']]);
    const refs = [cdn, 'data:image/png;base64,YQ=='];
    const accepted = run(t, client, { refs });
    assert.deepEqual(accepted.requests[1].body, { model, prompt: 'fixture', duration: 5, resolution: '720p', reference_images: refs });
    assert.equal(accepted.data.status, client === 'MCP' ? 'submitted' : 'success');
  });
}
