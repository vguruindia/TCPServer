import { Router } from 'express';
import { normalizeDeviceId } from './deviceId.js';

const MAX_BULK = 5000;

export async function loadPolicy(pool) {
  const [settings, devices] = await Promise.all([
    pool.query("SELECT value FROM gateway_settings WHERE key='access_mode'"),
    pool.query('SELECT device_id FROM allowed_devices WHERE enabled=TRUE')
  ]);
  return { mode: settings.rows[0]?.value === 'enforce' ? 'enforce' : 'monitor', allowed: new Set(devices.rows.map(row => row.device_id)) };
}

// Upserts the gateway's per-device activity (see gateway.drainSeen) in one statement.
export async function flushSeen(pool, entries) {
  if (!entries.length) return;
  await pool.query(`INSERT INTO detected_devices (device_id, protocol, first_seen_at, last_seen_at, connections, bytes_received, last_ip, last_access)
    SELECT * FROM unnest($1::text[], $2::text[], $3::timestamptz[], $4::timestamptz[], $5::bigint[], $6::bigint[], $7::text[], $8::text[])
    ON CONFLICT (device_id) DO UPDATE SET protocol=EXCLUDED.protocol,
      last_seen_at=GREATEST(detected_devices.last_seen_at, EXCLUDED.last_seen_at),
      connections=detected_devices.connections+EXCLUDED.connections,
      bytes_received=detected_devices.bytes_received+EXCLUDED.bytes_received,
      last_ip=EXCLUDED.last_ip, last_access=EXCLUDED.last_access`,
  [entries.map(e => e.deviceId), entries.map(e => e.protocol), entries.map(e => e.firstSeen), entries.map(e => e.lastSeen),
    entries.map(e => e.connections), entries.map(e => e.bytes), entries.map(e => e.lastIp), entries.map(e => e.access)]);
}

// Accepts one ID or a list; returns { ids, invalid } with IDs normalized and de-duplicated.
function parseIds(value) {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,;]+/) : [];
  const ids = new Set(), invalid = [];
  for (const item of raw) {
    if (item === '') continue;
    const id = normalizeDeviceId(item);
    if (id) ids.add(id); else invalid.push(String(item).slice(0, 40));
  }
  return { ids: [...ids], invalid };
}

const text = (value, max) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

export function createDevicesRouter(pool, { onChange = async () => {}, onlineDevices = () => new Set(), decode = () => null } = {}) {
  const router = Router();
  const admin = (req, res, next) => req.auth?.role === 'admin' ? next() : res.status(403).json({ error: 'Administrator access required' });
  const wrap = handler => (req, res, next) => handler(req, res).catch(next);

  router.get('/gateway/access-mode', wrap(async (req, res) => {
    const { rows } = await pool.query("SELECT value, updated_by, updated_at FROM gateway_settings WHERE key='access_mode'");
    res.json({ mode: rows[0]?.value === 'enforce' ? 'enforce' : 'monitor', updatedBy: rows[0]?.updated_by ?? null, updatedAt: rows[0]?.updated_at ?? null });
  }));
  router.put('/gateway/access-mode', admin, wrap(async (req, res) => {
    const mode = req.body?.mode;
    if (mode !== 'monitor' && mode !== 'enforce') return res.status(400).json({ error: "Mode must be 'monitor' or 'enforce'." });
    await pool.query(`INSERT INTO gateway_settings (key, value, updated_by, updated_at) VALUES ('access_mode', $1, $2, CURRENT_TIMESTAMP)
      ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=EXCLUDED.updated_at`, [mode, req.auth.username]);
    await onChange();
    res.json({ mode });
  }));

  router.get('/devices', wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT d.device_id, d.label, d.enabled, d.created_by, d.created_at, d.last_seen_at,
      c.code AS customer_code, c.name AS customer_name
      FROM allowed_devices d LEFT JOIN device_customers m ON m.device_id=d.device_id LEFT JOIN customers c ON c.id=m.customer_id
      ORDER BY d.created_at DESC, d.device_id LIMIT 20000`);
    res.json(rows);
  }));
  router.post('/devices', admin, wrap(async (req, res) => {
    const { ids, invalid } = parseIds(req.body?.deviceIds);
    if (invalid.length) return res.status(400).json({ error: `Invalid device IDs (use 1–20 letters or digits): ${invalid.slice(0, 5).join(', ')}${invalid.length > 5 ? '…' : ''}` });
    if (!ids.length) return res.status(400).json({ error: 'Enter at least one device ID.' });
    if (ids.length > MAX_BULK) return res.status(400).json({ error: `At most ${MAX_BULK} device IDs per request.` });
    const { rows } = await pool.query(`INSERT INTO allowed_devices (device_id, label, created_by)
      SELECT unnest($1::text[]), $2, $3
      ON CONFLICT (device_id) DO UPDATE SET enabled=TRUE, label=COALESCE(EXCLUDED.label, allowed_devices.label), updated_at=CURRENT_TIMESTAMP
      RETURNING (xmax = 0) AS inserted`, [ids, text(req.body?.label, 64), req.auth.username]);
    await onChange();
    const added = rows.filter(row => row.inserted).length;
    res.status(201).json({ added, updated: rows.length - added });
  }));
  // Every device ID parsed from incoming data, with its storage status, customer and live state.
  router.get('/devices/detected', wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT t.device_id, t.protocol, t.first_seen_at, t.last_seen_at, t.connections::text AS connections,
      t.bytes_received::text AS bytes_received, t.last_ip,
      CASE WHEN d.device_id IS NULL THEN 'not_allowed' WHEN d.enabled THEN 'allowed' ELSE 'disabled' END AS status,
      d.label, c.id AS customer_id, c.code AS customer_code, c.name AS customer_name
      FROM detected_devices t LEFT JOIN allowed_devices d ON d.device_id=t.device_id
      LEFT JOIN device_customers m ON m.device_id=t.device_id LEFT JOIN customers c ON c.id=m.customer_id
      ORDER BY t.last_seen_at DESC LIMIT 5000`);
    const online = onlineDevices();
    res.json(rows.map(row => ({ ...row, connections: Number(row.connections), bytes_received: Number(row.bytes_received), online: online.has(row.device_id) })));
  }));
  router.delete('/devices/detected/:deviceId', admin, wrap(async (req, res) => {
    const id = normalizeDeviceId(req.params.deviceId);
    if (!id) return res.status(400).json({ error: 'Invalid device ID' });
    await pool.query('DELETE FROM detected_devices WHERE device_id=$1', [id]);
    res.json({ success: true });
  }));
  router.patch('/devices/:deviceId', admin, wrap(async (req, res) => {
    const id = normalizeDeviceId(req.params.deviceId);
    if (!id) return res.status(400).json({ error: 'Invalid device ID' });
    const { enabled, label } = req.body || {};
    if (enabled !== undefined && typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' });
    if (label !== undefined && label !== null && typeof label !== 'string') return res.status(400).json({ error: 'label must be text' });
    const { rows } = await pool.query(`UPDATE allowed_devices SET enabled=COALESCE($2::boolean, enabled),
      label=CASE WHEN $3::boolean THEN $4::text ELSE label END, updated_at=CURRENT_TIMESTAMP WHERE device_id=$1 RETURNING device_id, label, enabled`,
    [id, enabled ?? null, label !== undefined, label === undefined ? null : text(label, 64)]);
    if (!rows[0]) return res.status(404).json({ error: 'Device not found' });
    await onChange();
    res.json(rows[0]);
  }));
  router.delete('/devices/:deviceId', admin, wrap(async (req, res) => {
    const id = normalizeDeviceId(req.params.deviceId);
    if (!id) return res.status(400).json({ error: 'Invalid device ID' });
    const { rowCount } = await pool.query('DELETE FROM allowed_devices WHERE device_id=$1', [id]);
    if (!rowCount) return res.status(404).json({ error: 'Device not found' });
    await onChange();
    res.json({ success: true });
  }));

  // Latest parsed data for each allowed device (BSTPL).
  router.get('/devices/live', wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT l.device_id, l.packet_name, l.received_at, l.device_time, l.device_clock,
      CASE WHEN l.live AND l.device_time IS NOT NULL THEN EXTRACT(EPOCH FROM (l.received_at - l.device_time))::int END AS clock_offset_seconds,
      l.gps_valid, l.latitude, l.longitude,
      l.speed_kmph, l.odometer::float AS odometer, l.heading, l.satellites, l.gsm_signal, l.box_open, l.internal_battery_v::float AS internal_battery_v,
      l.main_power, l.ignition, l.firmware, l.live, l.vehicle_data, c.code AS customer_code, c.name AS customer_name
      FROM device_live l LEFT JOIN device_customers m ON m.device_id=l.device_id LEFT JOIN customers c ON c.id=m.customer_id
      ORDER BY l.received_at DESC LIMIT 20000`);
    const online = onlineDevices();
    res.json(rows.map(row => ({ ...row, online: online.has(row.device_id), values: decode(row.vehicle_data) })));
  }));
  router.get('/devices/:deviceId/packets', wrap(async (req, res) => {
    const id = normalizeDeviceId(req.params.deviceId);
    if (!id) return res.status(400).json({ error: 'Invalid device ID' });
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 1000);
    const { rows } = await pool.query(`SELECT id::text, packet_name, received_at, device_time, device_clock, gps_valid, latitude, longitude, speed_kmph,
      odometer::float AS odometer, ignition, main_power, internal_battery_v::float AS internal_battery_v, live, vehicle_data
      FROM device_packets WHERE device_id=$1 ORDER BY received_at DESC, id DESC LIMIT $2`, [id, limit]);
    res.json(rows.map(row => ({ ...row, values: decode(row.vehicle_data) })));
  }));
  router.get('/packet-errors', wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT id::text, device_id, received_at, error, frame_excerpt FROM packet_parse_errors ORDER BY id DESC LIMIT 200');
    res.json(rows);
  }));

  router.get('/customers', wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT c.id, c.code, c.name, c.created_at, COUNT(m.device_id)::int AS device_count
      FROM customers c LEFT JOIN device_customers m ON m.customer_id=c.id GROUP BY c.id ORDER BY c.name`);
    res.json(rows);
  }));
  router.post('/customers', admin, wrap(async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const name = text(req.body?.name, 128);
    if (!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(code)) return res.status(400).json({ error: 'Code must be 1–32 letters, digits, underscores or hyphens.' });
    if (!name) return res.status(400).json({ error: 'Enter a customer name.' });
    try {
      const { rows } = await pool.query('INSERT INTO customers (code, name) VALUES ($1,$2) RETURNING id, code, name, created_at', [code, name]);
      res.status(201).json(rows[0]);
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Customer code already exists' });
      throw error;
    }
  }));
  router.delete('/customers/:id', admin, wrap(async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: 'Invalid customer' });
    try {
      const { rowCount } = await pool.query('DELETE FROM customers WHERE id=$1', [req.params.id]);
      if (!rowCount) return res.status(404).json({ error: 'Customer not found' });
      res.json({ success: true });
    } catch (error) {
      if (error.code === '23503') return res.status(409).json({ error: 'Unassign this customer’s devices before deleting it.' });
      throw error;
    }
  }));

  router.get('/customer-mappings', wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT m.device_id, c.id AS customer_id, c.code AS customer_code, c.name AS customer_name,
      m.assigned_by, m.assigned_at, (d.device_id IS NOT NULL AND d.enabled) AS allowed
      FROM device_customers m JOIN customers c ON c.id=m.customer_id LEFT JOIN allowed_devices d ON d.device_id=m.device_id
      ORDER BY m.assigned_at DESC LIMIT 20000`);
    res.json(rows);
  }));
  router.put('/customer-mappings', admin, wrap(async (req, res) => {
    const { ids, invalid } = parseIds(req.body?.deviceIds);
    const customerId = req.body?.customerId;
    if (invalid.length) return res.status(400).json({ error: `Invalid device IDs: ${invalid.slice(0, 5).join(', ')}${invalid.length > 5 ? '…' : ''}` });
    if (!ids.length) return res.status(400).json({ error: 'Enter at least one device ID.' });
    if (ids.length > MAX_BULK) return res.status(400).json({ error: `At most ${MAX_BULK} device IDs per request.` });
    if (typeof customerId !== 'string' || !/^[0-9a-f-]{36}$/i.test(customerId)) return res.status(400).json({ error: 'Choose a customer.' });
    try {
      await pool.query(`INSERT INTO device_customers (device_id, customer_id, assigned_by)
        SELECT unnest($1::text[]), $2, $3
        ON CONFLICT (device_id) DO UPDATE SET customer_id=EXCLUDED.customer_id, assigned_by=EXCLUDED.assigned_by, assigned_at=CURRENT_TIMESTAMP`,
      [ids, customerId, req.auth.username]);
    } catch (error) {
      if (error.code === '23503') return res.status(404).json({ error: 'Customer not found' });
      throw error;
    }
    res.json({ assigned: ids.length });
  }));
  router.delete('/customer-mappings/:deviceId', admin, wrap(async (req, res) => {
    const id = normalizeDeviceId(req.params.deviceId);
    if (!id) return res.status(400).json({ error: 'Invalid device ID' });
    const { rowCount } = await pool.query('DELETE FROM device_customers WHERE device_id=$1', [id]);
    if (!rowCount) return res.status(404).json({ error: 'Mapping not found' });
    res.json({ success: true });
  }));
  return router;
}
