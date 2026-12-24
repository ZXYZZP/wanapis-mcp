# Model reference

Capabilities and parameters only. Prices change, so use `node scripts/wanapis.mjs models` or `estimate`.

## Video

| Model | Billing | Duration | Notes |
|---|---|---|---|
| `muse-video-2` | per second | 4–30s | 720p, up to 20 images / 5 videos / 5 audio clips, 20 combined; supports `@Image1` and `@Audio1` |
| `muse-video-ext` | per second | 2–10s | 720p with sound and up to nine reference images |
| `seedance-2.6` | per second | 4–30s | 720p / 1080p / 4k, up to 16 images, local temporary upload |
| `seedance-2.6-flash` | per second | 4–30s | 720p / 1080p, up to 10 images, local temporary upload |
| `seedance-2.6-beta` | per second | 4–30s | 2.6 beta, local temporary upload |
| `seedance-2.6-flash-beta` | per second | 4–30s | 2.6 Flash beta, local temporary upload |
| `seedance-2.5` | per second | 4–15s | local temporary upload |
| `seedance-2-5-flash` | per second | 4–30s | 480p / 720p, up to 10 images / 5 videos / 5 audio clips |
| `seedance-2.0` | per second | 4–15s | local temporary upload |
| `seedance-2.0-fast` | per second | 4–15s | local temporary upload |
| `seedance-2.0-mini` | per second | 4–15s | local temporary upload |
| `kling-v4` | per second | model-defined | image, video, and audio references; local temporary upload |
| `kling-v4-flash` | per second | model-defined | image, video, and audio references; local temporary upload |
| `kling-v4.5-preview` | per second | model-defined | image, video, and audio references; local temporary upload |
| `happywan` | per second | model-defined | image, video, and audio references; local temporary upload |
| `happywan-prime` | per second | model-defined | image, video, and audio references; local temporary upload |
| `happywan-beta` | per second | model-defined | image, video, and audio references; local temporary upload |
| `veo3.1-quality` | per call | fixed | 4K with synchronised audio |
| `veo3.1-fast` | per call | fixed | speed tier |
| `veo3.1-lite` | per call | fixed | lower-cost tier |
| `kling-v3` | per second | 3–15s | legacy adapter |
| `kling-v2-6` | per second | 3–15s | legacy adapter |
| `viduq3` | per second | model-defined | legacy adapter |
| `happyhorse-1.0` | per second | model-defined | legacy adapter |
| `grok-video` | per second | fixed 6s | legacy adapter |
| `minimax-h3` | per second + optional IR | 4–30s, 2K ≤15s | separate `POST /v1/videos/assets` workflow |

## Image

| Model | Sync? | Notes |
|---|---|---|
| `kling-image-v4` | async | temporary media upload |
| `flux-3.1-image` | async | temporary media upload |
| `minimax-h3-image` | async | temporary media upload |
| `minimax-h3-image-highspeed` | async | temporary media upload |
| `mj-v9` | async | temporary media upload |
| `seedream-5-5-beta` | async | temporary media upload |
| `gpt-image-2` | sync | direct image response |
| `gpt-image-2-official` | async | image generation task |
| `gpt-image-2.5-flare` | async | independent quality and resolution |
| `gpt-image-2.5-sunburst` | async | editing-focused |
| `gpt-image-2.6-flare` | async | independent quality and resolution |
| `gpt-image-2.6-sunburst` | async | editing-focused |
| `seedream-5-5` | async | 1K / 2K |
| `seedream-5-0-pro` | async | 1K / 2K |
| `seedream-5-0-lite` | async | lightweight tier |
| `seedream-4-5` | async | previous generation |
| `nano-banana-pro` | sync | 1K / 2K / 4K |
| `nano-banana-2` | sync | flash image tier |
| `midjourney` | async | four images per call |

## Temporary media lifecycle

`POST /v1/media` accepts PNG/JPG/WebP up to 30 MiB, MP4/MOV up to 31 MiB, and
MP3/WAV/M4A/AAC up to 15 MiB. The multipart request body cap is 32 MiB. The
response contains an owner-authenticated URL, `status: ready`, and a six-hour
default TTL. `GET` or `HEAD /v1/media/<media_id>` is a `$0` readiness check and
returns `401` without the owner's Bearer key. `DELETE` revokes the handle. Files
are relayed to temporary upstream inference storage during processing.

H3 is intentionally separate. Use `POST /v1/videos/assets`, receive an `asset_id`,
and pass that handle only to H3. Non-H3 temporary-media models reject `asset_*`
values and automatically upload local paths to `/v1/media`.
