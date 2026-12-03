import type { FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import type { PaymentGateway } from './routes.js';

/** CRC-16/CCITT-FALSE, as used by EMVCo merchant-presented payloads. */
export function crc16(payload: string): string {
  let crc = 0xffff;
  for (let index = 0; index < payload.length; index += 1) {
    crc ^= payload.charCodeAt(index) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

type Field = { tag: string; value: string };

const normalize = (payload: string): string => payload.replace(/[\r\n\t\u200b-\u200d\ufeff]/g, '').trim();

function parse(payload: string): Field[] {
  const source = normalize(payload);
  if (!source) throw new Error('QRIS payload is empty');
  const fields: Field[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    if (cursor + 4 > source.length) throw new Error('QRIS TLV header is truncated');
    const tag = source.slice(cursor, cursor + 2);
    const rawLength = source.slice(cursor + 2, cursor + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(rawLength)) throw new Error('QRIS TLV header is invalid');
    const length = Number(rawLength);
    const start = cursor + 4;
    const end = start + length;
    if (end > source.length) throw new Error('QRIS TLV value is truncated');
    fields.push({ tag, value: source.slice(start, end) });
    cursor = end;
  }
  return fields;
}

function nested(fields: Field[], parentTag: string): Field[] {
  const parent = fields.find(field => field.tag === parentTag);
  if (!parent) return [];
  return parse(parent.value);
}

function requireUnique(fields: Field[], context: string): void {
  const seen = new Set<string>();
  for (const field of fields) {
    if (seen.has(field.tag)) throw new Error(`Duplicate ${context} tag ${field.tag}`);
    seen.add(field.tag);
  }
}

function tag(fields: Field[], value: string): Field | undefined {
  return fields.find(field => field.tag === value);
}

function serialize(fields: Field[]): string {
  const body = [...fields]
    .sort((left, right) => Number(left.tag) - Number(right.tag))
    .map(field => `${field.tag}${String(field.value.length).padStart(2, '0')}${field.value}`)
    .join('');
  const withCrcHeader = `${body}6304`;
  return `${withCrcHeader}${crc16(withCrcHeader)}`;
}

function validateStaticTemplate(staticPayload: string): Field[] {
  const normalized = normalize(staticPayload);
  const fields = parse(normalized);
  requireUnique(fields, 'top-level');
  if (fields.length < 2) throw new Error('QRIS payload is incomplete');
  const crcField = tag(fields, '63');
  if (!crcField || fields.at(-1)?.tag !== '63' || crcField.value.length !== 4 || !/^[0-9A-F]{4}$/.test(crcField.value)) {
    throw new Error('QRIS CRC field is invalid');
  }
  const crcOffset = normalized.length - 4;
  if (crc16(normalized.slice(0, crcOffset)) !== crcField.value) throw new Error('QRIS CRC does not match');

  const poi = tag(fields, '01');
  if (!poi || poi.value !== '11') throw new Error('ShopeePay template must be static');
  if (tag(fields, '54')) throw new Error('ShopeePay template must not contain an amount');
  if (tag(fields, '55') || tag(fields, '56') || tag(fields, '57')) throw new Error('ShopeePay template has dynamic amount tags');
  if (tag(fields, '63') !== fields.at(-1)) throw new Error('QRIS CRC must be the final field');

  const currency = tag(fields, '53');
  if (!currency || currency.value !== '360') throw new Error('QRIS currency must be IDR');
  const country = tag(fields, '58');
  if (!country || country.value !== 'ID') throw new Error('QRIS country must be ID');
  const merchantName = tag(fields, '59');
  if (!merchantName || merchantName.value.length === 0) throw new Error('QRIS merchant name is required');
  if (!fields.some(field => Number(field.tag) >= 26 && Number(field.tag) <= 51)) throw new Error('QRIS merchant account is missing');

  for (const field of fields) {
    if (Number(field.tag) >= 26 && Number(field.tag) <= 51) {
      const children = nested(fields, field.tag);
      if (!children.length) throw new Error(`Merchant account tag ${field.tag} is malformed`);
      requireUnique(children, `merchant account ${field.tag}`);
    }
    if (field.tag === '62') {
      const children = nested(fields, field.tag);
      if (!children.length) throw new Error('Additional data tag 62 is malformed');
      requireUnique(children, 'additional data');
    }
  }
  return fields;
}

function amountField(amountIdr: number): Field {
  if (!Number.isSafeInteger(amountIdr) || amountIdr <= 0) throw new Error('QRIS amount must be a positive safe whole IDR amount');
  const value = String(amountIdr);
  if (value.length > 13) throw new Error('QRIS amount is too large for tag 54');
  return { tag: '54', value };
}

export function parseMerchantQris(payload: string) {
  const fields = validateStaticTemplate(payload);
  return { normalizedPayload: normalize(payload), merchantName: tag(fields, '59')!.value, merchantCity: tag(fields, '60')?.value ?? '' };
}

/** Unique codes are 1..MAX_UNIQUE_CODE rupiah added on top of the chosen amount. */
export const MAX_UNIQUE_CODE = 999;

/**
 * Pick a code so that (base + code) differs from every open manual order's
 * payable amount. "Open" = pending and either claimed or created inside the
 * match window. Serialized by a transaction-scoped advisory lock, so two
 * concurrent orders can never receive the same amount.
 */
export async function allocateManualUniqueCode(client: PoolClient, baseAmountIdr: number, matchWindow: string, random: (max: number) => number = max => Math.floor(Math.random() * max)): Promise<number> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('manual-shopeepay:amount-allocation', 0))");
  const taken = await client.query(
    `SELECT DISTINCT o.amount_idr - $1::bigint AS code
       FROM payment_order o
       LEFT JOIN payment_manual_claim c ON c.order_id = o.id
      WHERE o.provider = 'shopeepay-manual' AND o.status = 'pending'
        AND o.amount_idr BETWEEN $1::bigint + 1 AND $1::bigint + $2::bigint
        AND (c.id IS NOT NULL OR o.created_at > clock_timestamp() - $3::interval)`,
    [baseAmountIdr, MAX_UNIQUE_CODE, matchWindow],
  );
  const used = new Set(taken.rows.map(row => Number(row.code)));
  const free: number[] = [];
  for (let code = 1; code <= MAX_UNIQUE_CODE; code += 1) if (!used.has(code)) free.push(code);
  if (!free.length) throw new Error('No unique payment amount available');
  return free[random(free.length)];
}

export function createShopeePayManualGateway(staticPayload: string | null, getTemplate?: (client: PoolClient) => Promise<string | null>, matchWindow = '3 days'): PaymentGateway {
  const fallback = staticPayload === null ? null : validateStaticTemplate(staticPayload);
  const provider = 'shopeepay-manual';
  return {
    provider,
    allocateUniqueCode: (baseAmountIdr: number, client: PoolClient) => allocateManualUniqueCode(client, baseAmountIdr, matchWindow),
    instructions: async (order: { id: string; amountIdr: number; expiresAt: string }, client?: PoolClient): Promise<string> => {
      void order.id;
      void order.expiresAt;
      if (getTemplate && !client) throw new Error('Transaction client required');
      const stored = getTemplate && client ? await getTemplate(client) : null;
      const template = stored ? validateStaticTemplate(stored) : fallback;
      if (!template) throw new Error('QRIS template is not configured');
      const withoutDynamic = template.filter(field => !['01', '54', '55', '56', '57', '63'].includes(field.tag));
      return serialize([...withoutDynamic, { tag: '01', value: '12' }, amountField(order.amountIdr)]);
    },
    verify: async (_request: FastifyRequest): Promise<null> => null,
  };
}
