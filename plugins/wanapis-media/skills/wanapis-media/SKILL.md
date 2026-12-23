---
name: wanapis-media
description: Generate and edit images and video through WanAPIs, including GPT Image 2.5 Flare/Sunburst, MiniMax H3 with multi-image/frame/video/audio references, local uploads, 2K regeneration and standalone prompt optimization, plus Seedance, Veo, Kling, Midjourney, Seedream and Nano Banana. Use for model discovery, budget estimates, async polling, billing and media downloads. Covers WanAPI onboarding via MCP or wanapi-agent, human-confirmed checkout and HTTP 402 recovery.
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

`muse-video-ext` produces a 720p MP4 with sound. Choose 2–10 whole seconds, default 10. For image guidance, repeat `--reference-image` for up to nine public image URLs, image data URIs or base64 images totaling at most 11 MiB. Omit `--aspect` for automatic framing.

```sh
node scripts/wanapis.mjs estimate --model muse-video-ext --seconds 2
node scripts/wanapis.mjs video "A red toy car rolls across a table" --model muse-video-ext --seconds 2 --aspect 16:9 --out muse.mp4
```

## GPT Image 2.5 / 2.6

All variants are asynchronous: `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`,
`gpt-image-2.6-flare`, or `gpt-image-2.6-sunburst`. Quality and resolution are
independent; defaults are explicitly **low / 1k / one image**.

```sh
node scripts/wanapis.mjs image "a plain ceramic mug on a table" \
  --model gpt-image-2.5-flare --quality low --resolution 1k --count 1 \
  --aspect 1:1 --out ./mug.png
```

- `--quality`: low / medium / high / xhigh / max.
- `--resolution`: 1k / 2k / 4k. Higher quality and resolution multiply the budget.
- `--count`: a positive integer, mapped to `n`; no undocumented maximum is assumed.
- Repeat `--reference-image <public URL>` for editing inputs. References contribute
  to actual usage. Use `--size` or `--aspect` without conflicting values.
- Do not omit quality in raw upstream requests and assume it means low: the service
  may select an automatic tier. This CLI explicitly supplies its documented defaults.

## MiniMax H3

H3 uses native resolution rather than generic `quality`. Defaults are **4 seconds /
768P / 9:16 / fast off / IR on**.

```sh
node scripts/wanapis.mjs video "a paper plane glides over a field" \
  --model minimax-h3 --resolution 768P --seconds 4 --ratio 16:9 \
  --fast-mode false --context-ir-enabled false --out ./clip.mp4
```

Resolution: 480p / 768P / 1080p / 2K. Duration: integer 4–30 seconds, but 2K permits
at most 15 seconds. Ratios: 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16.

H3 accepts up to 9 images (reference images plus one `first_frame` and one
`last_frame`), up to 3 reference videos and up to 3 audio clips. Repeat
`--reference-image`, `--reference-video` and `--reference-audio`; use
`--first-frame` / `--last-frame` for explicit frame roles. A value may be a public
URL, a data URI, an existing `asset_id`, or a local file path — local files are
uploaded once and replaced by an opaque asset ID, and the remaining uploads bind to
the same account. `--image <...>` remains the legacy single-image form.

```sh
node scripts/wanapis.mjs upload ./motion.mp4 --media-type video
node scripts/wanapis.mjs video "the same character walks into the rain" \
  --model minimax-h3 --reference-image ./character.png --reference-video ./motion.mp4 \
  --reference-audio ./rain.mp3 --resolution 768P --seconds 4
```

`--fast-mode true` doubles the output and billable reference-material components;
clips from 16 seconds double the entire video component. IR is a separate fee per
request and is not doubled. First five images and audio have no material fee;
extra images and reference-video seconds are billed. The service reserves the
maximum input allowance before submission and refunds the difference after
verified usage. `pending_usage` means the reservation is not yet the final charge.

### Regeneration and prompt optimization

2K regeneration starts from one of your successful 768P H3 originals. Content mode
requires the original final prompt and every original reference material, unchanged;
source mode is available only when the task's eligibility lists it.

```sh
node scripts/wanapis.mjs regenerate <source_task_id> --mode content \
  --prompt "<original final prompt>" --reference-image ./original.png --out ./regen.mp4
node scripts/wanapis.mjs optimize "make it cinematic" --seconds 4 --ratio 16:9
```

`optimize` is a text task (check it with `task <id> --kind prompt`), not a video. When
using its text for a video, pass `--context-ir-enabled false` to avoid another IR fee.
Regeneration and optimization are separate paid requests; the original generation
remains billed.

## Seedance

`seedance-2.6` (720p / 1080p / 4k) and `seedance-2.6-flash` (720p / 1080p) are discovered
directly from the gateway catalog (`models --kind video`). Pass `--resolution` (not
`--quality`), `--seconds` 4–30 (default 5), `--aspect` (default `adaptive`),
`--generate-audio true|false`, and public HTTPS `--reference-image` URLs (up to 16 for
`seedance-2.6` via MCP/Skill, up to 10 for `seedance-2.6-flash`; upload local files with
`POST /v1/media` first). Reservations settle to actual usage on completion.

```sh
node scripts/wanapis.mjs video "mist drifting over terraced rice fields at dawn" \
  --model seedance-2.6-flash --resolution 720p --seconds 4 --aspect 16:9 --out ./clip.mp4
```

Seedance 2.5 Flash / 2.5 / 2.0 / 2.0-fast / 2.0-mini accept the same media shape,
but their upstreams only fetch public URLs. Local files are uploaded to the
gateway's temporary media relay and replaced with a signed URL before submission.

```sh
node scripts/wanapis.mjs video "the character turns toward the camera" \
  --model seedance-2.0-mini --quality low --seconds 5 --aspect 16:9 \
  --reference-image ./character.png --first-frame ./opening.png \
  --last-frame ./ending.png --generate-audio true --out ./clip.mp4
```

`--quality` maps to 480p / 720p / 1080p (`seedance-2-5-flash` supports 480p / 720p,
up to 30 seconds, and up to 10 images / 5 videos / 5 audio clips; other Seedance
models support 4–15 seconds and up to 9 images / 3 videos / 3 audio clips). Video/audio
references cannot be combined with first/last frames. Uploaded URLs expire after
about six hours; upload again for a much later task. H3 `asset_id`s are not
accepted by Seedance.

## Existing adapters

Run `node scripts/wanapis.mjs models --kind video` or `--kind image` for the gateway's current model IDs, defaults, limits and prices. Select a `generatable: true` entry. The CLI reads the catalog again before submitting or estimating. New models using a supported protocol appear automatically. An `upgrade-required` entry needs a newer client. On older gateways, the CLI uses its compatibility profiles for known models still in the catalog.

```sh
node scripts/wanapis.mjs image "a red apple" --model gpt-image-2 --quality low --out apple.png
node scripts/wanapis.mjs video "a paper plane" --model seedance-2.0-mini --quality low --seconds 5 --out clip.mp4
```

## Async tasks and files

The CLI submits once, polls, and optionally downloads. If polling is interrupted,
recover the existing task rather than submitting another paid generation:

```sh
node scripts/wanapis.mjs task <task_id> --kind video --out ./clip.mp4
```

Video URLs require authentication; image CDN URLs may be public. Use `--out` to
keep a file, because result URLs expire with the upstream result. H3 `--reference-*`
and `--first-frame`/`--last-frame` accept local paths (uploaded automatically) as
well as public URLs or existing asset IDs. Seedance also accepts local paths; the
CLI uploads them to the gateway's temporary relay and uses the signed URL. H3
uploads return an `asset_id` for reuse; Seedance URLs expire after about six hours,
so upload again rather than reusing an expired link. Uploading is free.

Cancelling the client does not cancel upstream work or its charge. Do not retry a
slow submission to make it faster. A failed or unknown submission needs inspection
before another paid request; respect the user's existing spend authorization.
