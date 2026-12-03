import type { FastifyInstance } from 'fastify';
import { Readable } from 'node:stream';
import { formatUnits } from '../billing/fixed.js';
import type { AppContext } from '../context.js';

type Filters = { cursor?: string; limit?: string; from?: string; to?: string; model?: string; keyId?: string; tier?: string; status?: string; endpoint?: string; source?: string };
const units = (value: unknown) => formatUnits(BigInt(String(value ?? 0)));
const number = (value: unknown) => value == null ? null : Number(value);
function item(row: Record<string, any>) {
  const elapsed = row.latency_ms - row.ttft_ms;
  return { id: row.id, generationId: `gen-${row.id}`, createdAt: row.created_at.toISOString(), model: row.model, tier: row.tier, endpoint: row.endpoint, source: row.source, keyId: row.api_key_id, keyName: row.key_name, status: row.outcome ?? row.status, inputTokens: number(row.input_tokens), outputTokens: number(row.output_tokens), cachedTokens: number(row.cached_tokens), reasoningTokens: number(row.reasoning_tokens), multiplier: units(row.multiplier), tokensCharged: units(row.charge), overage: units(row.overage), estimated: row.usage_estimated, streamed: row.streamed, cancelled: row.cancelled, finishReason: row.finish_reason, nativeFinishReason: row.native_finish_reason, errorCode: row.error_code, latencyMs: row.latency_ms, ttftMs: row.ttft_ms, tokensPerSecond: row.streamed && row.outcome === 'completed' && row.latency_ms != null && row.ttft_ms != null && elapsed > 0 ? Number(row.output_tokens) * 1000 / elapsed : null };
}
function filters(query: Filters, userId: string) {
  const values: unknown[] = [userId];
  const clauses = ['r.user_id = $1'];
  const add = (sql: string, value: unknown) => { values.push(value); clauses.push(sql.replace('?', `$${values.length}`)); };
  for (const field of ['from', 'to'] as const) if (query[field]) {
    if (!Number.isFinite(Date.parse(query[field]!))) throw new Error(`Invalid ${field}`);
    add(`r.created_at ${field === 'from' ? '>=' : '<='} ?::timestamptz`, query[field]);
  }
  for (const [key, column] of [['model','r.model'], ['keyId','r.api_key_id'], ['tier','r.tier'], ['status',"COALESCE(r.outcome, r.status)"], ['endpoint','r.endpoint'], ['source','r.source']] as const) if (query[key]) add(`${column} = ?`, query[key]);
  if (query.cursor) {
    let cursor: { createdAt: string; id: string };
    try { cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString()); if (typeof cursor.id !== 'string' || !Number.isFinite(Date.parse(cursor.createdAt))) throw new Error(); } catch { throw new Error('Invalid cursor'); }
    values.push(cursor.createdAt, cursor.id); clauses.push(`(r.created_at, r.id) < ($${values.length - 1}::timestamptz, $${values.length}::text)`);
  }
  return { values, where: clauses.join(' AND ') };
}
export function registerStats(app: FastifyInstance, ctx: AppContext) {
  const preHandler = [ctx.requireReadOrigin, ctx.requireVerifiedSession];
  async function fetchRows(query: Filters, userId: string, limit: number) {
    const { values, where } = filters(query, userId);
    values.push(limit);
    return (await ctx.database.query(`SELECT r.*, k.name AS key_name, to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time FROM billing_reservation r LEFT JOIN api_key k ON k.id = r.api_key_id AND k.user_id = r.user_id WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT $${values.length}`, values)).rows;
  }
  app.get<{ Querystring: Filters }>('/api/stats/requests', { preHandler }, async (request, reply) => {
    const limit = request.query.limit === undefined ? 20 : Number(request.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return reply.code(400).send({ error: 'Invalid limit' });
    try {
      const rows = await fetchRows(request.query, (await ctx.session(request))!.user.id, limit + 1);
      const page = rows.slice(0, limit); const last = page.at(-1);
      return { items: page.map(item), nextCursor: rows.length > limit && last ? Buffer.from(JSON.stringify({ createdAt: last.cursor_time, id: last.id })).toString('base64url') : null };
    } catch (error) { if (error instanceof Error && error.message.startsWith('Invalid ')) return reply.code(400).send({ error: error.message }); throw error; }
  });
  app.get<{ Querystring: Filters }>('/api/stats/requests.csv', { preHandler }, async (request, reply) => {
    try {
      const rows = await fetchRows(request.query, (await ctx.session(request))!.user.id, 50000);
      const keys = ['id','generationId','createdAt','model','tier','endpoint','source','keyId','keyName','status','inputTokens','outputTokens','cachedTokens','reasoningTokens','multiplier','tokensCharged','overage','estimated','streamed','cancelled','finishReason','nativeFinishReason','errorCode','latencyMs','ttftMs','tokensPerSecond'] as const;
      const escape = (v: unknown) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      function* lines() { yield keys.join(',') + '\r\n'; for (const row of rows) { const mapped = item(row); yield keys.map(k => escape(mapped[k])).join(',') + '\r\n'; } }
      return reply.header('content-disposition', `attachment; filename="kips-requests-${new Date().toISOString().slice(0,10)}.csv"`).type('text/csv; charset=utf-8').send(Readable.from(lines()));
    } catch (error) { if (error instanceof Error && error.message.startsWith('Invalid ')) return reply.code(400).send({ error: error.message }); throw error; }
  });
}
