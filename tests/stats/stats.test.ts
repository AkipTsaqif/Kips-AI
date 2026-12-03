import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers/setup.js';

const f = await setup();
const app = f.createTestApp();
const root = await app.listen({ host: '127.0.0.1', port: 0 });
const origin = 'http://127.0.0.1:3000';
after(async () => { await app.close(); await f.database.end(); });
const post = (path: string, body: object) => fetch(root + path, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) });
async function register(email: string) {
  assert.equal((await post('/api/auth/sign-up/email', { name: email, email, password: 'password-12345' })).status, 200);
  const url = new URL(f.messages.at(-1)!.url);
  await fetch(root + url.pathname + url.search, { redirect: 'manual' });
  const login = await post('/api/auth/sign-in/email', { email, password: 'password-12345' });
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const id = (await f.database.query('SELECT id FROM "user" WHERE email = $1', [email])).rows[0].id as string;
  return { cookie, id };
}

test('activity and request history are scoped and bucketed', async () => {
  const a = await register('stats-a@example.test'), b = await register('stats-b@example.test');
  const price = (await f.database.query("INSERT INTO billing_price(model,multiplier,owner_id) VALUES ('model-a',1000000,$1) RETURNING version", [a.id])).rows[0].version;
  for (const [id, user, tier, source, endpoint, age] of [['a',a.id,'regular','api','chat','1 hour'],['b',a.id,'premium','playground','embeddings','2 days'],['c',b.id,'regular','api','chat','1 hour']] as const) {
    await f.database.query(`INSERT INTO billing_reservation(id,user_id,model,price_version,multiplier,input_bound,output_bound,hold_amount,status,input_tokens,output_tokens,charge,created_at,outcome,tier,source,endpoint,streamed,latency_ms,ttft_ms) VALUES ($1,$2,'model-a',$3,1000000,10,10,20000000,'settled',3,2,5000000,now()-$7::interval,'completed',$4,$5,$6,true,1000,200)`, [id,user,price,tier,source,endpoint,age]);
  }
  const get = (path: string, cookie = a.cookie) => fetch(root + path, { headers: { cookie } });
  const activity = await (await get('/api/stats/activity?range=7d&tz=UTC')).json() as any;
  assert.equal(activity.totals.requests, 2);
  assert.equal(activity.series.length, 7);
  assert.equal(activity.totals.tokensCharged.regular, '5');
  assert.equal(activity.totals.tokensCharged.premium, '5');
  assert.equal(activity.byModel.length, 2);
  assert.equal(activity.bySource.length, 2);
  assert.equal(activity.byTier.length, 2);
  assert.equal(activity.byKey.length, 1);
  assert.equal((await (await get('/api/stats/activity?range=1d')).json() as any).series.length, 24);
  assert.equal((await (await get('/api/stats/activity?range=30d')).json() as any).series.length, 30);
  assert.equal((await get('/api/stats/activity?tz=not-a-zone')).status, 400);
  const page = await (await get('/api/stats/requests?limit=1')).json() as any;
  assert.equal(page.items.length, 1);
  assert.ok(page.nextCursor);
  const next = await (await get('/api/stats/requests?limit=1&cursor=' + encodeURIComponent(page.nextCursor))).json() as any;
  assert.notEqual(page.items[0].id, next.items[0].id);
  assert.equal((await (await get('/api/stats/requests?tier=premium')).json() as any).items.length, 1);
  const csv = await (await get('/api/stats/requests.csv')).text();
  assert.match(csv, /^id,generationId,createdAt,/);
  assert.match(csv, /gen-a/);
  assert.equal((await (await get('/api/stats/requests', b.cookie)).json() as any).items.length, 1);
});
