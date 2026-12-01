// Deliberately absent from the client's built-in model registry.
module.exports = function contractCatalog(revision = 1) {
  const video = {
    model_name: 'catalog-only-video', enable_groups: ['default'], supported_endpoint_types: ['openai-video'],
    video_pricing: { '540p': revision === 1 ? 0.032 : 0.04 },
    media_capabilities: {
      version: 1, kind: 'video', adapter: 'video-task', billing: 'per_second',
      parameters: {
        seconds: { field: 'duration', type: 'integer', min: 2, max: revision === 1 ? 8 : 6, default: revision === 1 ? 3 : 4 },
        resolution: { field: 'resolution', type: 'enum', values: ['540p'], default: '540p' },
        aspect: { field: 'aspect_ratio', type: 'enum', values: ['2:1', '1:1'] },
      },
    },
  };
  const image = {
    model_name: 'catalog-only-image', enable_groups: ['default'], supported_endpoint_types: ['image-generation'], model_price: 0.18,
    media_capabilities: {
      version: 1, kind: 'image', adapter: 'image-task', billing: 'per_image',
      parameters: { count: { field: 'n', type: 'integer', min: 1, max: 4, default: 1 } },
    },
  };
  const future = {
    model_name: 'catalog-future-video', enable_groups: ['default'], supported_endpoint_types: ['openai-video'],
    media_capabilities: { version: 2, kind: 'video', adapter: 'future-video-task' },
  };
  const unlisted = { model_name: 'muse-video-ext', enable_groups: ['default'], supported_endpoint_types: ['openai-video'] };
  return { success: true, media_capability_version: 1, data: revision < 3 ? [video, image, future, unlisted] : [image, future, unlisted] };
};
