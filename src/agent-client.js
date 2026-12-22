import { parseCatalog } from './catalog.js';
import { AgentError, assertPublic } from './profiles.js';

const SITES = {
  global: {
    api: 'https://api.wanapi.ai', web: 'https://wanapi.ai', currency: 'USD', tiers: [510, 1050, 1950],
    provider: 'Stripe', unit: 'cents', checkout: 'https://checkout.stripe.com/',
  },
  cn: {
    api: 'https://api.wanapis.com', web: 'https://wanapis.com', currency: 'CNY', tiers: [1000, 3000, 5000],
    provider: 'Alipay (支付宝)', unit: 'fen', checkout: 'https://pay.wanapis.com/', qr: 'https://pay.wanapis.com/qr/',
  },
};
export const ORDER_ID = /^ord_[a-f0-9]{32}$/;
export class ClosedOrderError extends AgentError {}
export class GatewayTimeoutError extends AgentError {}
export class RateLimitError extends AgentError {
  constructor(header) {
    super('Agent gateway returned HTTP 429');
    this.retryAfterSeconds = retrySeconds(header);
  }
}
const isTime = (value) => Number.isSafeInteger(value) && value > 0;
const isQuota = (value) => Number.isInteger(value) && value >= 0 && value <= 2147483647;

function siteConfig(site) {
  if (!Object.hasOwn(SITES, site)) throw new AgentError('Invalid site');
  return SITES[site];
}

// Offline guides always describe the official hosts, independent of local overrides.
export function publicSiteInfo(site) {
  const { api, currency, tiers, provider, unit, checkout, qr } = siteConfig(site);
  return { base_url: api + '/v1', currency, tiers: [...tiers], provider, unit, checkout, ...(qr && { qr }) };
}

function origin(baseUrl) {
  let url;
  try { url = new URL(baseUrl); } catch { throw new AgentError('Invalid gateway URL'); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash || !/^\/(v1\/?)?$/.test(url.pathname)) {
    throw new AgentError('Invalid gateway URL');
  }
  return url.origin;
}

// Credentials may only go to the site selected by the host. Never follow
// topup_endpoint as a redirect or accept a new destination from onboard.
export function agentBaseUrl(site, baseUrl) {
  const config = siteConfig(site);
  const override = site === 'global' ? process.env.WANAPIS_AGENT_GLOBAL_BASE_URL : process.env.WANAPIS_AGENT_CN_BASE_URL;
  const target = origin(override || config.api);
  if (baseUrl !== undefined && ![config.api, target].includes(origin(baseUrl))) {
    throw new AgentError('Gateway URL does not match the profile site');
  }
  return target;
}

export function validateTier(site, amount, currency) {
  const config = siteConfig(site);
  if (currency !== config.currency || !config.tiers.includes(amount)) {
    throw new AgentError('Invalid currency or amount for this site. Use ' + config.currency + ' ' + config.tiers.join(', '));
  }
}

async function request(url, { headers, body, timeout = 15000 } = {}) {
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET', headers: { ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal,
    });
    if (!response.ok) {
      // A closed checkout can be the first response after losing the original
      // POST. Only expose the protocol code and a validated opaque order ID.
      if (response.status === 409 && url.endsWith('/v1/agent/topup')) {
        const { error } = await response.json();
        if (error?.code === 'order_closed' && typeof error.order_id === 'string' && ORDER_ID.test(error.order_id)) {
          throw new ClosedOrderError('order_closed. Check payment status for ' + error.order_id);
        }
      } else {
        await response.body?.cancel();
      }
      if (response.status === 429) throw new RateLimitError(response.headers.get('retry-after'));
      // Error bodies, fetch exceptions and invalid header errors may reflect credentials.
      throw new AgentError('Agent gateway returned HTTP ' + response.status);
    }
    const data = await response.json();
    if (!data || data.error || data.success === false) throw new AgentError('Invalid gateway response');
    return { data, retryAfter: response.headers.get('retry-after') };
  } catch (e) {
    if (e instanceof AgentError) throw e;
    if (signal.aborted) throw new GatewayTimeoutError('Agent gateway timed out. Retry the same operation.');
    throw new AgentError('Agent gateway unavailable or invalid response. Retry the same operation.');
  }
}

function postHeaders(site, idempotencyKey, installId) {
  return { 'X-WanAPI-Site': site, 'Idempotency-Key': idempotencyKey, 'X-Agent-Install-Id': installId };
}

// Deliver credentials directly to the local store. The caller only receives
// public metadata, even when it logs or serializes the entire return value.
export async function onboard({ site, idempotencyKey, installId, clientName, email }, saveProfile) {
  if (typeof saveProfile !== 'function') throw new AgentError('A local credential store is required');
  const base = agentBaseUrl(site);
  const { data } = await request(base + '/v1/agent/onboard', {
    headers: postHeaders(site, idempotencyKey, installId),
    body: { client_name: clientName, email },
  });
  const { api_key, setup_token, base_url, account_claim_url, topup_endpoint, expires_at, status } = data;
  if (data.site !== site || typeof base_url !== 'string' || status !== 'anonymous' ||
      typeof api_key !== 'string' || !/^sk-[A-Za-z0-9_.-]+$/.test(api_key) ||
      typeof setup_token !== 'string' || !/^[A-Za-z0-9_.~-]+$/.test(setup_token) ||
      !isTime(expires_at)) {
    throw new AgentError('Invalid onboarding response or site mismatch');
  }
  agentBaseUrl(site, base_url);
  const config = siteConfig(site);
  if (![base, config.api].some((root) => topup_endpoint === root + '/v1/agent/topup') ||
      ![config.web, base].some((root) => safeLink(account_claim_url, root + '/'))) {
    throw new AgentError('Invalid onboarding links');
  }
  const metadata = { site, base_url, account_claim_url, topup_endpoint, expires_at, status };
  assertPublic(metadata, [api_key, setup_token, idempotencyKey]);
  try { await saveProfile(metadata, api_key, setup_token); }
  catch (e) {
    if (e instanceof AgentError) throw e;
    throw new AgentError('Failed to save the profile. Retry the same operation.');
  }
  return metadata;
}

export async function verifyModels({ baseUrl, apiKey, setupToken }) {
  try {
    const { data } = await request(origin(baseUrl) + '/v1/models', { headers: { Authorization: 'Bearer ' + apiKey } });
    if (!Array.isArray(data.data)) throw new AgentError('Invalid models response');
    const models = data.data.map(({ id }) => {
      if (typeof id !== 'string' || !id.trim()) throw new AgentError('Invalid model ID');
      return { id };
    });
    assertPublic(models, [apiKey, setupToken]);
    return { ok: true, models };
  } catch {
    return { ok: false, models: [] };
  }
}

export async function fetchPublicPricing({ baseUrl, site }, secrets) {
  try {
    const path = site === 'global' ? '/api/pricing?surface=wanapi' : '/api/pricing';
    const { data } = await request(agentBaseUrl(site, baseUrl) + path, { timeout: 5000 });
    assertPublic(data, secrets);
    return parseCatalog(data);
  } catch {
    return null;
  }
}

export function modelWithPricing({ id }, catalog) {
  const row = catalog?.entries.get(id);
  if (!row || row.visible === false || row.hidden === true) return { id, pricing: null };
  const { media_capabilities, ...quote } = row;
  // Zero is a price. A name, group or capability descriptor alone is not.
  const hasPrice = ['model_price', 'model_ratio', 'image_pricing', 'video_pricing', 'billing_expr',
    'price', 'input_price', 'output_price'].some((field) => quote[field] != null);
  const model = { id, pricing: hasPrice ? quote : null };
  if (catalog.media_capability_version === 1 && media_capabilities != null) {
    model.media_capabilities = media_capabilities;
  }
  return model;
}

function safeLink(value, prefix) {
  if (typeof value !== 'string' || !value.startsWith(prefix) || /[\s\\\x00-\x1f\x7f-\x9f]/.test(value)) return false;
  try {
    // URL parsing normalizes dot segments (including percent-encoded ones).
    return new URL(value).href.startsWith(prefix);
  } catch { return false; }
}

export async function createTopup({ baseUrl, site, apiKey, setupToken, idempotencyKey, installId, amount, currency }) {
  validateTier(site, amount, currency);
  const { data } = await request(agentBaseUrl(site, baseUrl) + '/v1/agent/topup', {
    headers: {
      ...postHeaders(site, idempotencyKey, installId), Authorization: 'Bearer ' + apiKey,
      ...(setupToken && { 'X-WanAPI-Setup': setupToken }),
    },
    body: { amount, currency },
  });
  const { order_id, status, checkout_url, qr_image_url, qr_ascii, expires_at, credit_quota } = data;
  if (data.currency !== currency || data.amount !== amount || status !== 'pending' ||
      typeof order_id !== 'string' || !ORDER_ID.test(order_id) || (data.site !== undefined && data.site !== site) ||
      !isTime(expires_at) || !isQuota(credit_quota) || credit_quota === 0) {
    throw new AgentError('Invalid top-up order, amount or currency');
  }
  const out = { order_id, status, amount, currency, checkout_url, expires_at, credit_quota };
  const config = siteConfig(site);
  if (site === 'global') {
    if (!safeLink(checkout_url, config.checkout) || 'qr_image_url' in data || 'qr_ascii' in data) {
      throw new AgentError('Invalid global checkout_url or unexpected QR code');
    }
  } else {
    if (!safeLink(checkout_url, config.checkout) || !safeLink(qr_image_url, config.qr)) {
      throw new AgentError('Invalid mainland checkout_url or qr_image_url');
    }
    if (typeof qr_ascii !== 'string' || !qr_ascii.trim() || Buffer.byteLength(qr_ascii) > 16384 ||
        /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(qr_ascii)) {
      throw new AgentError('Invalid qr_ascii');
    }
    Object.assign(out, { qr_image_url, qr_ascii });
  }
  if (data.crypto_payment_uri === null) out.crypto_payment_uri = null;
  assertPublic(out, [apiKey, setupToken, idempotencyKey]);
  return out;
}

function retrySeconds(header, fallbackSeconds) {
  if (/^\d+$/.test(header)) {
    const seconds = Number(header);
    if (Number.isSafeInteger(seconds)) return Math.max(1, seconds);
  } else if (header && header.endsWith('GMT')) {
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(1, Math.ceil((date - Date.now()) / 1000));
  }
  return fallbackSeconds;
}

export async function checkPaymentStatus({ baseUrl, site, apiKey, setupToken, orderId, fallbackSeconds = 3, timeout }) {
  if (typeof orderId !== 'string' || !ORDER_ID.test(orderId)) throw new AgentError('Invalid order_id');
  const { data, retryAfter } = await request(agentBaseUrl(site, baseUrl) + '/v1/agent/orders/' + orderId, {
    headers: { Authorization: 'Bearer ' + apiKey, 'X-WanAPI-Site': site }, timeout,
  });
  const { order_id, status, amount, currency, expires_at, balance_quota, credited_quota, claim_status, can_resume } = data;
  const validSettlement = status === 'paid'
    ? isTime(data.paid_at) && credited_quota > 0
    : credited_quota === 0 && can_resume === false && !('paid_at' in data);
  if (order_id !== orderId || (data.site !== undefined && data.site !== site) ||
      !['pending', 'paid', 'expired', 'failed'].includes(status) ||
      !isTime(expires_at) || !isQuota(balance_quota) || !isQuota(credited_quota) ||
      !['anonymous', 'email_bound', 'claimed', 'review', 'existing'].includes(claim_status) ||
      typeof can_resume !== 'boolean' || !validSettlement) {
    throw new AgentError('Invalid order response');
  }
  validateTier(site, amount, currency);
  const out = { order_id, status, amount, currency, expires_at, balance_quota, credited_quota, claim_status, can_resume };
  if (status === 'paid') out.paid_at = data.paid_at;
  if (typeof data.reason === 'string' && data.reason.length <= 64) out.reason = data.reason;
  if (retryAfter !== null || status === 'pending') out.retry_after_seconds = retrySeconds(retryAfter, fallbackSeconds);
  assertPublic(out, [apiKey, setupToken]);
  return out;
}
