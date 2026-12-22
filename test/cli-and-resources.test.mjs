import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EncryptedFileSecretStore } from '../src/profiles.js';
import { onboardingGuideData, renderOnboardingGuide, renderHttp402Guide } from '../src/agent-docs.js';
import { credentials, secrets, orderId, usd, cny, paid, noLeaks, gateway, fileConfig } from './helpers/agent-fixture.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const preload = ['--require', './test/helpers/agent-gateway.cjs'];
const cli = 'src/cli.js';

// No inherited keys, host settings or network. The preload aborts on any fetch.
function offline(args, input, code = 0) {
  const child = spawnSync(process.execPath, [...preload, ...args], {
    cwd, input, env: {}, encoding: 'utf8', timeout: 10000,
  });
  noLeaks([child.stdout, child.stderr]);
  assert.equal(child.status, code, child.stderr);
  if (!code) assert.equal(child.stderr, '');
  return code ? child.stderr : child.stdout;
}

async function run(mock, env, args, code = 0) {
  const child = fork(cli, args, {
    cwd, execArgv: preload, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      WANAPIS_AGENT_GLOBAL_BASE_URL: mock.base, WANAPIS_AGENT_CN_BASE_URL: mock.base,
      ...(mock.ipc && { AGENT_MOCK_IPC: '1' }), ...(mock.waits && { AGENT_RECORD_WAITS: '1' }), ...env,
    },
  });
  const closed = once(child, 'close');
  child.on('message', ({ id, request, wait }) => {
    if (wait !== undefined) mock.waits.push(wait);
    else child.send({ id, reply: mock.ipc(request) });
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', (s) => { stdout += s; });
  child.stderr.setEncoding('utf8').on('data', (s) => { stderr += s; });
  const [status] = await closed;
  noLeaks([stdout, stderr]);
  if (env.WANAPIS_PROFILE_ENCRYPTION_KEY) {
    assert.ok(!(stdout + stderr).includes(env.WANAPIS_PROFILE_ENCRYPTION_KEY));
  }
  assert.equal(status, code, stderr);
  assert.equal(code === 1 ? stdout : stderr, '');
  const text = code === 1 ? stderr : stdout;
  return args.includes('--json') ? JSON.parse(text) : text;
}

test('wanapi-agent bin, help, version and safe parser diagnostics', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.bin['wanapi-agent'], cli);
  assert.equal(offline([cli, '--version']).trim(), pkg.version);
  const help = offline([cli, '--help']);
  assert.equal(offline([cli, '-h']), help);
  for (const name of ['guide', 'onboard', 'topup', 'status', 'models']) assert.ok(help.includes(name));
  for (const args of [
    ['guide', '--site', 'other'], ['guide', '--format', 'text'], ['guide', '--' + credentials.cn.api_key],
    [credentials.global.api_key], ['models', '--profile', credentials.cn.setup_token],
    ['onboard', '--site', 'cn', '--profile', credentials.cn.api_key], ['models', '--profile', 'setup_token'],
  ]) assert.ok(offline([cli, ...args], undefined, 1).trim());
});

for (const site of ['global', 'cn', 'all']) {
  test(`offline ${site} guides agree across Markdown and JSON and isolate each site`, () => {
    const args = [cli, 'guide', '--site', site];
    const md = offline([...args, '--format', 'md']);
    const data = JSON.parse(offline([...args, '--format', 'json']));
    assert.equal(md.trimEnd(), renderOnboardingGuide({ site }));
    assert.deepEqual(data, onboardingGuideData({ site }));
    if (site === 'all') assert.equal(offline([cli, 'guide']), md);
    assert.deepEqual(data.mcp_tools, ['provision_api_key', 'list_models', 'create_topup', 'check_payment_status']);
    assert.deepEqual(data.polling.backoff_seconds, [3, 6, 12, 15]);
    assert.match(md, /Retry-After/);
    assert.match(md, /can_resume=true/);
    assert.match(md, /account_claim_url/);
    assert.match(md, /WANAPIS_PROFILE_ENCRYPTION_KEY/);
    const http = renderHttp402Guide({ site });
    noLeaks(http);
    const examples = [...http.matchAll(/```json\n([^]*?)\n```/g)].map((m) => JSON.parse(m[1]));
    assert.equal(examples.length, 2);
    assert.equal(examples[0].error.param, '');
    assert.equal(examples[1].type, 'error');
    for (const { error } of examples) {
      assert.equal(error.code, 'insufficient_user_quota');
      assert.match(error.payment.order_id, /^ord_[a-f0-9]{32}$/);
      assert.ok(error.payment.topup_url.startsWith('https://'));
      assert.equal(!!error.payment.qr_image_url, error.payment.currency === 'CNY');
    }
    for (const text of [md, JSON.stringify(data), http]) {
      for (const token of ['https://api.wanapi.ai/v1', 'Stripe', 'USD', '510', '1050', '1950']) {
        assert.equal(text.includes(token), site !== 'cn', token);
      }
      for (const token of ['https://api.wanapis.com/v1', 'Alipay', 'CNY', '1000', '3000', '5000']) {
        assert.equal(text.includes(token), site !== 'global', token);
      }
    }
  });
}

test('onboarding requires both encryption settings before any file or gateway operation', async (t) => {
  const mock = await gateway(t);
  const { storePath, env } = await fileConfig(t);
  for (const config of [{}, { WANAPIS_PROFILES_PATH: storePath }, { WANAPIS_PROFILE_ENCRYPTION_KEY: env.WANAPIS_PROFILE_ENCRYPTION_KEY },
    { ...env, WANAPIS_PROFILE_ENCRYPTION_KEY: 'x'.repeat(64) }]) {
    const message = await run(mock, config, ['onboard', '--site', 'cn', '--profile', 'demo'], 1);
    assert.match(message, /WANAPIS_PROFILES_PATH.*WANAPIS_PROFILE_ENCRYPTION_KEY.*openssl rand -hex 32.*provision_api_key/s);
  }
  assert.equal(mock.requests.length, 0);
  await assert.rejects(stat(dirname(storePath)), { code: 'ENOENT' });
});

for (const site of ['global', 'cn']) {
  test(`${site} separate CLI processes share encrypted profiles, verify models, show checkout and watch pending → paid`, async (t) => {
    const mock = await gateway(t);
    const config = await fileConfig(t);
    const { storePath, env } = config;
    const disk = new EncryptedFileSecretStore(config);
    const profile = 'shell-demo';
    const call = (cmd, ...args) => run(mock, env, [cmd, '--profile', profile, ...args]);
    const tier = site === 'global' ? usd : cny;
    const topup = ['--amount', String(tier.amount), '--currency', tier.currency];
    const check = ['--order', orderId];
    const meta = await call('onboard', '--site', site, '--client-name', 'Agent.1', '--email', 'demo@example.com', '--json');
    assert.equal(meta.site, site);
    assert.equal(meta.profile, profile);
    assert.equal(meta.verified, true);
    assert.deepEqual(mock.requests[0].args, { client_name: 'Agent.1', email: 'demo@example.com' });
    assert.equal(mock.requests[1].path, '/v1/models');
    assert.equal((await stat(dirname(storePath))).mode & 0o777, 0o700);
    assert.equal((await stat(storePath)).mode & 0o777, 0o600);
    const encrypted = await readFile(storePath, 'utf8');
    noLeaks(encrypted);
    assert.deepEqual(Object.keys(JSON.parse(encrypted)).sort(), ['ciphertext', 'iv', 'tag', 'version']);
    assert.ok(!encrypted.includes(profile) && !encrypted.includes(config.encryptionKey));
    assert.ok(disk.getSecret('setup_token:' + profile) === credentials[site].setup_token);
    const models = await call('models', '--json');
    assert.equal(models.models[0].pricing.model_price, 0.3);
    assert.equal(models.models[1].pricing, null);
    const pricing = mock.requests.at(-1);
    assert.equal(pricing.path, site === 'global' ? '/api/pricing?surface=wanapi' : '/api/pricing');
    assert.equal(pricing.headers.authorization, undefined);
    assert.equal(pricing.headers['x-wanapi-setup'], undefined);
    const count = mock.requests.length;
    assert.ok((await call('models', '--no-pricing', '--json')).models.every((m) => m.pricing === null));
    assert.equal(mock.requests.length, count + 1);
    const order = await call('topup', ...topup, '--json');
    assert.equal(order.order_id, orderId);
    assert.deepEqual(mock.requests.at(-1).args, tier);
    assert.ok(mock.requests.at(-1).headers['x-wanapi-setup'] === credentials[site].setup_token);
    const output = await call('topup', ...topup);
    assert.equal(mock.requests.at(-1).headers['idempotency-key'], mock.requests.at(-2).headers['idempotency-key']);
    assert.ok(output.includes(order.checkout_url) && output.includes(orderId));
    assert.match(output, /human.*confirm payment/);
    if (site === 'cn') {
      assert.match(output, /CNY 10\.00/);
      assert.equal(order.qr_ascii, ' ▀▄\n █▀\n');
      assert.ok(output.includes(order.qr_image_url) && output.includes(order.qr_ascii));
    } else {
      assert.match(output, /USD 5\.10/);
      assert.match(order.checkout_url, /^https:\/\/checkout\.stripe\.com\//);
      assert.ok(!('qr_ascii' in order));
    }
    const before = mock.requests.length;
    assert.equal((await call('status', ...check, '--json')).retry_after_seconds, 3);
    assert.equal(mock.requests.length, before + 1);
    let polls = 0;
    mock.headers = { 'Retry-After': '1' };
    mock.order = () => ++polls === 1 ? {} : paid;
    const result = await call('status', ...check, '--watch', '--max-wait', '4', '--json');
    assert.equal(polls, 2);
    assert.equal(result.status, 'paid');
    assert.equal(result.can_resume, true);
    assert.ok(!disk.getSecret('setup_token:' + profile));
    assert.ok(disk.getSecret('api_key:' + profile) === credentials[site].api_key);
    assert.deepEqual(JSON.parse(disk.getSecret('state')).orders, {});
    noLeaks(await readFile(storePath, 'utf8'));
    assert.deepEqual(await readdir(dirname(storePath)), ['profiles.enc']);
  });
}

test('watch increases the fallback delay up to 15 seconds and never caps an explicit Retry-After', async (t) => {
  const mock = await gateway(t);
  const { env } = await fileConfig(t);
  const profile = ['--profile', 'watcher'];
  await run(mock, env, ['onboard', ...profile, '--site', 'global']);
  const check = (id) => ['status', ...profile, '--order', id, '--watch', '--json'];
  let polls = 0;
  mock.waits = [];
  mock.order = () => ++polls === 6 ? { status: 'expired' } : {};
  assert.equal((await run(mock, env, check(orderId))).status, 'expired');
  assert.deepEqual(mock.waits, [3000, 6000, 12000, 15000, 15000]);
  mock.waits = [];
  mock.headers = { 'Retry-After': '23' };
  mock.order = () => ++polls === 8 ? { ...paid, can_resume: false } : {};
  const settled = await run(mock, env, check('ord_' + 'd'.repeat(32)));
  assert.equal(settled.can_resume, false);
  assert.equal(settled.status, 'paid');
  assert.deepEqual(mock.waits, [23000]);
});

test('only watch retries rate-limited order reads and never treats a 429 as a pending or paid order', async (t) => {
  const mock = await gateway(t);
  const { env } = await fileConfig(t);
  const profile = ['--profile', 'limited'];
  await run(mock, env, ['onboard', ...profile, '--site', 'cn']);
  const check = ['status', ...profile, '--order', orderId, '--json'];
  const limited = { status: 429, headers: { 'Retry-After': '19' }, data: { error: { message: secrets.join(' ') } } };
  mock.waits = [];
  mock.next = limited;
  assert.match((await run(mock, env, check, 1)).error, /429/);
  mock.next = limited;
  assert.match((await run(mock, env, [...check, '--watch', '--max-wait', '0'], 1)).error, /429/);
  assert.deepEqual(mock.waits, []);
  mock.next = limited;
  mock.order = paid;
  assert.equal((await run(mock, env, [...check, '--watch'])).status, 'paid');
  assert.deepEqual(mock.waits, [19000]);
});

test('watch respects long Retry-After, exits 2 while pending and stops on either unpaid terminal state', async (t) => {
  const mock = await gateway(t);
  const { env } = await fileConfig(t);
  const profile = ['--profile', 'p'];
  await run(mock, env, ['onboard', ...profile, '--site', 'cn']);
  mock.headers = { 'Retry-After': '90' };
  const check = ['status', ...profile, '--order', orderId, '--watch', '--max-wait', '0.2', '--json'];
  const before = mock.requests.length;
  const pending = await run(mock, env, check, 2);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.retry_after_seconds, 90);
  assert.equal(mock.requests.length, before + 1);
  for (const status of ['expired', 'failed']) {
    mock.order = { status };
    assert.equal((await run(mock, env, check)).status, status);
  }
  assert.equal(mock.requests.length, before + 3);
});

test('CLI rejects invalid input, tampered checkout links, terminal escapes and reflected secrets', async (t) => {
  const mock = await gateway(t);
  const { env } = await fileConfig(t);
  const profile = ['--profile', 'p'];
  const topup = ['topup', ...profile, '--amount', '1000', '--currency', 'CNY'];
  await run(mock, env, ['onboard', ...profile, '--site', 'cn']);
  const before = mock.requests.length;
  for (const args of [
    ['topup', ...profile, '--amount', '510', '--currency', 'USD'],
    ['topup', ...profile, '--amount', '1e3', '--currency', 'CNY'],
    ['status', ...profile, '--order', '../'],
    ['status', ...profile, '--order', orderId, '--watch', '--max-wait', '-1'],
  ]) await run(mock, env, args, 1);
  assert.equal(before, mock.requests.length);
  for (const bad of [
    { checkout_url: 'https://pay.wanapis.com.evil.invalid/a' },
    { qr_image_url: 'https://pay.wanapis.com/qr/%2e%2e/x' },
    { qr_ascii: '\x1b[31m█' }, { qr_ascii: credentials.cn.setup_token },
    { checkout_url: 'https://pay.wanapis.com/' + credentials.cn.api_key },
  ]) {
    mock.topup = bad;
    const error = await run(mock, env, topup, 1);
    assert.doesNotMatch(error, /https?:|\x1b/);
    assert.match(error, /Invalid|Unsafe/);
  }
  mock.next = { status: 503, data: { error: { message: secrets.join(' ') } } };
  assert.match((await run(mock, env, [...topup, '--json'], 1)).error, /503/);
  mock.order = { reason: credentials.cn.setup_token };
  await run(mock, env, ['status', ...profile, '--order', orderId], 1);
  mock.models.data[0].id = credentials.cn.api_key;
  await run(mock, env, ['models', ...profile], 1);
});

// Run actual SDK stdio handlers. Replies can arrive in a different order.
function rpcBatch(requests) {
  const input = requests.map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params })).join('\n') + '\n';
  const replies = offline(['src/index.js'], input).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(replies.length, requests.length);
  return replies.sort((a, b) => a.id - b.id);
}

test('MCP advertises resources and prompts without a key, keeps 12 tools and serves canonical Markdown only', () => {
  const onboarding = 'wanapi://docs/onboarding-guide';
  const http = 'wanapi://docs/http-402-protocol';
  const [hello, tools, list, guide, protocol, unknown] = rpcBatch([
    ['initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'offline', version: '1' } }],
    ['tools/list', {}], ['resources/list', {}], ['resources/read', { uri: onboarding }],
    ['resources/read', { uri: http }], ['resources/read', { uri: 'wanapi://docs/' + credentials.cn.api_key }],
  ]);
  for (const capability of ['tools', 'resources', 'prompts']) {
    assert.deepEqual(hello.result.capabilities[capability], {});
  }
  assert.equal(tools.result.tools.length, 12);
  assert.deepEqual(list.result.resources.map((r) => r.uri), [onboarding, http]);
  assert.ok(list.result.resources.every((r) => r.mimeType === 'text/markdown'));
  for (const [reply, uri, render] of [[guide, onboarding, renderOnboardingGuide], [protocol, http, renderHttp402Guide]]) {
    assert.deepEqual(reply.result.contents, [{ uri, mimeType: 'text/markdown', text: render({ site: 'all' }) }]);
  }
  const text = protocol.result.contents[0].text;
  for (const token of ['X-WanAPI-Payment: v0', 'OpenAI', 'Anthropic', '403', 'topup_url', 'at most once', 'upstream']) {
    assert.ok(text.includes(token), token);
  }
  assert.equal(unknown.error.code, -32002);
  assert.match(unknown.error.message, /unknown.*resource/i);
});

test('MCP prompt arguments, human payment boundary, existing-order recovery and safe errors', () => {
  const bootstrap = 'bootstrap_wanapi';
  const recover = 'handle_insufficient_balance';
  const get = (name, args) => ['prompts/get', { name, arguments: args }];
  const [list, start, cn, reuse, create, ...invalid] = rpcBatch([
    ['prompts/list', {}], get(bootstrap, { site: 'global', profile: 'demo-1' }), get(bootstrap, { site: 'cn' }),
    get(recover, { profile: 'demo-1', order_id: orderId }), get(recover, { profile: 'demo-1' }),
    get(bootstrap), get(bootstrap, { site: 'all' }), get(bootstrap, { site: 'cn', profile: '../x' }),
    get(bootstrap, { site: 'cn', profile: credentials.cn.api_key }),
    get(bootstrap, { site: 'cn', extra: credentials.cn.setup_token }),
    get(bootstrap, { site: 'cn', [credentials.cn.api_key]: 2 }), get(recover, {}),
    get(recover, { profile: credentials.global.setup_token }), get(recover, { profile: 'demo', order_id: 'ord_bad' }),
    get(recover, { profile: 'demo', order_id: 4 }), get(credentials.global.api_key, {}),
  ]);
  const definitions = list.result.prompts;
  assert.deepEqual(definitions.map((p) => p.name), [bootstrap, recover]);
  assert.deepEqual(definitions.map((p) => p.arguments.map((a) => [a.name, a.required])), [
    [['site', true], ['profile', false]], [['profile', true], ['order_id', false]],
  ]);
  function text(reply) {
    const [message] = reply.result.messages;
    assert.equal(message.role, 'user');
    assert.equal(message.content.type, 'text');
    return message.content.text;
  }
  assert.match(text(start), /provision_api_key.*global.*demo-1.*list_models.*create_topup.*checkout_url.*manual.*check_payment_status.*Retry-After.*can_resume=true/s);
  assert.doesNotMatch(text(start), /CNY|Alipay/);
  assert.match(text(cn), /Alipay.*qr_ascii/s);
  assert.doesNotMatch(text(cn), /USD|Stripe/);
  assert.ok(text(reuse).includes(orderId));
  assert.doesNotMatch(text(reuse), /create_topup/);
  assert.match(text(create), /create_topup/);
  for (const reply of [start, cn, reuse, create]) {
    assert.match(text(reply), /human/i);
    assert.match(text(reply), /card details/);
    assert.match(text(reply), /can_resume=true/);
  }
  for (const reply of [reuse, create]) {
    assert.match(text(reply), /demo-1.*check_payment_status.*at most once.*never sent it upstream/s);
  }
  for (const reply of invalid) assert.equal(reply.error?.code, -32602);
});
