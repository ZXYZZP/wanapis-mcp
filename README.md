# @wanapis/mcp

**Zero-login Agent Onboarding + HTTP 402 Hosted Checkout + Multi-modal (Text/Image/Video) in one MCP**

Start without a login or a preconfigured key. [WanAPI](https://wanapi.ai) gives you one prepaid balance across 170+ live text, image and video models. You confirm each top-up at a hosted checkout with Stripe (Global, USD) or Alipay ([China Mainland](https://wanapis.com)). The agent never tops up automatically.

The official npm release `@wanapis/mcp@0.3.3`, maintained by [Portvane Labs](https://portvane.ai), includes **12 tools, 2 offline Resources, 2 offline Prompts** and the `wanapi-agent` CLI. Use MCP to optimize video prompts, generate images and animate stills. For general text generation, use WanAPI's OpenAI-compatible API.

[Pricing](https://wanapi.ai/pricing) · [Multimodal API pricing](https://wanapi.ai/compare/multimodal-api-pricing) · [Agent onboarding](https://wanapi.ai/docs/agent-onboarding) · [HTTP 402 guide](https://wanapi.ai/guides/agent-http-402-payments) · [Service status](https://status.wanapi.ai) · [llms.txt](https://wanapi.ai/llms.txt) · [wanapi-quickstarts](https://github.com/ZXYZZP/wanapi-quickstarts)

## Why this exists

Every image/video model wants different parameters:

| Family | Quality | Aspect | Duration |
|---|---|---|---|
| Seedance 2.6 | `resolution` 720p/1080p/4k | `aspect` via MCP | `seconds` 4–30 |
| Seedance 2.0 | `resolution` 480p/720p/1080p | `size` | `duration` 4–15 |
| Kling v3 | `mode` std/pro/4k | `aspect_ratio` | `duration` 3–15 |
| Veo 3.1 | `resolution` | — | billed per call |
| Midjourney | `--q .25` in the prompt | `--ar 16:9` in the prompt | — |

This server translates shared options (`quality` / `aspect` / `seconds`) for
existing adapters. Models with independent settings expose those settings directly:
GPT Image 2.5 and 2.6 have separate `quality` and `resolution`, and MiniMax H3 has native
`resolution`, duration, priority and IR options.

## Setup

### Start MCP without a key

For onboarding, start the stdio server with **no preconfigured API key**.
The package has two executables, so name the one you want explicitly.

```sh
npx -y --package=@wanapis/mcp wanapis-mcp
```

In an MCP client use `command = "npx"` and
`args = ["-y", "--package=@wanapis/mcp", "wanapis-mcp"]`. Keep the process
running while you use the [profile tools](#account-setup-and-hosted-checkout)
where the Agent API is enabled. These Resources and Prompts work offline.

| MCP entry | Purpose |
|---|---|
| Resource `wanapi://docs/onboarding-guide` | Markdown with both sites, tiers, CLI commands, storage and account claiming. |
| Resource `wanapi://docs/http-402-protocol` | Markdown with `X-WanAPI-Payment: v0`, OpenAI and Anthropic examples, 403 fallback and retry limits. |
| Prompt `bootstrap_wanapi` | Pass `site` (`global` or `cn`) and optionally a fresh `profile` to walk through setup. |
| Prompt `handle_insufficient_balance` | Pass the original `profile` and optional `order_id` to recover without creating a duplicate order. |

### Shell agents and CI

`wanapi-agent` uses only Node built-ins. After installing `@wanapis/mcp`,
run `wanapi-agent --help` or `wanapi-agent --version`. For a one-off invocation
use `npx -y --package=@wanapis/mcp wanapi-agent guide`. From a checkout,
`node src/cli.js guide` runs offline even without installing dependencies.

```sh
wanapi-agent guide --site all --format md
wanapi-agent guide --site cn --format json
```

Each profile command starts a new process, so provision encrypted storage
before onboarding. For a fresh file in a single trusted shell, capture a
new key directly into the environment with tracing disabled.

```sh
set +x
export WANAPIS_PROFILES_PATH="$HOME/.wanapi-agent/profiles.enc"
export WANAPIS_PROFILE_ENCRYPTION_KEY="$(openssl rand -hex 32)"
```

Generate the key **once per new store**. For use across sessions or in CI,
have the host supply the same key securely each time. Never put secrets in
chat, logs, command arguments or a plaintext file. If you cannot keep the
key, use a long-running MCP session with in-memory profiles.

Run each step separately. Choose a tier with the user and set `ORDER_ID`
to the returned `order_id`. Only the human confirms payment.

```sh
wanapi-agent onboard --site global --profile demo --client-name shell --json
wanapi-agent models --profile demo --json
wanapi-agent topup --profile demo --amount 510 --currency USD
wanapi-agent status --profile demo --order "$ORDER_ID" --watch --max-wait 300 --json
```

For mainland use `--site cn` with a new profile and, for example,
`--amount 1000 --currency CNY`. Onboarding also accepts `--email` as an
unverified hint. Use `models --no-pricing` to skip public prices. Add
`--json` to any profile command for one machine-readable result on stdout.
Without `--watch`, status checks once. Exit `0` means a result was returned
(inspect `status` and `can_resume`), `2` means the watch timed out while
pending, and `1` indicates an error on stderr.

### Media credentials

The eight `wanapis_*` media tools and the standalone Skill's
`scripts/wanapis.mjs` use the environment settings below. Creating a profile
does not change those settings or export a key.

Choose a site and use an API key issued by that site. **Set the base URL explicitly
for Global.** The key variable name alone never switches sites.

| Site | Payment | MCP environment |
|---|---|---|
| Global · [wanapi.ai](https://wanapi.ai) | Prepay in USD via Stripe and pay per use | Set `WANAPIS_API_KEY` and `WANAPIS_BASE_URL=https://api.wanapi.ai/v1`. |
| China Mainland · [wanapis.com](https://wanapis.com) | Alipay | Set `WANAPIS_API_KEY`. Omit both base URL variables to keep the default `https://api.wanapis.com` (API endpoint `https://api.wanapis.com/v1`). |

Both the MCP media tools and standalone media CLI accept `WANAPI_API_KEY` and
`WANAPI_BASE_URL` as aliases. For each setting, a nonempty `WANAPIS_*` value
takes precedence over its `WANAPI_*` alias. A trailing `/v1` is optional.

### Claude Code

Export your Global key as `WANAPIS_API_KEY` in your shell, then register the server.

```bash
claude mcp add wanapis --env WANAPIS_BASE_URL=https://api.wanapi.ai/v1 \
  -- npx -y --package=@wanapis/mcp wanapis-mcp
```

### Codex

Export your Global key as `WANAPIS_API_KEY` before starting Codex. Add this
server to `~/.codex/config.toml`.

```toml
[mcp_servers.wanapis]
command = "npx"
args = ["-y", "--package=@wanapis/mcp", "wanapis-mcp"]
env_vars = ["WANAPIS_API_KEY"]
env = { WANAPIS_BASE_URL = "https://api.wanapi.ai/v1" }
```

### Cursor / Windsurf

Add the server to your MCP configuration. Supply `WANAPIS_API_KEY` through
the host's secure environment when you need authenticated media tools.

```json
{
  "mcpServers": {
    "wanapis": {
      "command": "npx",
      "args": ["-y", "--package=@wanapis/mcp", "wanapis-mcp"],
      "env": {
        "WANAPIS_BASE_URL": "https://api.wanapi.ai/v1"
      }
    }
  }
}
```

For China Mainland, use your mainland key and remove the base URL setting
from the examples above. For a self-hosted gateway, supply its URL instead.
Call `wanapis_list_models` to check the selected catalog before spending.
Model discovery and estimates work without a key.

## Tools

| Tool | What it does |
|---|---|
| `wanapis_generate_image` | Async models return a `task_id`. Sync models return URLs or a local `job_id` if still running after 50 seconds. Midjourney returns 4 images per call. |
| `wanapis_generate_video` | Start a video job. Returns `task_id` immediately. H3 and Seedance accept multiple images, frame roles, reference video/audio and local files. |
| `wanapis_upload_media` | Upload, verify, or delete temporary gateway media for supported video/image models, or upload an H3 `asset_id`; free, no task created. |
| `wanapis_regenerate_video` | Create a 2K regeneration from one of your successful 768P H3 tasks (`source` or `content` mode). |
| `wanapis_optimize_prompt` | Standalone H3 prompt optimization: a text task, billed separately. |
| `wanapis_check_task` | Poll a job (`kind`: image, video or prompt). Returns status, progress, billing (`reserved`/`charged`/`refunded` CNY), media URLs or prompt text. Pass `save_dir` to download. |
| `wanapis_estimate_cost` | A budget from public live prices, with explicit settings and an assumed group multiplier. H3 media returns a reservation upper bound. |
| `wanapis_list_models` | Current public catalog entries with verified adapters, native options and prices. |
| `provision_api_key` | Create a profile on `global` or `cn` and verify its key with `GET /v1/models`. Returns account links and `verified`. |
| `list_models` | List the profile's accessible models. Set `include_pricing: false` to skip the anonymous pricing request. |
| `create_topup` | Create a hosted checkout for the selected profile, amount and currency. Returns a validated payment link and mainland QR codes where applicable. |
| `check_payment_status` | Check one `order_id` once using the profile that created it. Returns `pending`, `paid`, `expired` or `failed`. |

### End-to-end IDE workflow: estimate -> generate image -> animate video

In Claude Code, Cursor, Codex or WorkBuddy, send these messages one at a time.
Estimates work without a key. Before generating, configure [media credentials](#media-credentials)
and create an `assets/` directory in your project.

1. **Estimate.** “Call `wanapis_estimate_cost` twice. Price one 16:9
   `gpt-image-2.5-flare` still at `low` quality and `1k` resolution, then a
   4-second 16:9 `seedance-2.6-flash` clip at `720p`. Show both estimates and wait
   for my approval before submitting anything.”
2. **Generate the still.** “Use `wanapis_generate_image` with those settings
   to show a red paper boat on a still pond at dawn. Poll the returned
   `task_id` with `wanapis_check_task` and `kind: "image"`. Set `save_dir` to
   the absolute path of `assets/` and show me the saved image for review.”
3. **Upload the approved image.** “Pass the saved file's `path` to
   `wanapis_upload_media` with `media_type: "image"` and `model: "seedance-2.6-flash"`.
   Keep the owner-authenticated temporary gateway URL.” That uploads to the free
   `POST /v1/media` endpoint (six-hour default TTL, with `$0` `verify` and `delete`
   revocation).
4. **Animate.** “Call `wanapis_generate_video` with `seedance-2.6-flash`,
   `resolution: "720p"`, `seconds: 4` and `aspect: "16:9"`. Put that gateway URL
   in `reference_images`. Let the boat rock gently as ripples spread, keeping
   the camera still.”
5. **Download and check billing.** “Poll the video `task_id` with
   `wanapis_check_task` and `kind: "video"`. Use the same `save_dir` to download
   the clip. Show me the saved path and compare `billing.reservedCny`,
   `billing.chargedCny` and `billing.refundedCny` when available. Flag any
   pending settlement.”

`flux-3.1-image` and `flux-3.1-video` are live for FLUX 3.1 still images and
video. You can also animate approved stills on the same balance with Seedance 2.6,
Kling v4, Muse Video 2, PixVerse V7, Bach 1.0 Pro or MiniMax H3.

### Account setup and hosted checkout

**Only a human can confirm payment at the hosted checkout.** The agent can
open and verify an account, show the checkout and check an order. It never
collects or fills in card details, confirms payment or charges automatically.

1. Call `provision_api_key` with `{"site":"global","profile":"demo"}`. A local
   profile name accepts 1–64 letters, digits, dots, underscores or hyphens.
   Names cannot be overwritten. Optional `client_name` and `email` are sent to
   the gateway. If verification fails, retry `list_models` with the saved profile.
2. Call `list_models` with `{"profile":"demo"}`. Public prices are matched by
   exact model ID. An unavailable quote yields `pricing: null`. Only version 1
   of the public media capability contract is passed through.
3. For a requested top-up, call `create_topup` with
   `{"profile":"demo","amount":510,"currency":"USD"}` for USD 5.10.
   Global accepts 510, 1050 or 1950 US cents. Mainland accepts 1000, 3000
   or 5000 CNY fen. Show the checkout link in chat and include the QR image
   for mainland orders. Prefer `qr_ascii` in a terminal.
4. Pass the same `profile` and the returned `order_id` to `check_payment_status`.
   Respect `Retry-After` (`retry_after_seconds`). Otherwise back off from 3
   to 6, 12 and then 15 seconds. Stop at a terminal state.
   A paid order clears the temporary first-payment proof. A closed checkout
   window alone does not confirm payment.

Resume only when `status=paid` and `can_resume=true`. The human can claim
the account using the single-use link sent to the checkout email. Offer
`account_claim_url` for instructions or resend. Never ask for the email link.

**HTTP 402 recovery.** On supporting gateways, negotiate with
`X-WanAPI-Payment: v0`. Reuse `error.payment.order_id` and show only a
validated `topup_url`. A legacy 403 alone does not establish a payment
order. After confirmed credit, retry the original request at most once and
only if the gateway definitely rejected it before upstream dispatch.
Stop on an ambiguous timeout, a submitted job or another balance error.

**Credential storage.** By default, temporary credentials and retry keys exist
only in the current MCP process. They are never echoed into chat or written
to the OS keychain. Keep that process running through payment. For persistence
across restarts, the host must supply both `WANAPIS_PROFILES_PATH` (a file in
a dedicated private directory) and `WANAPIS_PROFILE_ENCRYPTION_KEY` (32 random
bytes encoded as 64 hex characters). Supply the key separately through the
host's secret configuration. Never paste it into chat. The server encrypts
the complete file with AES-256-GCM and replaces it atomically (directory
`0700`, file `0600`). A path without a valid key fails before onboarding.
After a lost response, retry with the same profile and arguments to reuse
the original operation's idempotency key.

### Models added on 2026-12-29

Eleven of the twelve additions work with the existing generation tools. Check
`wanapis_list_models` for published options and copy model IDs exactly, including
the capital letters in both Bach IDs.

| Model | Reference inputs | Generation options |
|---|---|---|
| `gemini-omni-1.2-flash` | Local files via `/v1/media` or URLs | 3–15 seconds, `720p` / `1080p` / `4k`, `16:9` / `9:16`. Up to 10 images / 3 videos; include `reference_images` whenever you use `reference_videos`. |
| `minimax-h3-normal` | Local files via `/v1/media` or URLs | 5–15 seconds, `480p` / `768p` / `1080p`, `16:9` / `9:16` / `1:1` / `4:3` / `3:4` / `21:9`. Up to 4 images / 1 video; optional `seed` (`0`–`4294967295`). |
| `muse-image-2` | Up to 10 local images via `/v1/media` or URLs | `aspect` accepts `auto`, `1:1`, `16:9`, `9:16`, `4:3`, `3:4`. |
| `grok-imagine-image-2.0` | Up to 5 local images via `/v1/media` or URLs | `aspect` accepts `1:1`, `2:3`, `3:2`, `16:9`, `9:16`. Use `auto` only with reference images. |
| `pixverse-v7` | Public HTTPS URLs only | Use lowercase `2k`. The MCP option `generate_audio` maps to `audio` and defaults to `false`. |
| `flux-3.1-video`, `Bach-1.0-Pro-Film`, `Bach-1.0-Pro-Ads` | Public HTTPS URLs only | Use `wanapis_generate_video` with the published settings. |
| `hy-image-v3.5-preview`, `mai-image-2.7`, `mai-image-2.7-flash` | Public HTTPS URLs only | Use `wanapis_generate_image` with the published settings. |
| `kling-v4-long-image` | Public HTTPS URLs only | **Direct API only.** Supply `skill` and omit both `size` and `aspect_ratio`. |

For the first two videos, omit `generate_audio` and `reference_audio`. For the two
images with local uploads, use `aspect` and omit `resolution`, `size` and `count`
(`n` in the API). For example, call `wanapis_generate_image` with

```json
{"model":"grok-imagine-image-2.0","prompt":"Turn the sketch into a watercolor","reference_images":["./sketch.png"],"aspect":"auto"}
```

Use publicly reachable reference URLs without embedded credentials. The clients
reject localhost, private IP addresses and link-local addresses before submission,
including for catalog models such as `wan3.0-video`. For models that accept inline
images or local uploads, those options remain available. An owner-authenticated
`/v1/media` URL cannot serve as a public HTTPS reference.
The separate `minimax-h3` model uses `POST /v1/videos/assets` for local files.

### GPT Image 2.5 / 2.6

Use `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, `gpt-image-2.6-flare`, or `gpt-image-2.6-sunburst`. All submit an async task;
call `wanapis_check_task` with `kind: "image"` and the returned `task_id`.

```json
{"model":"gpt-image-2.5-flare","prompt":"a plain ceramic mug","quality":"low","resolution":"1k","count":1,"aspect":"1:1"}
```

- `quality`: `low`, `medium`, `high`, `xhigh`, `max`.
- `resolution`: `1k`, `2k`, `4k`, independent of quality.
- `count`: a positive integer, translated to `n`.
- `reference_images`: URLs for image editing; `aspect` or `size` controls the image size. Conflicting aliases are rejected.
- MCP defaults explicitly to **low / 1k / one image**. This avoids the service choosing an automatic quality tier when quality is omitted upstream.

### Muse Video

Check `wanapis_list_models` for the Muse Video versions available on your gateway.
This example uses `muse-video-ext` with `wanapis_estimate_cost` or `wanapis_generate_video`.
It produces a 720p MP4 with sound. Set `seconds` to a whole number from 2 to 10. Omitting it selects 10 seconds.

`muse-video-2` produces 720p video for 4–30 seconds. It accepts up to 20 images,
5 videos and 5 audio clips, with at most 20 combined. Use `@Image1` and `@Audio1`
in the prompt to refer to the uploaded inputs.

```json
{"model":"muse-video-ext","prompt":"A red toy car rolls across a wooden table","seconds":2,"aspect":"16:9"}
```

For image-guided video, pass up to nine publicly reachable image URLs, image data URIs or base64 images in `reference_images`. The combined original images must fit within 11 MiB. Omit `aspect` for automatic framing. Poll the returned `task_id` with `wanapis_check_task` and `kind: "video"`. Pass `save_dir` to save the MP4. The estimate uses the live 720p per-second rate and your assumed group multiplier.

### MiniMax H3

Use `minimax-h3`; it returns a video `task_id` and uses the same polling/download tool.

```json
{"model":"minimax-h3","prompt":"a paper plane glides over a field","resolution":"768P","seconds":4,"ratio":"9:16","fast_mode":false,"context_ir_enabled":true}
```

Resolution is `480p`, `768P`, `1080p` or `2K`; duration is an integer from 4–30 seconds,
or at most 15 seconds at 2K. Ratios: `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`.
H3 does not use the generic `quality` option and has no 4K tier. Defaults are
**4 seconds / 768P / 9:16 / fast off / IR on**.

Media inputs (all optional):

```json
{
  "model": "minimax-h3",
  "prompt": "the same character walks into the rain",
  "reference_images": ["./character.png", "https://cdn.example/style.webp"],
  "first_frame": "./opening.png",
  "last_frame": "./ending.png",
  "reference_videos": ["./motion.mp4"],
  "reference_audio": ["./rain.mp3"],
  "resolution": "768P", "seconds": 4, "ratio": "16:9", "context_ir_enabled": false
}
```

- Up to 9 images including one `first_frame` and one `last_frame`, up to 3
  `reference_videos` and up to 3 `reference_audio`.
- Each value may be a public URL/data URI, an existing `asset_id`, or a local file
  path. Local files are uploaded automatically and replaced by an opaque asset ID;
  subsequent uploads bind to the same account. Uploading is free.
- `image_url` remains the legacy single-image form and cannot be mixed with
  `reference_images` or frame roles.
- First five images and audio have no material fee; extra images and
  reference-video seconds are billed. The reservation covers the protocol input
  upper bound and settles to verified usage.

### Seedance

- `seedance-2.6` (`720p`/`1080p`/`4k`, `4–30s`) and `seedance-2.6-flash` (`720p`/`1080p`,
  `4–30s`) are discovered automatically from the gateway catalog (`wanapis_list_models`)
  with native `resolution`, `seconds`, `aspect`, `generate_audio`, and public HTTPS
  `reference_images` (up to 16 via MCP/Skill v1 or 30 via REST for standard,
  up to 10 for Flash). Upload local files first via `POST /v1/media`.
  Flat-rate variants `seedance-2.6-beta` and
  `seedance-2.6-flash-beta` (fixed fee per video by resolution, 4–30s, audio always on)
  are callable directly through `POST /v1/video/generations`.

Seedance 2.5 / 2.5-flash / 2.0 / 2.0-fast / 2.0-mini accept the same style of media inputs.
Local files are uploaded automatically to the owner-authenticated temporary media
gateway before submission. (`seedance-2-5-flash` supports `480p`/`720p`, `4–30s`, and up to 10 images / 5 videos / 5 audio clips.)

```json
{
  "model": "seedance-2.0-mini",
  "prompt": "the character turns toward the camera",
  "reference_images": ["./character.png"],
  "reference_videos": ["./motion.mp4"],
  "reference_audio": ["./rain.mp3"],
  "seconds": 5,
  "aspect": "16:9",
  "quality": "medium",
  "generate_audio": true,
  "return_last_frame": true,
  "seed": 42
}
```

- For the 2.0 Mini example, `quality` maps to 480p / 720p / 1080p and `seconds` is 4–15.
- Up to 9 images including frames, 3 reference videos and 3 audio clips.
  For frame guidance, replace `reference_videos` and `reference_audio` with
  `first_frame` and/or `last_frame`. These modes cannot be combined.
- Local files are uploaded once to an owner-authenticated gateway URL with a six-hour
  default TTL. `GET` and `HEAD` verify readiness for `$0`, and `DELETE` revokes the
  handle. Unauthenticated access returns `401`.
- H3 `asset_id`s are not accepted by Seedance; use a URL or a local file.

### Temporary media lifecycle

`wanapis_upload_media` accepts `action: "upload"`, `"verify"`, or `"delete"`.
For upload, supported `/v1/media` video models are `gemini-omni-1.2-flash`,
`minimax-h3-normal`, `muse-video-2`,
`seedance-2.6`, `seedance-2.6-flash`, `seedance-2.6-beta`,
`seedance-2.6-flash-beta`, `seedance-2.5`, `seedance-2-5-flash`,
`seedance-2.0`, `seedance-2.0-fast`, `seedance-2.0-mini`, `kling-v4`,
`kling-v4-flash`, `kling-v4.5-preview`, `happywan`, `happywan-prime`, and
`happywan-beta`. Supported image models are `muse-image-2`,
`grok-imagine-image-2.0`, `kling-image-v4`, `flux-3.1-image`,
`minimax-h3-image`, `minimax-h3-image-highspeed`, `mj-v9`, and
`seedream-5-5-beta`. `minimax-h3` remains on `POST /v1/videos/assets` and returns
an `asset_id`.

The temporary gateway URL has a six-hour default TTL and is owner-authenticated.
`GET` or `HEAD /v1/media/<media_id>` is a `$0` readiness check. `DELETE` revokes
the handle immediately. Opening the URL without the owner's Bearer key returns
`401`. Files are relayed to temporary upstream inference storage during processing.

### H3 regeneration and prompt optimization

`wanapis_regenerate_video` creates a new 2K task from one of your successful 768P
H3 originals. `mode: "source"` uses the source task when its eligibility lists
source mode. `mode: "content"` requires the original final prompt and **every**
original reference material, unchanged; local paths are uploaded automatically.
Regeneration is a new paid request; the original generation remains billed.

`wanapis_optimize_prompt` creates a standalone text task (`object:
"prompt_optimization"`), polled with `kind: "prompt"`. It is a separate paid
request. When using the returned prompt for a video, set `context_ir_enabled:
false` to avoid a second IR charge.

### Estimates are budgets

Global accounts use prepaid USD credit via Stripe. This version of the MCP
server reports estimates and quota-derived fields such as `costCny` in CNY.
Use [Global pricing](https://wanapi.ai/pricing) and your account's usage log
to check USD charges.

`wanapis_estimate_cost` takes the same native settings. Optional `group_ratio`
(default `1`) is a **budget assumption**; it neither selects a generation group nor
discovers the API key's billing route. Results include CNY, settings, calculation
basis, price version and, for the new models, component charges.

For H3, the calculation is `(price per second × seconds × duration multiplier ×
priority multiplier + IR fee) × assumed group multiplier`. Long clips (16–30 seconds)
double the whole video component; priority doubles it again. Neither doubles the
per-request IR fee. Rates and multipliers are read from the current public catalog;
missing pricing metadata returns an unavailable estimate instead of guessing a tier.

With H3 reference media, the estimate is a **reservation upper bound**: output,
extra images (after the first five) and reference-video seconds at the protocol
input bound (16s for one video, 15s for multiple), all with the duration/priority
multipliers, plus IR. The final reference-video charge uses verified input seconds
and can be lower; a successful task refunds the difference. `pending_usage` means
that settlement has not completed, so `chargedCny` is null and the reservation is
not the final price.

GPT Image 2.5 and 2.6 estimates are **tier precharges**, computed from quality × resolution ×
image count. Final actual usage may cost more: reference images, dimensions and
prompt content can increase consumption, with an additional charge at settlement.
A chosen low tier is not a final-price guarantee. Read `costCny` from the completed
task and the account usage logs for the amount actually billed.

## Notes worth knowing

- **Async results stay out of the tool timeout.** Videos and async image adapters
  (including GPT Image 2.5 and 2.6) return a gateway task ID. Synchronous image adapters can
  take longer than the timeout most MCP clients enforce. For those adapters,
  `wanapis_generate_image` waits 50s for a fast result and otherwise hands back a
  `job_id` while the request keeps running in the background. Either way the
  request is sent once and billed once. Local image jobs returned as a `job_id`
  remain queryable for 30 minutes from submission, so you can check the result first and then call
  `wanapis_check_task` again with `save_dir`, including after a download error. Jobs are
  kept in memory and do not survive a server restart.
- **Gateway image and video links require your API key.** Opening
  `/api/task-media/<task_id>` or `/v1/videos/<task_id>/content` in a browser can
  return 401. Use `wanapis_check_task` with `save_dir` or the Skill CLI with
  `--out`. The clients download matching official task links through the configured
  official gateway. They refuse authenticated redirects and send no key to
  third-party CDN links. Retry a failed download with the existing task ID.
- **Result URLs expire** once the upstream result does (roughly 24h). Download
  what you want to keep.
- **Local media is uploaded, not forwarded as a path.** H3 uses an opaque `asset_id`
  from `POST /v1/videos/assets`. Supported video and image models use `POST /v1/media`,
  which returns an owner-authenticated URL with a six-hour default TTL. The URL needs
  the owner Bearer key, and files are relayed to temporary upstream inference storage
  during processing. The local path never reaches generation endpoints.
- **Images come back as URLs, never base64.** Inline image data would blow out
  an agent's context window.
- **The estimate is a budget, not a quote.** Upstreams don't always honour the
  exact request — a 4-second video came back as 5 seconds and was billed for 5.
  Once a task finishes, `wanapis_check_task` reports `costCny` (what was actually
  charged) and `actual` (the specs really produced). H3 may report
  `billing.status: "pending_usage"` after the video succeeds; then `costCny` is
  null, `billing.reservedCny` is only a hold, and the final charge follows
  verified usage.
- **Cancelling doesn't stop the meter.** Disconnecting mid-request does not
  cancel work upstream; the generation completes and is billed. Prefer polling
  over killing the call.
- **Midjourney is async-only** and returns 4 images per generation (its 2×2 grid,
  split into separate URLs).

## Models

Call `wanapis_list_models` (or `node scripts/wanapis.mjs models`) to get the gateway's current media models, defaults, limits and pricing. Use entries with `generatable: true`. Before a generation or an estimate, the client reads the current catalog again. Polling an existing task uses its original task ID.

A gateway can publish a new model ID using an existing image or video protocol. Version 0.2.0 clients can then discover and call it without a package update. Gateways can also update supported parameters or remove a model from discovery. A new transport or operation requires client support. An `upgrade-required` entry is unavailable for generation on this client.

Gateways without `media_capability_version` use the built-in compatibility profiles for known models in their public catalog. Public discovery does not grant an API key access to a model or group.

## Standalone Skill

The [standalone Skill](skills/wanapis-media.zip) uses the same environment
variables as the MCP server. Run these commands from the extracted
`wanapis-media` directory or `plugins/wanapis-media/skills/wanapis-media` in
this repository. Its CLI has no dependencies and uses hyphenated flags.

```sh
node scripts/wanapis.mjs estimate --model minimax-h3 --seconds 16 --fast-mode true
node scripts/wanapis.mjs video "a paper plane" --model minimax-h3 --resolution 768P --seconds 4 --context-ir-enabled false --out clip.mp4
node scripts/wanapis.mjs image "a ceramic mug" --model gpt-image-2.5-flare --quality low --resolution 1k --count 1 --out mug.png
```

These are paid generation commands when run with a real key. Estimate and confirm
spend first. Model, catalog and pricing helpers are generated from MCP source with
`npm run sync:skill`; tests reject stale embedded helpers. `npm run build:skill-zip`
regenerates the standalone bundle from that canonical source.

## License

MIT
