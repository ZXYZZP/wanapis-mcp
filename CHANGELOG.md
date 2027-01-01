# Changelog

## 0.3.3 — 2027-01-02

- Download authenticated gateway results through the configured API origin when the task ID and route match. Keep CDN downloads free of API credentials and block authenticated redirects.
- Reject local and private reference addresses before submission. Supported uploads and inline image inputs remain available.
- Keep signed URLs out of download errors and explain how to retry a download using the existing task. The standalone Skill and Codex plugin include the same fixes.

## 0.3.2 — 2026-12-30

- Add 12 media models across catalog discovery, cost estimation, MCP tools and the standalone Skill (`skills/wanapis-media.zip`), keeping the exact 12 MCP tools:
  - 6 video models: `gemini-omni-1.2-flash` (`720p`/`1080p`/`4k`), `minimax-h3-normal` (`480p`/`768p`/`1080p`), `pixverse-v7` (`480p`/`720p`/`1080p`/`2k`), `flux-3.1-video` (`720p`/`1080p`/`2k`/`4k`), `Bach-1.0-Pro-Film` and `Bach-1.0-Pro-Ads` (`480p`/`1080p`/`4k`).
  - 6 async image models: `muse-image-2`, `grok-imagine-image-2.0`, `hy-image-v3.5-preview` (`1K`/`2K`/`4K`), `mai-image-2.7` (`1K`/`2K`), `mai-image-2.7-flash` (`1K`/`2K`), plus REST direct-API documentation for 8-tier `kling-v4-long-image`.
- Enable owner-authenticated temporary media upload (`POST /v1/media`) for `gemini-omni-1.2-flash`, `minimax-h3-normal`, `muse-image-2` and `grok-imagine-image-2.0`, while keeping public HTTP(S) reference URL validation for the 8 URL-reference models (`pixverse-v7`, `flux-3.1-video`, `Bach-1.0-Pro-Film`, `Bach-1.0-Pro-Ads`, `kling-v4-long-image`, `hy-image-v3.5-preview`, `mai-image-2.7`, `mai-image-2.7-flash`).
- Enforce pre-upload reference image/video count caps and uint32 `seed` validation before making any network requests.

## 0.3.1 — 2026-12-24

- Expand owner-authenticated temporary media upload (`POST /v1/media`) across all 16 supported video models (including `muse-video-2`, `seedance-2.6*`, `kling-v4*`, `happywan*`) and 6 async image models (`kling-image-v4`, `flux-3.1-image`, `minimax-h3-image*`, `mj-v9`, `seedream-5-5-beta`), while keeping `minimax-h3` on `/v1/videos/assets`.
- Add `$0` readiness verification (`GET /v1/media/{id}`) and immediate gateway revocation (`DELETE /v1/media/{id}`) via `wanapis_upload_media` (`action: "verify" | "delete"`) and standalone `wanapis.mjs` (`verify-media` / `delete-media`), preserving the exact 12 MCP tools.
- Auto-upload local image, video and audio reference files for `muse-video-2` and all supported temporary-media video/image models, sync `skills/wanapis-media.zip`, and document the 6-hour default TTL and upstream temporary retention boundary honestly.

## 0.3.0 — 2026-12-23

- Skill & MCP docs: add `seedance-2.6` (`720p`/`1080p`/`4k`, `4–30s`) and `seedance-2.6-flash` (`720p`/`1080p`, `4–30s`), plus REST notes for flat-rate `seedance-2.6-beta` and `seedance-2.6-flash-beta`. No client update is needed: 0.2.0 discovers, quotes and submits `seedance-2.6` and `seedance-2.6-flash` from the gateway catalog.
- Skill model reference: add `gemini-nano-banana-3-ext` (flat-rate async image, 1K/2K/4K, reference-image editing; the gateway publishes its aspect field as `aspect_ratio`). No client update is needed.
- Skill model reference: add `gemini-nano-banana-3` (async image, 1K/2K/4K, reference-image editing). No client update is needed: 0.2.0 discovers it from the gateway catalog.

## 0.2.0

- Discover and use media models from versioned gateway capabilities. Model IDs, generation defaults, parameter limits and explicit rates can change without an MCP or Skill release.
- Check the catalog before generation and estimates. Unknown protocols require an upgrade, delisted models stop accepting new submissions, and existing task IDs remain queryable. Older gateways use the existing compatibility profiles.

## 0.1.5

- Add Muse Video (`muse-video-ext`) to video generation, live model discovery and budget estimates in MCP and the standalone Skill. Choose 2–10 seconds at 720p with sound and up to nine reference images.
- Preserve quota precision in completed task costs and download the Muse result once through its authenticated gateway URL.

## 0.1.4 — 2026-11-26

- Add asynchronous image adapters for `seedream-5-5` (1K/2K) and `gpt-image-2.6-flare` / `gpt-image-2.6-sunburst` (native `quality` × `resolution` tiers with `image_tier_ratios` precharge estimates).
- Add `seedance-2-5-flash` video adapter (`480p`/`720p`, `4–30s`, up to 10 images / 5 videos / 5 audio clips) and fix per-family quality tier resolution in `estimateCost` so `high` maps to `720p` instead of falling back to `480p`.
- Distinguish direct CDN image URLs (no API key required, expire in ~24h) from gateway proxy URLs (require `Authorization: Bearer` header) in `wanapis_check_task` `media_note`.
- Sync standalone Skill (`wanapis-media.zip`) and model reference with the new adapters.

## 0.1.3 — 2026-11-05

- Seedance: accept the canonical `image_urls` / `image_with_roles` / `video_urls` / `audio_urls` media shape, including first/last frames, up to 9 images, 3 reference videos and 3 audio clips. Local files are uploaded to the owner-authenticated temporary media gateway; H3 `asset_id`s are rejected.
- H3: accept up to 9 images including explicit first/last frames, up to 3 reference videos and 3 reference audio clips. Local media is uploaded once to an opaque `asset_id`; URLs, data URIs and existing assets are passed through. The legacy single `image_url` remains supported.
- Add `wanapis_upload_media`, `wanapis_regenerate_video` (2K source/content modes) and `wanapis_optimize_prompt` (standalone text task). `wanapis_check_task` accepts `kind: "prompt"` and reports billing status, reserved/charged/refunded CNY and prompt text.
- H3 media estimates return a reservation upper bound: extra images after the first five and reference-video seconds at the protocol input bound, with duration/priority multipliers and IR; pending settlement is not displayed as a final charge.
- The standalone Skill CLI gains `upload`, `regenerate`, `optimize`, frame/reference flags, `task --kind prompt` and the same reservation billing output. Help and model reference updated.

## 0.1.2 — 2026-10-31

- Add asynchronous GPT Image 2.5 Flare/Sunburst adapters with independent quality and resolution, image count and reference images. Defaults explicitly use low quality, 1k and one image.
- Add MiniMax H3 with native resolution, ratio, integer duration, single opening-frame image, priority mode and IR options. Defaults use four seconds, 768P, priority off and IR on.
- Estimate the new models using public tier ratios and H3 duration/priority/IR metadata. Show CNY, specifications and the assumed group multiplier; describe image tier amounts as precharges that can increase with actual usage.
- List only current public catalog entries with verified adapters, without sending the API key to the public pricing endpoint. Unknown or incompatible native options fail before any HTTP request.
- Synchronize the standalone Skill from the canonical MCP model/catalog/pricing helpers, extend CLI and protocol regression tests, and parse nested async-image results in the Skill.

## 0.1.1 — 2026-10-31

- Validate each tool's declared input schema before making an HTTP request. Missing required fields, invalid types and unsupported enum values return a tool error.
- Keep completed local image jobs that returned a `job_id` available for repeated checks and download retries until 30 minutes after submission. These jobs remain in memory and do not survive a server restart.
- Extract image URLs from the nested asynchronous task response envelope, including `data.data.data.result.images[].url[]`, so successful image tasks can be downloaded.
- Require MCP SDK 1.30.0 or newer for the schema validator.
