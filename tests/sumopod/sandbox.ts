import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createPayment, type SumoPodPayment } from '../../apps/api/src/payments/sumopod.js';

export type SandboxEnvironment = Record<string, string | undefined>;

export type SandboxOutput = Pick<SumoPodPayment, 'paymentId' | 'url' | 'expiresAt' | 'fee' | 'netAmount'>;

export async function main(
  env: SandboxEnvironment = process.env,
  fetchImpl: typeof fetch = globalThis.fetch,
  output: (message: string) => void = console.log,
): Promise<boolean> {
  const apiKey = env.KIPS_SUMOPOD_SANDBOX_API_KEY;
  if (!apiKey) {
    output('SumoPod sandbox skipped. Set KIPS_SUMOPOD_SANDBOX_API_KEY to run it.');
    return false;
  }

  const baseUrl = env.KIPS_SUMOPOD_SANDBOX_BASE_URL || 'https://api-pay-sandbox.sumopod.com';
  const payment = await createPayment({
    apiKey,
    baseUrl,
    timeoutMs: 10000,
    returnBaseUrl: 'https://sandbox.invalid',
    feeBps: 0,
    fixedIdr: 0,
    leewayBps: 0,
  }, { id: `kips-sandbox-${randomUUID()}`, amountIdr: 10000 }, fetchImpl);
  const result: SandboxOutput = { paymentId: payment.paymentId, url: payment.url, expiresAt: payment.expiresAt, fee: payment.fee, netAmount: payment.netAmount };
  output(JSON.stringify(result, null, 2));
  return true;
}

// Run only when executed directly (npm run test:sumopod:sandbox), not when imported by the unit test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'SumoPod sandbox check failed');
    process.exitCode = 1;
  });
}
