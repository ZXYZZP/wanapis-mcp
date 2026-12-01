import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCatalog, listCatalogModels } from '../src/catalog.js';
import { resolveMediaAdapter, buildCatalogBody } from '../src/media-contract.js';
import { estimateCost } from '../src/pricing.js';
import legacy from './helpers/catalog.cjs';

const catalog = (...data) => parseCatalog({ media_capability_version: 1, pricing_version: 'offline', data });
const parameter = (type, field, constraints = {}) => ({ type, field, ...constraints });
const video = () => ({ model_name: 'unseen-video', model_price: 99, video_pricing: { '720p': 0.021385, '540p': 0.017 },
  media_capabilities: { version: 1, kind: 'video', adapter: 'video-task', billing: 'per_second', parameters: {
    seconds: parameter('integer', 'duration', { min: 2, max: 10, default: 5 }),
    resolution: parameter('enum', 'resolution', { values: ['540p', '720p'], default: '720p' }),
    aspect: parameter('enum', 'aspect_ratio', { values: ['1:1', '3:2'] }),
    reference_images: parameter('images', 'image_urls', { max: 2, max_bytes: 4 }),
    generate_audio: parameter('boolean', 'audio', { values: [true], default: true }),
  } } });
const image = () => ({ model_name: 'unseen-image', model_price: 0.0435, image_tier_ratios: { 'quality:fine': 2.25, 'resolution:2k': 2 },
  media_capabilities: { version: 1, kind: 'image', adapter: 'image-task', billing: 'image_tiers', parameters: {
    quality: parameter('enum', 'quality', { values: ['low', 'fine'], default: 'fine' }),
    resolution: parameter('enum', 'resolution', { values: ['1k', '2k'], default: '1k' }),
    count: parameter('integer', 'n', { min: 1, max: 3, default: 1 }),
    reference_images: parameter('images', 'reference_images', { max: 2, max_bytes: 4 }),
  } } });
const body = (c, kind, model, options = {}) => buildCatalogBody(resolveMediaAdapter(c, kind, model), model, { prompt: 'fixture', ...options });

test('a new gateway model is discovered, uses one local route, and follows current parameters and prices', () => {
  const row = video(), id = row.model_name, c = catalog(row);
  const [listed] = listCatalogModels(c, 'video');
  assert.equal(listed.model, id); assert.equal(listed.generatable, true);
  assert.deepEqual(listed.capabilities.defaults, { seconds: 5, resolution: '720p', generate_audio: true });
  const r = resolveMediaAdapter(c, 'video', id);
  assert.equal(r.async, true); assert.equal(r.path, '/v1/video/generations'); assert.equal(r.profile, undefined);
  assert.deepEqual(body(c, 'video', id), { model: id, prompt: 'fixture', duration: 5, resolution: '720p', audio: true });
  assert.equal(estimateCost(c, id).estimated_quota, 53463); // exactly 53462.5 quota
  const replacement = video();
  replacement.video_pricing['540p'] = 0.008;
  Object.assign(replacement.media_capabilities.parameters.seconds, { field: 'seconds', min: 6, default: 7 });
  replacement.media_capabilities.parameters.resolution.default = '540p';
  const next = catalog(replacement);
  assert.deepEqual(body(next, 'video', id, { ratio: '3:2' }), { model: id, prompt: 'fixture', seconds: 7, aspect_ratio: '3:2', resolution: '540p', audio: true });
  assert.equal(estimateCost(next, id, { group_ratio: 0.5 }).estimate, 0.028);
  for (const invalid of [{ seconds: 5 }, { resolution: '1080p' }, { generateAudio: false }, { aspect: '1:1', size: '3:2' }, { fast_mode: true }]) {
    assert.throws(() => body(next, 'video', id, invalid)); assert.throws(() => estimateCost(next, id, invalid));
  }
  assert.throws(() => resolveMediaAdapter(next, 'image', id));
  assert.throws(() => buildCatalogBody(r, 'different-id', { prompt: 'fixture' }));
});

test('generic references respect count and decoded byte bounds; estimates never echo images', () => {
  const v = video(), id = v.model_name, c = catalog(v);
  const privateUrl = 'https://media.example/ref.jpg?signature=test-private';
  const options = Object.freeze({ size: '1:1', referenceImages: Object.freeze([privateUrl, 'data:image/png;base64,YWJjZA==']) });
  assert.deepEqual(body(c, 'video', id, options).image_urls, options.referenceImages);
  assert.deepEqual(body(c, 'video', id, { imageUrl: privateUrl }).image_urls, [privateUrl]);
  const quote = estimateCost(c, id, options);
  assert.equal(quote.settings.reference_image_count, 2);
  assert.doesNotMatch(JSON.stringify(quote), /test-private|YWJjZA/);
  for (const refs of [['YWJjZA==', 'YQ=='], [privateUrl, privateUrl, privateUrl], ['file:///tmp/media.png'], ['data:text/html;base64,YQ=='], [null], ['Y='], Array(1)]) {
    assert.throws(() => body(c, 'video', id, { referenceImages: refs }));
  }
  assert.throws(() => body(c, 'video', id, { imageUrl: privateUrl, referenceImages: [privateUrl] }), /conflict/i);
  assert.throws(() => body(c, 'video', id, { Authorization: 'not-a-media-option' }));
  assert.throws(() => estimateCost(c, id, Object.create({ seconds: 6 })), /plain object/);
});

test('generic images can be async tier precharges or synchronous flat-price images', () => {
  const row = image(), id = row.model_name, c = catalog(row);
  assert.equal(resolveMediaAdapter(c, 'image', id).path, '/v1/images/tasks');
  const inputs = { referenceImages: ['YQ=='], quality: 'fine', resolution: '2k', count: 2 };
  assert.deepEqual(body(c, 'image', id, inputs), { model: id, prompt: 'fixture', reference_images: ['YQ=='], quality: 'fine', resolution: '2k', n: 2 });
  assert.equal(estimateCost(c, id).estimated_quota, 48938);
  const quote = estimateCost(c, id, { ...inputs, group_ratio: 0.5 });
  assert.equal(quote.estimate_kind, 'tier_precharge'); assert.equal(quote.estimated_quota, 97875);
  assert.doesNotMatch(JSON.stringify(quote), /YQ==/);
  const flat = { model_name: 'sync-new', model_price: 0.035, media_capabilities: {
    version: 1, adapter: 'image-sync', kind: 'image', billing: 'per_image', parameters: { count: row.media_capabilities.parameters.count },
  } };
  const sync = catalog(flat), resolved = resolveMediaAdapter(sync, 'image', flat.model_name);
  assert.equal(resolved.path, '/v1/images/generations'); assert.equal(resolved.async, false);
  assert.equal(estimateCost(sync, flat.model_name, { count: 3 }).estimate, 0.105);
  assert.throws(() => body(sync, 'image', flat.model_name, { count: 4 }));
  flat.media_capabilities.parameters.resolution = row.media_capabilities.parameters.resolution;
  flat.image_pricing = { '1K': 0.04, '2K': 0.1 };
  assert.equal(estimateCost(catalog(flat), flat.model_name, { count: 2, resolution: '2k' }).estimate, 0.2);
  delete flat.image_pricing['2K'];
  assert.throws(() => body(catalog(flat), 'image', flat.model_name, { resolution: '2k' }), /price/);
});

test('missing or invalid selected tiers block the generic paid body, without guessing a base or the first rate', () => {
  for (const [create, corrupt] of [
    [video, r => { delete r.video_pricing['720p']; }], [video, r => { r.video_pricing = null; }],
    [video, r => { r.video_pricing['720p'] = '1'; r.video_pricing.default = 1; }],
    [video, r => { delete r.media_capabilities.parameters.seconds.default; }],
    [image, r => { delete r.image_tier_ratios['quality:fine']; }],
    [image, r => { r.image_tier_ratios['resolution:1k'] = -1; }],
    [image, r => { delete r.media_capabilities.parameters.quality; }],
    [image, r => { r.model_price = 0; }], [image, r => { r.image_tier_ratios = {}; }],
  ]) {
    const row = create(); corrupt(row); const c = catalog(row);
    assert.equal(estimateCost(c, row.model_name).estimate, null);
    assert.throws(() => body(c, row.media_capabilities.kind, row.model_name), /price/);
  }
  const wildcard = video(); wildcard.video_pricing = { default: 0.02 };
  assert.equal(estimateCost(catalog(wildcard), wildcard.model_name).estimate, 0.1);
});

test('modern delist/unmarked entries never fall back; legacy catalogs still intersect known adapters', () => {
  const row = { model_name: 'gpt-image-2', model_price: 1, supported_endpoint_types: ['image-generation'] };
  for (const c of [catalog(), catalog(row)]) {
    assert.deepEqual(listCatalogModels(c), []);
    assert.throws(() => resolveMediaAdapter(c, 'image', row.model_name));
    assert.equal(estimateCost(c, row.model_name).estimate, null);
  }
  const old = parseCatalog({ data: [row, video()] });
  assert.deepEqual(listCatalogModels(old).map(r => r.model), [row.model_name]);
  assert.equal(resolveMediaAdapter(old, 'image', row.model_name).profile, row.model_name);
  assert.throws(() => resolveMediaAdapter(old, 'video', 'unseen-video'));
  assert.equal(estimateCost(old, 'unseen-video').estimate, 99); // historical budget only
});

test('builtin aliases retain specialized H3/Seedance behaviors, but bodies and prices use the actual row ID', () => {
  const privateUrl = 'https://media.example/private-h3-photo';
  const h3 = { ...structuredClone(legacy.data.find(r => r.model_name === 'minimax-h3')), model_name: 'alias-h3',
    media_capabilities: { version: 1, kind: 'video', adapter: 'builtin', profile: 'minimax-h3' } };
  h3.video_pricing['768P'] = 0.2;
  const seed = { model_name: 'alias-flash', video_pricing: { '720p': 0.1234567 }, media_capabilities: {
    version: 1, kind: 'video', adapter: 'builtin', profile: 'seedance-2-5-flash',
  } };
  const c = catalog(h3, seed);
  assert.equal(resolveMediaAdapter(c, 'video', 'alias-h3').profile, 'minimax-h3');
  const h = body(c, 'video', 'alias-h3', { firstFrame: privateUrl });
  assert.equal(h.model, 'alias-h3'); assert.equal(h.content[1].role, 'first_frame');
  const hquote = estimateCost(c, 'alias-h3', { firstFrame: privateUrl });
  assert.equal(hquote.estimate, 0.865); assert.doesNotMatch(JSON.stringify(hquote), /private-h3-photo/);
  const s = body(c, 'video', 'alias-flash', { quality: 'high', seconds: 30, generateAudio: false });
  assert.deepEqual(s, { model: 'alias-flash', prompt: 'fixture', duration: 30, resolution: '720p', generate_audio: false });
  assert.equal(estimateCost(c, 'alias-flash', { quality: 'high', seconds: 30 }).estimate, 3.703702);
});

test('Seedance Flash reference-video estimates never masquerade as output-only budgets', () => {
  const profile = 'seedance-2-5-flash';
  const entry = { model_name: profile, video_pricing: { '720p': 1.291472 } };
  const reference = 'https://media.example/private-reference-video';
  for (const [name, c] of [[profile, parseCatalog({ data: [entry] })], ['flash-alias', catalog({ ...entry, model_name: 'flash-alias',
    media_capabilities: { version: 1, kind: 'video', adapter: 'builtin', profile } })]]) {
    assert.ok(estimateCost(c, name, { seconds: 5 }).estimate > 0);
    const result = estimateCost(c, name, { seconds: 5, referenceVideos: [reference] });
    assert.equal(result.estimate, null); assert.match(result.note, /reference.video.*reserv/i);
    assert.equal(result.settings.reference_video_count, 1);
    assert.doesNotMatch(JSON.stringify(result), /private-reference-video/);
  }
});

test('one Muse image_url and an empty reference_images array are compatible in either order', () => {
  const row = video(), url = 'https://media.example/muse.png'; row.model_name = 'muse-video-ext';
  const c = catalog(row);
  for (const opts of [{ imageUrl: url, referenceImages: [] }, { referenceImages: [], imageUrl: url }]) {
    assert.deepEqual(body(c, 'video', row.model_name, opts).image_urls, [url]);
    assert.equal(estimateCost(c, row.model_name, opts).settings.reference_image_count, 1);
  }
});

test('a declared flat image budget cannot hide tier charges or unrepresented pricing dimensions', () => {
  const row = image(), id = row.model_name;
  row.model_price = 0.12; row.image_tier_ratios = { 'quality:high': 18, 'resolution:4k': 3.4 };
  row.media_capabilities.parameters.quality = parameter('enum', 'quality', { values: ['low', 'high'], default: 'high' });
  row.media_capabilities.parameters.resolution = parameter('enum', 'resolution', { values: ['1k', '4k'], default: '4k' });
  const c = catalog(row);
  assert.equal(estimateCost(c, id).estimate, 7.344);
  function blocked() {
    assert.equal(estimateCost(c, id).estimate, null);
    assert.throws(() => body(c, 'image', id), /price/);
  }
  row.media_capabilities.billing = 'per_image'; blocked();
  row.media_capabilities.billing = 'image_tiers';
  row.image_tier_ratios['speed:fast'] = 2; blocked(); delete row.image_tier_ratios['speed:fast'];
  row.image_pricing = { '1K': 0.12, '4K': 0.75 }; blocked();
  row.image_pricing['4K'] = 0.408;
  assert.equal(estimateCost(c, id).estimate, 7.344);
  delete row.image_pricing;
  delete row.media_capabilities.parameters.resolution; blocked();
});

test('unsafe and future descriptors stay visible for upgrades and cannot select a route or fall back', () => {
  for (const change of [
    cap => { cap.version = 2; }, cap => { cap.adapter = 'rpc'; }, cap => { cap.path = '/v1/elsewhere'; },
    cap => { cap.auth = 'replace'; }, cap => { cap.parameters.seconds.field = 'headers'; },
    cap => { cap.parameters.seconds.field = 'n'; }, cap => { cap.parameters.count = parameter('integer', 'n'); },
    cap => { cap.parameters.seconds.default = 100; }, cap => { cap.parameters.seconds.max = 601; },
    cap => { cap.parameters.reference_images.max_bytes = 32 * 1024 * 1024 + 1; },
    cap => { cap.parameters.quality = parameter('enum', 'quality', { values: ['ok', 'https://evil.invalid'] }); },
    cap => { cap.parameters.aspect.values = Array.from({ length: 65 }, (_, i) => `v${i}`); },
    cap => { cap.parameters.quality = parameter('enum', 'quality', { values: ['constructor'] }); },
    cap => { Object.assign(cap.parameters, { constructor: {} }); },
    cap => { Object.defineProperty(cap.parameters, '__proto__', { value: {}, enumerable: true }); },
    cap => { cap.parameters.seconds = Object.create(cap.parameters.seconds); },
    cap => { cap.parameters.seconds.eval = 'fixture'; },
    cap => { delete cap.parameters; delete cap.billing; cap.adapter = 'builtin'; cap.profile = 'toString'; },
  ]) {
    const row = video(); row.model_name = 'muse-video-ext'; change(row.media_capabilities);
    const c = catalog(row), [listed] = listCatalogModels(c);
    assert.equal(listed.status, 'upgrade-required'); assert.equal(listed.generatable, false);
    assert.throws(() => resolveMediaAdapter(c, 'video', row.model_name), /upgrade-required/);
    assert.equal(estimateCost(c, row.model_name).estimate, null);
  }
  for (const marker of [0, null, '1', 2]) {
    const c = parseCatalog({ data: [video()], media_capability_version: marker });
    assert.equal(listCatalogModels(c)[0].status, 'upgrade-required');
    assert.throws(() => resolveMediaAdapter(c, 'video', 'unseen-video'), /upgrade-required/);
  }
});
