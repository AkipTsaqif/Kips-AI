import { createServer } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';

export function signSumoPodWebhook(secret: string, id: string, timestamp: number, body: string): string {
  return `v1,${createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

export async function fakeSumoPod() {
  const requests: { headers: import('node:http').IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
  const responses: unknown[] = [];
  let status = 200, response: unknown, delay = 0, expiresAt: string | undefined;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      requests.push({ headers: req.headers, body: parsed });
      setTimeout(() => { res.writeHead(status, { 'content-type': 'application/json' }); const value = response ?? { payment_id: randomUUID(), order_id: parsed.order_id, amount: parsed.amount, fee: 100, net_amount: Number(parsed.amount) - 100, payment_link_url: 'https://example.test/pay', status: 'pending', expires_at: expiresAt ?? new Date(Date.now() + 3600000).toISOString() }; responses.push(value); res.end(typeof value === 'string' ? value : JSON.stringify(value)); }, delay).unref();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return { baseUrl: `http://127.0.0.1:${address.port}`, requests, responses, configure(options: { status?: number; response?: unknown; delay?: number; expiresAt?: string }) { expiresAt = options.expiresAt; status = options.status ?? 200; response = options.response; delay = options.delay ?? 0; }, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
