import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { loadDefaultPrices, applyDefaultPrices, defaultPricesPath } from '../../apps/api/src/billing/default-prices.js';
import { parseUnits } from '../../apps/api/src/billing/fixed.js';

const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const file = 'config/default-prices.json';
before(async () => {
  for (const migration of ['001_identity', '002_billing']) await db.query(await readFile(`db/migrations/${migration}.sql`, 'utf8'));
  await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('owner','Owner','owner@test.invalid',true)`);
});
after(async () => { await db.end(); });

test('default price path resolves overrides from the repository root', () => {
  assert.equal(defaultPricesPath({}), resolve('config/default-prices.json'));
  assert.equal(defaultPricesPath({ KIPS_DEFAULT_PRICES_FILE: 'custom/prices.json' }), resolve('custom/prices.json'));
  const absolute = resolve(tmpdir(), 'prices.json');
  assert.equal(defaultPricesPath({ KIPS_DEFAULT_PRICES_FILE: absolute }), absolute);
});
test('real prices and tier counts', async () => {
  const data = JSON.parse(await readFile(file, 'utf8'));
  // IDs are the ones the owner's OmniRoute returns (prefix wz/ for regular and premium, wzu/ for unrestricted).
  assert.deepEqual(['regular','premium','unrestricted'].map(t => Object.keys(data[t]).length), [39,19,6]);
  const entries = await loadDefaultPrices(file);
  assert.equal(entries.length, 64);
  for (const [model, price] of Object.entries({'wz/weizerouter-v1':'4','wz/gemini-3.8-flash-high':'6.5','wz/weizerouter-v2':'0','wz/cx/gpt-5.5':'6','wzu/wz/uc-deepseek-v4.1-flash':'11'})) assert.equal(entries.find(e => e.model === model)?.multiplier, parseUnits(price));
});
test('missing and invalid files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'prices-'));
  try {
    const path = join(dir, 'prices.json');
    assert.deepEqual(await loadDefaultPrices(path), []);
    await writeFile(path, JSON.stringify({regular:{m:' 4'}}));
    await assert.rejects(loadDefaultPrices(path), /prices\.json.*regular\.m/);
    for (const value of ['{', JSON.stringify({regular:{m:'x4'}}), JSON.stringify({regular:{m:'-1'}}), JSON.stringify({other:{}}), JSON.stringify({regular:{m:'1'},premium:{m:'2'}}), JSON.stringify({regular:{'':'1'}}), JSON.stringify({regular:{m:4}})]) {
      await writeFile(path, value);
      await assert.rejects(loadDefaultPrices(path), /prices\.json/);
    }
  } finally { await rm(dir, {recursive:true, force:true}); }
});
test('inserts once and concurrent applies preserve owner prices', async () => {
  const entries = await loadDefaultPrices(file);
  await db.query('INSERT INTO billing_price(model,multiplier,owner_id) VALUES ($1,$2,$3)', [entries[0].model, '123', 'owner']);
  const results = await Promise.all([applyDefaultPrices(db, 'owner', entries), applyDefaultPrices(db, 'owner', entries)]);
  assert.equal(results.reduce((n,r) => n + r.added.length, 0), 63);
  assert.equal(results.reduce((n,r) => n + r.skipped, 0), 65);
  const rows = await db.query('SELECT model,multiplier FROM billing_price');
  assert.equal(rows.rowCount, 64);
  assert.equal(rows.rows.filter(r => r.model === entries[0].model).length, 1);
  assert.equal(rows.rows.find(r => r.model === entries[0].model).multiplier, '123');
  const again = await applyDefaultPrices(db, 'owner', entries);
  assert.equal(again.added.length, 0);
  assert.equal(again.skipped, 64);
});
