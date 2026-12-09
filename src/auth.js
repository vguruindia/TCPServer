import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(scryptCallback);
export const hashToken = token => createHash('sha256').update(token).digest('hex');
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 1024) throw new Error('Password must contain 8–1024 characters.');
  const salt = randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64);
  return `scrypt:${salt}:${key.toString('hex')}`;
}
export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || password.length > 1024) return false;
  const [algorithm, salt, hex] = stored.split(':');
  if (algorithm !== 'scrypt' || !salt || !/^[a-f0-9]{128}$/.test(hex || '')) return false;
  const key = await scrypt(password, salt, 64);
  return timingSafeEqual(key, Buffer.from(hex, 'hex'));
}
export function createAuth(pool) {
  return {
    async login(username, password) {
      if (typeof username !== 'string' || typeof password !== 'string') return null;
      const { rows } = await pool.query('SELECT id, username, role, password_hash FROM console_users WHERE username=$1 AND enabled=true', [username]);
      const user = rows[0];
      // Run a password derivation even for unknown accounts.
      const valid = await verifyPassword(password, user?.password_hash || `scrypt:00000000000000000000000000000000:${'0'.repeat(128)}`);
      if (!user || !valid) return null;
      const token = randomBytes(32).toString('hex');
      await pool.query("INSERT INTO console_sessions (token_hash,user_id,expires_at) VALUES ($1,$2,CURRENT_TIMESTAMP+INTERVAL '8 hours')", [hashToken(token), user.id]);
      await pool.query('UPDATE console_users SET last_login_at=CURRENT_TIMESTAMP WHERE id=$1', [user.id]);
      return { token, username: user.username, role: user.role };
    },
    async session(req) {
      const token = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith('gateway_session='))?.slice('gateway_session='.length);
      if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
      const tokenHash = hashToken(token);
      const { rows } = await pool.query('SELECT u.id, u.username, u.role FROM console_sessions s JOIN console_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>CURRENT_TIMESTAMP AND u.enabled=true', [tokenHash]);
      return rows[0] ? { ...rows[0], tokenHash } : null;
    },
    async logout(tokenHash) { await pool.query('DELETE FROM console_sessions WHERE token_hash=$1', [tokenHash]); },
    async active(tokens) {
      if (!tokens.length) return new Set();
      const { rows } = await pool.query('SELECT s.token_hash FROM console_sessions s JOIN console_users u ON u.id=s.user_id WHERE s.token_hash=ANY($1::text[]) AND s.expires_at>CURRENT_TIMESTAMP AND u.enabled=true', [tokens]);
      return new Set(rows.map(row => row.token_hash));
    }
  };
}
