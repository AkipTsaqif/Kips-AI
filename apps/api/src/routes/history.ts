import type { FastifyInstance } from 'fastify';
import { formatUnits } from '../billing/fixed.js';
import type { AppContext } from '../context.js';

export function registerHistory(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Querystring: { cursor?: string; limit?: string } }>('/api/history/calls', { preHandler: [ctx.requireReadOrigin, ctx.requireVerifiedSession] }, async (request, reply) => {
    const current = (await ctx.session(request))!;
    const limit = request.query.limit === undefined ? 20 : Number(request.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return reply.code(400).send({ error: 'Invalid limit' });
    let cursor: { createdAt: string; id: string } | undefined;
    if (request.query.cursor) {
      try {
        cursor = JSON.parse(Buffer.from(request.query.cursor, 'base64url').toString());
        if (!cursor || typeof cursor.id !== 'string' || typeof cursor.createdAt !== 'string' || !Number.isFinite(Date.parse(cursor.createdAt))) throw new Error();
      } catch { return reply.code(400).send({ error: 'Invalid cursor' }); }
    }
    const rows = await ctx.database.query(`SELECT r.*, to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time, l.id AS ledger_id FROM billing_reservation r LEFT JOIN billing_ledger l ON l.reservation_id = r.id WHERE r.user_id = $1 AND ($2::timestamptz IS NULL OR (r.created_at, r.id) < ($2::timestamptz, $3::text)) ORDER BY r.created_at DESC, r.id DESC LIMIT $4`, [current.user.id, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);
    const page = rows.rows.slice(0, limit);
    const items = page.map(row => ({ requestId: row.id, createdAt: row.created_at.toISOString(), model: row.model, tier: row.tier, source: row.source ?? 'api', status: row.outcome ?? row.status, inputTokens: row.input_tokens === null ? null : Number(row.input_tokens), outputTokens: row.output_tokens === null ? null : Number(row.output_tokens), multiplier: formatUnits(BigInt(row.multiplier)), creditsDeducted: formatUnits(BigInt(row.charge ?? 0)), ledgerEntryId: row.ledger_id ?? null }));
    const last = page.at(-1);
    return { items, nextCursor: rows.rows.length > limit && last ? Buffer.from(JSON.stringify({ createdAt: last.cursor_time, id: last.id })).toString('base64url') : null };
  });
}
