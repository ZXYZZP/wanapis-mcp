import { AgentError, assertProfileName, assertPublic } from './profiles.js';
import {
  agentBaseUrl, onboard, verifyModels, fetchPublicPricing, modelWithPricing,
  validateTier, createTopup, checkPaymentStatus, ClosedOrderError,
} from './agent-client.js';

// Both transports use the same credential boundary, idempotency keys and order lifecycle.
export async function runAgentTool(profiles, name, args, { fallbackSeconds, timeout } = {}) {
  const { profile, amount, currency } = args;
  if (name === 'provision_api_key') {
    assertProfileName(profile);
    const operation = profiles.beginOnboard(args.site, profile);
    const metadata = await onboard({
      ...operation, site: args.site, clientName: args.client_name, email: args.email,
    }, (record, key, token) => profiles.saveProfile(profile, record, key, token));
    const { apiKey, setupToken } = profiles.getProfile(profile);
    const { ok: verified } = await verifyModels({ baseUrl: agentBaseUrl(metadata.site, metadata.base_url), apiKey, setupToken });
    const result = { profile, ...metadata, verified };
    assertPublic(result, [apiKey, setupToken, operation.idempotencyKey]);
    return result;
  }

  const { metadata, apiKey, setupToken } = profiles.getProfile(profile);
  const { site } = metadata;
  const baseUrl = agentBaseUrl(site, metadata.base_url);
  const auth = { site, baseUrl, apiKey, setupToken };
  if (name === 'create_topup') {
    validateTier(site, amount, currency);
    const operation = profiles.beginTopup(profile, amount, currency);
    try {
      const order = await createTopup({ ...auth, ...operation, amount, currency });
      profiles.rememberOrder(profile, operation, order.order_id);
      return order;
    } catch (error) {
      if (error instanceof ClosedOrderError) {
        assertPublic(error.message, [apiKey, setupToken, operation.idempotencyKey]);
        profiles.closeTopup(profile, operation);
      }
      throw error;
    }
  }
  if (name === 'check_payment_status') {
    const order = await checkPaymentStatus({ ...auth, orderId: args.order_id, fallbackSeconds, timeout });
    if (order.status !== 'pending') profiles.finishOrder(profile, order.order_id, order.status);
    return order;
  }
  if (name !== 'list_models') throw new AgentError('Unknown profile operation');
  const verified = await verifyModels(auth);
  if (!verified.ok) throw new AgentError('Could not verify the model list for this profile');
  const catalog = args.include_pricing === false ? null : await fetchPublicPricing({ baseUrl, site }, [apiKey, setupToken]);
  const result = { site, models: verified.models.map((model) => modelWithPricing(model, catalog)) };
  if (catalog?.pricing_version != null) result.pricing_version = catalog.pricing_version;
  assertPublic(result, [apiKey, setupToken]);
  return result;
}
