import { IMAGE_MODELS, QUALITY, VIDEO_MODELS, normalizeImageOptions, normalizeVideoOptions } from './models.js';
import { resolveMediaAdapter, normalizeCatalogOptions, catalogQuote, product, sum, mediaQuoteQuota } from './media-contract.js';

const QUOTA_PER_CNY = 500000;
const PRICE_NOTE = 'Public catalog budget with an assumed group multiplier; the API key route and final charge are not established by this estimate.';
const finiteRate = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Validate native parameters before loading a catalog, just as generation does. */
export function normalizeEstimateOptions(model, options = {}) {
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

export function estimateCost(catalog, model, options = {}) {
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
