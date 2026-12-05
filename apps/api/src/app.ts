import { createShopeePayManualGateway } from './payments/shopeepay.js';
import { MANUAL_MATCH_WINDOW, manualShopeePayRoutes } from './payments/manual.js';
import { sumopodWebhookRoutes } from './payments/sumopod-webhook.js';
import { paymentRoutes } from './payments/routes.js';
import { reconciliationRoutes } from './payments/reconciliation.js';
import Fastify, { type FastifyHttpOptions } from 'fastify';
import type { Server } from 'node:http';
import { createAppContext, type CreateAppOptions } from './context.js';
import { registerAuth } from './routes/auth.js';
import { registerAccount, registerBalance } from './routes/account.js';
import { registerOwnerUpstreams, registerOwnerUpstreamDelete } from './routes/owner/upstreams.js';
import { registerOwnerModelTests } from './routes/owner/model-tests.js';
import { registerOwnerReadiness } from './routes/owner/readiness.js';
import { registerOwnerPricing } from './routes/owner/pricing.js';
import { registerOwnerTopup } from './routes/owner/topup.js';
import { registerOwnerMerchant } from './routes/owner/merchant.js';
import { registerOwnerAlertRoutes } from './routes/owner/alerts.js';
import { registerHistory } from './routes/history.js';
import { registerStats } from './routes/stats.js';
import { registerGeneration } from './routes/v1/generation.js';
import { registerKeys } from './routes/keys.js';
import { registerModels } from './routes/v1/models.js';
import { registerPlayground } from './routes/playground.js';
import { registerCustomerModels } from './routes/models.js';
import { registerChat } from './routes/v1/chat.js';
import { registerEmbeddings } from './routes/v1/embeddings.js';
import { registerMessages } from './routes/v1/messages.js';
import { registerResponses } from './routes/v1/responses.js';

export type { CreateAppOptions } from './context.js';

export function createApp(options: CreateAppOptions) {
  const ctx = createAppContext(options);
  const app = Fastify<Server>({
    ...options.fastify,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  } as FastifyHttpOptions<Server>);
  app.addHook('onReady', async () => {
    const client = await ctx.database.connect();
    fence = client;
    ctx.setFenceState(false, undefined);
    try {
      const lock = await client.query("SELECT pg_try_advisory_lock(hashtextextended('kips-gateway-owner', 0)) AS acquired");
      if (!lock.rows[0].acquired) throw new Error('Gateway already owned');
      client.on('error', () => { ctx.setFenceState(false, undefined); for (const controller of ctx.activeControllers) controller.abort(); });
      const generation = (await client.query('UPDATE gateway_fence SET generation = generation + 1 WHERE singleton = true RETURNING generation')).rows[0].generation;
      ctx.setFenceState(false, generation);
      // Every billing transaction takes FOR SHARE and checks this generation.
      // The UPDATE above therefore waits for all old-owner transactions before
      // recovery starts; an old transaction cannot commit after this generation.
      // Together with the exclusive lifetime lock, this rules out recovering a
      // hold concurrently with a still-live transaction from the prior owner.
      const holds = await client.query("SELECT id, user_id FROM billing_reservation WHERE status = 'held'");
      for (const row of holds.rows) await ctx.billing.release(row.id, row.user_id, 'recovered');
      ctx.setFenceState(true, generation);
    } catch (error) {
      ctx.setFenceState(false, undefined);
      fence = undefined;
      client.release(true);
      throw error;
    }
  });
  let fence: import('pg').PoolClient | undefined;
  app.addHook('onClose', async () => {
    ctx.setFenceState(false, undefined);
    for (const controller of ctx.activeControllers) controller.abort();
    if (fence) { await fence.query("SELECT pg_advisory_unlock(hashtextextended('kips-gateway-owner', 0))").catch(() => {}); fence.release(); fence = undefined; }
  });

  // Auth routes were registered before payment plugins in the original monolith.
  registerAuth(app, ctx);

  // Payment plugins are registered before the remaining gateway routes, as in the original monolith.
  if (options.payments) {
    const { manualShopeePay, gateway, ...terms } = options.payments;
    const sessionUser = async (request: import('fastify').FastifyRequest) => {
      const current = await ctx.session(request);
      return current?.user.emailVerified ? current.user.id : null;
    };
    if (manualShopeePay && (gateway || !options.ownerAccountId)) throw new Error('Manual ShopeePay needs an owner and cannot use an automated gateway');
    if (gateway?.provider === 'shopeepay-manual') throw new Error('Use manualShopeePay configuration');
    app.register(paymentRoutes, { ...terms, database: ctx.database, baseURL: ctx.baseURL, sessionUser, alerts: ctx.alerts,
      gateway: manualShopeePay ? createShopeePayManualGateway(manualShopeePay.staticPayload ?? null, async client => (await client.query('SELECT payload FROM payment_merchant_qris ORDER BY version DESC LIMIT 1')).rows[0]?.payload ?? null, MANUAL_MATCH_WINDOW) : gateway });
    app.register(reconciliationRoutes, { database: ctx.database, baseURL: ctx.baseURL, sessionUser, ownerAccountId: () => ctx.ownerId(), alerts: ctx.alerts });
    if (gateway?.provider === 'sumopod') app.register(sumopodWebhookRoutes, { database: ctx.database, baseURL: ctx.baseURL, sessionUser, ownerAccountId: () => ctx.ownerId(), alerts: ctx.alerts, secret: gateway.webhookSecret ?? '' });
    if (manualShopeePay) app.register(manualShopeePayRoutes, { database: ctx.database, baseURL: ctx.baseURL, sessionUser, ownerAccountId: () => ctx.ownerId(), alerts: ctx.alerts });
  }

  // Keep registration order stable: several routes overlap with payment and owner paths.
  registerAccount(app, ctx);
  registerOwnerUpstreams(app, ctx);
  registerOwnerModelTests(app, ctx);
  registerOwnerReadiness(app, ctx);
  registerOwnerUpstreamDelete(app, ctx);
  registerBalance(app, ctx);
  registerHistory(app, ctx);
  registerStats(app, ctx);
  registerGeneration(app, ctx);
  registerOwnerMerchant(app, ctx);
  registerOwnerTopup(app, ctx);
  registerOwnerPricing(app, ctx);
  registerOwnerAlertRoutes(app, { database: ctx.database, alertSettings: ctx.alertSettings, ownerId: ctx.ownerId, requireOwner: ctx.requireOwner, requireOrigin: ctx.requireOrigin });
  registerKeys(app, ctx);
  registerModels(app, ctx);
  registerPlayground(app, ctx);
  registerCustomerModels(app, ctx);
  registerChat(app, ctx);
  registerEmbeddings(app, ctx);
  registerMessages(app, ctx);
  registerResponses(app, ctx);
  return Object.assign(app, { fenceAlive: () => ctx.fenceAlive() });
}
