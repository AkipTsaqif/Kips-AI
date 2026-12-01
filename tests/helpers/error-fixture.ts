import pg from 'pg';
import { createAuth } from '../../apps/api/src/auth/auth.js';
import { createApp } from '../../apps/api/src/app.js';

const database = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const baseURL = 'http://127.0.0.1:3000';
const auth = createAuth(database, baseURL, 'local-test-secret-at-least-thirty-two-characters-long', { clientId: 'fixture', clientSecret: 'fixture' }, {
  async send() { throw new Error('synthetic-sensitive-marker'); },
});
const context = await auth.$context;
context.internalAdapter.findUserByEmail = async () => { throw new Error('synthetic-sensitive-marker'); };
const app = createApp({ auth, database, baseURL });
const response = await app.inject({ method: 'POST', url: '/api/auth/request-password-reset', headers: { origin: baseURL }, payload: { email: 'bob@example.test', redirectTo: `${baseURL}/reset` } });
console.log(JSON.stringify({ status: response.statusCode, body: response.body }));
await app.close();
await database.end();
