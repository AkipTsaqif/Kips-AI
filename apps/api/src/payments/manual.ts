import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { formatUnits, MAX_UNITS } from '../billing/fixed.js';

export type ManualShopeePayOptions = {
  database: Pool;
  baseURL: string;
  sessionUser(request: FastifyRequest): Promise<string | null>;
  ownerAccountId: string;
};

type Reference = { raw: string; normalized: string };
type ClaimRow = {
  id: string;
  order_id: string;
  user_id: string;
  payer_reference: string;
  payer_reference_normalized: string;
  claimed_at: Date | string;
  status: 'pending' | 'approved';
  review_required: boolean;
  transaction_ref: string | null;
  transaction_ref_normalized: string | null;
  approved_amount_idr: string | null;
  ledger_id: string | null;
};

const provider = 'shopeepay-manual';
const maxReferenceLength = 256;

/**
 * Normalize only the transformations that are safe for a human-entered
 * reference: Unicode compatibility normalization, surrounding whitespace,
 * case, and repeated whitespace. Punctuation is deliberately preserved.
 */
function reference(value: unknown): Reference | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > maxReferenceLength || Buffer.byteLength(raw, 'utf8') > 1024) return null;
  // Receipt references are identifiers, not free-form notes. Reject controls
  // rather than allowing invisible characters to participate in a match.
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

function amountIdr(value: string): number {
  const parsed = BigInt(value);
  const converted = Number(parsed);
  if (!Number.isSafeInteger(converted)) throw new Error('Payment amount is not representable as a number');
  return converted;
}

function claimView(row: ClaimRow) {
  return {
    id: row.id,
    claimId: row.id,
    orderId: row.order_id,
    userId: row.user_id,
    payerReference: row.payer_reference,
    claimedAt: dateValue(row.claimed_at).toISOString(),
    status: row.status,
  };
}

async function rollback(client: PoolClient) {
  await client.query('ROLLBACK').catch(() => {});
}

async function lockReference(client: PoolClient, kind: 'payer' | 'transaction', value: string) {
  // Advisory locks close the small race between the duplicate-reference scan
  // and a concurrent approval/claim. The prefix separates the two namespaces.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`manual-shopeepay:${kind}:${value}`]);
}

async function holdClaim(client: PoolClient, claim: ClaimRow, actorId: string, reason: string, transactionRef: string | null, amountIdrValue: bigint | null) {
  if (claim.status !== 'pending' || claim.review_required) return;
  const updated = await client.query(
    `UPDATE payment_manual_claim
        SET review_required = true,
            review_reason = $2,
            review_marked_at = clock_timestamp(),
            review_marked_by = $3
      WHERE id = $1 AND status = 'pending' AND review_required = false`,
    [claim.id, reason, actorId],
  );
  if (!updated.rowCount) return;
  await client.query(
    `INSERT INTO payment_manual_claim_audit
      (id, claim_id, actor_id, action, transaction_ref, amount_idr, reason)
     VALUES ($1, $2, $3, 'held', $4, $5, $6)
     ON CONFLICT (claim_id, action) DO NOTHING`,
    [randomUUID(), claim.id, actorId, transactionRef, amountIdrValue?.toString() ?? null, reason],
  );
}

export const manualShopeePayRoutes: FastifyPluginAsync<ManualShopeePayOptions> = async (app, options) => {
  if (!options.ownerAccountId) throw new Error('Manual ShopeePay owner is required');

  const sameOrigin = (request: FastifyRequest) => request.headers.origin === options.baseURL;
  const account = (request: FastifyRequest) => options.sessionUser(request);
  const owner = async (request: FastifyRequest) => {
    const userId = await account(request);
    if (!userId) return { userId: null, error: 'Verified session required' as const, status: 401 };
    if (userId !== options.ownerAccountId) return { userId: null, error: 'Owner required' as const, status: 403 };
    return { userId, error: null, status: 200 };
  };

  app.post<{ Params: { id: string }; Body: { payerReference?: unknown } }>('/api/payments/orders/:id/claim', async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const userId = await account(request);
    if (!userId) return reply.code(401).send({ error: 'Verified session required' });
    const payer = reference(request.body?.payerReference);
    if (!payer) return reply.code(400).send({ error: 'Invalid payer reference' });

    const client = await options.database.connect();
    try {
      await client.query('BEGIN');
      // Take the reference lock before the order lock. Approval takes locks in
      // this same order, preventing a duplicate-claim deadlock.
      await lockReference(client, 'payer', payer.normalized);
      const orderResult = await client.query(
        `SELECT id, user_id, status, expires_at
           FROM payment_order
          WHERE id = $1 AND user_id = $2 AND provider = $3
          FOR UPDATE`,
        [request.params.id, userId, provider],
      );
      const order = orderResult.rows[0] as { id: string; user_id: string; status: string; expires_at: Date | string } | undefined;
      if (!order) {
        await rollback(client);
        return reply.code(404).send({ error: 'Order not found' });
      }

      const existing = await client.query<ClaimRow>(
        `SELECT id, order_id, user_id, payer_reference, payer_reference_normalized,
                claimed_at, status, review_required, transaction_ref,
                transaction_ref_normalized, approved_amount_idr, ledger_id
           FROM payment_manual_claim
          WHERE order_id = $1 AND user_id = $2 AND payer_reference_normalized = $3
          FOR UPDATE`,
        [order.id, userId, payer.normalized],
      );
      if (existing.rowCount) {
        await client.query('COMMIT');
        return reply.code(200).send(claimView(existing.rows[0]));
      }
      if ((await client.query('SELECT 1 FROM payment_manual_claim WHERE order_id=$1', [order.id])).rowCount) {
        await rollback(client);
        return reply.code(409).send({ error: 'order_already_claimed' });
      }
      if (order.status !== 'pending') {
        await rollback(client);
        return reply.code(409).send({ error: 'order_not_pending' });
      }

      // Capture the exact claim time used by the expiry check. A claim made
      // before expiry remains eligible for owner verification after expiry.
      const inserted = await client.query<ClaimRow>(
        `WITH claim_clock AS (SELECT clock_timestamp() AS claimed_at)
         INSERT INTO payment_manual_claim
           (id, order_id, user_id, payer_reference, payer_reference_normalized, claimed_at)
         SELECT $1, o.id, o.user_id, $3, $4, claim_clock.claimed_at
           FROM payment_order o CROSS JOIN claim_clock
          WHERE o.id = $2 AND o.user_id = $5 AND o.provider = $6
            AND o.status = 'pending' AND claim_clock.claimed_at <= o.expires_at
         ON CONFLICT (order_id, user_id, payer_reference_normalized) DO NOTHING
         RETURNING id, order_id, user_id, payer_reference, payer_reference_normalized,
                   claimed_at, status, review_required, transaction_ref,
                   transaction_ref_normalized, approved_amount_idr, ledger_id`,
        [randomUUID(), order.id, payer.raw, payer.normalized, userId, provider],
      );
      if (!inserted.rowCount) {
        const raced = await client.query<ClaimRow>(
          `SELECT id, order_id, user_id, payer_reference, payer_reference_normalized,
                  claimed_at, status, review_required, transaction_ref,
                  transaction_ref_normalized, approved_amount_idr, ledger_id
             FROM payment_manual_claim
            WHERE order_id = $1 AND user_id = $2 AND payer_reference_normalized = $3
            FOR UPDATE`,
          [order.id, userId, payer.normalized],
        );
        if (raced.rowCount) {
          await client.query('COMMIT');
          return reply.code(200).send(claimView(raced.rows[0]));
        }
        await rollback(client);
        return reply.code(409).send({ error: 'claim_window_closed' });
      }
      await client.query('COMMIT');
      return reply.code(201).send(claimView(inserted.rows[0]));
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  });

  app.get<{ Querystring: { cursor?: string; limit?: string } }>('/api/owner/payments/claims', async (request, reply) => {
    if (request.headers.origin !== undefined && !sameOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const checked = await owner(request);
    if (checked.error) return reply.code(checked.status).send({ error: checked.error });
    const limit = request.query.limit === undefined ? 50 : Number(request.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return reply.code(400).send({ error: 'Invalid limit' });

    let cursorTime: string | null = null;
    if (request.query.cursor !== undefined) {
      if (!request.query.cursor) return reply.code(400).send({ error: 'Invalid cursor' });
      const cursor = await options.database.query('SELECT claimed_at::text AS claimed_at FROM payment_manual_claim WHERE id = $1', [request.query.cursor]);
      if (!cursor.rowCount) return reply.code(400).send({ error: 'Invalid cursor' });
      cursorTime = cursor.rows[0].claimed_at;
    }

    const result = await options.database.query(
      `SELECT c.id, c.order_id, c.user_id, c.payer_reference, c.claimed_at,
              o.amount_idr, o.credits
         FROM payment_manual_claim c
         JOIN payment_order o ON o.id = c.order_id
        WHERE c.status = 'pending'
          AND o.provider = $1
          AND ($2::timestamptz IS NULL OR (c.claimed_at, c.id) < ($2::timestamptz, $3::text))
        ORDER BY c.claimed_at DESC, c.id DESC
        LIMIT $4`,
      [provider, cursorTime, request.query.cursor ?? null, limit + 1],
    );
    const rows = result.rows.slice(0, limit);
    return {
      items: rows.map(row => ({
        orderId: row.order_id as string,
        userId: row.user_id as string,
        amountIdr: amountIdr(row.amount_idr as string),
        credits: formatUnits(BigInt(row.credits as string)),
        claimedAt: dateValue(row.claimed_at).toISOString(),
        payerReference: row.payer_reference as string,
      })),
      nextCursor: result.rows.length > limit && rows.length ? rows[rows.length - 1].id as string : null,
    };
  });

  app.post<{ Params: { id: string }; Body: { transactionRef?: unknown; amountIdr?: unknown } }>('/api/owner/payments/claims/:id/approve', async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: 'Invalid origin' });
    const checked = await owner(request);
    if (checked.error) return reply.code(checked.status).send({ error: checked.error });
    const transaction = reference(request.body?.transactionRef);
    const approvedAmount = amount(request.body?.amountIdr);
    if (!transaction || approvedAmount === null) return reply.code(400).send({ error: 'Invalid approval' });

    // The probe is intentionally outside the transaction: it only obtains the
    // payer-reference lock key. Claims are never deleted, so the locked read
    // below cannot turn a valid id into a different claim.
    let targetClaimId = request.params.id;
    let probe = await options.database.query('SELECT id, payer_reference_normalized FROM payment_manual_claim WHERE id = $1', [targetClaimId]);
    // The public owner list is intentionally order-centric. Accept an order id
    // as an alias when it identifies exactly one claim, while retaining the
    // claim-id form for callers that keep the POST response.
    if (!probe.rowCount) {
      probe = await options.database.query(
        'SELECT id, payer_reference_normalized FROM payment_manual_claim WHERE order_id = $1 ORDER BY claimed_at DESC, id DESC',
        [request.params.id],
      );
      if (probe.rowCount !== 1) return probe.rowCount ? reply.code(409).send({ error: 'claim_ambiguous' }) : reply.code(404).send({ error: 'Claim not found' });
      targetClaimId = probe.rows[0].id as string;
    }
    const payerReferenceNormalized = probe.rows[0].payer_reference_normalized as string;

    const client = await options.database.connect();
    try {
      await client.query('BEGIN');
      await lockReference(client, 'payer', payerReferenceNormalized);
      const claimResult = await client.query<ClaimRow>(
        `SELECT id, order_id, user_id, payer_reference, payer_reference_normalized,
                claimed_at, status, review_required, transaction_ref,
                transaction_ref_normalized, approved_amount_idr, ledger_id
           FROM payment_manual_claim
          WHERE id = $1
          FOR UPDATE`,
        [targetClaimId],
      );
      if (!claimResult.rowCount) {
        await rollback(client);
        return reply.code(404).send({ error: 'Claim not found' });
      }
      const claim = claimResult.rows[0];

      if (claim.status === 'approved') {
        const sameApproval = claim.transaction_ref_normalized === transaction.normalized
          && claim.approved_amount_idr !== null
          && BigInt(claim.approved_amount_idr) === approvedAmount;
        await client.query('COMMIT');
        return sameApproval
          ? { status: 'paid' }
          : reply.code(409).send({ error: 'approval_conflict' });
      }
      if (claim.review_required) {
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'review_required' });
      }

      const orderResult = await client.query(
        `SELECT id, user_id, provider, amount_idr, credits, status, ledger_id, expires_at
           FROM payment_order
          WHERE id = $1
          FOR UPDATE`,
        [claim.order_id],
      );
      const order = orderResult.rows[0] as {
        id: string;
        user_id: string;
        provider: string;
        amount_idr: string;
        credits: string;
        status: string;
        ledger_id: string | null;
        expires_at: Date | string;
      } | undefined;
      if (!order || order.provider !== provider || order.user_id !== claim.user_id) {
        if (order) await holdClaim(client, claim, options.ownerAccountId, 'claim_order_mismatch', transaction.raw, approvedAmount);
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'review_required' });
      }
      if (order.status !== 'pending') {
        await holdClaim(client, claim, options.ownerAccountId, 'order_not_pending', transaction.raw, approvedAmount);
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'review_required' });
      }

      // A claim made before the quote expired remains eligible. A claim made
      // after expiry is held instead of being silently credited.
      if (dateValue(claim.claimed_at).getTime() > dateValue(order.expires_at).getTime()) {
        await holdClaim(client, claim, options.ownerAccountId, 'claim_after_expiry', transaction.raw, approvedAmount);
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'review_required' });
      }
      if (claim.payer_reference_normalized !== transaction.normalized) {
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'reference_mismatch' });
      }
      if (BigInt(order.amount_idr) !== approvedAmount) {
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'amount_mismatch' });
      }

      // Any other claim for the same alleged receipt makes the identity
      // ambiguous, even when its amount happens to match. Include approved
      // history and paid orders: a later competing claim must not silently
      // receive a second credit just because the first claim finished first.
      // Hold every pending participant so a later retry cannot credit one side
      // of the conflict.
      const duplicateClaims = await client.query<ClaimRow>(
        `SELECT c.id, c.order_id, c.user_id, c.payer_reference, c.payer_reference_normalized,
                c.claimed_at, c.status, c.review_required, c.transaction_ref,
                c.transaction_ref_normalized, c.approved_amount_idr, c.ledger_id
           FROM payment_manual_claim c
          WHERE c.payer_reference_normalized = $1
          ORDER BY c.id
          FOR UPDATE`,
        [claim.payer_reference_normalized],
      );
      if (duplicateClaims.rowCount && duplicateClaims.rowCount > 1) {
        for (const duplicate of duplicateClaims.rows) {
          await holdClaim(client, duplicate, options.ownerAccountId, 'ambiguous_payer_reference', transaction.raw, approvedAmount);
        }
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'review_required' });
      }

      // Serialize use of the merchant reference before checking the unique
      // index. This makes concurrent approvals return a deterministic conflict
      // rather than surfacing a raw constraint error after partial work.
      await lockReference(client, 'transaction', transaction.normalized);
      const usedTransaction = await client.query(
        `SELECT id FROM payment_manual_claim
          WHERE transaction_ref_normalized = $1 AND id <> $2
          LIMIT 1`,
        [transaction.normalized, claim.id],
      );
      if (usedTransaction.rowCount) {
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'transaction_reference_used' });
      }

      const balanceResult = await client.query('SELECT credits FROM customer_balance WHERE user_id = $1 FOR UPDATE', [claim.user_id]);
      if (!balanceResult.rowCount) throw new Error('Account not found');
      const available = BigInt(balanceResult.rows[0].credits);
      const holdsResult = await client.query(
        "SELECT COALESCE(SUM(hold_amount::numeric), 0)::text AS amount FROM billing_reservation WHERE user_id = $1 AND status = 'held'",
        [claim.user_id],
      );
      const holds = BigInt(holdsResult.rows[0].amount);
      const credits = BigInt(order.credits);
      if (available < 0n || holds < 0n || credits <= 0n || available + holds + credits > MAX_UNITS) {
        // Overflow is transient (a held call may later be released), so leave
        // the claim pending rather than turning a safe retry into a permanent
        // review hold.
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'balance_overflow' });
      }

      const ledgerId = randomUUID();
      await client.query(
        "INSERT INTO billing_ledger (id, user_id, amount, kind) VALUES ($1, $2, $3, 'funding')",
        [ledgerId, claim.user_id, credits.toString()],
      );
      const updatedBalance = await client.query(
        'UPDATE customer_balance SET credits = credits + $1 WHERE user_id = $2',
        [credits.toString(), claim.user_id],
      );
      if (!updatedBalance.rowCount) throw new Error('Account not found');
      const markedApproved = await client.query(
        `UPDATE payment_manual_claim
            SET status = 'approved',
                transaction_ref = $2,
                transaction_ref_normalized = $3,
                approved_amount_idr = $4,
                approved_by = $5,
                approved_at = clock_timestamp(),
                ledger_id = $6
          WHERE id = $1 AND status = 'pending' AND review_required = false`,
        [claim.id, transaction.raw, transaction.normalized, approvedAmount.toString(), options.ownerAccountId, ledgerId],
      );
      if (markedApproved.rowCount !== 1) throw new Error('Claim changed during approval');
      await client.query(
        `INSERT INTO payment_manual_claim_audit
          (id, claim_id, actor_id, action, transaction_ref, amount_idr, reason)
         VALUES ($1, $2, $3, 'approved', $4, $5, NULL)`,
        [randomUUID(), claim.id, options.ownerAccountId, transaction.raw, approvedAmount.toString()],
      );
      await client.query(
        "UPDATE payment_order SET status = 'paid', ledger_id = $1 WHERE id = $2 AND status = 'pending'",
        [ledgerId, order.id],
      );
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
