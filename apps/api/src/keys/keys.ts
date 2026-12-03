import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

const digest = (key: string) => createHash('sha256').update(key).digest('hex');
export function createKeyStore(db: Pool) {
  return {
    async create(userId: string) {
      const key = `kips_${randomBytes(32).toString('base64url')}`;
      const id = randomUUID();
      await db.query('INSERT INTO api_key (id, user_id, digest) VALUES ($1, $2, $3)', [id, userId, digest(key)]);
      return { id, key };
    },
    async list(userId: string) {
      return (await db.query('SELECT id, created_at, revoked_at FROM api_key WHERE user_id = $1 ORDER BY created_at', [userId])).rows;
    },
    async revoke(userId: string, id: string) {
      return (await db.query('UPDATE api_key SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL', [id, userId])).rowCount === 1;
    },
    async authenticateKey(key: string) {
      if (!/^kips_[A-Za-z0-9_-]{43}$/.test(key)) return null;
      const result = await db.query('SELECT id, user_id, allowed_models FROM api_key WHERE digest = $1 AND revoked_at IS NULL', [digest(key)]);
      const row = result.rows[0];
      return row ? { userId: row.user_id as string, keyId: row.id as string, allowedModels: row.allowed_models as string[] | null } : null;
    },
    async authenticate(key: string) {
      if (!/^kips_[A-Za-z0-9_-]{43}$/.test(key)) return null;
      const result = await db.query('SELECT user_id FROM api_key WHERE digest = $1 AND revoked_at IS NULL', [digest(key)]);
      return result.rows[0]?.user_id as string | undefined;
    },
  };
}
