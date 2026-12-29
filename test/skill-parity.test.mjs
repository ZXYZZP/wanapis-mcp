/**
 * skill 里的模型表是独立一份(为了零依赖单文件分发)，会和 src/models.js 漂移。
 * 这个测试强制两边一致 —— 改了一边忘了另一边，CI 会拦下来。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VIDEO_MODELS, IMAGE_MODELS, QUALITY, buildVideoBody, buildImageBody, buildRegenerationBody } from '../src/models.js';
import { parseCatalog, listCatalogModels } from '../src/catalog.js';
import { estimateCost } from '../src/pricing.js';
import * as skill from '../plugins/wanapis-media/skills/wanapis-media/scripts/wanapis.mjs';
import catalogFixture from './helpers/catalog.cjs';
import { execFileSync, spawnSync } from 'node:child_process';

const script = readFileSync(new URL('../plugins/wanapis-media/skills/wanapis-media/scripts/wanapis.mjs', import.meta.url), 'utf8');

/** 从脚本源码里把某个对象字面量的顶层键抠出来 */
function keysOf(name) {
  const m = script.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\n\\};`));
  assert.ok(m, `脚本里找不到 ${name}`);
  return [...m[1].matchAll(/^\s{2}'?([A-Za-z0-9.\-_]+)'?:/gm)].map((x) => x[1]).sort();
}

test('skill 与 MCP 的视频模型列表一致', () => {
  assert.deepEqual(keysOf('VIDEO_MODELS'), Object.keys(VIDEO_MODELS).sort());
});

test('skill 与 MCP 的图片模型列表一致', () => {
  assert.deepEqual(keysOf('IMAGE_MODELS'), Object.keys(IMAGE_MODELS).sort());
});

test('skill 与 MCP 的画质映射表一致', () => {
  assert.deepEqual(keysOf('QUALITY'), Object.keys(QUALITY).sort());
  assert.deepEqual(skill.QUALITY, QUALITY);
});

test('SKILL.md 有合法的 frontmatter', () => {
  const md = readFileSync(new URL('../plugins/wanapis-media/skills/wanapis-media/SKILL.md', import.meta.url), 'utf8');
  assert.ok(md.startsWith('---\n'), 'SKILL.md 必须以 frontmatter 开头');
  const fm = md.slice(4, md.indexOf('\n---', 4));
  assert.match(fm, /^name: [a-z0-9-]+$/m, 'name 必须是小写短横线格式');
  const desc = fm.match(/^description: (.+)$/m);
  assert.ok(desc, '缺 description');
  // description 是技能被检索到的唯一依据，太短会导致永远不被触发
  assert.ok(desc[1].length > 80, 'description 太短，不足以让 agent 判断何时使用');
});

test('下载不会把 key 发给第三方域名', () => {
  assert.match(script, /sameHost/, 'skill 脚本缺少同源判断');
  const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
  assert.match(client, /sameHost/, 'MCP client 缺少同源判断');
});

// ── Codex 插件清单 ──────────────────────────────────────────────
// 结构来自 ChatGPT.app 里官方 bundled 插件的实物,不是猜的。
test('Codex 插件清单结构完整', () => {
  const url = new URL('../plugins/wanapis-media/.codex-plugin/plugin.json', import.meta.url);
  const m = JSON.parse(readFileSync(url, 'utf8'));
  for (const k of ['name', 'version', 'description', 'author', 'license', 'skills', 'interface']) {
    assert.ok(m[k], `plugin.json 缺 ${k}`);
  }
  assert.equal(m.skills, './skills/');
  const i = m.interface;
  for (const k of ['displayName', 'shortDescription', 'longDescription', 'developerName',
                   'category', 'capabilities', 'composerIcon', 'logo', 'logoDark']) {
    assert.ok(i[k], `interface 缺 ${k}`);
  }
  assert.ok(Array.isArray(i.defaultPrompt) && i.defaultPrompt.length >= 2,
    'defaultPrompt 至少给两条,它决定用户第一次点开时看到什么');
});

test('清单引用的图标文件都存在', () => {
  const base = new URL('../plugins/wanapis-media/', import.meta.url);
  const m = JSON.parse(readFileSync(new URL('.codex-plugin/plugin.json', base), 'utf8'));
  for (const key of ['composerIcon', 'logo', 'logoDark']) {
    const rel = m.interface[key].replace(/^\.\//, '');
    assert.ok(readFileSync(new URL(rel, base), 'utf8').includes('<svg'), `${key} 不是有效 SVG`);
  }
});

test('marketplace 索引指向真实存在的插件目录', () => {
  const mk = JSON.parse(readFileSync(new URL('../.agents/plugins/marketplace.json', import.meta.url), 'utf8'));
  assert.ok(mk.name && mk.plugins?.length, 'marketplace.json 结构不完整');
  for (const p of mk.plugins) {
    const rel = p.source.path.replace(/^\.\//, '');
    const manifest = new URL(`../${rel}/.codex-plugin/plugin.json`, import.meta.url);
    const m = JSON.parse(readFileSync(manifest, 'utf8'));
    assert.equal(m.name, p.name, `索引里的 ${p.name} 与清单里的 name 不一致`);
  }
});

test('插件版本与 npm 包版本没有意外脱节', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const m = JSON.parse(readFileSync(new URL('../plugins/wanapis-media/.codex-plugin/plugin.json', import.meta.url), 'utf8'));
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
  assert.equal(m.version, pkg.version, 'plugin and MCP candidate versions must match');
});

test('generated standalone helpers match the canonical source', () => {
  execFileSync(process.execPath, ['scripts/sync-skill.mjs', '--check'], { cwd: new URL('..', import.meta.url) });
});

test('MCP and standalone CLI use identical native requests, defaults and estimates', () => {
  const catalog = parseCatalog(catalogFixture);
  for (const model of ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']) {
    for (const options of [{}, { quality: 'max', resolution: '4k', count: 2, aspect: '16:9', referenceImages: ['https://cdn.example/a.png'] }]) {
      assert.deepEqual(skill.buildImageBody(model, { prompt: 'p', ...options }), buildImageBody(model, { prompt: 'p', ...options }));
      assert.deepEqual(skill.estimateCost(catalog, model, options), estimateCost(catalog, model, options));
    }
  }
  for (const options of [{}, { context_ir_enabled: false, imageUrl: 'https://cdn.example/a.png' }, { seconds: 16, fast_mode: true, group_ratio: 0.5 }]) {
    assert.deepEqual(skill.buildVideoBody('minimax-h3', { prompt: 'p', ...options }), buildVideoBody('minimax-h3', { prompt: 'p', ...options }));
    assert.deepEqual(skill.estimateCost(catalog, 'minimax-h3', options), estimateCost(catalog, 'minimax-h3', options));
  }
  assert.deepEqual(skill.listCatalogModels(catalog), listCatalogModels(catalog));
});

test('standalone CLI parses false explicitly and rejects invalid booleans and numbers', () => {
  assert.deepEqual(skill.flagOptions({ 'fast-mode': 'false', 'context-ir-enabled': 'false', seconds: '4' }), {
    seconds: 4, fast_mode: false, context_ir_enabled: false,
  });
  assert.throws(() => skill.flagOptions({ 'fast-mode': '0' }), /true or false/);
  assert.throws(() => skill.flagOptions({ seconds: 'NaN' }), /finite number/);
  assert.throws(() => skill.buildVideoBody('minimax-h3', { prompt: 'p', ...skill.flagOptions({ seconds: '4.5' }) }), /positive integer/);
});

test('standalone CLI extracts the nested async image envelope', () => {
  const payload = { data: { data: { data: { result: { images: [{ url: ['https://cdn.example/a.png'] }] } } } } };
  assert.deepEqual(skill.extractMediaUrls(payload), ['https://cdn.example/a.png']);
});

function cli(args, expectedBody, extraEnv = {}) {
  const run = spawnSync(process.execPath, ['--require', './test/helpers/cli-gateway.cjs',
    'plugins/wanapis-media/skills/wanapis-media/scripts/wanapis.mjs', ...args], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 10000,
    env: { PATH: process.env.PATH, WANAPIS_API_KEY: 'sk-offline-cli', WANAPIS_BASE_URL: 'https://offline.example',
      ...extraEnv, ...(expectedBody ? { EXPECT_BODY: JSON.stringify(expectedBody) } : {}) },
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('standalone CLI executes Image 2.5 submission, poll and nested extraction', () => {
  const output = cli(['image', 'offline fixture', '--model', 'gpt-image-2.5-flare', '--quality', 'max', '--resolution', '2k', '--count', '2', '--reference-image', 'https://cdn.example/a.png'],
    buildImageBody('gpt-image-2.5-flare', { prompt: 'offline fixture', quality: 'max', resolution: '2k', count: 2, referenceImages: ['https://cdn.example/a.png'] }));
  assert.deepEqual(output.media, ['https://cdn.example/image.png']);
});

test('standalone CLI submits Muse and preserves the exact two-second charge', () => {
  const model = 'muse-video-ext';
  const image = 'data:image/png;base64,YQ==';
  const run = cli(['video', 'fixture', '--model', model, '--seconds', '2', '--reference-image', image],
    { model, prompt: 'fixture', duration: 2, resolution: '720p', image_urls: [image] });
  assert.equal(run.chargedCny, 0.04277);
  assert.equal(cli(['estimate', '--model', model]).estimateCny, 0.21385);
  assert.throws(() => skill.buildVideoBody(model, { prompt: 'fixture', ...skill.flagOptions({ 'generate-audio': 'false' }) }), /audio/);
});

test('standalone CLI executes H3 with false IR and exact native request', () => {
  const output = cli(['video', 'offline fixture', '--model', 'minimax-h3', '--context-ir-enabled', 'false'],
    buildVideoBody('minimax-h3', { prompt: 'offline fixture', context_ir_enabled: false }));
  assert.equal(output.status, 'success');
  assert.equal(output.chargedCny, 0.468);
});

test('standalone CLI catalog and estimate use public metadata and native defaults', () => {
  const output = cli(['estimate', '--model', 'minimax-h3', '--seconds', '16', '--fast-mode', 'true']);
  assert.equal(output.estimateCny, 7.553);
  const rows = cli(['models']);
  assert.equal(rows.length, 8);
  assert.ok(!rows.some((r) => r.model === 'minimax-h3-max'));
});

test('standalone CLI submits H3 frames and references through one typed content request', () => {
  const options = {
    prompt: 'offline fixture', context_ir_enabled: false,
    referenceImages: ['https://cdn.example/a.png', 'https://cdn.example/b.png'],
    firstFrame: 'https://cdn.example/first.png', lastFrame: 'https://cdn.example/last.png',
    referenceVideos: ['https://cdn.example/ref.mp4'], referenceAudio: ['https://cdn.example/ref.mp3'],
  };
  const output = cli([
    'video', 'offline fixture', '--model', 'minimax-h3', '--context-ir-enabled', 'false',
    '--reference-image', 'https://cdn.example/a.png', '--reference-image', 'https://cdn.example/b.png',
    '--first-frame', 'https://cdn.example/first.png', '--last-frame', 'https://cdn.example/last.png',
    '--reference-video', 'https://cdn.example/ref.mp4', '--reference-audio', 'https://cdn.example/ref.mp3',
  ], buildVideoBody('minimax-h3', options));
  assert.equal(output.status, 'success');
  assert.equal(output.chargedCny, 0.468);
});

test('standalone CLI estimates H3 reference reservations and runs prompt optimization', () => {
  const estimate = cli(['estimate', '--model', 'minimax-h3', '--seconds', '4', '--context-ir-enabled', 'false', '--reference-video', 'https://cdn.example/ref.mp4']);
  assert.equal(estimate.estimate_kind, 'reservation_upper_bound');
  assert.equal(estimate.estimated_quota, 1170000);
  const optimized = cli(['optimize', 'make it cinematic']);
  assert.equal(optimized.text, 'Improved CLI prompt');
  assert.equal(optimized.billing.status, 'settled');
  assert.equal(optimized.chargedCny, 0.065);
});

test('standalone CLI submits content regeneration and reports pending settlement', () => {
  const body = buildRegenerationBody({ mode: 'content', prompt: 'original prompt', referenceImages: ['https://cdn.example/a.png'] });
  const output = cli(['regenerate', 'video-fixture', '--mode', 'content', '--prompt', 'original prompt', '--reference-image', 'https://cdn.example/a.png'], body);
  assert.equal(output.billing.status, 'pending_usage');
  assert.equal(output.billing.chargedCny, null);
  assert.match(output.costNote, /reserved amount/);
});


test('standalone CLI discovers, quotes and submits models introduced solely in the gateway catalog', () => {
  const env = { CATALOG_SCENARIO: 'contract' };
  const model = 'catalog-only-video';
  const rows = cli(['models'], undefined, env);
  assert(rows.some(row => row.model === model && row.generatable));
  assert.equal(cli(['estimate', '--model', model], undefined, env).estimateCny, 0.096);
  const video = cli(['video', 'new clip', '--model', model, '--aspect', '2:1'],
    { model, prompt: 'new clip', duration: 3, resolution: '540p', aspect_ratio: '2:1' }, env);
  assert.equal(video.status, 'success');
  const image = cli(['image', 'new image', '--model', 'catalog-only-image', '--count', '2'],
    { model: 'catalog-only-image', prompt: 'new image', n: 2 }, env);
  assert.deepEqual(image.media, ['https://cdn.example/image.png']);
});

test('standalone CLI uses the expanded descriptors for temporary images and public video requests', () => {
  const env = { CATALOG_SCENARIO: 'expanded' };
  const rows = cli(['models'], undefined, env);
  assert.equal(rows.filter(r => r.generatable).length, 11);
  const dir = mkdtempSync(join(tmpdir(), 'wanapis-skill-catalog-'));
  try {
    const file = join(dir, 'ref.png');
    writeFileSync(file, 'png fixture');
    const image = 'grok-imagine-image-2.0';
    const result = cli(['image', 'edit', '--model', image, '--aspect', 'auto', '--reference-image', file],
      { model: image, prompt: 'edit', aspect_ratio: 'auto', image_urls: ['https://offline.example/v1/media/media_00000000000000000000000000000001'] }, env);
    assert.equal(result.status, 'success');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const model = 'pixverse-v7';
  assert.equal(cli(['video', 'scene', '--model', model, '--resolution', '2k'],
    { model, prompt: 'scene', resolution: '2k', duration: 5, audio: false }, env).status, 'success');
});

test('standalone CLI uploads, verifies and deletes authenticated temporary media', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wanapis-skill-media-'));
  try {
    const file = join(dir, 'reference.png');
    writeFileSync(file, Buffer.from('png fixture'));
    const uploaded = cli(['upload', file, '--media-type', 'image', '--model', 'muse-video-2'], undefined, { CATALOG_SCENARIO: 'media-upload' });
    assert.match(uploaded.id, /^media_[0-9a-f]{32}$/);
    assert.equal(uploaded.url, `https://offline.example/v1/media/${uploaded.id}`);
    const verified = cli(['verify-media', uploaded.id], undefined, { CATALOG_SCENARIO: 'media-upload' });
    assert.equal(verified.status, 'ready');
    const deleted = cli(['delete-media', uploaded.id], undefined, { CATALOG_SCENARIO: 'media-upload' });
    assert.deepEqual(deleted, { id: uploaded.id, deleted: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
