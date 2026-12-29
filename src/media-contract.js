import { IMAGE_MODELS, VIDEO_MODELS, PUBLIC_HTTPS_MODELS, buildImageBody, buildVideoBody, submitPath, supportsTemporaryMediaUpload, validateTemporaryMediaOptions } from './models.js';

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

export function resolveMediaAdapter(catalog, kind, model) {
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
      let url;
      if (ref.length <= 8192 && !/[\s\\]/.test(ref)) { try { url = new URL(ref); } catch {} }
      if (publicOnly && url && (/^\/v1\/media(?:\/|$)/.test(url.pathname) ||
          /^(?:localhost\.?$|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|\[::1\]$)/i.test(url.hostname))) {
        throw new Error(`${model} requires public HTTPS references`);
      }
      if (!url?.hostname || url.username || url.password) throw new Error('Invalid reference image URL');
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
export function normalizeCatalogOptions(resolved, options = {}) {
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
      settings[name] = value;
    } else {
      settings[name] = value;
    }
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
export function product(...values) {
  return values.map(mediaDecimal).reduce((a, b) => ({ units: a.units * b.units, scale: a.scale + b.scale }), { units: 1n, scale: 0 });
}
export function sum(a, b) {
  a = mediaDecimal(a); b = mediaDecimal(b);
  const scale = Math.max(a.scale, b.scale);
  return { units: a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale), scale };
}
export function mediaQuoteQuota(...factors) {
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
export function catalogQuote(resolved, settings, groupRatio) {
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

export function buildCatalogBody(resolved, model, options = {}) {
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
