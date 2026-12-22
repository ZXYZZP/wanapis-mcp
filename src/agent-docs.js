import { ORDER_ID, publicSiteInfo } from './agent-client.js';
import { AgentError, assertProfileName, assertPublic } from './profiles.js';

export const POLL_SECONDS = Object.freeze([3, 6, 12, 15]);
export const DEFAULT_WAIT = 300;

const tools = ['provision_api_key', 'list_models', 'create_topup', 'check_payment_status'];
const safety = 'Keep credentials private. Never print secrets, log authorization headers, collect or fill card details, or confirm payment. Only a human may pay at the hosted checkout.';
const polling = `While pending, respect Retry-After (retry_after_seconds). Otherwise wait ${POLL_SECONDS.map((s) => s + 's').join(' → ')}, then repeat at ${POLL_SECONDS.at(-1)}s. Stop on paid, expired or failed. On timeout keep the order_id for a later check. Never pay again automatically.`;
const resume = 'Resume only after status=paid and can_resume=true. A checkout redirect is not proof of payment.';
const claim = 'After the first payment, the human claims the account via the single-use link sent to the checkout email. Use account_claim_url for instructions or resend. Never ask for the email link. Claiming need not delay an authorized resume.';
export const storageHelp = 'Set WANAPIS_PROFILES_PATH to a file in a private directory (0700) and WANAPIS_PROFILE_ENCRYPTION_KEY to a 32-byte hex key (64 hex digits). Generate it once using openssl rand -hex 32 in secure host configuration and reuse it without printing it.';
const storage = [
  'MCP uses session memory by default. Keep the server running through payment.',
  'CLI profile commands require encrypted storage. MCP can share the same AES-256-GCM file (0600).',
  storageHelp,
];
const paymentHeader = 'X-WanAPI-Payment: v0';
const negotiation = `On supported OpenAI-compatible JSON and Anthropic Messages requests, opt in with ${paymentHeader}. Only a final local wallet rejection before upstream dispatch can produce this HTTP 402. An anonymous first payment needs the private X-WanAPI-Setup header at the gateway. Never forward these headers upstream.`;
const fallback = 'Without negotiation, or if checkout is disabled, unavailable, rate limited or missing first-payment proof, preserve the original HTTP 403 and body. Never infer a payment order from a 403, an error message or the code alone. Exclude authentication, token and subscription failures, upstream errors, WebSockets and started streams.';
const retry = 'Retry the original rejected request at most once, only if the gateway definitely never sent it upstream. Stop if funds are still insufficient. Never replay after an ambiguous timeout, started stream, upstream response or submitted job.';

function selectedSites(site) {
  if (!['global', 'cn', 'all'].includes(site)) throw new AgentError('Invalid site. Choose global, cn or all.');
  return Object.fromEntries((site === 'all' ? ['global', 'cn'] : [site]).map((id) => [id, publicSiteInfo(id)]));
}

function describeSite([id, info]) {
  const { base_url, provider, currency, unit, tiers, checkout, qr } = info;
  return `${id} · ${base_url} · ${provider} · ${currency} ${unit} ${tiers.join('/')} · checkout ${checkout}${qr ? ' · QR ' + qr : ''}`;
}

function steps(site, profile) {
  const show = site === 'global' ? '' : ' For mainland orders include qr_image_url in chat and qr_ascii in a terminal.';
  return [
    `Call ${tools[0]} with site=${site === 'all' ? 'global or cn' : site} and a fresh profile=${profile}. Save account_claim_url. Never overwrite a profile.`,
    `Call ${tools[1]} with profile=${profile} to verify access. Retry discovery if verified=false. Missing pricing means unknown.`,
    `When the user requests a top-up, call ${tools[2]} with the same profile, the chosen integer amount and site currency. Reuse identical arguments after a lost creation response.`,
    `Show the amount and validated checkout_url to the human.${show} Wait for manual payment confirmation at the hosted checkout.`,
    `Call ${tools[3]} once per check with the same profile and returned order_id. ${polling} ${resume}`,
  ];
}

function numbered(lines) {
  return lines.map((line, i) => `${i + 1}. ${line}`).join('\n');
}

export function onboardingGuideData({ site = 'all' } = {}) {
  const sites = selectedSites(site);
  const cli = Object.entries(sites).map(([id, info]) => [
    `wanapi-agent onboard --site ${id} --profile demo --json`,
    'wanapi-agent models --profile demo --json',
    `wanapi-agent topup --profile demo --amount ${info.tiers[0]} --currency ${info.currency}`,
    `wanapi-agent status --profile demo --order "$ORDER_ID" --watch --max-wait ${DEFAULT_WAIT} --json`,
  ]);
  return {
    site, sites, mcp_tools: [...tools], steps: steps(site, 'demo'), safety, storage: [...storage],
    cli, polling: { backoff_seconds: [...POLL_SECONDS], respect_retry_after: true, max_wait_seconds: DEFAULT_WAIT },
    resume, claim, http_402: { header: paymentHeader, negotiation, fallback, retry },
  };
}

export function renderOnboardingGuide({ site = 'all' } = {}) {
  const data = onboardingGuideData({ site });
  return [
    '# Agent onboarding', ...Object.entries(data.sites).map(describeSite),
    '## MCP workflow', numbered(data.steps), data.safety, data.claim,
    '## Profile storage', ...data.storage,
    '## Shell workflow',
    'Choose one site. Run each command separately. Use the requested tier and set ORDER_ID to the returned order_id. Omit --watch for one check or add --no-pricing to models to skip public prices.',
    ...data.cli.map((commands) => ['```sh', ...commands, '```'].join('\n')),
    '## HTTP 402 recovery', data.http_402.negotiation, data.http_402.fallback, data.http_402.retry,
    'Read wanapi://docs/http-402-protocol for both JSON envelopes.',
  ].join('\n\n');
}

function envelope(info, anthropic) {
  const payment = {
    order_id: 'ord_0123456789abcdef0123456789abcdef', amount: info.tiers[0], currency: info.currency,
    topup_url: info.checkout + 'c/example', expires_at: 2000000000,
    ...(info.qr && { qr_image_url: info.qr + 'example.png' }),
  };
  return {
    ...(anthropic && { type: 'error' }),
    error: {
      type: 'new_api_error', code: 'insufficient_user_quota', ...(anthropic ? {} : { param: '' }),
      message: 'Insufficient wallet balance.', payment,
    },
  };
}

const recovery = 'Read error.payment from the raw HTTP 402 if the SDK drops extensions. For insufficient_user_quota, validate the original site, tier, order_id, expiry and exact HTTPS host before showing topup_url (the checkout_url) and any QR image. Never invent links or order IDs.';

export function renderHttp402Guide({ site = 'all' } = {}) {
  const sites = selectedSites(site);
  return [
    '# HTTP 402 Payment Required', negotiation, fallback,
    ...Object.entries(sites).map(describeSite),
    ...['OpenAI', 'Anthropic Messages'].map((name, i) => {
      const info = i === 0 ? sites.global ?? sites.cn : sites.cn ?? sites.global;
      return ['## ' + name + ' example (illustrative only)', '```json', JSON.stringify(envelope(info, i === 1), null, 2), '```'].join('\n');
    }),
    recovery, safety,
    'Reuse the returned order_id with check_payment_status on the original profile. If there is no order, use create_topup only on user request.',
    polling, resume, retry,
  ].join('\n\n');
}

export function renderBootstrapPrompt({ site, profile }) {
  if (!['global', 'cn'].includes(site)) throw new AgentError('Expected site global or cn.');
  if (profile !== undefined) assertProfileName(profile);
  const text = [
    'Set up the selected site with MCP. ' + describeSite([site, publicSiteInfo(site)]),
    numbered(steps(site, profile ?? '<choose a fresh local alias>')), safety, claim,
  ].join('\n\n');
  assertPublic(text);
  return text;
}

export function renderRecoveryPrompt({ profile, order_id }) {
  assertProfileName(profile);
  if (order_id !== undefined && !ORDER_ID.test(order_id)) throw new AgentError('Invalid order_id');
  const text = [
    `Handle insufficient balance for profile=${profile}. See wanapi://docs/http-402-protocol for ${paymentHeader} and the allowed checkout hosts.`,
    recovery, fallback,
    order_id
      ? `Reuse order_id=${order_id}. Check it with check_payment_status. Do not create a second checkout.`
      : 'Reuse any existing order_id. If none exists, ask for the preferred tier and use create_topup only when requested.',
    'For a pending order show the valid checkout to the human for manual payment. Call check_payment_status with the original profile and order_id.',
    safety, polling, resume, retry,
  ].join('\n\n');
  assertPublic(text);
  return text;
}
