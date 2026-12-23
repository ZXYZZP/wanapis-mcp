import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const credentials = {
  global: { api_key: 'sk-' + 'G'.repeat(48), setup_token: 'a1'.repeat(32) },
  cn: { api_key: 'sk-' + 'C'.repeat(48), setup_token: 'b2'.repeat(32) },
};
const secrets = Object.values(credentials).flatMap(Object.values);
const orderId = 'ord_' + 'c'.repeat(32);
const expires = 2000000000;
const usd = { currency: 'USD', amount: 510 };
const cny = { currency: 'CNY', amount: 1000 };
const paid = { status: 'paid', paid_at: expires - 1, credited_quota: 900, balance_quota: 900, can_resume: true };
const caps = { kind: 'image', parameters: { count: { type: 'integer' } } };

function noLeaks(value) {
  const text = JSON.stringify(value);
  assert.ok(!secrets.some((s) => text.includes(s)), 'A credential escaped the MCP boundary');
  assert.ok(!/sk-|setup_token|api_key["\\]*\s*:/.test(text), 'Unexpected secret in MCP response');
}

async function gateway(t) {
  const mock = {
    requests: [],
    models: { data: [{ id: 'image' }, { id: 'unpriced' }, { id: 'hidden' }] },
    pricing: {
      success: true, pricing_version: 'p1', media_capability_version: 1,
      data: [
        { model_name: 'image', model_price: 0.3, media_capabilities: caps },
        { model_name: 'UNPRICED', model_price: 99 },
        { model_name: 'hidden', visible: false, model_price: 99 },
        { model_name: 'public-only', model_price: 1 },
      ],
    },
    onboard: {}, topup: {}, order: {}, headers: {},
  };
  function handle({ path, method, headers, body }) {
    const args = body ? JSON.parse(body) : undefined;
    mock.requests.push({ path, method, headers, args });
    if (mock.next) {
      const reply = mock.next;
      delete mock.next;
      return reply;
    }
    const site = headers['x-wanapi-site'];
    if (path === '/v1/agent/onboard') return { status: 201, data: {
      site, ...credentials[site], base_url: mock.base + '/v1', status: 'anonymous', expires_at: expires,
      account_claim_url: (site === 'global' ? 'https://wanapi.ai' : 'https://wanapis.com') + '/agent/claim#' + 'e'.repeat(32),
      topup_endpoint: mock.base + '/v1/agent/topup', balance_quota: 0, ...mock.onboard,
    } };
    if (path === '/v1/models') return { data: mock.models };
    if (path.startsWith('/api/pricing')) return { status: mock.pricingStatus, data: mock.pricing };
    if (path === '/v1/agent/topup') return { status: 201, data: {
      ...args, status: 'pending', order_id: orderId, expires_at: expires, credit_quota: 900,
      ...(site === 'global' ? { checkout_url: 'https://checkout.stripe.com/c/pay/test' } : {
        checkout_url: 'https://pay.wanapis.com/session', qr_image_url: 'https://pay.wanapis.com/qr/test.png', qr_ascii: ' ▀▄\n █▀\n',
      }), ...mock.topup,
    } };
    if (path.startsWith('/v1/agent/orders/')) return { headers: mock.headers, data: {
      ...(site === 'global' ? usd : cny), order_id: path.split('/').at(-1), status: 'pending', expires_at: expires,
      balance_quota: 0, credited_quota: 0, claim_status: 'anonymous', can_resume: false,
      ...(typeof mock.order === 'function' ? mock.order() : mock.order),
    } };
    return { status: 404, data: {} };
  }
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const reply = handle({ path: req.url, method: req.method, headers: req.headers, body });
    if (reply.drop) { req.socket.destroy(); return; }
    res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers });
    res.end(JSON.stringify(reply.data));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    mock.base = 'http://127.0.0.1:' + server.address().port;
    t.after(() => { server.close(); server.closeAllConnections(); });
  } catch (e) {
    if (!['EPERM', 'EACCES'].includes(e.code)) throw e;
    t.diagnostic('Loopback listen denied, using the same mock gateway over child IPC');
    mock.base = 'http://127.0.0.1:18080';
    mock.ipc = handle;
  }
  return mock;
}

async function fileConfig(t) {
  const dir = await mkdtemp(join(tmpdir(), 'wanapis-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const storePath = join(dir, 'private', 'profiles.enc');
  const encryptionKey = randomBytes(32).toString('hex');
  return { storePath, encryptionKey, env: {
    WANAPIS_PROFILES_PATH: storePath, WANAPIS_PROFILE_ENCRYPTION_KEY: encryptionKey,
  } };
}

export { credentials, secrets, orderId, usd, cny, paid, caps, noLeaks, gateway, fileConfig };
