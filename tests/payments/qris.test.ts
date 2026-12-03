import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createShopeePayManualGateway } from '../../apps/api/src/payments/shopeepay.js';
import { SYNTHETIC_MERCHANT_QRIS } from '../helpers/synthetic-qris.js';

test('manual ShopeePay gateway encodes a safe whole IDR amount and preserves merchant data', async () => {
  const gateway = createShopeePayManualGateway(SYNTHETIC_MERCHANT_QRIS);
  assert.equal(gateway.provider, 'shopeepay-manual');
  assert.equal(await gateway.verify({} as never), null);
  const payload = await gateway.instructions({ id: 'order', amountIdr: 12345, expiresAt: '2099-01-01T00:00:00.000Z' });
  assert.ok(payload);
  assert.match(payload, /000201010212/);
  assert.match(payload, /540512345/);
  assert.ok(payload.includes('26350014ID.CO.QRIS.WWW0213SYNTHMERCHANT'));
  assert.ok(payload.includes('62210508SYNTH-420705KIOSK'));
  assert.notEqual(payload, SYNTHETIC_MERCHANT_QRIS);
  assert.equal(payload.slice(-4), '6E75');
});

test('manual ShopeePay gateway rejects invalid configuration and ambiguous templates', () => {
  assert.throws(() => createShopeePayManualGateway(''), /empty/i);
  assert.throws(() => createShopeePayManualGateway(SYNTHETIC_MERCHANT_QRIS.slice(0, -1) + '0'), /CRC/i);
  assert.throws(() => createShopeePayManualGateway(SYNTHETIC_MERCHANT_QRIS.replace('010211', '010212').slice(0,-4) + '76A1'), /static/i);
  assert.throws(() => createShopeePayManualGateway(SYNTHETIC_MERCHANT_QRIS.replace('5303360', '5403360')), /CRC|amount|dynamic/i);
  const duplicate = SYNTHETIC_MERCHANT_QRIS.replace('6007JAKARTA', '6007JAKARTA6001X').slice(0, -8) + '6304' + '0000';
  assert.throws(() => createShopeePayManualGateway(duplicate), /CRC|duplicate|TLV/i);
});

test('manual ShopeePay gateway rejects non-positive, fractional, and unsafe amounts', async () => {
  const gateway = createShopeePayManualGateway(SYNTHETIC_MERCHANT_QRIS);
  for (const amount of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(gateway.instructions({ id: 'order', amountIdr: amount, expiresAt: '' }), /amount/i);
  }
});
