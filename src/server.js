import express from 'express';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { Server } from 'socket.io';
import { createGateway } from './gateway.js';
import { createAuth } from './auth.js';
import { createUsersRouter } from './users.js';

const { DATABASE_URL } = process.env;
const pool = new Pool({ connectionString: DATABASE_URL, max: 20, idleTimeoutMillis: 30000, connectionTimeoutMillis: 2000, statement_timeout: 10000 });
pool.on('error', error => console.error('PostgreSQL pool:', error.message));
await pool.query('SELECT 1 FROM tcp_sessions LIMIT 1');
await pool.query('SELECT 1 FROM console_users LIMIT 1');
// This deployment has one gateway process. Reconcile orphaned sessions before
// accepting new devices after a forced process/host restart.
if (process.env.RECONCILE_SESSIONS_ON_START !== 'false') {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE tcp_sessions SET disconnected_at=CURRENT_TIMESTAMP,
      disconnect_reason='SERVER_RESTART' WHERE disconnected_at IS NULL`);
    await client.query(`UPDATE devices SET status='OFFLINE' WHERE status<>'OFFLINE'`);
    await client.query('COMMIT');
  } catch(error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
const auth = createAuth(pool);
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '8kb' }));
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; style-src 'self'; script-src 'self'; frame-ancestors 'none'" });
  next();
});
const server = http.createServer(app);
const attempts = new Map();
const cookieName = 'gateway_session';
app.get('/health', async (req, res) => {
  try { await pool.query('SELECT 1'); res.json({ status: 'ok' }); }
  catch { res.status(503).json({ status: 'database_unavailable' }); }
});
app.post('/api/login', async (req, res) => {
  const key = req.ip;
  const entry = attempts.get(key) ?? { count: 0, expires: Date.now()+60000 };
  if (entry.expires < Date.now()) { entry.count = 0; entry.expires = Date.now()+60000; }
  attempts.set(key, entry);
  if (++entry.count > 10) return res.status(429).json({ error: 'Too many attempts. Try again in one minute.' });
  const login = await auth.login(req.body?.username, req.body?.password);
  if (!login) return res.status(401).json({ error: 'Invalid credentials' });
  res.cookie(cookieName, login.token, { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', maxAge: 8*3600000 });
  res.json({ username: login.username, role: login.role });
});
app.use('/api', async (req, res, next) => {
  req.auth = await auth.session(req);
  if (!req.auth) return res.status(401).json({ error: 'Authentication required' });
  next();
});
// Require same-origin browser mutations; SameSite cookies protect cross-site requests.
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : req.protocol}://${req.headers.host}`) return res.status(403).json({ error: 'Invalid origin' });
  next();
});
app.use('/api/users', createUsersRouter(pool));
const gateway = createGateway(pool, {
 maxConnections: Number(process.env.MAX_CONNECTIONS || 10000),
 maxConnectionsPerIP: Number(process.env.MAX_CONNECTIONS_PER_IP || 1000),
 firstDataTimeoutMs: Number(process.env.FIRST_DATA_TIMEOUT_MS || 60000),
 idleTimeoutMs: Number(process.env.IDLE_TIMEOUT_MS || 3600000),
 bytesPerSecond: Number(process.env.TCP_BYTES_PER_SECOND || 65536),
 burstBytes: Number(process.env.TCP_BURST_BYTES || 262144)
});
app.get('/api/me', (req, res) => res.json({ username: req.auth.username, role: req.auth.role }));
app.post('/api/logout', async (req, res) => {
  await auth.logout(req.auth.tokenHash);
  for (const socket of io.sockets.sockets.values()) if (socket.data.tokenHash === req.auth.tokenHash) socket.disconnect(true);
  res.clearCookie(cookieName); res.json({ success: true });
});
app.get('/api/stats', (req, res) => res.json(gateway.snapshot()));
app.post('/api/connections/:id/disconnect', (req, res) => {
  if (req.auth.role !== 'admin') return res.status(403).json({ error: 'Administrator access required' });
  if (!gateway.disconnect(req.params.id)) return res.status(404).json({ error: 'Connection not found' });
  res.json({ success: true });
});
app.get('/api/payloads', async (req, res, next) => {
  try { const result = await pool.query('SELECT id::text, socket_id, payload_hex, payload_size_bytes, received_at FROM raw_tcp_payloads ORDER BY received_at DESC LIMIT 100'); res.json(result.rows); } catch (e) { next(e); }
});
app.get('/api/sessions', async (req, res, next) => {
  try { const result = await pool.query('SELECT * FROM tcp_sessions ORDER BY connected_at DESC LIMIT 100'); res.json(result.rows); } catch (e) { next(e); }
});
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
app.use((error, req, res, next) => { console.error(error.message); res.status(500).json({ error: 'Internal server error' }); });
const io = new Server(server, {
  allowRequest(req, done) {
    const origin = req.headers.origin;
    const protocol = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    done(null, !origin || origin === `${protocol}://${req.headers.host}`);
  }
});
io.use(async (socket, next) => {
  try {
    const current = await auth.session(socket.request);
    if (!current) return next(new Error('Authentication required'));
    socket.data.tokenHash = current.tokenHash;
    next();
  } catch (error) { console.error(error.message); next(new Error('Authentication unavailable')); }
});
io.on('connection', socket => socket.emit('stats_update', gateway.snapshot()));
let checking = false;
let ticks = 0;
const timer = setInterval(async () => {
  if (checking) return;
  checking = true;
  try {
    const now = Date.now();
    for (const [ip, value] of attempts) if (value.expires <= now) attempts.delete(ip);
    const active = await auth.active([...io.sockets.sockets.values()].map(s => s.data.tokenHash));
    for (const socket of io.sockets.sockets.values()) if (!active.has(socket.data.tokenHash)) socket.disconnect(true);
    io.emit('stats_update', gateway.snapshot());
    if (++ticks % 60 === 0) await pool.query('DELETE FROM console_sessions WHERE expires_at<=CURRENT_TIMESTAMP');
  } catch (error) {
    console.error('Session validation:', error.message);
    for (const socket of io.sockets.sockets.values()) socket.disconnect(true);
  } finally { checking = false; }
}, 1000);
await new Promise(resolve => server.listen(Number(process.env.HTTP_PORT || 3000), process.env.HTTP_HOST || '0.0.0.0', resolve));
await new Promise(resolve => gateway.server.listen(Number(process.env.TCP_PORT || 9000), process.env.TCP_HOST || '0.0.0.0', resolve));
console.log(`Console listening on ${process.env.HTTP_PORT || 3000}; TCP on ${process.env.TCP_PORT || 9000}`);
let stopping = false;
async function shutdown() {
  if (stopping) return; stopping = true;
  const deadline = setTimeout(() => process.exit(1), 15000).unref();
  clearInterval(timer); await gateway.close(); await new Promise(resolve => io.close(resolve)); await pool.end(); clearTimeout(deadline);
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
