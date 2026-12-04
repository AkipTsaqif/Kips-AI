import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { formatUnits } from '../billing/fixed.js';
import { creditPaymentOrder, orderReference } from './routes.js';
import type { ManualShopeePayOptions } from './manual.js';

export const reconciliationRoutes: FastifyPluginAsync<ManualShopeePayOptions> = async (app, options) => {
  const authorize = async (request: FastifyRequest, reply: FastifyReply, write: boolean) => {
    if (write ? request.headers.origin !== options.baseURL : request.headers.origin !== undefined && request.headers.origin !== options.baseURL) { await reply.code(403).send({ error: 'Invalid origin' }); return null; }
    const user = await options.sessionUser(request);
    if (!user) { await reply.code(401).send({ error: 'Verified session required' }); return null; }
    const owner = typeof options.ownerAccountId === 'function' ? options.ownerAccountId() : options.ownerAccountId;
    if (!owner || owner !== user) { await reply.code(403).send({ error: 'Owner required' }); return null; }
    return user;
  };
  const select = `SELECT r.*, o.id AS oid, o.status, o.provider AS order_provider, o.amount_idr AS order_amount, o.tier, o.credits, o.user_id, o.expires_at, u.email, s.action, s.note, s.ledger_id, s.resolved_at, resolver.email AS resolved_by_email
    FROM payment_reconciliation r LEFT JOIN payment_order o ON o.id=r.order_id LEFT JOIN "user" u ON u.id=o.user_id
    LEFT JOIN payment_reconciliation_resolution s ON s.reconciliation_id=r.id LEFT JOIN "user" resolver ON resolver.id=s.resolved_by`;
  const present = (r: any) => ({ id: r.id, reason: r.reason, provider: r.provider, orderId: r.order_id, orderReference: orderReference(r.order_id), amountIdr: Number(r.amount_idr), currency: r.currency, createdAt: r.created_at.toISOString(),
    order: r.oid ? { status: r.status === 'pending' && r.order_provider === 'shopeepay-manual' && r.expires_at <= new Date() ? 'expired' : r.status, tier: r.tier, credits: formatUnits(BigInt(r.credits)), amountIdr: Number(r.order_amount), userId: r.user_id, email: r.email } : null,
    canCredit: !r.action && !!r.oid && r.status !== 'paid' && ['late', 'balance_overflow'].includes(r.reason) && r.provider === r.order_provider && r.amount_idr === String(r.order_amount),
    resolution: r.action ? { action: r.action, note: r.note, ledgerId: r.ledger_id, resolvedBy: r.resolved_by_email, resolvedAt: r.resolved_at.toISOString() } : null });
  app.get<{ Querystring: { state?: string; cursor?: string } }>('/api/owner/payments/reconciliation', async (request, reply) => {
    if (!await authorize(request, reply, false)) return;
    const state = request.query.state ?? 'open';
    if (!['open', 'resolved'].includes(state)) return reply.code(400).send({ error: 'Invalid state' });
    let cursorTime: string | null = null;
    if (request.query.cursor !== undefined) {
      const cursor = await options.database.query(`SELECT r.created_at::text AS time FROM payment_reconciliation r LEFT JOIN payment_reconciliation_resolution s ON s.reconciliation_id=r.id WHERE r.id=$1 AND r.repeat_identity_active AND (s.reconciliation_id IS ${state === 'open' ? '' : 'NOT '}NULL)`, [request.query.cursor]);
      if (!cursor.rowCount) return reply.code(400).send({ error: 'Invalid cursor' });
      cursorTime = cursor.rows[0].time;
    }
    const rows = (await options.database.query(`${select} WHERE r.repeat_identity_active AND (s.reconciliation_id IS ${state === 'open' ? '' : 'NOT '}NULL) AND ($1::timestamptz IS NULL OR (r.created_at,r.id)<($1::timestamptz,$2::text)) ORDER BY r.created_at DESC,r.id DESC LIMIT 51`, [cursorTime, request.query.cursor ?? null])).rows;
    return { items: rows.slice(0, 50).map(present), nextCursor: rows.length > 50 ? rows[49].id : null };
  });
  const resolve = async (request: FastifyRequest<{ Params: { id: string }; Body: { note?: unknown } }>, reply: FastifyReply, action: 'credited' | 'dismissed') => {
    const owner = await authorize(request, reply, true); if (!owner) return;
    const note = request.body?.note;
    if (action === 'dismissed' && (typeof note !== 'string' || !note.trim() || note.trim().length > 500 || Object.keys(request.body ?? {}).some(k => k !== 'note'))) return reply.code(400).send({ error: 'Invalid note' });
    const client: PoolClient = await options.database.connect();
    try {
      await client.query('BEGIN');
      const r = (await client.query('SELECT * FROM payment_reconciliation WHERE id=$1 AND repeat_identity_active FOR UPDATE', [request.params.id])).rows[0];
      if (!r) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Not found' }); }
      if ((await client.query('SELECT 1 FROM payment_reconciliation_resolution WHERE reconciliation_id=$1', [r.id])).rowCount) { await client.query('ROLLBACK'); return reply.code(409).send({ error: 'already_resolved' }); }
      let ledger: string | null = null;
      if (action === 'credited') {
        const order = (await client.query('SELECT * FROM payment_order WHERE id=$1 FOR UPDATE', [r.order_id])).rows[0];
        if (!['late', 'balance_overflow'].includes(r.reason) || !order || order.provider !== r.provider || String(order.amount_idr) !== r.amount_idr) { await client.query('ROLLBACK'); return reply.code(409).send({ error: 'not_creditable' }); }
        if (order.status === 'paid') { await client.query('ROLLBACK'); return reply.code(409).send({ error: 'order_already_paid' }); }
        if (!await creditPaymentOrder(client, order)) { await client.query('ROLLBACK'); return reply.code(409).send({ error: 'balance_overflow' }); }
        ledger = (await client.query('SELECT ledger_id FROM payment_order WHERE id=$1', [order.id])).rows[0].ledger_id;
      }
      await client.query('INSERT INTO payment_reconciliation_resolution (reconciliation_id,action,note,ledger_id,resolved_by) VALUES ($1,$2,$3,$4,$5)', [r.id, action, action === 'dismissed' ? (note as string).trim() : null, ledger, owner]);
      const updated = (await client.query(`${select} WHERE r.id=$1`, [r.id])).rows[0];
      await client.query('COMMIT'); return present(updated);
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  };
  app.post<{ Params: { id: string }; Body: { note?: unknown } }>('/api/owner/payments/reconciliation/:id/credit', (request, reply) => resolve(request, reply, 'credited'));
  app.post<{ Params: { id: string }; Body: { note?: unknown } }>('/api/owner/payments/reconciliation/:id/dismiss', (request, reply) => resolve(request, reply, 'dismissed'));
};
