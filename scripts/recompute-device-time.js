import { Pool } from 'pg';
// Recomputes device_time in device_packets and device_live from device_clock (the date/time exactly
// as the device sent it), using DEVICE_TIME_OFFSET_MINUTES (default 0 = UTC). Safe to run repeatedly:
// rows that already match are left alone. Run it after changing the offset.
const offset = Number(process.env.DEVICE_TIME_OFFSET_MINUTES ?? 0);
if (!Number.isInteger(offset) || offset < -720 || offset > 840) throw new Error('DEVICE_TIME_OFFSET_MINUTES must be whole minutes between -720 and 840');
// device_clock is "DDMMYY HHMMSS"; valid times only (packets with an invalid date keep device_time NULL).
const computed = `((to_timestamp(device_clock, 'DDMMYY HH24MISS')::timestamp AT TIME ZONE 'UTC') - make_interval(mins => $1::int))`;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  for (const table of ['device_packets', 'device_live']) {
    const { rowCount } = await pool.query(`UPDATE ${table} SET device_time = ${computed}
      WHERE device_time IS NOT NULL AND device_clock ~ '^[0-9]{6} [0-9]{6}$' AND device_time IS DISTINCT FROM ${computed}`, [offset]);
    console.log(`${table}: ${rowCount} rows corrected (device clock read as UTC${offset >= 0 ? '+' : ''}${offset / 60} h)`);
  }
} finally { await pool.end(); }
