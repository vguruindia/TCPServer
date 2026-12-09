import { Router } from 'express';
import { FIELD_INFO, SUGGESTIONS, baselineRule, normalizeRule, decodeVehicleData } from '../public/decode.js';

const FIELDS = new Set(FIELD_INFO.map(f => f.name));

// Conversion rules for BSTPL vehicle fields: baseline (hex → decimal) unless an administrator saved one.
export function createConversions(pool) {
  let overrides = new Map();
  const effective = name => overrides.get(name)?.rule ?? baselineRule(name);
  const rules = () => Object.fromEntries(FIELD_INFO.map(f => [f.name, effective(f.name)]));
  let cached = rules();

  async function load() {
    const { rows } = await pool.query('SELECT field, rule, updated_by, updated_at FROM field_conversions');
    overrides = new Map(rows.filter(r => FIELDS.has(r.field)).map(r => [r.field, r]));
    cached = rules();
  }

  const router = Router();
  const admin = (req, res, next) => req.auth?.role === 'admin' ? next() : res.status(403).json({ error: 'Administrator access required' });
  const field = (req, res) => {
    if (!FIELDS.has(req.params.field)) { res.status(404).json({ error: 'Unknown field' }); return null; }
    return req.params.field;
  };

  router.get('/conversions', (req, res) => {
    res.json(FIELD_INFO.map(f => {
      const saved = overrides.get(f.name);
      return { ...f, baseline: baselineRule(f.name), suggestion: SUGGESTIONS[f.name] ?? null, rule: effective(f.name),
        custom: Boolean(saved), updated_by: saved?.updated_by ?? null, updated_at: saved?.updated_at ?? null };
    }));
  });
  // Recent raw vehicle data for trying conversions (optionally one device).
  router.get('/conversions/samples', async (req, res, next) => {
    try {
      const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 300, 1), 2000);
      const deviceId = typeof req.query.deviceId === 'string' && /^[A-Za-z0-9]{1,20}$/.test(req.query.deviceId) ? req.query.deviceId.toUpperCase() : null;
      const { rows } = await pool.query(`SELECT device_id, received_at, vehicle_data FROM device_packets
        WHERE vehicle_data IS NOT NULL AND received_at > CURRENT_TIMESTAMP - INTERVAL '7 days' AND ($1::text IS NULL OR device_id=$1)
        ORDER BY received_at DESC LIMIT $2`, [deviceId, limit]);
      res.json(rows);
    } catch (error) { next(error); }
  });
  router.put('/conversions/:field', admin, async (req, res, next) => {
    try {
      const name = field(req, res); if (!name) return;
      const { rule, error } = normalizeRule(req.body);
      if (error) return res.status(400).json({ error });
      await pool.query(`INSERT INTO field_conversions (field, rule, updated_by, updated_at) VALUES ($1,$2,$3,CURRENT_TIMESTAMP)
        ON CONFLICT (field) DO UPDATE SET rule=EXCLUDED.rule, updated_by=EXCLUDED.updated_by, updated_at=EXCLUDED.updated_at`, [name, JSON.stringify(rule), req.auth.username]);
      await load();
      res.json({ field: name, rule });
    } catch (error) { next(error); }
  });
  router.delete('/conversions/:field', admin, async (req, res, next) => {
    try {
      const name = field(req, res); if (!name) return;
      await pool.query('DELETE FROM field_conversions WHERE field=$1', [name]);
      await load();
      res.json({ field: name, rule: baselineRule(name) });
    } catch (error) { next(error); }
  });

  return { router, load, decode: vehicleData => decodeVehicleData(vehicleData, cached) };
}
