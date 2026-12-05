import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';
import { seedDemoReview } from '../../scripts/local/demo-review.js';

test('demo review fixtures are idempotent and creditable only when appropriate', async () => {
  const { database } = await setup();
  try {
    await database.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('demo-customer','Customer','demo@example.test',true)`);
    await seedDemoReview(database, 'demo-customer');
    await seedDemoReview(database, 'demo-customer');
    const { rows } = await database.query(`SELECT r.order_id, r.reason,
      (s.action IS NULL AND o.id IS NOT NULL AND o.status <> 'paid'
       AND r.reason IN ('late','balance_overflow') AND r.provider=o.provider
       AND r.amount_idr=o.amount_idr::text) AS can_credit,
      o.tier, o.credits::text, o.expires_at < now() AS expired
      FROM payment_reconciliation r LEFT JOIN payment_order o ON o.id=r.order_id
      LEFT JOIN payment_reconciliation_resolution s ON s.reconciliation_id=r.id
      WHERE r.order_id LIKE 'demo-review-%' AND r.repeat_identity_active AND s.reconciliation_id IS NULL
      ORDER BY r.order_id`);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map(r => [r.order_id, r.reason, r.can_credit]), [
      ['demo-review-late', 'late', true],
      ['demo-review-mismatch', 'mismatch', false],
      ['demo-review-overflow', 'balance_overflow', true],
    ]);
    assert.deepEqual([rows[0].tier, rows[0].credits, rows[0].expired], ['regular', '10000000', true]);
    assert.deepEqual([rows[2].tier, rows[2].credits, rows[2].expired], ['premium', '10000000', false]);
  } finally {
    await database.end();
  }
});
