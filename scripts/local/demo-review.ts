// Synthetic fixtures for the disposable local rehearsal database only.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';

export async function seedDemoReview(db: pg.Pool, customerId: string) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('kips-demo-review', 0))");
    const existing = await client.query("SELECT 1 FROM payment_reconciliation WHERE order_id LIKE 'demo-review-%' LIMIT 1");
    if (!existing.rowCount) {
      for (const item of [
        { id: 'demo-review-late', tier: 'regular', amount: 10137, code: 137, expiry: '-1 hour', reason: 'late' },
        { id: 'demo-review-overflow', tier: 'premium', amount: 10238, code: 238, expiry: '1 day', reason: 'balance_overflow' },
      ]) {
        const quoteId = `${item.id}-quote`;
        await client.query("INSERT INTO payment_quote (id,user_id,amount_idr,credits,expires_at,tier) VALUES ($1,$2,10000,10000000,now()+$3::interval,$4)", [quoteId, customerId, item.expiry, item.tier]);
        await client.query("INSERT INTO payment_order (id,user_id,provider,amount_idr,credits,currency,quote_id,expires_at,unique_code_idr,tier) VALUES ($1,$2,'shopeepay-manual',$3,10000000,'IDR',$4,now()+$5::interval,$6,$7)", [item.id, customerId, item.amount, quoteId, item.expiry, item.code, item.tier]);
        await client.query("INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason) VALUES ($1,'shopeepay-manual',$2,$3,'IDR',$4)", [randomUUID(), item.id, String(item.amount), item.reason]);
      }
      await client.query("INSERT INTO payment_reconciliation (id,provider,order_id,amount_idr,currency,reason) VALUES ($1,'shopeepay-manual','demo-review-mismatch','12345','IDR','mismatch')", [randomUUID()]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
