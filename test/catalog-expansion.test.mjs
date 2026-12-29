import test from 'node:test';
import assert from 'node:assert/strict';
import { buildImageBody, buildVideoBody, modelCapabilities, submitPath, supportsTemporaryMediaUpload } from '../src/models.js';
import { listCatalogModels, parseCatalog } from '../src/catalog.js';
import { buildCatalogBody, resolveMediaAdapter } from '../src/media-contract.js';
import { estimateCost } from '../src/pricing.js';
import expandedCatalog from './helpers/expanded-catalog.cjs';

const gemini = 'gemini-omni-1.2-flash', normal = 'minimax-h3-normal';
const muse = 'muse-image-2', grok = 'grok-imagine-image-2.0';
const local = [gemini, normal, muse, grok];
const publicOnly = ['pixverse-v7', 'flux-3.1-video', 'Bach-1.0-Pro-Film', 'Bach-1.0-Pro-Ads',
  'hy-image-v3.5-preview', 'mai-image-2.7', 'mai-image-2.7-flash'];
const direct = 'kling-v4-long-image';
const ref = 'https://cdn.example/ref.png', clip = 'https://cdn.example/motion.mp4';
const prompt = 'fixture';

function body(catalog, model, options = {}) {
  const kind = catalog.entries.get(model).media_capabilities.kind;
  return buildCatalogBody(resolveMediaAdapter(catalog, kind, model), model, { prompt, ...options });
}

test('only four of the twelve new models support temporary uploads', () => {
  for (const model of local) assert.equal(supportsTemporaryMediaUpload(model), true, model);
  for (const model of [...publicOnly, direct, 'minimax-h3']) assert.equal(supportsTemporaryMediaUpload(model), false, model);
  const legacy = parseCatalog({ data: expandedCatalog().data });
  assert.deepEqual(listCatalogModels(legacy).map(r => r.model).sort(), [...local].sort());
  assert.equal(estimateCost(legacy, gemini, { seconds: 3, resolution: '4k' }).estimate, 0.9);
  assert.equal(estimateCost(legacy, normal, { seconds: 5, resolution: '480p', seed: 0 }).estimate, 1);
  assert.equal(estimateCost(legacy, muse, { referenceImages: [ref] }).estimate, 0.15);
});

test('native video adapters respect duration, resolution case, aspect, seed and media dependencies', () => {
  for (const [model, min, resolutions, aspects] of [
    [gemini, 3, ['720p', '1080p', '4k'], ['16:9', '9:16']],
    [normal, 5, ['480p', '768p', '1080p'], ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']],
  ]) {
    assert.deepEqual(modelCapabilities(model).seconds, { minimum: min, maximum: 15 });
    for (const resolution of resolutions) for (const aspect of aspects) for (const seconds of [min, 15]) {
      assert.deepEqual(buildVideoBody(model, { prompt, aspect, resolution, seconds, referenceImages: [ref] }),
        { model, prompt, duration: seconds, resolution, aspect_ratio: aspect, reference_images: [ref] });
    }
    for (const options of [{ seconds: min - 1 }, { seconds: 16 }, { seconds: 7.5 }, { aspect: 'auto' },
      { resolution: model === normal ? '768P' : '4K' }, { generateAudio: false }, { referenceAudio: ['audio'] }]) {
      assert.throws(() => buildVideoBody(model, { prompt, ...options }));
    }
  }
  assert.throws(() => buildVideoBody(gemini, { prompt, referenceVideos: [clip] }), /requires reference_images/);
  assert.throws(() => buildVideoBody(gemini, { prompt, referenceImages: Array(11).fill(ref) }), /at most 10/);
  assert.throws(() => buildVideoBody(gemini, { prompt, referenceImages: [ref], referenceVideos: Array(4).fill(clip) }), /at most 3/);
  assert.throws(() => buildVideoBody(gemini, { prompt, seed: 1 }), /seed/);
  assert.deepEqual(buildVideoBody(gemini, { prompt, referenceImages: [ref], referenceVideos: [clip] }).reference_videos, [clip]);
  assert.equal(buildVideoBody(normal, { prompt, seed: 0 }).seed, 0);
  assert.equal(buildVideoBody(normal, { prompt, seed: 4294967295 }).seed, 4294967295);
  assert.throws(() => buildVideoBody(normal, { prompt, seed: -1 }), /seed/);
  assert.throws(() => buildVideoBody(normal, { prompt, seed: 4294967296 }), /seed/);
  assert.throws(() => buildVideoBody(normal, { prompt, referenceImages: Array(5).fill(ref) }), /at most 4/);
  assert.throws(() => buildVideoBody(normal, { prompt, referenceVideos: [clip, clip] }), /at most 1/);
});

test('aspect-only images enforce reference limits and omit resolution, size and n in both adapters', () => {
  const catalog = parseCatalog(expandedCatalog());
  for (const [model, max, aspects, field] of [
    [muse, 10, ['auto', '1:1', '16:9', '9:16', '4:3', '3:4'], 'image_urls'],
    [grok, 5, ['auto', '1:1', '2:3', '3:2', '16:9', '9:16'], 'image_urls'],
  ]) {
    assert.equal(submitPath('image', model), '/v1/images/tasks');
    const refs = Array(max).fill(ref);
    for (const [build, nativeField] of [
      [opts => buildImageBody(model, { prompt, ...opts }), 'image_urls'],
      [opts => body(catalog, model, opts), field],
    ]) {
      assert.deepEqual(build({}), { model, prompt });
      for (const aspect of aspects) {
        assert.deepEqual(build({ aspect, referenceImages: refs }), { model, prompt, aspect_ratio: aspect, [nativeField]: refs });
      }
      for (const options of [{ size: '1:1' }, { resolution: '1K' }, { count: 1 }, { aspect: '21:9' }, { referenceImages: [...refs, ref] }]) {
        assert.throws(() => build(options));
      }
      if (model === grok) assert.throws(() => build({ aspect: 'auto' }), /requires reference_images/);
      else assert.equal(build({ aspect: 'auto' }).aspect_ratio, 'auto');
    }
  }
});

test('flat pricing without a resolution accepts an explicit default but never guesses a tier', () => {
  const c = parseCatalog(expandedCatalog()), row = c.entries.get(grok);
  row.media_capabilities.parameters.aspect.default = 'auto';
  for (const table of [null, {}, { default: 0.15 }, { '*': 0.15 }]) {
    row.image_pricing = table;
    assert.equal(estimateCost(c, grok).estimate, 0.15);
    assert.deepEqual(body(c, grok), { model: grok, prompt });
    assert.equal(body(c, grok, { referenceImages: [ref] }).aspect_ratio, 'auto');
  }
  row.image_pricing = { '1K': 0.1, '2K': 0.3 };
  assert.equal(estimateCost(c, grok).estimate, null);
  assert.throws(() => body(c, grok), /price/);
});

test('catalog video requests preserve mixed-case IDs, lowercase 2k and a false audio default', () => {
  const c = parseCatalog(expandedCatalog()), rows = listCatalogModels(c);
  assert.deepEqual(rows.filter(r => r.generatable).map(r => r.model).sort(), [...local, ...publicOnly].sort());
  for (const row of rows) assert.equal(row.capabilities.upload, local.includes(row.model), row.model);
  const model = 'pixverse-v7';
  assert.equal(rows.find(r => r.model === model).capabilities.defaults.generate_audio, false);
  assert.deepEqual(body(c, model, { resolution: '2k' }), { model, prompt, duration: 5, resolution: '2k', audio: false });
  assert.equal(body(c, model, { generateAudio: true }).audio, true);
  assert.equal(estimateCost(c, model, { resolution: '2k' }).estimate, 1.5);
  assert.throws(() => body(c, model, { resolution: '2K' }), /resolution/);
  for (const name of ['Bach-1.0-Pro-Film', 'Bach-1.0-Pro-Ads']) {
    assert.deepEqual(body(c, name, { aspect: '16:9' }),
      { model: name, prompt, duration: 5, resolution: '1080p', aspect_ratio: '16:9' });
    assert.throws(() => resolveMediaAdapter(c, 'video', name.toLowerCase()), /absent/);
  }
});

test('catalog video adapters retain published defaults and apply verified reference and seed rules', () => {
  const c = parseCatalog(expandedCatalog());
  assert.deepEqual(body(c, normal, { seed: 0 }), { model: normal, prompt, duration: 6, resolution: '768p', seed: 0 });
  const params = c.entries.get(normal).media_capabilities.parameters;
  params.seed = { type: 'integer', field: 'seed', min: 0, max: 42 };
  assert.equal(body(c, normal, { seed: 42 }).seed, 42);
  assert.throws(() => body(c, normal, { seed: 43 }), /seed/);
  for (const model of [gemini, normal]) {
    assert.throws(() => body(c, model, { referenceAudio: ['audio'] }), /referenceAudio/);
    assert.throws(() => body(c, model, { generateAudio: false }), /generateAudio/);
  }
  assert.throws(() => body(c, gemini, { referenceVideos: [clip] }), /requires reference_images/);
  assert.throws(() => body(c, normal, { seed: 4294967296 }), /seed/);
  assert.deepEqual(body(c, gemini, { resolution: '4k', referenceVideos: [clip], referenceImages: [ref] }),
    { model: gemini, prompt, duration: 5, resolution: '4k', reference_images: [ref], reference_videos: [clip] });
});

test('public references reject local and authenticated media, and the direct-only model cannot be submitted', () => {
  const c = parseCatalog(expandedCatalog());
  for (const model of publicOnly) {
    assert.deepEqual(body(c, model, { referenceImages: [ref] }).reference_images, [ref]);
    for (const value of ['./local.png', 'http://cdn.example/a.jpg', 'data:image/png;base64,YQ==',
      'https://localhost/a.jpg', 'https://gateway.example/v1/media/media_123']) {
      assert.throws(() => body(c, model, { referenceImages: [value] }), /public HTTPS/);
    }
  }
  assert.throws(() => resolveMediaAdapter(c, 'image', direct), /requires skill/);
  c.entries.get(direct).media_capabilities = c.entries.get(muse).media_capabilities;
  assert.equal(listCatalogModels(c).find(r => r.model === direct).generatable, false);
  assert.throws(() => body(c, direct), /requires skill/);
});

test('catalog profiles cannot switch the two H3 upload routes or grant uploads to a public-only model', () => {
  for (const [model, profile] of [['minimax-h3', normal], [normal, 'minimax-h3'], ['pixverse-v7', gemini]]) {
    const catalog = parseCatalog({ media_capability_version: 1, data: [{
      model_name: model, media_capabilities: { version: 1, kind: 'video', adapter: 'builtin', profile },
    }] });
    assert.throws(() => resolveMediaAdapter(catalog, 'video', model), /upgrade-required/);
  }
});
