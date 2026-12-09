import net from 'node:net';
import { randomUUID } from 'node:crypto';

export function createGateway(pool, {
  maxConnections = 10000, maxConnectionsPerIP = 1000,
  firstDataTimeoutMs = 60000, idleTimeoutMs = 3600000,
  bytesPerSecond = 65536, burstBytes = 262144,
  onError = console.error
} = {}) {
  const connections = new Map();
  const ipCounts = new Map();
  const totals = { bytesIn: 0, bytesOut: 0, chunks: 0, accepted: 0, errors: 0 };
  const pending = new Set();
  const startedAt = Date.now();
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
      reason: 'CLIENT_DISCONNECTED', socket };
    connections.set(info.socketId, info);
    ipCounts.set(info.ip,(ipCounts.get(info.ip)||0)+1);
    totals.accepted++;
    // Attach handlers synchronously. Serialize writes and pause reads while DB work runs.
    let queue = Promise.resolve();
    let sessionId;
    const enqueue = task => {
      queue = queue.then(task).catch(error => { totals.errors++; onError(error); info.reason = 'DATABASE_ERROR'; socket.destroy(); });
      pending.add(queue);
      const current = queue;
      current.finally(() => pending.delete(current));
    };
    socket.pause();
    enqueue(async () => {
      const result = await pool.query('INSERT INTO tcp_sessions (socket_id, remote_ip, remote_port) VALUES ($1,$2,$3) RETURNING id', [info.socketId, info.ip, info.port]);
      sessionId = result.rows[0].id;
      if (!socket.destroyed) socket.resume();
    });
    socket.on('timeout', () => {
      info.reason = receivedFirstData ? 'IDLE_TIMEOUT' : 'FIRST_DATA_TIMEOUT';
      socket.destroy();
    });
    socket.on('data', chunk => {
      const now = Date.now();
      tokens = Math.min(burstBytes, tokens + (now - tokenTime) * bytesPerSecond / 1000);
      tokenTime = now;
      if (chunk.length > tokens) {
        info.reason = 'RATE_LIMIT'; socket.destroy(); return;
      }
      tokens -= chunk.length;
      receivedFirstData = true;
      socket.setTimeout(idleTimeoutMs);
      socket.pause();
      info.bytesIn += chunk.length;
      totals.bytesIn += chunk.length;
      totals.chunks++;
      info.lastActivity = new Date().toISOString();
      enqueue(async () => {
        await pool.query('INSERT INTO raw_tcp_payloads (session_id, socket_id, payload_hex, payload_size_bytes) VALUES ($1,$2,$3,$4)', [sessionId, info.socketId, chunk.toString('hex'), chunk.length]);
        if (!socket.destroyed) socket.resume();
      });
    });
    socket.on('error', error => { if (info.reason === 'CLIENT_DISCONNECTED') info.reason = 'SOCKET_ERROR'; onError(error); });
    socket.on('close', () => {
      connections.delete(info.socketId);
      const remaining=(ipCounts.get(info.ip)||1)-1;
      if(remaining) ipCounts.set(info.ip,remaining); else ipCounts.delete(info.ip);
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
      chunks: totals.chunks, accepted: totals.accepted, errors: totals.errors, uptime: Math.floor((Date.now()-startedAt)/1000), maxConnections,
      connections: [...connections.values()].map(({ socket, reason, ...info }) => info) }),
    disconnect(id, reason = 'ADMIN_DISCONNECTED') {
      const info = connections.get(id);
      if (!info) return false;
      info.reason = reason; info.socket.destroy(); return true;
    },
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      for (const id of connections.keys()) this.disconnect(id, 'SERVER_SHUTDOWN');
      await closed;
      while (pending.size) await Promise.all([...pending]);
    }
  };
}
