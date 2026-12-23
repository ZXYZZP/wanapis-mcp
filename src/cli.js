#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { AgentError, PROFILE_NAME, ProfileStore, assertProfileName, assertPublic } from './profiles.js';
import { GatewayTimeoutError, ORDER_ID, RateLimitError } from './agent-client.js';
import { runAgentTool } from './agent-operations.js';
import { DEFAULT_WAIT, POLL_SECONDS, onboardingGuideData, renderOnboardingGuide, storageHelp } from './agent-docs.js';

const help = `wanapi-agent — WanAPI profile and hosted checkout CLI

  wanapi-agent guide [--site global|cn|all] [--format md|json]
  wanapi-agent onboard --site global|cn --profile NAME [--client-name NAME] [--email ADDRESS] [--json]
  wanapi-agent models --profile NAME [--no-pricing] [--json]
  wanapi-agent topup --profile NAME --amount INTEGER --currency USD|CNY [--json]
  wanapi-agent status --profile NAME --order ORDER_ID [--watch] [--max-wait SECONDS] [--json]
  wanapi-agent --help | -h | --version

guide is offline. Profile commands require WANAPIS_PROFILES_PATH and
WANAPIS_PROFILE_ENCRYPTION_KEY. Only a human may confirm payment.
Amounts are USD cents or CNY fen. Watch defaults to ${DEFAULT_WAIT}s.
Exit 0 for a result, 2 for watch timeout while pending, 1 for errors.`;

const string = { type: 'string' };
const flag = { type: 'boolean' };
const common = { profile: string, json: flag };
const options = {
  guide: { site: string, format: string },
  onboard: { ...common, site: string, 'client-name': string, email: string },
  models: { ...common, 'no-pricing': flag },
  topup: { ...common, amount: string, currency: string },
  status: { ...common, order: string, watch: flag, 'max-wait': string },
};

function parse(command, args) {
  if (!Object.hasOwn(options, command)) throw new AgentError('Unknown command. Run wanapi-agent --help.');
  try {
    return parseArgs({ args, options: options[command], strict: true, allowPositionals: false }).values;
  } catch {
    // Node's parser may quote arbitrary argument values in its diagnostics.
    throw new AgentError('Invalid arguments. Run wanapi-agent --help.');
  }
}

function encryptedProfiles() {
  const { WANAPIS_PROFILES_PATH: storePath, WANAPIS_PROFILE_ENCRYPTION_KEY: encryptionKey } = process.env;
  if (!storePath?.trim() || !/^[a-f0-9]{64}$/i.test(encryptionKey)) {
    throw new AgentError(storageHelp + ' For memory-only onboarding, use provision_api_key in a persistent MCP session.');
  }
  return new ProfileStore({ storePath, encryptionKey });
}

function emit(value, json = false) {
  assertPublic(value);
  process.stdout.write((json ? JSON.stringify(value) : value) + '\n');
}

function summary(command, result) {
  if (command === 'onboard') {
    return [
      `Profile ${result.profile} (${result.site}) · ${result.status} · verified=${result.verified}`,
      'account_claim_url: ' + result.account_claim_url,
      'Use the checkout email to claim the account after the first payment.',
      ...(!result.verified ? ['Retry model discovery with the saved profile.'] : []),
    ].join('\n');
  }
  if (command === 'topup') {
    return [
      `${result.currency} ${(result.amount / 100).toFixed(2)} · ${result.order_id} · ${result.status}`,
      'checkout_url: ' + result.checkout_url,
      ...(result.qr_ascii ? ['qr_image_url: ' + result.qr_image_url, result.qr_ascii] : []),
      'Only a human may confirm payment at the hosted checkout. Never share card details here.',
    ].join('\n');
  }
  if (command === 'status') {
    return `${result.order_id} · ${result.status} · can_resume=${result.can_resume} · balance_quota=${result.balance_quota}`;
  }
  // Escape control characters in model IDs and arbitrary public pricing fields.
  return JSON.stringify(result, null, 2);
}

async function watchOrder(profiles, args, maxWait) {
  const deadline = performance.now() + maxWait * 1000;
  let pending;
  let rateLimit;
  for (let i = 0; ; i++) {
    const remaining = Math.ceil(deadline - performance.now());
    if (i && remaining <= 0) break;
    // Even a zero wait permits the initial status check.
    const timeout = maxWait === 0 ? 15000 : Math.max(1, Math.min(15000, remaining));
    const fallbackSeconds = POLL_SECONDS[Math.min(i, POLL_SECONDS.length - 1)];
    let delaySeconds;
    try {
      const order = await runAgentTool(profiles, 'check_payment_status', args, { fallbackSeconds, timeout });
      if (order.status !== 'pending') return order;
      pending = order;
      delaySeconds = order.retry_after_seconds;
    } catch (error) {
      if (pending && error instanceof GatewayTimeoutError && timeout === remaining) return pending;
      if (!(error instanceof RateLimitError)) throw error;
      rateLimit = error;
      delaySeconds = error.retryAfterSeconds ?? fallbackSeconds;
    }
    const budget = deadline - performance.now();
    if (budget <= 0) break;
    const delay = delaySeconds * 1000;
    await sleep(Math.ceil(Math.min(budget, delay)));
    if (delay >= budget) break;
  }
  // A rate limit by itself is not evidence that the order is pending.
  if (!pending) throw rateLimit;
  return pending;
}

async function execute(command, values) {
  const { profile, site, email, amount, currency, order, watch } = values;
  assertProfileName(profile);
  assertPublic(values);
  if (command === 'onboard') {
    const client_name = values['client-name'];
    if (!['global', 'cn'].includes(site)) throw new AgentError('Specify --site global or cn.');
    if (client_name !== undefined && !PROFILE_NAME.test(client_name)) throw new AgentError('Invalid --client-name.');
    if (email !== undefined && (email.length > 50 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      throw new AgentError('Invalid --email.');
    }
    return runAgentTool(encryptedProfiles(), 'provision_api_key', { profile, site, client_name, email });
  }
  if (command === 'models') {
    return runAgentTool(encryptedProfiles(), 'list_models', { profile, include_pricing: !values['no-pricing'] });
  }
  if (command === 'topup') {
    if (!/^\d+$/.test(amount) || !Number.isSafeInteger(Number(amount)) || !['USD', 'CNY'].includes(currency)) {
      throw new AgentError('Specify an integer --amount and --currency USD or CNY.');
    }
    return runAgentTool(encryptedProfiles(), 'create_topup', { profile, amount: Number(amount), currency });
  }
  if (!ORDER_ID.test(order)) throw new AgentError('Invalid --order. Expected ord_ followed by 32 lowercase hex digits.');
  const wait = values['max-wait'] ?? String(DEFAULT_WAIT);
  if (!/^\d+(\.\d+)?$/.test(wait) || Number(wait) * 1000 > 2147483647) {
    throw new AgentError('Invalid --max-wait. Use a nonnegative number of seconds within the Node timer range.');
  }
  const profiles = encryptedProfiles();
  const args = { profile, order_id: order };
  return watch ? watchOrder(profiles, args, Number(wait)) : runAgentTool(profiles, 'check_payment_status', args);
}

async function main([command, ...args]) {
  if (!command || ['-h', '--help'].includes(command)) return emit(help);
  if (command === '--version') return emit(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  const values = parse(command, args);
  if (command === 'guide') {
    const { site = 'all', format = 'md' } = values;
    if (format === 'md') return emit(renderOnboardingGuide({ site }));
    if (format === 'json') return emit(onboardingGuideData({ site }), true);
    throw new AgentError('Invalid --format. Choose md or json.');
  }
  const result = await execute(command, values);
  assertPublic(result);
  if (values.json) emit(result, true);
  else emit(summary(command, result));
  if (values.watch && result.status === 'pending') process.exitCode = 2;
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.exitCode = 1;
  let message = 'Agent operation failed.';
  if (error instanceof AgentError) {
    try { assertPublic(error.message); message = error.message; } catch { /* use the local fallback */ }
  }
  process.stderr.write((process.argv.includes('--json') ? JSON.stringify({ error: message }) : message) + '\n');
}
