import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { formatUnits, MAX_UNITS } from '../billing/fixed.js';
import { orderReference } from './routes.js';
import { maskEmail } from '../notify/triggers.js';

export type ManualOwnerAccountId = string | (() => string | undefined);

export type ManualShopeePayOptions = {
  database: Pool;
  baseURL: string;
  sessionUser(request: FastifyRequest): Promise<string | null>;
  ownerAccountId: ManualOwnerAccountId;
  alerts?: import('../context.js').CreateAppOptions['alerts'];
};

type Reference = { raw: string; normalized: string };
type ClaimRow = {
  id: string;
  order_id: string;
  status: 'pending' | 'approved';
  review_required: boolean;
};

const provider = 'shopeepay-manual';
const maxReferenceLength = 256;

/**
 * Unclaimed manual orders stay in the owner queue, and keep their unique amount
 * reserved, for this long. Claimed orders stay in the queue until approved.
 */
export const MANUAL_MATCH_WINDOW = '3 days';

/**
 * Normalize only the transformations that are safe for a human-entered
 * reference: Unicode compatibility normalization, surrounding whitespace,
 * case, and repeated whitespace. Punctuation is deliberately preserved.
 */
function reference(value: unknown): Reference | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > maxReferenceLength || Buffer.byteLength(raw, 'utf8') > 1024) return null;
  // References are identifiers, not free-form notes. Reject controls rather
  // than allowing invisible characters to participate in a match.
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(raw)) return null;
  let normalized: string;
  try {
    normalized = raw.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
  } catch {
    return null;
  }
  if (!normalized || normalized.length > maxReferenceLength || Buffer.byteLength(normalized, 'utf8') > 1024) return null;
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(normalized)) return null;
  return { raw, normalized };
}

function amount(value: unknown): bigint | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null;
  try { return BigInt(value); } catch { return null; }
}

function dateValue(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function safeNumber(value: string | number): number {
  const converted = Number(value);
  if (!Number.isSafeInteger(converted)) throw new Error('Payment amount is not representable as a number');
  return converted;
}

/**
 * Normalize a WhatsApp number to international digits without "+".
 * Indonesian local numbers starting with 0 become 62…. Returns null if invalid.
 */
export function normalizeWhatsApp(value: string): string | null {
  let digits = value.replace(/[\s\-().]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  else if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  return /^[1-9][0-9]{7,14}$/.test(digits) ? digits : null;
}

async function rollback(client: PoolClient) {
  await client.query('ROLLBACK').catch(() => {});
}

export const manualShopeePayRoutes: FastifyPluginAsync<ManualShopeePayOptions> = async (app, options) => {
  const ownerId = () => typeof options.ownerAccountId === 'function' ? options.ownerAccountId() : options.ownerAccountId;

  const sameOrigin = (request: FastifyRequest) => request.headers.origin === options.baseURL;
  const readOrigin = (request: FastifyRequest) => request.headers.origin === undefined || sameOrigin(request);
  const account = (request: FastifyRequest) => options.sessionUser(request);
  const owner = async (request: FastifyRequest) => {
    const userId = await account(request);
    if (!userId) return { userId: null, error: 'Verified session required' as const, status: 401 };
    const configuredOwnerId = ownerId();
    if (!configuredOwnerId || userId !== configuredOwnerId) return { userId: null, error: 'Owner required' as const, status: 403 };
    return { userId, error: null, status: 200 };
  };
  const currentContact = async () => (await options.database.query('SELECT whatsapp_number FROM payment_contact ORDER BY version DESC LIMIT 1')).rows[0]?.whatsapp_number as string | null ?? null;

  // Customer: "I have paid". No receipt reference is needed; the owner matches
  // the payment by its unique amount. Repeating the call is harmless.
  app.post<{ Params: { id: string } }>('/api/payments/orders/:id/claim', async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const userId = await account(request);
    if (!userId) return reply.code(401).send({ error: 'Verified session required' });

    const client = await options.database.connect();
    try {
      await client.query('BEGIN');
      const order = (await client.query(
        'SELECT id, status, amount_idr FROM payment_order WHERE id = $1 AND user_id = $2 AND provider = $3 FOR UPDATE',
        [request.params.id, userId, provider],
      )).rows[0] as { id: string; status: string; amount_idr: string } | undefined;
      if (!order) {
        await rollback(client);
        return reply.code(404).send({ error: 'Order not found' });
      }
      const existing = await client.query('SELECT id FROM payment_manual_claim WHERE order_id = $1', [order.id]);
      if (existing.rowCount) {
        await client.query('COMMIT');
        return reply.code(200).send({ claimId: existing.rows[0].id, orderId: order.id });
      }
      if (order.status !== 'pending') {
        await rollback(client);
        return reply.code(409).send({ error: 'order_not_pending' });
      }
      const id = randomUUID();
      await client.query(
        'INSERT INTO payment_manual_claim (id, order_id, user_id, created_by) VALUES ($1, $2, $3, $3)',
        [id, order.id, userId],
      );
      await client.query('COMMIT');
      if (options.alerts) void Promise.resolve().then(async () => {
        const user = await options.database.query('SELECT email FROM "user" WHERE id = $1', [userId]);
        await options.alerts!.onPaymentWaiting(orderReference(order.id), safeNumber(order.amount_idr), maskEmail(user.rows[0]?.email ?? ''));
      }).catch(() => {});
      return reply.code(201).send({ claimId: id, orderId: order.id });
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  });

  // Customer: where to send the payment confirmation message.
  app.get('/api/payments/contact', async (request, reply) => {
    if (!readOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    if (!await account(request)) return reply.code(401).send({ error: 'Verified session required' });
    return { whatsappNumber: await currentContact() };
  });

  app.get('/api/owner/payment-contact', async (request, reply) => {
    if (!readOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const checked = await owner(request);
    if (checked.error) return reply.code(checked.status).send({ error: checked.error });
    return { whatsappNumber: await currentContact() };
  });

  app.post<{ Body: { whatsappNumber?: unknown } }>('/api/owner/payment-contact', async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const checked = await owner(request);
    if (checked.error) return reply.code(checked.status).send({ error: checked.error });
    const raw = request.body?.whatsappNumber;
    let number: string | null = null;
    if (typeof raw === 'string' && raw.trim()) {
      number = normalizeWhatsApp(raw.trim());
      if (!number) return reply.code(400).send({ error: 'Enter a WhatsApp number with country code, e.g. 6281234567890.' });
    } else if (raw !== null && raw !== '' && raw !== undefined) {
      return reply.code(400).send({ error: 'Invalid WhatsApp number' });
    }
    await options.database.query('INSERT INTO payment_contact (whatsapp_number, owner_id) VALUES ($1, $2)', [number, ownerId()]);
    return reply.code(201).send({ whatsappNumber: number });
  });

  // Owner queue: every claimed order until approved, plus unclaimed orders
  // still inside the match window (the customer may message without tapping
  // the in-app button).
  app.get<{ Querystring: { cursor?: string; limit?: string } }>('/api/owner/payments/orders', async (request, reply) => {
    if (!readOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const checked = await owner(request);
    if (checked.error) return reply.code(checked.status).send({ error: checked.error });
    const limit = request.query.limit === undefined ? 50 : Number(request.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return reply.code(400).send({ error: 'Invalid limit' });

    let cursorTime: string | null = null;
    if (request.query.cursor !== undefined) {
      if (!request.query.cursor) return reply.code(400).send({ error: 'Invalid cursor' });
      const cursor = await options.database.query('SELECT created_at::text AS created_at FROM payment_order WHERE id = $1 AND provider = $2', [request.query.cursor, provider]);
      if (!cursor.rowCount) return reply.code(400).send({ error: 'Invalid cursor' });
      cursorTime = cursor.rows[0].created_at;
    }

    const result = await options.database.query(
      `SELECT o.id, o.user_id, u.email, o.amount_idr, o.unique_code_idr, o.credits, o.tier, o.created_at, o.expires_at,
              c.claimed_at, c.payer_reference, COALESCE(c.review_required, false) AS review_required
         FROM payment_order o
         JOIN "user" u ON u.id = o.user_id
         LEFT JOIN payment_manual_claim c ON c.order_id = o.id
        WHERE o.provider = $1 AND o.status = 'pending'
          AND (c.id IS NOT NULL OR o.created_at > clock_timestamp() - $2::interval)
          AND ($3::timestamptz IS NULL OR (o.created_at, o.id) < ($3::timestamptz, $4::text))
        ORDER BY o.created_at DESC, o.id DESC
        LIMIT $5`,
      [provider, MANUAL_MATCH_WINDOW, cursorTime, request.query.cursor ?? null, limit + 1],
    );
    const rows = result.rows.slice(0, limit);
    return {
      items: rows.map(row => ({
        orderId: row.id as string,
        tier: row.tier as string,
        reference: orderReference(row.id as string),
        userId: row.user_id as string,
        email: row.email as string,
        amountIdr: safeNumber(row.amount_idr as string),
        uniqueCodeIdr: Number(row.unique_code_idr),
        baseAmountIdr: safeNumber(row.amount_idr as string) - Number(row.unique_code_idr),
        credits: formatUnits(BigInt(row.credits as string)),
        createdAt: dateValue(row.created_at).toISOString(),
        expiresAt: dateValue(row.expires_at).toISOString(),
        claimedAt: row.claimed_at ? dateValue(row.claimed_at).toISOString() : null,
        payerReference: (row.payer_reference as string | null) ?? null,
        reviewRequired: Boolean(row.review_required),
      })),
      nextCursor: result.rows.length > limit && rows.length ? rows[rows.length - 1].id as string : null,
    };
  });

  // Owner approval after finding the exact amount in the merchant records.
  // amountIdr must equal the order's payable amount (guards against approving
  // the wrong row). transactionRef is optional; when given it can be used once.
  app.post<{ Params: { id: string }; Body: { transactionRef?: unknown; amountIdr?: unknown } }>('/api/owner/payments/orders/:id/approve', async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const checked = await owner(request);
    if (checked.error) return reply.code(checked.status).send({ error: checked.error });
    const rawRef = request.body?.transactionRef;
    const hasRef = typeof rawRef === 'string' && rawRef.trim() !== '';
    const transaction = hasRef ? reference(rawRef) : null;
    const approvedAmount = amount(request.body?.amountIdr);
    if ((hasRef && !transaction) || (rawRef !== undefined && rawRef !== null && typeof rawRef !== 'string') || approvedAmount === null) {
      return reply.code(400).send({ error: 'Invalid approval' });
    }

    const client = await options.database.connect();
    try {
      await client.query('BEGIN');
      // Lock the merchant reference first so concurrent approvals using the
      // same reference serialize instead of surfacing a raw constraint error.
      if (transaction) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`manual-shopeepay:transaction:${transaction.normalized}`]);
      const order = (await client.query(
        'SELECT id, user_id, provider, amount_idr, credits, status, tier FROM payment_order WHERE id = $1 FOR UPDATE',
        [request.params.id],
      )).rows[0] as { id: string; user_id: string; provider: string; amount_idr: string; credits: string; status: string; tier: string } | undefined;
      if (!order || order.provider !== provider) {
        await rollback(client);
        return reply.code(404).send({ error: 'Order not found' });
      }
      if (BigInt(order.amount_idr) !== approvedAmount) {
        await rollback(client);
        return reply.code(409).send({ error: 'amount_mismatch' });
      }
      if (order.status === 'paid') {
        // Repeated or concurrent approval of the same order: no second credit.
        await client.query('COMMIT');
        return { status: 'paid' };
      }

      let claim = (await client.query<ClaimRow>(
        'SELECT id, order_id, status, review_required FROM payment_manual_claim WHERE order_id = $1 FOR UPDATE',
        [order.id],
      )).rows[0];
      if (claim?.review_required) {
        await rollback(client);
        return reply.code(409).send({ error: 'review_required' });
      }

      if (transaction) {
        const used = await client.query(
          'SELECT 1 FROM payment_manual_claim WHERE transaction_ref_normalized = $1 AND order_id <> $2 LIMIT 1',
          [transaction.normalized, order.id],
        );
        if (used.rowCount) {
          await rollback(client);
          return reply.code(409).send({ error: 'transaction_reference_used' });
        }
      }

      if (order.tier === 'regular') await client.query('SELECT credits FROM customer_balance WHERE user_id = $1 FOR UPDATE', [order.user_id]);
      const balanceResult = await client.query('SELECT credits FROM customer_tier_balance WHERE user_id = $1 AND tier = $2 FOR UPDATE', [order.user_id, order.tier]);
      if (!balanceResult.rowCount) throw new Error('Account not found');
      const available = BigInt(balanceResult.rows[0].credits);
      const holds = BigInt((await client.query(
        "SELECT COALESCE(SUM(hold_amount::numeric), 0)::text AS amount FROM billing_reservation WHERE user_id = $1 AND status = 'held' AND tier = $2",
        [order.user_id, order.tier],
      )).rows[0].amount);
      const credits = BigInt(order.credits);
      if (available < 0n || holds < 0n || credits <= 0n || available + holds + credits > MAX_UNITS) {
        // Transient (a held call may later be released): leave the order pending.
        await rollback(client);
        return reply.code(409).send({ error: 'balance_overflow' });
      }

      if (!claim) {
        const id = randomUUID();
        await client.query(
          'INSERT INTO payment_manual_claim (id, order_id, user_id, created_by) VALUES ($1, $2, $3, $4)',
          [id, order.id, order.user_id, ownerId()],
        );
        claim = { id, order_id: order.id, status: 'pending', review_required: false };
      }

      const ledgerId = randomUUID();
      await client.query("INSERT INTO billing_ledger (id, user_id, amount, kind, tier) VALUES ($1, $2, $3, 'funding', $4)", [ledgerId, order.user_id, credits.toString(), order.tier]);
      await client.query('UPDATE customer_tier_balance SET credits = credits + $1 WHERE user_id = $2 AND tier = $3', [credits.toString(), order.user_id, order.tier]);
      if (order.tier === 'regular') await client.query('UPDATE customer_balance SET credits = credits + $1 WHERE user_id = $2', [credits.toString(), order.user_id]);
      const markedApproved = await client.query(
        `UPDATE payment_manual_claim
            SET status = 'approved', transaction_ref = $2, transaction_ref_normalized = $3,
                approved_amount_idr = $4, approved_by = $5, approved_at = clock_timestamp(), ledger_id = $6
          WHERE id = $1 AND status = 'pending' AND review_required = false`,
        [claim.id, transaction?.raw ?? null, transaction?.normalized ?? null, approvedAmount.toString(), ownerId(), ledgerId],
      );
      if (markedApproved.rowCount !== 1) throw new Error('Claim changed during approval');
      await client.query(
        `INSERT INTO payment_manual_claim_audit (id, claim_id, actor_id, action, transaction_ref, amount_idr, reason)
         VALUES ($1, $2, $3, 'approved', $4, $5, NULL)`,
        [randomUUID(), claim.id, ownerId(), transaction?.raw ?? null, approvedAmount.toString()],
      );
      await client.query("UPDATE payment_order SET status = 'paid', ledger_id = $1 WHERE id = $2 AND status = 'pending'", [ledgerId, order.id]);
      await client.query('COMMIT');
      return { status: 'paid' };
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  });
};
