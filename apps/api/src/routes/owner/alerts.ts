import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { createAlertService } from '../../notify/alerts.js';

type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
/** GET returns { alerts: Alert[] }; POST :id/ack returns { acknowledged: boolean };
 * POST ack-all returns { acknowledged: number }. */
export function registerOwnerAlertRoutes(app: FastifyInstance, deps: { database: Pool; requireOwner: Guard; requireOrigin: Guard }) {
  const alerts = createAlertService({ database: deps.database });
  app.get<{ Querystring: { include?: string } }>('/api/owner/alerts', { preHandler: deps.requireOwner }, async request => ({ alerts: await alerts.list({ includeAcknowledged: request.query.include === 'all' }) }));
  app.post('/api/owner/alerts/ack-all', { preHandler: [deps.requireOrigin, deps.requireOwner] }, async () => alerts.acknowledgeAll());
  app.post<{ Params: { id: string } }>('/api/owner/alerts/:id/ack', { preHandler: [deps.requireOrigin, deps.requireOwner] }, async request => alerts.acknowledge(request.params.id));
}
