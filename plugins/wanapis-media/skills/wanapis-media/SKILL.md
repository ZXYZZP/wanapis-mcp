---
name: wanapis-media
description: Generate and edit images and video through WanAPIs, including Muse Video 2, Seedance 2.6, Kling v4, Happywan, Flux 3.1 Image, GPT Image 2.5/2.6, MiniMax H3 with multi-image/frame/video/audio references, authenticated temporary media, local uploads, 2K regeneration and standalone prompt optimization. Use for model discovery, budget estimates, async polling, billing and media downloads. Covers WanAPI onboarding via MCP or wanapi-agent, human-confirmed checkout and HTTP 402 recovery.
license: MIT
---

# WanAPIs image and video generation

Use the dependency-free CLI `node scripts/wanapis.mjs --help`. Generation and task
queries require `WANAPIS_API_KEY` or `WANAPI_API_KEY`. Public model listing and
estimates use the unauthenticated pricing feed. For [WanAPI Global](https://wanapi.ai),
set `WANAPIS_BASE_URL=https://api.wanapi.ai/v1` or use `WANAPI_BASE_URL`.
Omitting both URLs selects [China Mainland](https://wanapis.com) at
`https://api.wanapis.com`. Each nonempty `WANAPIS_*` value takes precedence
over its `WANAPI_*` alias. Use a key from the selected site.

## Account setup and top-ups with @wanapis/mcp

Start MCP without a preconfigured API key using
`npx -y --package=@wanapis/mcp wanapis-mcp`. The profile tools below
are available where the Agent API is enabled. The bundled media script
and `wanapis_*` tools still use their own environment credentials.

| MCP entry | When to use it |
|---|---|
| Resource `wanapi://docs/onboarding-guide` | Read the offline setup steps and site-specific tiers. |
| Resource `wanapi://docs/http-402-protocol` | Check the OpenAI and Anthropic envelopes and 403 fallback. |
| Prompt `bootstrap_wanapi` | Supply `site` and optionally a fresh `profile`. |
| Prompt `handle_insufficient_balance` | Supply the original `profile` and any existing `order_id`. |

- Use `provision_api_key` with `site` (`global` or `cn`) and a fresh local
  `profile` to open an account and verify the key. Keep using that profile.
  If verification fails, use `list_models` to retry discovery. Missing public
  prices are unknown. Set `include_pricing: false` to skip the price lookup.
- When the user requests a top-up, call `create_topup` with the profile and
  chosen tier. Send USD cents (510, 1050, 1950) for Global or CNY fen
  (1000, 3000, 5000) for mainland. Show the returned link and mainland
  QR image in chat. Prefer `qr_ascii` in terminals.
- **Only the human confirms payment at the hosted checkout.** Never request
  or fill in card details, confirm payment, or charge automatically.
  Use `check_payment_status` with the same profile and `order_id` for one
  check. Respect `Retry-After` (`retry_after_seconds`), otherwise wait 3, 6,
  12 and then 15 seconds between checks. Stop on `paid`, `expired` or `failed`.
  Never create a replacement order automatically.
- Resume only on `paid` with `can_resume=true`. The human claims the account
  from the checkout email. Show `account_claim_url` for help or resend.
  Never request the emailed link or wait for claiming to resume an authorized task.

Temporary credentials stay in MCP session memory by default. Keep the session
alive through payment. The host can opt into AES-256-GCM encrypted storage
with `WANAPIS_PROFILES_PATH` and `WANAPIS_PROFILE_ENCRYPTION_KEY`. Never echo
credentials in chat or ask the user to paste them. Retry a disconnected
creation with the same profile and arguments.

### Shell-only onboarding

Use `wanapi-agent` from `@wanapis/mcp` for profile operations. It is separate
from this Skill's `scripts/wanapis.mjs`. Run `wanapi-agent guide --site all`
offline or add `--format json`. For separate CLI calls the host must supply
both storage variables above, with a private directory (0700), encrypted file
(0600) and the same 32-byte hex key. Without them, use the in-memory MCP flow.

Run each command separately, use the human's chosen tier and set `ORDER_ID`
from the returned `order_id`. For mainland use `--site cn` and a CNY tier.

```sh
wanapi-agent onboard --site global --profile demo --json
wanapi-agent models --profile demo --json
wanapi-agent topup --profile demo --amount 510 --currency USD
wanapi-agent status --profile demo --order "$ORDER_ID" --watch --max-wait 300 --json
```

Omit `--watch` for a single check. Exit 2 means still pending. Keep the
order ID for later. Exit 0 means inspect the returned state before resuming.
With `X-WanAPI-Payment: v0`, reuse a validated HTTP 402 `error.payment` order.
Never infer an order from a 403 alone. After credit, retry at most once and
only when the gateway rejected the original request before sending it upstream.
Never replay a submitted job, started stream or request with uncertain delivery.

## Estimate before generation

Show the budget and obtain the user's spending approval before submitting a paid
request, unless that spend is already authorized. Do not submit generation merely
to discover parameters or availability.

```sh
node scripts/wanapis.mjs models
node scripts/wanapis.mjs estimate --model minimax-h3 --seconds 4 --resolution 768P --context-ir-enabled false
```

Estimates use CNY and `--group-ratio 1` by default. That multiplier is a user
assumption, not the key's actual routing group, and does not alter generation.
H3 includes duration/priority multipliers and the optional IR fee. Image 2.5 tier
prices are precharges: reference images, dimensions and prompt content can raise
actual usage and cause an additional debit on completion. Do not promise a final
invoice from an estimate; inspect `chargedCny` and usage logs after completion.

## Muse Video

`muse-video-ext` produces a 720p MP4 with sound for 2–10 seconds. `muse-video-2`
produces 720p video for 4–30 seconds and accepts up to 20 reference images, 5
reference videos, and 5 audio clips, with at most 20 reference items combined.
Use `@Image1`, `@Image2`, and `@Audio1` in the prompt when referring to those
inputs. Local paths are uploaded automatically through the authenticated
temporary media gateway.

```sh
node scripts/wanapis.mjs video "@Image1 turns toward @Audio1" \
  --model muse-video-2 --seconds 4 --reference-image ./character.png \
  --reference-audio ./rain.wav --out ./muse2.mp4
```

## Choosing a model and reference source

Run `node scripts/wanapis.mjs models` and use the exact ID of a
`generatable: true` entry. See [model limits](reference/models.md) for aspect
ratios and reference counts. Four additions accept local paths via `POST /v1/media`.

- `gemini-omni-1.2-flash` accepts 3–15 seconds at `720p`, `1080p` or `4k`.
  Up to 10 images and 3 videos; pair every request using `--reference-video` with at least one `--reference-image`.
- `minimax-h3-normal` accepts 5–15 seconds at `480p`, `768p` or `1080p`, up to 4 images and 1 video, and an
  optional `--seed` (`0`–`4294967295`). Omit `--generate-audio` and `--reference-audio` for both videos.
- `muse-image-2` accepts up to 10 images. `grok-imagine-image-2.0` accepts up to
  5 and requires a reference image for `--aspect auto`. Both use `--aspect`.
  Omit `--resolution`, `--size` and `--count`.

```sh
node scripts/wanapis.mjs image "Paint this scene at dusk" --model muse-image-2 \
  --reference-image ./scene.png --aspect 16:9 --out ./dusk.png
```

Use publicly reachable URLs without embedded credentials for reference media,
including `wan3.0-video` when listed. Localhost, private IP addresses and link-local
addresses fail validation. Use inline images or local files only where supported.

**Use public HTTPS URLs only** for references with `pixverse-v7`, `flux-3.1-video`,
`Bach-1.0-Pro-Film`, `Bach-1.0-Pro-Ads`, `hy-image-v3.5-preview`, `mai-image-2.7`
and `mai-image-2.7-flash`. Keep the Bach IDs case-sensitive. For `pixverse-v7`,
use lowercase `--resolution 2k`. Audio defaults to off. Authenticated `/v1/media`
URLs cannot be used as public references.

`kling-v4-long-image` also requires public HTTPS references. It is **direct API
only**. Supply `skill` and omit `size` and `aspect_ratio`. Skip MCP and CLI generation
for this model.

## Temporary media and privacy

`upload` works for all temporary-media video models
(`gemini-omni-1.2-flash`, `minimax-h3-normal`, `muse-video-2`,
`seedance-2.6`, `seedance-2.6-flash`, their beta variants,
`seedance-2.5`, `seedance-2-5-flash`, `seedance-2.0`, `seedance-2.0-fast`,
`seedance-2.0-mini`, `kling-v4`, `kling-v4-flash`, `kling-v4.5-preview`,
`happywan`, `happywan-prime`, `happywan-beta`) and image models
(`muse-image-2`, `grok-imagine-image-2.0`, `kling-image-v4`, `flux-3.1-image`, `minimax-h3-image`,
`minimax-h3-image-highspeed`, `mj-v9`, `seedream-5-5-beta`).
`minimax-h3` stays on `POST /v1/videos/assets` and returns an `asset_id`.

```sh
node scripts/wanapis.mjs upload ./character.png --media-type image --model muse-video-2
node scripts/wanapis.mjs verify-media media_0123456789abcdef0123456789abcdef
node scripts/wanapis.mjs delete-media media_0123456789abcdef0123456789abcdef
```

`POST /v1/media` returns an owner-authenticated gateway URL with a six-hour
default TTL. `GET` and `HEAD /v1/media/<id>` verify readiness for `$0` and require
the owner's Bearer key. `DELETE /v1/media/<id>` revokes the handle immediately.
Unauthenticated access to the URL returns `401`. The file is relayed to temporary
upstream inference storage while processing, so do not use this feature for
sensitive material that should never leave WanAPI's processing boundary.

## GPT Image 2.5 / 2.6

All variants are asynchronous. Quality and resolution are independent, with
explicit defaults of low / 1k / one image. Repeat `--reference-image` for editing.
Use publicly reachable image URLs for these GPT Image variants.

## MiniMax H3

`minimax-h3` uses native resolution. Defaults are 4 seconds /
768P / 9:16 / fast off / IR on. It accepts up to 9 images including frame roles,
up to 3 reference videos and 3 audio clips. Local H3 files use `asset_id` handles
from `POST /v1/videos/assets`. H3 handles are rejected by non-H3 models.

## Seedance, Kling, and Happywan

Seedance 2.6 and 2.6 Flash use native resolution. The standard 2.6 model supports
720p / 1080p / 4k, Flash supports 720p / 1080p, and both accept 4–30 seconds.
The beta variants are also available. Seedance 2.5 / 2.5 Flash / 2.0 / 2.0-fast /
2.0-mini use their documented quality mapping. Kling v4, Kling v4 Flash, Kling
v4.5 Preview, and Happywan variants accept image, video, and audio references.
All local paths for these models are uploaded automatically before submission.

## Async tasks and files

Video is always asynchronous. Image models marked async are polled in the same way.
If polling is interrupted, recover the existing task with `task <task_id>` instead
of submitting another paid generation. Use `--out` to save a local file before
the link expires. Gateway image and video links at `/api/task-media/<task_id>`
and `/v1/videos/<task_id>/content` require authentication. A browser can return
401. The CLI uses the configured official gateway for matching official task
links and refuses authenticated redirects. Never send the key to a CDN.

Cancelling the client does not cancel upstream work or its charge. Do not retry a
slow submission unless the original request is known to have failed before it was
accepted.
