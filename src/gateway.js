import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { extractDevice } from './deviceId.js';
import { createFrameSplitter, parseFrame, ParseError, STORE_SQL, storeParams } from './bstpl.js';

// Access modes: 'monitor' stores every connection (unknown devices are only logged);
// 'enforce' stores nothing from devices that are not on the allowlist and closes them.
export function createGateway(pool, {
  maxConnections = 10000, maxConnectionsPerIP = 1000,
  firstDataTimeoutMs = 60000, idleTimeoutMs = 3600000,
  bytesPerSecond = 65536, burstBytes = 262144,
  identifyBytes = 4096, maxDevicesTracked = 10000, parsePackets = true, maxParseErrorsLogged = 20, deviceTimeOffsetMinutes = 330,
  policy: initialPolicy = { mode: 'monitor', allowed: new Set() },
  onError = console.error
} = {}) {
  const connections = new Map();
  const ipCounts = new Map();
  const totals = { bytesIn: 0, bytesOut: 0, chunks: 0, accepted: 0, errors: 0, rejected: 0, discardedBytes: 0, packets: 0, parseErrors: 0 };
  const pending = new Set();
  const seen = new Map(); // per device ID since the last drain: connections, bytes, access
  let policy = { mode: initialPolicy.mode === 'enforce' ? 'enforce' : 'monitor', allowed: initialPolicy.allowed ?? new Set() };
  const startedAt = Date.now();

  function seenEntry(info) {
    let entry = seen.get(info.deviceId);
    if (!entry && seen.size < maxDevicesTracked) {
      const now = new Date().toISOString();
      entry = { deviceId: info.deviceId, protocol: info.protocol, connections: 0, bytes: 0, lastIp: info.ip, firstSeen: now, lastSeen: now, access: info.access };
      seen.set(info.deviceId, entry);
    }
    return entry;
  }
  function recordSeen(info, { connection = false, bytes = 0 } = {}) {
    if (!info.deviceId) return;
    const entry = seenEntry(info);
    if (!entry) return;
    if (connection) entry.connections++;
    entry.bytes += bytes;
    entry.protocol = info.protocol; entry.lastIp = info.ip; entry.lastSeen = new Date().toISOString();
    if (info.access === 'allowed' || info.access === 'unknown' || info.access === 'rejected') entry.access = info.access;
  }

  const server = net.createServer({ keepAlive: true }, socket => {
    if (connections.size >= maxConnections ||
        (ipCounts.get(socket.remoteAddress) || 0) >= maxConnectionsPerIP)
      return socket.destroy();
    socket.setKeepAlive(true, 30000);
    socket.setNoDelay(true);
    socket.setTimeout(firstDataTimeoutMs);
    let tokens = burstBytes;
    let tokenTime = Date.now();
    let receivedFirstData = false;
    const info = { socketId: randomUUID(), ip: socket.remoteAddress, port: socket.remotePort,
      connectedAt: new Date().toISOString(), lastActivity: new Date().toISOString(), bytesIn: 0, bytesOut: 0,
      deviceId: null, protocol: null, access: 'identifying', reason: 'CLIENT_DISCONNECTED', socket };
    connections.set(info.socketId, info);
    ipCounts.set(info.ip,(ipCounts.get(info.ip)||0)+1);
    totals.accepted++;
    // Serialize writes and pause reads while DB work runs.
    let queue = Promise.resolve();
    let sessionId;
    let accepted = false;
    let held = [];
    let heldText = '';
    const enqueue = task => {
      queue = queue.then(task).catch(error => { totals.errors++; onError(error); info.reason = 'DATABASE_ERROR'; socket.destroy(); });
      pending.add(queue);
      const current = queue;
      current.finally(() => pending.delete(current));
    };
    const splitFrames = createFrameSplitter();
    let parseErrorsLogged = 0;
    // Allowed devices only: parse complete BSTPL frames and store each as a packet plus the device's live row.
    const storePackets = async (chunk, receivedAt) => {
      if (!parsePackets || info.access !== 'allowed') return;
      for (const frame of splitFrames(chunk.toString('latin1'))) {
        let packet;
        try {
          packet = parseFrame(frame, { utcOffsetMinutes: deviceTimeOffsetMinutes });
          if (packet.deviceId !== info.deviceId) throw new ParseError(`packet Vehicle ID ${packet.deviceId} does not match connection device ${info.deviceId}`);
        } catch (error) {
          if (!(error instanceof ParseError)) throw error;
          totals.parseErrors++;
          if (parseErrorsLogged++ < maxParseErrorsLogged)
            await pool.query('INSERT INTO packet_parse_errors (device_id, session_id, error, frame_excerpt) VALUES ($1,$2,$3,$4)', [info.deviceId, sessionId, error.message, frame.slice(0, 500)]);
          continue;
        }
        await pool.query(STORE_SQL, storeParams(packet, { sessionId, receivedAt, frame }));
        totals.packets++;
      }
    };
    const insertChunk = chunk => pool.query('INSERT INTO raw_tcp_payloads (session_id, socket_id, payload_hex, payload_size_bytes) VALUES ($1,$2,$3,$4)', [sessionId, info.socketId, chunk.toString('hex'), chunk.length]);
    // Open the session and store the chunks held back during identification, in order.
    const accept = () => {
      accepted = true;
      const chunks = held; held = []; heldText = '';
      socket.pause();
      enqueue(async () => {
        const result = await pool.query('INSERT INTO tcp_sessions (socket_id, remote_ip, remote_port, connected_at, device_id) VALUES ($1,$2,$3,$4,$5) RETURNING id', [info.socketId, info.ip, info.port, info.connectedAt, info.deviceId]);
        sessionId = result.rows[0].id;
        if (info.access === 'allowed') await pool.query('UPDATE allowed_devices SET last_seen_at=CURRENT_TIMESTAMP WHERE device_id=$1', [info.deviceId]);
        for (const { chunk, at } of chunks) { await insertChunk(chunk); await storePackets(chunk, at); }
        if (!socket.destroyed) socket.resume();
      });
    };
    const discardHeld = () => {
      for (const { chunk } of held) totals.discardedBytes += chunk.length;
      held = []; heldText = '';
    };
    const decide = device => {
      const deviceId = device?.deviceId ?? null;
      info.deviceId = deviceId; info.protocol = device?.protocol ?? null;
      const allowed = deviceId !== null && policy.allowed.has(deviceId);
      if (!allowed) totals.rejected++;
      if (!allowed && policy.mode === 'enforce') {
        info.access = 'rejected';
        info.reason = deviceId ? 'DEVICE_NOT_ALLOWED' : 'DEVICE_ID_NOT_FOUND';
        recordSeen(info, { connection: true });
        discardHeld();
        socket.destroy();
        return;
      }
      info.access = allowed ? 'allowed' : 'unknown';
      recordSeen(info, { connection: true });
      accept();
    };
    socket.on('timeout', () => {
      info.reason = receivedFirstData ? 'IDLE_TIMEOUT' : 'FIRST_DATA_TIMEOUT';
      socket.destroy();
    });
    socket.on('data', chunk => {
      if (info.access === 'rejected') return;
      const now = Date.now();
      tokens = Math.min(burstBytes, tokens + (now - tokenTime) * bytesPerSecond / 1000);
      tokenTime = now;
      if (chunk.length > tokens) {
        info.reason = 'RATE_LIMIT'; socket.destroy(); return;
      }
      tokens -= chunk.length;
      receivedFirstData = true;
      socket.setTimeout(idleTimeoutMs);
      info.bytesIn += chunk.length;
      totals.bytesIn += chunk.length;
      totals.chunks++;
      info.lastActivity = new Date().toISOString();
      const receivedAt = new Date();
      if (accepted) {
        socket.pause();
        enqueue(async () => {
          await insertChunk(chunk);
          await storePackets(chunk, receivedAt);
          if (!socket.destroyed) socket.resume();
        });
        return;
      }
      held.push({ chunk, at: receivedAt });
      heldText += chunk.toString('latin1');
      const device = extractDevice(heldText);
      if (device) decide(device);
      else if (heldText.length >= identifyBytes) decide(null);
    });
    socket.on('error', error => { if (info.reason === 'CLIENT_DISCONNECTED') info.reason = 'SOCKET_ERROR'; onError(error); });
    socket.on('close', () => {
      connections.delete(info.socketId);
      recordSeen(info, { bytes: info.bytesIn - (info.reportedBytes || 0) });
      const remaining=(ipCounts.get(info.ip)||1)-1;
      if(remaining) ipCounts.set(info.ip,remaining); else ipCounts.delete(info.ip);
      // Closed before a device ID was seen: monitor mode keeps the record, enforce mode discards it.
      if (!accepted && info.access === 'identifying') {
        if (policy.mode === 'enforce') discardHeld();
        else { info.access = 'unknown'; accept(); }
      }
      enqueue(async () => {
        if (sessionId) await pool.query('UPDATE tcp_sessions SET disconnected_at=CURRENT_TIMESTAMP, bytes_received=$1, bytes_sent=$2, disconnect_reason=$3 WHERE id=$4', [info.bytesIn, info.bytesOut, info.reason, sessionId]);
        if (sessionId) await pool.query(`UPDATE devices SET status='OFFLINE' WHERE device_uid=
          (SELECT device_uid FROM tcp_sessions WHERE id=$1) AND NOT EXISTS
          (SELECT 1 FROM tcp_sessions WHERE device_uid=devices.device_uid AND disconnected_at IS NULL)`, [sessionId]);
      });
    });
  });
  return {
    server, connections,
    snapshot: () => ({ activeCount: connections.size, totalBytesIn: totals.bytesIn, totalBytesOut: totals.bytesOut,
      chunks: totals.chunks, accepted: totals.accepted, errors: totals.errors, rejected: totals.rejected,
      discardedBytes: totals.discardedBytes, packets: totals.packets, parseErrors: totals.parseErrors, accessMode: policy.mode,
      uptime: Math.floor((Date.now()-startedAt)/1000), maxConnections,
      connections: [...connections.values()].map(({ socket, reason, reportedBytes, ...info }) => info) }),
    // Replace the allowlist and mode; in enforce mode, live connections that are no longer allowed close.
    setPolicy({ mode, allowed }) {
      policy = { mode: mode === 'enforce' ? 'enforce' : 'monitor', allowed };
      for (const info of connections.values()) {
        if (info.access !== 'allowed' && info.access !== 'unknown') continue;
        if (info.deviceId !== null && allowed.has(info.deviceId)) info.access = 'allowed';
        else if (policy.mode === 'enforce') { info.reason = 'DEVICE_NOT_ALLOWED'; info.socket.destroy(); }
        else info.access = 'unknown';
      }
    },
    // Device activity since the last call, including bytes of connections still open.
    drainSeen() {
      for (const info of connections.values()) if (info.deviceId && info.bytesIn > (info.reportedBytes || 0)) {
        recordSeen(info, { bytes: info.bytesIn - (info.reportedBytes || 0) }); info.reportedBytes = info.bytesIn;
      }
      const list = [...seen.values()]; seen.clear(); return list;
    },
    onlineDevices() { const ids = new Set(); for (const info of connections.values()) if (info.deviceId) ids.add(info.deviceId); return ids; },
    disconnect(id, reason = 'ADMIN_DISCONNECTED') {
      const info = connections.get(id);
      if (!info) return false;
      info.reason = reason; info.socket.destroy(); return true;
    },
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      for (const id of connections.keys()) this.disconnect(id, 'SERVER_SHUTDOWN');
      await closed;
      // The server reports closed when sockets are destroyed, before their 'close' handlers run;
      // wait for those handlers so every session is finalized before the pool is ended.
      while (connections.size) await new Promise(resolve => setTimeout(resolve, 5));
      while (pending.size) await Promise.all([...pending]);
    }
  };
}
