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
export function escapeCsvCell(value: unknown, numeric = false): string {
  let text = String(value ?? '');
  if (!numeric && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
export function registerStats(app: FastifyInstance, ctx: AppContext) {
  const preHandler = [ctx.requireReadOrigin, ctx.requireVerifiedSession];
  app.get<{ Querystring: { range?: string; tz?: string } }>('/api/stats/activity', { preHandler }, async (request, reply) => {
    const range = request.query.range ?? '7d';
    const tz = request.query.tz ?? 'UTC';
    if (!['1d', '7d', '30d', 'lifetime'].includes(range)) return reply.code(400).send({ error: 'Invalid range' });
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { return reply.code(400).send({ error: 'Invalid timezone' }); }
    const userId = (await ctx.session(request))!.user.id;
    const unit = range === '1d' ? 'hour' : range === 'lifetime' ? 'month' : 'day';
    const count = range === '1d' ? 24 : range === '7d' ? 7 : 30;
    const start = range === 'lifetime' ? `COALESCE((SELECT date_trunc('month', min(created_at) AT TIME ZONE $2) FROM billing_reservation WHERE user_id = $1), date_trunc('month', now() AT TIME ZONE $2))` : `date_trunc('${unit}', now() AT TIME ZONE $2) - interval '${count - 1} ${unit}'`;
    const base = `SELECT r.*, k.name AS key_name FROM billing_reservation r LEFT JOIN api_key k ON k.id = r.api_key_id AND k.user_id = r.user_id WHERE r.user_id = $1 AND r.created_at >= ((${start}) AT TIME ZONE $2) AND r.created_at <= now()`;
    const aggregate = `count(*)::int AS requests, count(*) FILTER (WHERE COALESCE(outcome,status) = 'completed')::int AS completed, count(*) FILTER (WHERE COALESCE(outcome,status) = 'failed')::int AS failed, count(*) FILTER (WHERE COALESCE(outcome,status) = 'interrupted')::int AS interrupted, COALESCE(sum(input_tokens),0)::text AS input_tokens, COALESCE(sum(output_tokens),0)::text AS output_tokens, COALESCE(sum(cached_tokens),0)::text AS cached_tokens, COALESCE(sum(reasoning_tokens),0)::text AS reasoning_tokens, COALESCE(sum(charge),0)::text AS charged, COALESCE(sum(charge) FILTER (WHERE tier = 'regular'),0)::text AS regular, COALESCE(sum(charge) FILTER (WHERE tier = 'premium'),0)::text AS premium, COALESCE(sum(charge) FILTER (WHERE tier = 'unrestricted'),0)::text AS unrestricted, avg(latency_ms)::float AS latency, avg(ttft_ms)::float AS ttft, sum(output_tokens) FILTER (WHERE streamed AND latency_ms > ttft_ms)::float AS speed_tokens, sum(latency_ms - ttft_ms) FILTER (WHERE streamed AND latency_ms > ttft_ms)::float AS speed_ms`;
    const params = [userId, tz];
    const query = (sql: string) => ctx.database.query(sql, params);
    const [totalResult, seriesResult, modelResult, keyResult, tierResult, sourceResult] = await Promise.all([
      query(`SELECT ${aggregate} FROM (${base}) b`),
      query(`WITH b AS (${base}), buckets AS (SELECT generate_series(${start}, date_trunc('${unit}', now() AT TIME ZONE $2), interval '1 ${unit}') AS bucket) SELECT buckets.bucket::text AS bucket, count(b.id)::int AS requests, COALESCE(sum(b.input_tokens),0)::text AS input_tokens, COALESCE(sum(b.output_tokens),0)::text AS output_tokens, COALESCE(sum(b.charge),0)::text AS charged, COALESCE(sum(b.charge) FILTER (WHERE b.tier = 'regular'),0)::text AS regular, COALESCE(sum(b.charge) FILTER (WHERE b.tier = 'premium'),0)::text AS premium, COALESCE(sum(b.charge) FILTER (WHERE b.tier = 'unrestricted'),0)::text AS unrestricted FROM buckets LEFT JOIN b ON date_trunc('${unit}', b.created_at AT TIME ZONE $2) = buckets.bucket GROUP BY buckets.bucket ORDER BY buckets.bucket`),
      query(`SELECT model, tier, ${aggregate} FROM (${base}) b GROUP BY model,tier ORDER BY requests DESC, model, tier`),
      query(`SELECT api_key_id, key_name, ${aggregate} FROM (${base}) b GROUP BY api_key_id,key_name ORDER BY requests DESC, api_key_id`),
      query(`SELECT tier, ${aggregate} FROM (${base}) b GROUP BY tier ORDER BY tier`),
      query(`SELECT source, ${aggregate} FROM (${base}) b GROUP BY source ORDER BY source`),
    ]);
    const metrics = (r: any) => ({ requests: r.requests, inputTokens: Number(r.input_tokens), outputTokens: Number(r.output_tokens), tokensCharged: units(r.charged) });
    const t = totalResult.rows[0];
    return { range, totals: { requests: t.requests, completed: t.completed, failed: t.failed, interrupted: t.interrupted, inputTokens: Number(t.input_tokens), outputTokens: Number(t.output_tokens), cachedTokens: Number(t.cached_tokens), reasoningTokens: Number(t.reasoning_tokens), tokensCharged: { regular: units(t.regular), premium: units(t.premium), unrestricted: units(t.unrestricted) }, avgLatencyMs: t.latency, avgTtftMs: t.ttft, tokensPerSecond: t.speed_ms ? t.speed_tokens * 1000 / t.speed_ms : null, errorRate: t.requests ? (t.failed + t.interrupted) / t.requests : 0 }, series: seriesResult.rows.map((r: any) => ({ bucket: r.bucket, ...metrics(r), tokensChargedByTier: { regular: units(r.regular), premium: units(r.premium), unrestricted: units(r.unrestricted) } })), byModel: modelResult.rows.map((r: any) => ({ model: r.model, tier: r.tier, ...metrics(r), avgLatencyMs: r.latency, errors: r.failed + r.interrupted })), byKey: keyResult.rows.map((r: any) => ({ keyId: r.api_key_id, name: r.key_name, requests: r.requests, tokensCharged: units(r.charged) })), byTier: tierResult.rows.map((r: any) => ({ tier: r.tier, ...metrics(r) })), bySource: sourceResult.rows.map((r: any) => ({ source: r.source, ...metrics(r) })) };
  });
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
      const numericKeys = new Set<string>(['inputTokens','outputTokens','cachedTokens','reasoningTokens','multiplier','tokensCharged','overage','latencyMs','ttftMs','tokensPerSecond']);
      function* lines() { yield keys.join(',') + '\r\n'; for (const row of rows) { const mapped = item(row); yield keys.map(k => escapeCsvCell(mapped[k], numericKeys.has(k))).join(',') + '\r\n'; } }
      return reply.header('content-disposition', `attachment; filename="kips-requests-${new Date().toISOString().slice(0,10)}.csv"`).type('text/csv; charset=utf-8').send(Readable.from(lines()));
    } catch (error) { if (error instanceof Error && error.message.startsWith('Invalid ')) return reply.code(400).send({ error: error.message }); throw error; }
  });
}
