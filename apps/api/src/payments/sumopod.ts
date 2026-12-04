import type { PaymentGateway } from './routes.js';

export type SumoPodFees = { feeBps: number; fixedIdr: number; leewayBps: number };
export type SumoPodConfig = SumoPodFees & { baseUrl: string; apiKey: string; timeoutMs: number; returnBaseUrl: string; webhookSecret?: string };
export type SumoPodPayment = { kind: 'link'; url: string; paymentId: string; expiresAt: string; fee: number; netAmount: number; status: string };

export function sumopodSurcharge(baseIdr: number, fees: SumoPodFees): number {
  if (![baseIdr, fees.feeBps, fees.fixedIdr, fees.leewayBps].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Invalid payment fee');
  const numerator = BigInt(baseIdr) * (BigInt(fees.feeBps) + BigInt(fees.leewayBps)) + BigInt(fees.fixedIdr) * 10000n;
  const result = ((numerator + 999999n) / 1000000n) * 100n;
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid payment fee');
  return Number(result);
}

export async function createPayment(config: SumoPodConfig, order: { id: string; amountIdr: number }, fetchImpl: typeof fetch = globalThis.fetch): Promise<SumoPodPayment> {
  try {
    const returnUrl = `${config.returnBaseUrl}/top-up?order=${encodeURIComponent(order.id)}`;
    const response = await fetchImpl(new URL('/api/v1/payments', config.baseUrl), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': config.apiKey }, signal: AbortSignal.timeout(config.timeoutMs),
      body: JSON.stringify({ order_id: order.id, amount: order.amountIdr, currency: 'IDR', expires_in_hours: 1, success_return_url: returnUrl, cancel_return_url: returnUrl, payment_method_type_code: 'QRIS' }),
    });
    if (!response.ok) throw new Error();
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object') throw new Error();
    const d = data as Record<string, unknown>;
    if (typeof d.payment_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d.payment_id) || d.order_id !== order.id || d.amount !== order.amountIdr || !Number.isSafeInteger(d.fee) || (d.fee as number) < 0 || !Number.isSafeInteger(d.net_amount) || (d.net_amount as number) < 0 || d.status !== 'pending' || typeof d.payment_link_url !== 'string' || typeof d.expires_at !== 'string' || !/^(?:\d{4})-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(d.expires_at) || !Number.isFinite(Date.parse(d.expires_at)) || Date.parse(d.expires_at) <= Date.now() || new Date(Date.parse(d.expires_at)).toISOString().slice(0, 10) !== d.expires_at.slice(0, 10)) throw new Error();
    const url = new URL(d.payment_link_url);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') throw new Error();
    return { kind: 'link', url: url.toString(), paymentId: d.payment_id, expiresAt: d.expires_at, fee: d.fee as number, netAmount: d.net_amount as number, status: d.status };
  } catch { throw new Error('payments_unavailable'); }
}

export function createSumoPodGateway(config: SumoPodConfig): PaymentGateway {
  return { provider: 'sumopod', webhookSecret: config.webhookSecret, fees: { feeBps: config.feeBps, fixedIdr: config.fixedIdr, leewayBps: config.leewayBps }, verify: async () => null, instructions: async order => JSON.stringify(await createPayment(config, order)) };
}
