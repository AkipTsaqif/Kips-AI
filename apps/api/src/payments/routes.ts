import { sumopodSurcharge, type SumoPodFees, type SumoPodPayment } from './sumopod.js';
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { formatUnits, MAX_UNITS } from '../billing/fixed.js';
import { TIERS, type Tier } from '../gateway/upstream.js';

export type PaymentGateway = {
  provider: string;
  webhookSecret?: string;
  fees?: SumoPodFees;
  // Only return authenticated successful confirmations. Never trust customer input.
  verify(request: FastifyRequest): Promise<{ provider: string; orderId: string; amountIdr: string; currency: string } | null>;
  // A future provider integration must supply real payment instructions here.
  instructions(order: { id: string; amountIdr: number; expiresAt: string }, client?: PoolClient): Promise<string | null>;
  // Optional: add a small per-order code to the payable amount so the owner can
  // match an incoming transfer by its exact amount. Runs inside the order
  // transaction and returns the code in whole IDR (0 = none).
  allocateUniqueCode?(baseAmountIdr: number, client: PoolClient): Promise<number>;
};
export type PaymentOptions = {
  database: Pool;
  sessionUser(request: FastifyRequest): Promise<string | null>;
  baseURL: string;
  creditsPerIdr: bigint;
  minIdr: number;
  maxIdr: number;
  presets: number[];
  gateway?: PaymentGateway;
  alerts?: import('../context.js').CreateAppOptions['alerts'];
  quoteTtlMs?: number;
  now?: () => Date;
};

/** Short human-facing order code, e.g. KP-1A2B3C4D (first 8 hex digits of the order id). */
export function orderReference(orderId: string): string {
  return `KP-${orderId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

// A default is displayable only when its fixed-point units yield an exact,
// safely representable integer rupiah price per million whole tokens.
export function defaultTopupRate(creditsPerIdr: bigint): number | null {
  const numerator = 1_000_000_000_000n;
  if (numerator % creditsPerIdr !== 0n) return null;
  const rate = numerator / creditsPerIdr;
  return rate <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(rate) : null;
}

/** Credit an order while its row is locked in the caller's transaction. */
export async function creditPaymentOrder(client: PoolClient, row: { id: string; user_id: string; tier: Tier; credits: string }, payment?: { fee: number; net: number; status: string; paidAt: string }): Promise<boolean> {
  // Match the billing store's lock order for regular balances.
  if (row.tier === 'regular') await client.query('SELECT credits FROM customer_balance WHERE user_id=$1 FOR UPDATE', [row.user_id]);
  const balance = await client.query('SELECT credits FROM customer_tier_balance WHERE user_id=$1 AND tier=$2 FOR UPDATE', [row.user_id, row.tier]);
  if (!balance.rowCount) throw new Error('Account not found');
  const holds = await client.query("SELECT COALESCE(SUM(hold_amount::numeric),0)::text AS amount FROM billing_reservation WHERE user_id=$1 AND status='held' AND tier=$2", [row.user_id, row.tier]);
  if (BigInt(balance.rows[0].credits) + BigInt(holds.rows[0].amount) + BigInt(row.credits) > MAX_UNITS) {
    return false;
  }
  const ledgerId = randomUUID();
  await client.query("INSERT INTO billing_ledger (id,user_id,amount,kind,tier) VALUES ($1,$2,$3,'funding',$4)", [ledgerId, row.user_id, row.credits, row.tier]);
  await client.query('UPDATE customer_tier_balance SET credits=credits+$1 WHERE user_id=$2 AND tier=$3', [row.credits, row.user_id, row.tier]);
  if (row.tier === 'regular') await client.query('UPDATE customer_balance SET credits=credits+$1 WHERE user_id=$2', [row.credits, row.user_id]);
  await client.query("UPDATE payment_order SET status='paid',ledger_id=$1,provider_fee_idr=COALESCE($3,provider_fee_idr),provider_net_idr=COALESCE($4,provider_net_idr),provider_status=COALESCE($5,provider_status),paid_at=COALESCE($6::timestamptz,paid_at) WHERE id=$2", [ledgerId, row.id, payment?.fee ?? null, payment?.net ?? null, payment?.status ?? null, payment?.paidAt ?? null]);
  return true;
}

export const paymentRoutes: FastifyPluginAsync<PaymentOptions> = async (app, options) => {
  const { database, gateway } = options;
  const ttl = options.quoteTtlMs ?? 900_000;
  const now = options.now ?? (() => new Date());
  if (!Number.isSafeInteger(options.minIdr) || !Number.isSafeInteger(options.maxIdr) || options.minIdr < 1 || options.maxIdr < options.minIdr || options.creditsPerIdr < 1n || BigInt(options.maxIdr) * options.creditsPerIdr > MAX_UNITS || options.presets.some(x => !Number.isSafeInteger(x) || x < options.minIdr || x > options.maxIdr) || (gateway && !gateway.provider) || !Number.isSafeInteger(ttl) || ttl < 1) throw new Error('Invalid payment configuration');
  const validAmount = (amount: unknown): amount is number => typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= options.minIdr && amount <= options.maxIdr;
  const user = (request: FastifyRequest) => options.sessionUser(request);
  const origin = (request: FastifyRequest) => request.headers.origin === options.baseURL;
  const readOrder = `SELECT payment_order.*, EXISTS (SELECT 1 FROM payment_manual_claim c WHERE c.order_id=payment_order.id) AS claimed FROM payment_order`;
  const present = (row: { id: string; tier: Tier; provider: string; amount_idr: string; credits: string; status: string; claimed?: boolean; created_at: Date; expires_at: Date; qris_payload: string | null; unique_code_idr?: number | null; base_amount_idr?: string | null; surcharge_idr?: string | null; provider_link_url?: string | null }) => {
    const status = row.status !== 'pending' ? row.status : row.claimed ? 'claimed' : row.expires_at <= now() ? 'expired' : 'pending';
    const uniqueCodeIdr = row.unique_code_idr ?? 0;
    return { id: row.id, tier: row.tier, reference: orderReference(row.id), amountIdr: Number(row.amount_idr), provider: row.provider, uniqueCodeIdr, baseAmountIdr: row.base_amount_idr == null ? Number(row.amount_idr) - uniqueCodeIdr : Number(row.base_amount_idr), surchargeIdr: Number(row.surcharge_idr ?? 0), paymentUrl: row.provider === 'sumopod' && status === 'pending' ? row.provider_link_url : null, credits: formatUnits(BigInt(row.credits)), status, manualReview: row.provider === 'shopeepay-manual', createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString(), qrisPayload: status === 'pending' ? row.qris_payload : null };
  };
  const recordReconciliation = async (client: PoolClient, confirmation: { provider: string; orderId: string; amountIdr: string; currency: string }, reason: string) => {
    const result = await client.query('INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (provider,order_id,amount_idr,currency,reason) WHERE repeat_identity_active DO NOTHING RETURNING id', [randomUUID(), confirmation.provider, confirmation.orderId, confirmation.amountIdr, confirmation.currency, reason]);
    return result.rows[0]?.id as string | undefined;
  };
  app.get('/api/payments/options', async () => {
    const result = await database.query('SELECT DISTINCT ON (tier) tier, idr_per_million_tokens FROM payment_topup_rate ORDER BY tier, version DESC');
    const tokensRates = Object.fromEntries(TIERS.map(tier => {
      const row = result.rows.find(row => row.tier === tier);
      const rate = row ? Number(row.idr_per_million_tokens) : defaultTopupRate(options.creditsPerIdr);
      return [tier, rate === null ? null : { idrPerMillionTokens: rate }];
    }));
    return { provider: gateway?.provider ?? 'manual', feeSettings: gateway?.fees ?? null, presetAmountsIdr: options.presets, minAmountIdr: options.minIdr, maxAmountIdr: options.maxIdr, tokensRates, tokensRate: tokensRates.regular };
  });
  app.post<{ Body: { amountIdr?: unknown; tier?: unknown } }>('/api/payments/quote', async (request, reply) => {
    if (!origin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const account = await user(request);
    if (!account) return reply.code(401).send({ error: 'Verified session required' });
    const amount = request.body?.amountIdr;
    if (!validAmount(amount)) return reply.code(400).send({ error: 'Invalid amount' });
    const tier = request.body?.tier === undefined ? 'regular' : request.body.tier;
    if (!TIERS.includes(tier as Tier)) return reply.code(400).send({ error: 'Invalid tier' });
    const rate = (await database.query('SELECT version, idr_per_million_tokens FROM payment_topup_rate WHERE tier=$1 ORDER BY version DESC LIMIT 1', [tier])).rows[0];
    const credits = rate ? (BigInt(amount) * 1_000_000n / BigInt(rate.idr_per_million_tokens)) * 1_000_000n : BigInt(amount) * options.creditsPerIdr;
    if (rate && credits === 0n) return reply.code(400).send({ error: 'Amount too small for the current rate' });
    if (credits > MAX_UNITS) return reply.code(400).send({ error: 'Invalid amount' });
    const id = randomUUID(), expires = new Date(now().getTime() + ttl);
    await database.query('INSERT INTO payment_quote (id,user_id,amount_idr,credits,expires_at,topup_rate_version,tier) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, account, amount, credits.toString(), expires, rate?.version ?? null, tier]);
    return { quoteId: id, amountIdr: amount, surchargeIdr: gateway?.fees ? sumopodSurcharge(amount, gateway.fees) : 0, credits: formatUnits(credits), expiresAt: expires.toISOString() };
  });
  app.post<{ Body: { quoteId?: unknown } }>('/api/payments/orders', async (request, reply) => {
    if (!origin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const account = await user(request);
    if (!account) return reply.code(401).send({ error: 'Verified session required' });
    if (!gateway) return reply.code(503).send({ error: 'payments_unavailable' });
    if (typeof request.body?.quoteId !== 'string') return reply.code(400).send({ error: 'Invalid quote' });
    const client = await database.connect();
    try {
      await client.query('BEGIN');
      const quotes = await client.query('SELECT * FROM payment_quote WHERE id=$1 AND user_id=$2 FOR UPDATE', [request.body.quoteId, account]);
      const q = quotes.rows[0];
      if (!q) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Quote not found' }); }
      const existing = await client.query(`${readOrder} WHERE quote_id=$1`, [q.id]);
      if (existing.rowCount) { await client.query('COMMIT'); return present(existing.rows[0]); }
      if (q.expires_at <= now()) { await client.query('ROLLBACK'); return reply.code(400).send({ error: 'Quote expired' }); }
      const id = randomUUID();
      let uniqueCode = 0;
      if (gateway.allocateUniqueCode) {
        try { uniqueCode = await gateway.allocateUniqueCode(Number(q.amount_idr), client); }
        catch { await client.query('ROLLBACK'); return reply.code(503).send({ error: 'payments_busy' }); }
        if (!Number.isSafeInteger(uniqueCode) || uniqueCode < 0 || uniqueCode > 999) throw new Error('Invalid unique payment code');
      }
      const surcharge = gateway.fees ? sumopodSurcharge(Number(q.amount_idr), gateway.fees) : 0;
      const payable = Number(q.amount_idr) + uniqueCode + surcharge;
      if (!Number.isSafeInteger(payable)) throw new Error('Invalid payable amount');
      const orderExpires = gateway.provider === 'sumopod' ? new Date(now().getTime() + 3600000) : q.expires_at;
      let payload: string | null;
      try { payload = await gateway.instructions({ id, amountIdr: payable, expiresAt: orderExpires.toISOString() }, client); }
      catch { await client.query('ROLLBACK'); return reply.code(503).send({ error: 'payments_unavailable' }); }
      if (q.expires_at <= now()) { await client.query('ROLLBACK'); return reply.code(400).send({ error: 'Quote expired' }); }
      if (typeof payload !== 'string' || !payload.trim()) { await client.query('ROLLBACK'); return reply.code(503).send({ error: 'payments_unavailable' }); }
      let result;
      if (gateway.provider === 'sumopod') {
        const payment = JSON.parse(payload) as SumoPodPayment;
        result = await client.query("INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,quote_id,expires_at,tier,base_amount_idr,surcharge_idr,provider_payment_id,provider_link_url,provider_fee_idr,provider_net_idr,provider_status) VALUES ($1,$2,$3,$4,$5,'IDR',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *", [id, account, gateway.provider, payable, q.credits, q.id, new Date(payment.expiresAt), q.tier, q.amount_idr, surcharge, payment.paymentId, payment.url, payment.fee, payment.netAmount, payment.status]);
      } else result = uniqueCode
        ? await client.query("INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,quote_id,expires_at,qris_payload,unique_code_idr,tier) VALUES ($1,$2,$3,$4,$5,'IDR',$6,$7,$8,$9,$10) RETURNING *", [id, account, gateway.provider, payable, q.credits, q.id, q.expires_at, payload, uniqueCode, q.tier])
        : await client.query("INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,quote_id,expires_at,qris_payload,tier) VALUES ($1,$2,$3,$4,$5,'IDR',$6,$7,$8,$9) RETURNING *", [id, account, gateway.provider, q.amount_idr, q.credits, q.id, q.expires_at, payload, q.tier]);
      await client.query('COMMIT'); return reply.code(201).send(present(result.rows[0]));
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  });
  app.get<{ Querystring: { cursor?: string; limit?: string } }>('/api/payments/orders', async (request, reply) => {
    const account = await user(request);
    if (!account) return reply.code(401).send({ error: 'Verified session required' });
    const limit = request.query.limit === undefined ? 20 : Number(request.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return reply.code(400).send({ error: 'Invalid limit' });
    let cursor: string | null = null;
    if (request.query.cursor) {
      const found = await database.query('SELECT created_at,id FROM payment_order WHERE id=$1 AND user_id=$2', [request.query.cursor, account]);
      if (!found.rowCount) return reply.code(400).send({ error: 'Invalid cursor' });
      cursor = request.query.cursor;
    }
    const result = await database.query(`${readOrder} WHERE user_id=$1 AND ($2::text IS NULL OR (created_at,id)<(SELECT created_at,id FROM payment_order WHERE id=$2 AND user_id=$1)) ORDER BY created_at DESC,id DESC LIMIT $3`, [account, cursor, limit + 1]);
    const rows = result.rows.slice(0, limit);
    return { items: rows.map(present), nextCursor: result.rows.length > limit ? rows[rows.length - 1].id : null };
  });
  app.get<{ Params: { id: string } }>('/api/payments/orders/:id', async (request, reply) => {
    const account = await user(request);
    if (!account) return reply.code(401).send({ error: 'Verified session required' });
    const result = await database.query(`${readOrder} WHERE id=$1 AND user_id=$2`, [request.params.id, account]);
    return result.rowCount ? present(result.rows[0]) : reply.code(404).send({ error: 'Order not found' });
  });
  app.post('/api/payments/confirmations', async (request, reply) => {
    if (!gateway) return reply.code(503).send({ error: 'payments_unavailable' });
    let confirmation;
    try { confirmation = await gateway.verify(request); } catch { return reply.code(401).send({ error: 'Invalid confirmation' }); }
    if (!confirmation) return reply.code(401).send({ error: 'Invalid confirmation' });
    const client = await database.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('SELECT * FROM payment_order WHERE id=$1 FOR UPDATE', [confirmation.orderId]);
      const row = result.rows[0];
      const mismatch = !row || confirmation.provider !== gateway.provider || row.provider !== confirmation.provider || row.amount_idr !== confirmation.amountIdr || row.currency !== confirmation.currency;
      const late = row && row.status === 'pending' && row.expires_at <= now();
      if (mismatch || late) {
        const reason = mismatch ? 'mismatch' : 'late';
        const id = await recordReconciliation(client, confirmation, reason);
        await client.query('COMMIT');
        if (id && options.alerts) void Promise.resolve().then(() => options.alerts!.onPaymentNeedsReview(id, orderReference(confirmation.orderId), Number(confirmation.amountIdr), reason)).catch(() => {});
        return reply.code(409).send({ error: 'reconciliation_required' });
      }
      if (row.status === 'pending') {
        if (!await creditPaymentOrder(client, row)) {
          const id = await recordReconciliation(client, confirmation, 'balance_overflow');
          await client.query('COMMIT');
          if (id && options.alerts) void Promise.resolve().then(() => options.alerts!.onPaymentNeedsReview(id, orderReference(confirmation.orderId), Number(confirmation.amountIdr), 'balance_overflow')).catch(() => {});
          return reply.code(409).send({ error: 'reconciliation_required' });
        }
      }
      await client.query('COMMIT'); return { status: 'paid' };
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  });
};
