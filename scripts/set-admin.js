import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { hashPassword } from '../src/auth.js';
const username = process.argv[2] || 'admin';
if (!username || username.length > 128) throw new Error('Username must contain 1–128 characters.');
// Read the password from stdin so it is never passed in process arguments.
const password = (await readFile('/dev/stdin', 'utf8')).replace(/\r?\n$/, '');
const hash = await hashPassword(password);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query(await readFile(new URL('../db/auth.sql', import.meta.url), 'utf8'));
  const { rows } = await client.query('INSERT INTO console_users (username,password_hash) VALUES ($1,$2) ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash,password_changed_at=CURRENT_TIMESTAMP RETURNING id', [username, hash]);
  await client.query('DELETE FROM console_sessions WHERE user_id=$1', [rows[0].id]);
  await client.query('COMMIT');
  console.log('Administrator password stored as a hash in the database; previous sessions revoked.');
} catch (error) { await client.query('ROLLBACK'); throw error; }
finally { client.release(); await pool.end(); }
