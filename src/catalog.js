import { IMAGE_MODELS, VIDEO_MODELS, PUBLIC_HTTPS_MODELS, modelCapabilities, supportsTemporaryMediaUpload } from './models.js';
import { resolveMediaAdapter } from './media-contract.js';

/** The marker's *presence* is authoritative: malformed/new versions never fall back to local adapters. */
export function parseCatalog(payload) {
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

export function listCatalogModels(catalog, kind = 'all') {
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
