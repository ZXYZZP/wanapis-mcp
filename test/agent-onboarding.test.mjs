import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EncryptedFileSecretStore, InMemorySecretStore, ProfileStore, redactSecrets } from '../src/profiles.js';
import { agentBaseUrl } from '../src/agent-client.js';

const root = fileURLToPath(new URL('..', import.meta.url));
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
      balance_quota: 0, credited_quota: 0, claim_status: 'anonymous', can_resume: false, ...mock.order,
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

async function start(t, mock, env = {}) {
  const child = fork('src/index.js', [], {
    cwd: root, execArgv: ['--require', './test/helpers/agent-gateway.cjs'],
    env: {
      PATH: process.env.PATH, WANAPIS_AGENT_GLOBAL_BASE_URL: mock.base + '/v1/',
      WANAPIS_AGENT_CN_BASE_URL: mock.base, ...(mock.ipc && { AGENT_MOCK_IPC: '1' }), ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
  if (mock.ipc) child.on('message', ({ id, request }) => child.send({ id, reply: mock.ipc(request) }));
  const stop = async () => {
    if (!child.killed) child.kill();
    await closed;
    noLeaks(stderr);
  };
  t.after(stop);
  const pending = new Map();
  let seq = 0;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
  });
  const rpc = async (method, params) => {
    const id = ++seq;
    const message = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('MCP request timeout')), 10000);
      pending.set(id, (reply) => { clearTimeout(timer); pending.delete(id); resolve(reply); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    noLeaks(message);
    assert.equal(message.error, undefined);
    return message.result;
  };
  await rpc('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'offline', version: '1' },
  });
  async function call(name, args, errorPattern) {
    const result = await rpc('tools/call', { name, arguments: args });
    const output = JSON.parse(result.content[0].text);
    if (errorPattern) {
      assert.equal(result.isError, true);
      assert.match(output.error, errorPattern);
      assert.equal(result.structuredContent, undefined);
    } else {
      assert.ok(!result.isError, output.error);
      assert.deepEqual(output, result.structuredContent);
      if (name === 'create_topup') assert.match(result.content[1].text, /人类.*手动确认.*聊天.*链接.*二维码图片.*终端.*qr_ascii/);
    }
    return output;
  }
  return { stop, call, provision: (site, profile = site) => call('provision_api_key', { profile, site }) };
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

test('default site mapping, credential redaction and pluggable independent keys', () => {
  assert.equal(agentBaseUrl('global'), 'https://api.wanapi.ai');
  assert.equal(agentBaseUrl('cn'), 'https://api.wanapis.com');
  assert.throws(() => agentBaseUrl('other'));
  assert.throws(() => agentBaseUrl('cn', 'https://api.wanapi.ai/v1'));
  const sample = 'Bearer ' + credentials.cn.api_key + ' / ' + credentials.global.setup_token + ' / sk-unknown';
  assert.equal(redactSecrets(sample, credentials.global), 'Bearer [REDACTED] / [REDACTED] / [REDACTED]');
  const secretStore = new InMemorySecretStore();
  const store = new ProfileStore({ secretStore });
  const name = '__proto__';
  store.beginOnboard('global', name);
  store.saveProfile(name, { site: 'global', status: 'anonymous' }, ...Object.values(credentials.global));
  assert.equal(secretStore.getSecret('api_key:' + name), credentials.global.api_key);
  assert.equal(secretStore.getSecret('setup_token:' + name), credentials.global.setup_token);
  assert.throws(() => store.beginOnboard('cn', name), /already exists/);
  assert.throws(() => store.saveProfile(name, { site: 'cn' }, 'other', 'other'), /already exists/);
  assert.equal(store.getProfile(name).metadata.site, 'global');
  noLeaks(JSON.parse(secretStore.getSecret('state')));
});

for (const site of ['global', 'cn']) {
  test(site + ' in-memory onboarding → model discovery → hosted checkout → payment', async (t) => {
    const mock = await gateway(t);
    const { call } = await start(t, mock);
    const profile = 'user-1';
    const request = { profile, site, client_name: 'Agent.1', email: 'test@example.com' };
    const tier = site === 'global' ? usd : cny;
    const bearer = 'Bearer ' + credentials[site].api_key;
    const onboard = await call('provision_api_key', request);
    assert.deepEqual(Object.keys(onboard).sort(), [
      'profile', 'site', 'base_url', 'account_claim_url', 'topup_endpoint', 'expires_at', 'status', 'verified',
    ].sort());
    assert.equal(onboard.verified, true);
    assert.equal(onboard.site, site);
    assert.equal(onboard.profile, profile);
    assert.equal(onboard.base_url, mock.base + '/v1');
    const [signup, verify] = mock.requests;
    assert.deepEqual(signup.args, { client_name: 'Agent.1', email: request.email });
    assert.equal(signup.method, 'POST');
    assert.equal(signup.headers.authorization, undefined);
    assert.equal(signup.headers['x-wanapi-site'], site);
    assert.match(signup.headers['idempotency-key'], /^[a-f0-9]{64}$/);
    assert.match(signup.headers['x-agent-install-id'], /^[a-f0-9]{32}$/);
    assert.equal(verify.path, '/v1/models');
    assert.equal(verify.method, 'GET');
    assert.equal(verify.headers.authorization, bearer);
    assert.equal(verify.headers['x-wanapi-setup'], undefined);
    await call('provision_api_key', { profile, site: site === 'global' ? 'cn' : 'global' }, /already exists/);
    assert.equal(mock.requests.length, 2);

    const listed = await call('list_models', { profile });
    assert.deepEqual(listed, { site, pricing_version: 'p1', models: [
      { id: 'image', pricing: { model_name: 'image', model_price: 0.3 }, media_capabilities: caps },
      { id: 'unpriced', pricing: null }, { id: 'hidden', pricing: null },
    ] });
    assert.equal(mock.requests[2].headers.authorization, bearer);
    const pricing = mock.requests[3];
    assert.equal(pricing.path, site === 'global' ? '/api/pricing?surface=wanapi' : '/api/pricing');
    assert.equal(pricing.headers.authorization, undefined);
    assert.equal(pricing.headers['x-wanapi-setup'], undefined);
    mock.next = { drop: true };
    await call('create_topup', { profile, ...tier }, /Retry/);
    const order = await call('create_topup', { profile, ...tier });
    const topup = mock.requests.at(-1);
    assert.equal(topup.headers['idempotency-key'], mock.requests.at(-2).headers['idempotency-key']);
    assert.notEqual(topup.headers['idempotency-key'], signup.headers['idempotency-key']);
    assert.equal(topup.headers['x-agent-install-id'], signup.headers['x-agent-install-id']);
    assert.equal(topup.method, 'POST');
    assert.deepEqual(topup.args, tier);
    assert.equal(topup.headers.authorization, bearer);
    assert.equal(topup.headers['x-wanapi-setup'], credentials[site].setup_token);
    assert.equal(order.order_id, orderId);
    if (site === 'global') {
      assert.match(order.checkout_url, /^https:\/\/checkout\.stripe\.com\//);
      assert.ok(!('qr_ascii' in order) && !('qr_image_url' in order));
    } else {
      assert.match(order.checkout_url, /^https:\/\/pay\.wanapis\.com\//);
      assert.equal(order.qr_image_url, 'https://pay.wanapis.com/qr/test.png');
      assert.equal(order.qr_ascii, ' ▀▄\n █▀\n');
    }
    const check = () => call('check_payment_status', { profile, order_id: orderId });
    mock.headers = { 'Retry-After': '17' };
    const count = mock.requests.length;
    const pending = await check();
    assert.equal(mock.requests.length, count + 1);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.retry_after_seconds, 17);
    assert.equal(mock.requests.at(-1).path, '/v1/agent/orders/' + orderId);
    assert.equal(mock.requests.at(-1).headers.authorization, bearer);
    assert.equal(mock.requests.at(-1).headers['x-wanapi-setup'], undefined);
    mock.headers = {};
    assert.equal((await check()).retry_after_seconds, 3);
    mock.order = paid;
    const result = await check();
    assert.equal(result.status, 'paid');
    assert.equal(result.can_resume, true);
    assert.equal(result.retry_after_seconds, undefined);
    await call('create_topup', { profile, ...tier });
    const next = mock.requests.at(-1);
    assert.equal(next.headers['x-wanapi-setup'], undefined);
    assert.notEqual(next.headers['idempotency-key'], topup.headers['idempotency-key']);
  });
}

test('private encrypted store survives restart, preserves retries and erases setup on payment', async (t) => {
  const mock = await gateway(t);
  const config = await fileConfig(t);
  const { storePath, env } = config;
  const first = await start(t, mock, env);
  const profile = 'private.profile';
  const args = { site: 'global', profile };
  mock.next = { drop: true };
  await first.call('provision_api_key', args, /Retry/);
  await first.stop();
  const second = await start(t, mock, env);
  assert.equal((await second.call('provision_api_key', args)).verified, true);
  for (const key of ['idempotency-key', 'x-agent-install-id']) {
    assert.equal(mock.requests[0].headers[key], mock.requests[1].headers[key]);
  }
  assert.equal((await stat(dirname(storePath))).mode & 0o777, 0o700);
  assert.equal((await stat(storePath)).mode & 0o777, 0o600);
  const encrypted = await readFile(storePath, 'utf8');
  noLeaks(encrypted);
  for (const value of [profile, 'install_id', mock.requests[0].headers['idempotency-key'], env.WANAPIS_PROFILE_ENCRYPTION_KEY]) {
    assert.ok(!encrypted.includes(value));
  }
  assert.deepEqual(await readdir(dirname(storePath)), ['profiles.enc']);
  const disk = new EncryptedFileSecretStore(config);
  const state = () => JSON.parse(disk.getSecret('state'));
  assert.deepEqual(state().idempotency, {});
  assert.equal(state().profiles[profile].status, 'anonymous');
  assert.equal(disk.getSecret('setup_token:' + profile), credentials.global.setup_token);
  await second.call('create_topup', { profile, ...usd });
  await second.stop();
  const third = await start(t, mock, env);
  await third.call('provision_api_key', args, /already exists/);
  await third.call('create_topup', { profile, ...usd });
  assert.equal(mock.requests.at(-1).headers['idempotency-key'], mock.requests.at(-2).headers['idempotency-key']);
  mock.order = paid;
  await third.call('check_payment_status', { profile, order_id: orderId });
  assert.equal(state().profiles[profile].status, 'paid');
  assert.deepEqual(state().idempotency, {});
  assert.deepEqual(state().orders, {});
  assert.equal(disk.getSecret('setup_token:' + profile), undefined);
  assert.equal(disk.getSecret('api_key:' + profile), credentials.global.api_key);
  noLeaks(await readFile(storePath, 'utf8'));
  assert.throws(() => new EncryptedFileSecretStore({ ...config, encryptionKey: '0'.repeat(64) }).getSecret('state'), /encrypted/);
  const envelope = JSON.parse(await readFile(storePath, 'utf8'));
  const bytes = Buffer.from(envelope.ciphertext, 'base64');
  bytes[0] ^= 1;
  envelope.ciphertext = bytes.toString('base64');
  await writeFile(storePath, JSON.stringify(envelope));
  await third.call('list_models', { profile }, /encrypted/);
  assert.deepEqual(JSON.parse(await readFile(storePath, 'utf8')), envelope);
});

test('a file path without a valid host key fails before disk or network access', async (t) => {
  const { storePath } = await fileConfig(t);
  for (const encryptionKey of [undefined, '', '0'.repeat(63), '0'.repeat(65), 'z'.repeat(64)]) {
    assert.throws(() => new EncryptedFileSecretStore({ storePath, encryptionKey }), /32-byte hex/);
  }
  const mock = await gateway(t);
  const { call } = await start(t, mock, { WANAPIS_PROFILES_PATH: storePath });
  await call('provision_api_key', { site: 'cn', profile: 'p' }, /ENCRYPTION_KEY/);
  assert.equal(mock.requests.length, 0);
  await assert.rejects(stat(dirname(storePath)), { code: 'ENOENT' });
});

test('schema and site restrictions reject invalid requests before calling the gateway', async (t) => {
  const mock = await gateway(t);
  const { provision, call } = await start(t, mock);
  for (const profile of ['', 'a'.repeat(65), '../user', 'bad name', 'foo\n', 'a:b', '名', 3]) {
    await call('provision_api_key', { site: 'cn', profile }, /Invalid arguments/);
  }
  for (const args of [{ site: 'other', profile: 'p' }, { profile: 'p' }, { site: 'cn' },
    { site: 'cn', profile: 'p', api_key: credentials.cn.api_key }]) {
    await call('provision_api_key', args, /Invalid arguments/);
  }
  await call('list_models', { profile: 'unknown' }, /not found/);
  assert.equal(mock.requests.length, 0);
  await provision('global');
  await provision('cn');
  assert.equal(mock.requests[0].headers['x-agent-install-id'], mock.requests[2].headers['x-agent-install-id']);
  for (const args of [
    { profile: 'global', ...cny }, { profile: 'cn', ...usd }, { profile: 'global', currency: 'USD', amount: 1000 },
    { profile: 'cn', ...cny, amount: 10 }, { profile: 'global', ...usd, currency: 'EUR' },
    { profile: 'cn', ...cny, amount: 1000.5 }, { profile: 'cn', ...cny, setup_token: credentials.cn.setup_token },
  ]) await call('create_topup', args, /Invalid/);
  for (const id of ['../', orderId + '/x', orderId.toUpperCase(), orderId.slice(1), orderId + '0']) {
    await call('check_payment_status', { profile: 'global', order_id: id }, /Invalid arguments/);
  }
  await call('check_payment_status', { profile: 'cn', order_id: orderId, extra: 1 }, /Invalid arguments/);
  await call('list_models', { profile: 'cn', include_pricing: 'false' }, /Invalid arguments/);
  await call('list_models', { profile: 'cn', extra: 1 }, /Invalid arguments/);
  assert.equal(mock.requests.length, 4);
});

test('models require Bearer verification and degrade safely without a visible public quote', async (t) => {
  const mock = await gateway(t);
  const { provision, call } = await start(t, mock);
  const profile = 'global';
  const list = (args) => call('list_models', { profile, ...args });
  const models = mock.models;
  mock.models = { error: { message: secrets.join(' ') } };
  assert.equal((await provision(profile)).verified, false);
  await call('list_models', { profile }, /verify/);
  mock.models = models;
  const count = mock.requests.length;
  assert.ok((await list({ include_pricing: false })).models.every((m) => m.pricing === null));
  assert.equal(mock.requests.length, count + 1);
  mock.pricingStatus = 403;
  assert.ok((await list()).models.every((m) => m.pricing === null));
  mock.pricingStatus = 503;
  assert.equal((await list()).models[0].pricing, null);
  mock.pricingStatus = 200;
  mock.pricing.data.push({ model_name: 'unpriced', model_price: null, media_capabilities: caps });
  assert.deepEqual((await list()).models[1], { id: 'unpriced', pricing: null, media_capabilities: caps });
  mock.pricing.data.at(-1).model_price = 0;
  assert.equal((await list()).models[1].pricing.model_price, 0);
  for (const version of [2, '1', null, undefined]) {
    mock.pricing.media_capability_version = version;
    const result = await list();
    assert.equal(result.models[0].pricing.model_price, 0.3);
    assert.ok(!JSON.stringify(result).includes('media_capabilities'));
  }
  mock.pricing.data.push(mock.pricing.data[0]);
  assert.equal((await list()).models[0].pricing, null);
});

test('reject swapped sites, redirected credential targets and reflected secrets, including gateway errors', async (t) => {
  const mock = await gateway(t);
  const { call } = await start(t, mock);
  const profile = 'global';
  const args = { profile, site: profile };
  mock.next = { status: 503, data: { error: { message: secrets.join(' ') } } };
  await call('provision_api_key', args, /503/);
  for (const override of [
    { site: 'cn' }, { base_url: 'https://untrusted.invalid/v1' },
    { topup_endpoint: 'https://api.wanapis.com/v1/agent/topup' },
    { account_claim_url: 'https://wanapi.ai/claim#' + credentials.global.setup_token },
  ]) {
    mock.onboard = override;
    await call('provision_api_key', args, /Invalid|match|Unsafe/);
  }
  assert.ok(mock.requests.every((r) => r.path === '/v1/agent/onboard'));
  mock.onboard = {};
  await call('provision_api_key', args);
  mock.next = { status: 403, data: { error: { message: secrets.join(' ') } } };
  await call('create_topup', { profile, ...usd }, /403/);
  mock.topup = { checkout_url: 'https://checkout.stripe.com/pay/' + credentials.global.setup_token };
  await call('create_topup', { profile, ...usd }, /Unsafe/);
  mock.topup = { ...credentials.global, extra: secrets };
  await call('create_topup', { profile, ...usd });
  mock.order = { reason: credentials.global.setup_token };
  await call('check_payment_status', { profile, order_id: orderId }, /Unsafe/);
  mock.models.data[0].id = credentials.global.api_key;
  await call('list_models', { profile }, /verify/);
  mock.models.data[0].id = 'image';
  mock.pricing.data[0].media_capabilities = { nested: [credentials.global.setup_token] };
  assert.equal((await call('list_models', { profile })).models[0].pricing, null);
});

test('payment links are site-specific and QR validation counts bytes and rejects terminal controls', async (t) => {
  const mock = await gateway(t);
  const { provision, call } = await start(t, mock);
  await provision('global');
  await provision('cn');
  for (const topup of [
    { checkout_url: 'https://checkout.stripe.com.evil.invalid/pay' },
    { checkout_url: 'https://checkout.stripe.com@evil.invalid/pay' },
    { checkout_url: 'https://pay.wanapis.com/session' }, { checkout_url: 'http://checkout.stripe.com/pay' },
    { qr_image_url: null }, { qr_ascii: 'x' }, { currency: 'CNY' }, { amount: 1950 },
  ]) {
    mock.topup = topup;
    const output = await call('create_topup', { profile: 'global', ...usd }, /Invalid/);
    assert.doesNotMatch(output.error, /https?:/);
  }
  for (const topup of [
    { checkout_url: 'https://checkout.stripe.com/pay' }, { checkout_url: 'https://pay.wanapis.com.evil.invalid/qr/' },
    { qr_image_url: 'https://evil.invalid/qr/x' }, { qr_image_url: 'https://pay.wanapis.com/other/x' },
    { qr_image_url: 'https://pay.wanapis.com/qr/%2e%2e/other' }, { qr_image_url: null },
    ...['', '  \n', null, '\x1b[31m█', 'a\r\n', 'a\t', '█\x00', '\x7fx', '\x9b1m', '█'.repeat(5462)].map((qr_ascii) => ({ qr_ascii })),
  ]) {
    mock.topup = topup;
    const output = await call('create_topup', { profile: 'cn', ...cny }, /Invalid/);
    assert.doesNotMatch(output.error, /https?:|\x1b/);
  }
  mock.topup = { qr_ascii: '█'.repeat(5461) + '\n' };
  assert.equal(Buffer.byteLength((await call('create_topup', { profile: 'cn', ...cny })).qr_ascii), 16384);
});

test('expired and failed clear only the matching idempotency key and preserve the first-payment proof', async (t) => {
  const mock = await gateway(t);
  const { call, provision } = await start(t, mock);
  const profile = 'cn';
  await provision(profile);
  const create = () => call('create_topup', { profile, ...cny });
  const check = () => call('check_payment_status', { profile, order_id: orderId });
  await create();
  for (const status of ['expired', 'failed']) {
    const key = mock.requests.at(-1).headers['idempotency-key'];
    mock.order = { status: 'pending' };
    mock.headers = { 'Retry-After': '0' };
    assert.equal((await check()).retry_after_seconds, 1);
    await create();
    assert.equal(mock.requests.at(-1).headers['idempotency-key'], key);
    mock.headers = { 'Retry-After': new Date(Date.now() + 60000).toUTCString() };
    mock.order = { status, reason: 'closed' };
    const out = await check();
    assert.equal(out.status, status);
    assert.equal(out.reason, 'closed');
    assert.ok(Number.isInteger(out.retry_after_seconds) && out.retry_after_seconds > 3 && out.retry_after_seconds <= 60);
    await create();
    const { headers } = mock.requests.at(-1);
    assert.equal(headers['x-wanapi-setup'], credentials.cn.setup_token);
    assert.notEqual(headers['idempotency-key'], key);
  }
  for (const invalid of [{ order_id: 'ord_' + '0'.repeat(32) }, { paid_at: null }, { credited_quota: 0 },
    { balance_quota: -1 }, { currency: 'USD' }, { can_resume: 'true' }]) {
    mock.order = { ...paid, ...invalid };
    await call('check_payment_status', { profile, order_id: orderId }, /Invalid/);
  }
  await create();
  assert.equal(mock.requests.at(-1).headers['x-wanapi-setup'], credentials.cn.setup_token);
});

test('a lost checkout retries in_progress but retires an order_closed key without creating a new order', async (t) => {
  const mock = await gateway(t);
  const { provision, call } = await start(t, mock);
  await provision('global');
  const create = (error) => call('create_topup', { profile: 'global', ...usd }, error);
  mock.next = { drop: true };
  await create(/Retry/);
  const original = mock.requests.at(-1).headers['idempotency-key'];
  for (const code of ['in_progress', 'order_closed']) {
    mock.next = { status: 409, data: { error: { code, order_id: orderId, message: secrets.join(' ') } } };
    await create(code === 'in_progress' ? /409/ : new RegExp('order_closed.*' + orderId));
    assert.equal(mock.requests.at(-1).headers['idempotency-key'], original);
  }
  assert.equal(mock.requests.filter((r) => r.path === '/v1/agent/topup').length, 3);
  await create();
  assert.notEqual(mock.requests.at(-1).headers['idempotency-key'], original);
});

test('concurrent provisioning cannot overwrite a profile and default credentials never survive restart', async (t) => {
  const mock = await gateway(t);
  const first = await start(t, mock);
  const profile = 'same-name';
  await Promise.all([
    first.provision('cn', profile),
    first.call('provision_api_key', { profile, site: 'global' }, /in progress|already exists/),
  ]);
  assert.equal(mock.requests.filter((r) => r.path === '/v1/agent/onboard').length, 1);
  assert.equal((await first.call('list_models', { profile })).site, 'cn');
  await first.stop();
  const second = await start(t, mock);
  await second.call('list_models', { profile }, /not found/);
});
