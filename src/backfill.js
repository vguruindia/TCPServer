import { createFrameSplitter, parseFrame, ParseError, STORE_SQL, storeParams } from './bstpl.js';

// Gives every enabled allowlisted device a device_live row when it has none yet. Packets that arrived
// before a device was allowed were only kept as raw bytes (raw_tcp_payloads); this re-parses the
// device's most recent sessions, newest first, and stores the latest valid packet (into device_packets
// and device_live, with the same "never overwrite newer data" rule as live traffic).

const SESSIONS_PER_DEVICE = 20;
const CHUNKS_PER_SESSION = 200;

const packetTime = p => (p.deviceTime ?? p.receivedAt).getTime();

// Latest valid packet in one session's last chunks, or null; parse errors are counted, not logged.
export function latestPacketInChunks(deviceId, chunks, { utcOffsetMinutes = 0 } = {}) {
  const split = createFrameSplitter();
  let best = null, errors = 0, lastError = null;
  for (const { payload_hex, received_at } of chunks) {
    for (const frame of split(Buffer.from(payload_hex, 'hex').toString('latin1'))) {
      try {
        const packet = parseFrame(frame, { utcOffsetMinutes });
        if (packet.deviceId !== deviceId) throw new ParseError(`packet Vehicle ID ${packet.deviceId} does not match connection device ${deviceId}`);
        const candidate = { packet, frame, receivedAt: new Date(received_at), deviceTime: packet.deviceTime };
        if (!best || packetTime(candidate) >= packetTime(best)) best = candidate;
      } catch (error) {
        if (!(error instanceof ParseError)) throw error;
        errors++; lastError = error.message;
      }
    }
  }
  return { best, errors, lastError };
}

// Backfills one device. Returns { deviceId, status, ... } where status is
// 'stored' | 'no_sessions' | 'no_valid_packet'.
export async function backfillDevice(pool, deviceId, { utcOffsetMinutes = 0 } = {}) {
  const sessions = await pool.query('SELECT id FROM tcp_sessions WHERE device_id=$1 ORDER BY connected_at DESC LIMIT $2', [deviceId, SESSIONS_PER_DEVICE]);
  if (!sessions.rows.length) return { deviceId, status: 'no_sessions', newestSession: null };
  let errors = 0, lastError = null;
  for (const { id: sessionId } of sessions.rows) {
    const { rows: chunks } = await pool.query(`SELECT payload_hex, received_at FROM
      (SELECT id, payload_hex, received_at FROM raw_tcp_payloads WHERE session_id=$1 ORDER BY id DESC LIMIT $2) t ORDER BY id`, [sessionId, CHUNKS_PER_SESSION]);
    const found = latestPacketInChunks(deviceId, chunks, { utcOffsetMinutes });
    errors += found.errors; lastError = found.lastError ?? lastError;
    if (found.best) {
      const { packet, frame, receivedAt } = found.best;
      await pool.query(STORE_SQL, storeParams(packet, { sessionId, receivedAt, frame }));
      return { deviceId, status: 'stored', newestSession: sessions.rows[0].id, sessionId, receivedAt, deviceTime: packet.deviceTime };
    }
  }
  return { deviceId, status: 'no_valid_packet', newestSession: sessions.rows[0].id, parseErrors: errors, lastError };
}

// Enabled allowlisted devices without a live row (optionally only the given IDs).
export async function devicesMissingLive(pool, deviceIds = null) {
  const { rows } = await pool.query(`SELECT d.device_id FROM allowed_devices d
    WHERE d.enabled AND ($1::text[] IS NULL OR d.device_id = ANY($1))
      AND NOT EXISTS (SELECT 1 FROM device_live l WHERE l.device_id=d.device_id)
    ORDER BY d.device_id`, [deviceIds]);
  return rows.map(row => row.device_id);
}

// For the running server: backfills missing devices after allowlist changes. A device that yielded
// nothing is retried only once it has a newer session, so the periodic run stays cheap.
export function createLiveBackfill(pool, { utcOffsetMinutes = 0, onError = console.error, log = console.log } = {}) {
  const triedAt = new Map(); // deviceId → newest session id already examined without result
  let running = null;
  async function runOnce() {
    const missing = await devicesMissingLive(pool);
    const missingSet = new Set(missing);
    for (const id of triedAt.keys()) if (!missingSet.has(id)) triedAt.delete(id);
    if (!missing.length) return [];
    const newest = await pool.query(`SELECT DISTINCT ON (device_id) device_id, id FROM tcp_sessions
      WHERE device_id = ANY($1) ORDER BY device_id, connected_at DESC`, [missing]);
    const newestById = new Map(newest.rows.map(row => [row.device_id, row.id]));
    const results = [];
    for (const deviceId of missing) {
      const sessionId = newestById.get(deviceId);
      if (!sessionId || triedAt.get(deviceId) === sessionId) continue;
      try {
        const result = await backfillDevice(pool, deviceId, { utcOffsetMinutes });
        if (result.status === 'stored') { triedAt.delete(deviceId); log(`Live backfill: ${deviceId} from session ${result.sessionId}`); }
        else triedAt.set(deviceId, result.newestSession);
        results.push(result);
      } catch (error) { onError(error); }
    }
    return results;
  }
  return {
    // Concurrent calls share one run.
    run() {
      if (!running) running = runOnce().catch(error => { onError(error); return []; }).finally(() => { running = null; });
      return running;
    }
  };
}
