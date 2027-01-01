import { validateReferenceUrl } from './media-urls.js';

/** Verified adapters: a catalog entry alone does not establish its request protocol. */
export const QUALITY = {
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

export const VIDEO_MODELS = {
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

export const IMAGE_MODELS = {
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

export const IMAGE25_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max'];
export const IMAGE25_RESOLUTIONS = ['1k', '2k', '4k'];
export const H3_RESOLUTIONS = ['480p', '768P', '1080p', '2K'];
export const H3_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
export const H3_MAX_IMAGES = 9;
export const H3_MAX_REFERENCE_VIDEOS = 3;
export const H3_MAX_REFERENCE_AUDIO = 3;
export const TEMPORARY_MEDIA_VIDEO_MODELS = [
  'gemini-omni-1.2-flash', 'minimax-h3-normal',
  'muse-video-2', 'seedance-2.6', 'seedance-2.6-flash', 'seedance-2.6-beta',
  'seedance-2.6-flash-beta', 'seedance-2.5', 'seedance-2-5-flash', 'seedance-2.0',
  'seedance-2.0-fast', 'seedance-2.0-mini', 'kling-v4', 'kling-v4-flash',
  'kling-v4.5-preview', 'happywan', 'happywan-prime', 'happywan-beta',
];
export const TEMPORARY_MEDIA_IMAGE_MODELS = [
  'muse-image-2', 'grok-imagine-image-2.0',
  'kling-image-v4', 'flux-3.1-image', 'minimax-h3-image',
  'minimax-h3-image-highspeed', 'mj-v9', 'seedream-5-5-beta',
];
const TEMPORARY_MEDIA_MODELS = new Set([...TEMPORARY_MEDIA_VIDEO_MODELS, ...TEMPORARY_MEDIA_IMAGE_MODELS]);
export function supportsTemporaryMediaUpload(model) {
  return typeof model === 'string' && TEMPORARY_MEDIA_MODELS.has(model);
}

// An owner-authenticated gateway URL cannot serve as a public reference.
export const PUBLIC_HTTPS_MODELS = new Set([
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
export function validateTemporaryMediaOptions(model, options) {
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
export function normalizeImageOptions(model, options = {}) {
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

export function normalizeVideoOptions(model, options = {}) {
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

export function buildVideoBody(model, options = {}) {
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

export function buildRegenerationBody(options = {}) {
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

export function buildPromptOptimizationBody(options = {}) {
  text(options.prompt, 'prompt');
  const seconds = options.seconds === undefined ? 4 : positiveInteger(options.seconds, 'seconds');
  if (seconds < 4 || seconds > 15) throw new Error('prompt optimization seconds must be 4–15');
  const ratio = choice(options.ratio ?? '9:16', H3_RATIOS, 'ratio');
  return { model: 'minimax-h3', content: [{ type: 'text', text: options.prompt }], duration: seconds, ratio };
}

export function buildImageBody(model, options = {}) {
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

export function submitPath(kind, model) {
  if (kind === 'video') return '/v1/video/generations';
  return IMAGE_MODELS[model]?.async ? '/v1/images/tasks' : '/v1/images/generations';
}

export function modelCapabilities(model) {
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
