import { startLocalPortal } from './portal.js';

const {KIPS_LOCAL_DB_URL: databaseURL, KIPS_LOCAL_PASSWORD: password, KIPS_LOCAL_AUTH_SECRET: authSecret, KIPS_LOCAL_ORIGIN: origin} = process.env;
if (!databaseURL || !password || !authSecret || !origin) throw new Error('Missing Compose rehearsal settings');
const db = new URL(databaseURL);
if (db.hostname !== 'db' || db.pathname !== '/kips_local' || (db.port && db.port !== '5432')) throw new Error('Expected the private Compose rehearsal database');
const portal = await startLocalPortal({databaseURL,password,authSecret,origin,host:'0.0.0.0',port:4178});
console.log(`Local portal ready: ${origin}`);
let closing = false;
async function close() { if (!closing) { closing=true; await portal.close(); } }
process.once('SIGTERM',close); process.once('SIGINT',close);
