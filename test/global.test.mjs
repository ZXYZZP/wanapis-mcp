import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const globalOrigin = 'https://api.wanapi.ai';
const aliases = { WANAPI_API_KEY: 'fixture-key', WANAPI_BASE_URL: globalOrigin + '/v1' };

for (const [scenario, env, origin] of [
  ['WANAPI aliases alone', aliases, globalOrigin],
  ['nonempty WANAPIS settings take priority', {
    WANAPIS_API_KEY: 'fixture-key', WANAPIS_BASE_URL: 'https://preferred.example/v1/',
    WANAPI_API_KEY: 'ignored', WANAPI_BASE_URL: 'https://ignored.example',
  }, 'https://preferred.example'],
  ['empty legacy key falls back independently of the URL', {
    ...aliases, WANAPIS_API_KEY: '', WANAPIS_BASE_URL: 'https://custom.example',
  }, 'https://custom.example'],
  ['empty legacy URL falls back independently of the key', {
    ...aliases, WANAPIS_API_KEY: 'fixture-key', WANAPI_API_KEY: 'ignored', WANAPIS_BASE_URL: '',
  }, globalOrigin],
  ['key alone preserves the mainland default', { WANAPI_API_KEY: 'fixture-key' }, 'https://api.wanapis.com'],
]) {
  test(`MCP and standalone CLI use the expected key and endpoint: ${scenario}`, () => {
    const run = (args, input) => JSON.parse(execFileSync(process.execPath,
      ['--require', './test/helpers/env-gateway.cjs', ...args], {
        cwd: root, input, encoding: 'utf8', timeout: 10000,
        env: { PATH: process.env.PATH, ...env, EXPECT_ORIGIN: origin },
      }));
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'wanapis_check_task', arguments: { kind: 'video', task_id: 'env-test' } } };
    const { result } = run(['src/index.js'], JSON.stringify(request) + '\n');
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(JSON.parse(result.content[0].text).status, 'queued');
    const cli = run(['plugins/wanapis-media/skills/wanapis-media/scripts/wanapis.mjs', 'task', 'env-test', '--kind', 'video']);
    assert.equal(cli.status, 'queued');
  });
}

test('npm and Codex list the global homepage and Glama identifies the maintainer', () => {
  const pkg = JSON.parse(read('package.json'));
  const plugin = JSON.parse(read('plugins/wanapis-media/.codex-plugin/plugin.json'));
  assert.equal(pkg.homepage, 'https://wanapi.ai');
  assert.equal(plugin.homepage, pkg.homepage);
  assert.equal(plugin.interface.websiteURL, pkg.homepage);
  const glama = JSON.parse(read('glama.json'));
  assert.equal(glama.$schema, 'https://glama.ai/mcp/schemas/server.json');
  assert.deepEqual(glama.maintainers, ['ZXYZZP']);
});

test('README documents both gateways, current payments and developer resources without retired IDs', () => {
  const readme = read('README.md');
  for (const link of ['https://wanapi.ai', 'https://api.wanapi.ai/v1', 'https://status.wanapi.ai',
    'https://wanapi.ai/llms.txt', 'https://wanapi.ai/pricing', 'https://portvane.ai',
    'https://wanapi.ai/compare/multimodal-api-pricing', 'https://wanapi.ai/docs/agent-onboarding',
    'https://wanapi.ai/guides/agent-http-402-payments',
    'https://wanapis.com', 'https://api.wanapis.com/v1', 'https://github.com/ZXYZZP/wanapi-quickstarts']) {
    assert.ok(readme.includes(link), link);
  }
  for (const term of ['WANAPIS_API_KEY', 'WANAPI_API_KEY', 'WANAPIS_BASE_URL', 'WANAPI_BASE_URL', 'Stripe', 'USD', 'Alipay']) {
    assert.ok(readme.includes(term), term);
  }
  assert.doesNotMatch(readme, /coinbase|usdc|500\s*\+|gpt-5\.5|claude-(?:sonnet-)?4\.7|gemini-2\.5-pro/i);
});

test('README and Glama describe FLUX 3.1 as an image model only', () => {
  const readme = read('README.md');
  assert.ok(readme.includes('flux-3.1-image'));
  assert.doesNotMatch(readme, /flux-3\.1-video/i);
  assert.doesNotMatch(read('glama.json'), /flux-3\.1-video/i);
});
