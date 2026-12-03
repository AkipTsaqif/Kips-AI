import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { createAlertService } from '../../notify/alerts.js';
import { DEFAULT_ALERT_SETTINGS, type createAlertSettings } from '../../notify/settings.js';

type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
/** GET returns { alerts: Alert[] }; POST :id/ack returns { acknowledged: boolean };
 * POST ack-all returns { acknowledged: number }. */
export function registerOwnerAlertRoutes(app: FastifyInstance, deps: { database: Pool; alertSettings: ReturnType<typeof createAlertSettings>; requireOwner: Guard; requireOrigin: Guard; ownerId: () => string | undefined }) {
  const alerts = createAlertService({ database: deps.database });
  app.get('/api/owner/alert-settings', { preHandler: deps.requireOwner }, async () => ({ current: await deps.alertSettings.get(), defaults: DEFAULT_ALERT_SETTINGS }));
  app.post('/api/owner/alert-settings', { preHandler: [deps.requireOrigin, deps.requireOwner], schema: { body: { type: 'object', additionalProperties: false, required: ['overageSpikeTokens', 'overageAlertsEnabled', 'negativeBalanceAlertsEnabled'], properties: { overageSpikeTokens: { type: 'integer', minimum: 0, maximum: 1_000_000_000_000 }, overageAlertsEnabled: { type: 'boolean' }, negativeBalanceAlertsEnabled: { type: 'boolean' } } } } }, async (request, reply) => {
    await deps.alertSettings.save(deps.ownerId()!, request.body as typeof DEFAULT_ALERT_SETTINGS);
    return reply.code(201).send({ current: await deps.alertSettings.get() });
  });
  app.get<{ Querystring: { include?: string } }>('/api/owner/alerts', { preHandler: deps.requireOwner }, async request => ({ alerts: await alerts.list({ includeAcknowledged: request.query.include === 'all' }) }));
  app.post('/api/owner/alerts/ack-all', { preHandler: [deps.requireOrigin, deps.requireOwner] }, async () => alerts.acknowledgeAll());
  app.post<{ Params: { id: string } }>('/api/owner/alerts/:id/ack', { preHandler: [deps.requireOrigin, deps.requireOwner] }, async request => alerts.acknowledge(request.params.id));
}
