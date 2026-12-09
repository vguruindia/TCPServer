import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try { await pool.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8')); await pool.query(await readFile(new URL('../db/auth.sql', import.meta.url), 'utf8')); await pool.query(await readFile(new URL('../db/allowlist.sql', import.meta.url), 'utf8')); await pool.query(await readFile(new URL('../db/telemetry.sql', import.meta.url), 'utf8')); console.log('Schema applied.'); }
finally { await pool.end(); }
