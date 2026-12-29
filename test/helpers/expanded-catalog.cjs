// Synthetic rates and v1 descriptors for the December 29 catalog. No live requests.
const aspect = (values) => ({ type: 'enum', field: 'aspect_ratio', values });
const images = (max, field = 'reference_images') => ({ type: 'images', field, max });
function video(model_name, resolutions, parameters = {}) {
  return {
    model_name, video_pricing: Object.fromEntries(resolutions.map((r, i) => [r, (i + 1) / 10])),
    media_capabilities: { version: 1, kind: 'video', adapter: 'video-task', billing: 'per_second', parameters: {
      seconds: { type: 'integer', field: 'duration', min: 3, max: 15, default: 5 },
      resolution: { type: 'enum', field: 'resolution', values: resolutions, default: resolutions[0] },
      aspect: aspect(['16:9', '9:16']), reference_images: images(2), ...parameters,
    } },
  };
}
function image(model_name, parameters = {}) {
  return {
    model_name, model_price: 0.15, media_capabilities: {
      version: 1, kind: 'image', adapter: 'image-task', billing: 'per_image',
      parameters: { reference_images: images(1), ...parameters },
    },
  };
}

module.exports = () => ({
  success: true, media_capability_version: 1,
  data: [
    video('gemini-omni-1.2-flash', ['720p', '1080p', '4k'], {
      reference_images: images(10, 'reference_images'),
    }),
    video('minimax-h3-normal', ['768p', '480p', '1080p'], {
      seconds: { type: 'integer', field: 'duration', min: 5, max: 15, default: 6 },
      aspect: aspect(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']),
      reference_images: images(4, 'reference_images'),
    }),
    image('muse-image-2', {
      aspect: aspect(['auto', '1:1', '16:9', '9:16', '4:3', '3:4']), reference_images: images(10, 'image_urls'),
    }),
    image('grok-imagine-image-2.0', {
      aspect: aspect(['auto', '1:1', '2:3', '3:2', '16:9', '9:16']), reference_images: images(5, 'image_urls'),
    }),
    video('pixverse-v7', ['720p', '1080p', '2k'], {
      generate_audio: { type: 'boolean', field: 'audio', values: [false, true], default: false },
    }),
    video('flux-3.1-video', ['720p']),
    video('Bach-1.0-Pro-Film', ['1080p']),
    video('Bach-1.0-Pro-Ads', ['1080p']),
    image('hy-image-v3.5-preview'), image('mai-image-2.7'), image('mai-image-2.7-flash'),
    { model_name: 'kling-v4-long-image', model_price: 0.2 },
  ],
});
