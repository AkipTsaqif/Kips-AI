import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { Webhook } from 'svix';
import { creditPaymentOrder, orderReference } from './routes.js';
import { formatUnits } from '../billing/fixed.js';
import type { ManualShopeePayOptions } from './manual.js';

type Options = ManualShopeePayOptions & { secret: string };
export const sumopodWebhookRoutes: FastifyPluginAsync<Options> = async (app, options) => {
  app.get<{ Querystring: { cursor?: string } }>('/api/owner/payments/provider-orders', async (request, reply) => {
    if (request.headers.origin !== undefined && request.headers.origin !== options.baseURL) return reply.code(403).send({ error: 'Invalid origin' });
    const user = await options.sessionUser(request);
    if (!user) return reply.code(401).send({ error: 'Verified session required' });
    const owner = typeof options.ownerAccountId === 'function' ? options.ownerAccountId() : options.ownerAccountId;
    if (!owner || owner !== user) return reply.code(403).send({ error: 'Owner required' });
    let time: string | null = null;
    if (request.query.cursor !== undefined) {
      if (!request.query.cursor) return reply.code(400).send({ error: 'Invalid cursor' });
      const found = await options.database.query("SELECT created_at::text AS created_at FROM payment_order WHERE id=$1 AND provider='sumopod'", [request.query.cursor]);
      if (!found.rowCount) return reply.code(400).send({ error: 'Invalid cursor' });
      time = found.rows[0].created_at;
    }
    const result = await options.database.query("SELECT * FROM payment_order WHERE provider='sumopod' AND ($1::timestamptz IS NULL OR (created_at,id)<($1::timestamptz,$2::text)) ORDER BY created_at DESC,id DESC LIMIT 51", [time, request.query.cursor ?? null]);
    const rows = result.rows.slice(0, 50);
    return { orders: rows.map(r => ({ id: r.id, reference: orderReference(r.id), userId: r.user_id, tier: r.tier, provider: r.provider, status: r.status, amountIdr: Number(r.amount_idr), baseAmountIdr: Number(r.base_amount_idr), surchargeIdr: Number(r.surcharge_idr), credits: formatUnits(BigInt(r.credits)), providerPaymentId: r.provider_payment_id, providerStatus: r.provider_status, providerFeeIdr: r.provider_fee_idr === null ? null : Number(r.provider_fee_idr), providerNetIdr: r.provider_net_idr === null ? null : Number(r.provider_net_idr), feeShortfall: r.provider_fee_idr !== null && BigInt(r.provider_fee_idr) > BigInt(r.surcharge_idr), paidAt: r.paid_at?.toISOString() ?? null, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() })), nextCursor: result.rows.length > 50 ? rows[49].id : null };
  });
  await app.register(async route => {
    route.removeContentTypeParser('application/json');
    route.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body));
    route.post('/api/payments/sumopod/webhook', async (request, reply) => {
      if (typeof request.body !== 'string') return reply.code(400).send({ error: 'Malformed webhook' });
      let payload: unknown;
      try { new Webhook(options.secret).verify(request.body, request.headers as Record<string, string>); payload = JSON.parse(request.body); }
      catch (error) { if (error instanceof SyntaxError) return reply.code(400).send({ error: 'Malformed webhook' }); return reply.code(401).send({ error: 'Invalid signature' }); }
      if (!payload || typeof payload !== 'object') return reply.code(400).send({ error: 'Malformed webhook' });
      const event = payload as { event_type?: unknown; data?: Record<string, unknown> };
      if (typeof event.event_type !== 'string' || !event.data || typeof event.data !== 'object') return reply.code(400).send({ error: 'Malformed webhook' });
      const d = event.data;
      if (event.event_type !== 'payment.test' && (typeof d.order_id !== 'string' || typeof d.payment_id !== 'string' || typeof d.amount !== 'number' || !Number.isSafeInteger(d.amount) || d.amount < 0)) return reply.code(400).send({ error: 'Malformed webhook' });
      if (event.event_type === 'payment.completed' && (!Number.isSafeInteger(d.fee) || (d.fee as number) < 0 || !Number.isSafeInteger(d.net_amount) || (d.net_amount as number) < 0 || typeof d.status !== 'string' || typeof d.paid_at !== 'string' || !Number.isFinite(Date.parse(d.paid_at)))) return reply.code(400).send({ error: 'Malformed webhook' });
      const client = await options.database.connect();
      let shortfall: { reference: string; fee: number; surcharge: number } | undefined;
      let review: { id: string; reason: string } | undefined;
      try {
        await client.query('BEGIN');
        const inserted = await client.query('INSERT INTO payment_webhook_event (svix_id,provider,event_type,order_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING svix_id', [request.headers['svix-id'], 'sumopod', event.event_type, typeof d.order_id === 'string' ? d.order_id : '']);
        if (!inserted.rowCount) { await client.query('COMMIT'); return { ok: true }; }
        if (event.event_type === 'payment.test') { await client.query('COMMIT'); return { ok: true }; }
        const result = await client.query("SELECT * FROM payment_order WHERE id=$1 AND provider='sumopod' FOR UPDATE", [d.order_id]);
        const row = result.rows[0];
        const mismatch = !row || row.provider_payment_id !== d.payment_id || Number(row.amount_idr) !== d.amount || (d.currency !== undefined && d.currency !== 'IDR');
        const reconcile = async (reason: string) => {
          const inserted = await client.query('INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (provider,order_id,amount_idr,currency,reason) WHERE repeat_identity_active DO NOTHING RETURNING id', [randomUUID(), 'sumopod', d.order_id, String(d.amount), typeof d.currency === 'string' ? d.currency : 'IDR', reason]);
          if (inserted.rowCount) review = { id: inserted.rows[0].id, reason };
        };
        if (mismatch) await reconcile('mismatch');
        else if (event.event_type === 'payment.completed' && row.status !== 'paid') {
          // Lateness uses SumoPod's signed paid_at, not delivery time: SumoPod retries
          // deliveries for hours, so a payment made in time must still be credited
          // when Kips was briefly unavailable.
          if (row.status !== 'pending' || Date.parse(d.paid_at as string) > row.expires_at.getTime()) await reconcile('late');
          else if (!await creditPaymentOrder(client, row, { fee: d.fee as number, net: d.net_amount as number, status: d.status as string, paidAt: d.paid_at as string })) await reconcile('balance_overflow');
          else if ((d.fee as number) > Number(row.surcharge_idr)) shortfall = { reference: orderReference(row.id), fee: d.fee as number, surcharge: Number(row.surcharge_idr) };
        } else if (row.status === 'pending' && (event.event_type === 'payment.failed' || event.event_type === 'payment.expired')) {
          const status = event.event_type === 'payment.failed' ? 'failed' : 'expired';
          await client.query('UPDATE payment_order SET status=$1,provider_status=$2 WHERE id=$3', [status, typeof d.status === 'string' ? d.status : status, row.id]);
        }
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      if (review && options.alerts) void Promise.resolve().then(() => options.alerts!.onPaymentNeedsReview(review!.id, orderReference(d.order_id as string), d.amount as number, review!.reason)).catch(() => {});
      if (shortfall && options.alerts) void options.alerts.onPaymentFeeShortfall(shortfall.reference, shortfall.fee, shortfall.surcharge).catch(() => {});
      return { ok: true };
    });
  });
};
