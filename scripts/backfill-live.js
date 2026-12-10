import { Pool } from 'pg';
import { backfillDevice, devicesMissingLive } from '../src/backfill.js';
// Fills device_live for every enabled allowlisted device that has no live row yet, from its stored raw
// data, and reports the devices it could not fill and why. Safe to run repeatedly.
//   npm run backfill-live                 all missing devices
//   npm run backfill-live -- ID1 ID2 ...  only these devices
const offset = Number(process.env.DEVICE_TIME_OFFSET_MINUTES ?? 0);
const only = process.argv.slice(2);
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  const missing = await devicesMissingLive(pool, only.length ? only : null);
  console.log(`${missing.length} allowed device(s) without a live row`);
  const counts = { stored: 0, no_sessions: 0, no_valid_packet: 0 };
  for (const deviceId of missing) {
    const r = await backfillDevice(pool, deviceId, { utcOffsetMinutes: offset });
    counts[r.status]++;
    if (r.status === 'stored') console.log(`  ${deviceId}: stored packet received ${r.receivedAt.toISOString()}`);
    else if (r.status === 'no_sessions') console.log(`  ${deviceId}: never connected (no sessions) — will fill on its first packet`);
    else console.log(`  ${deviceId}: no valid BSTPL packet in its last sessions (${r.parseErrors} parse errors${r.lastError ? `; last: ${r.lastError}` : ''})`);
  }
  console.log(`stored ${counts.stored}, never connected ${counts.no_sessions}, no valid packet ${counts.no_valid_packet}`);
} finally { await pool.end(); }
