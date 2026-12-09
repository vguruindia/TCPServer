import { Router } from 'express';
import { FIELD_INFO, SUGGESTIONS, baselineRule, normalizeRule, decodeVehicleData } from '../public/decode.js';

const FIELDS = new Set(FIELD_INFO.map(f => f.name));
const SUGGESTION_KEYS = ['type', 'scale', 'offset', 'unit', 'min', 'max', 'invalid', 'enum'];

// Conversion rules for BSTPL vehicle fields: baseline (hex → decimal) unless an administrator saved one.
export function createConversions(pool) {
  let overrides = new Map();
  const effective = name => overrides.get(name)?.rule ?? baselineRule(name);
  const rules = () => Object.fromEntries(FIELD_INFO.map(f => [f.name, effective(f.name)]));
  let cached = rules();

  async function load() {
    const { rows } = await pool.query('SELECT field, rule, status, updated_by, updated_at FROM field_conversions');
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
        custom: Boolean(saved), status: saved?.status ?? 'pending', updated_by: saved?.updated_by ?? null, updated_at: saved?.updated_at ?? null };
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
  const save = async (name, rule, status, username) => {
    await pool.query(`INSERT INTO field_conversions (field, rule, status, updated_by, updated_at) VALUES ($1,$2,$3,$4,CURRENT_TIMESTAMP)
      ON CONFLICT (field) DO UPDATE SET rule=EXCLUDED.rule, status=EXCLUDED.status, updated_by=EXCLUDED.updated_by, updated_at=EXCLUDED.updated_at`,
    [name, JSON.stringify(rule), status, username]);
    await load();
  };
  // Save an own rule: accepted, or confirmed when it is the official method.
  router.put('/conversions/:field', admin, async (req, res, next) => {
    try {
      const name = field(req, res); if (!name) return;
      const status = req.body?.status ?? 'accepted';
      if (status !== 'accepted' && status !== 'confirmed') return res.status(400).json({ error: "status must be 'accepted' or 'confirmed'" });
      const { rule, error } = normalizeRule(req.body);
      if (error) return res.status(400).json({ error });
      await save(name, rule, status, req.auth.username);
      res.json({ field: name, rule, status });
    } catch (error) { next(error); }
  });
  // Accept the suggested conversion as it stands.
  router.post('/conversions/:field/accept', admin, async (req, res, next) => {
    try {
      const name = field(req, res); if (!name) return;
      const suggestion = SUGGESTIONS[name];
      if (!suggestion) return res.status(400).json({ error: 'This field has no suggestion' });
      const { rule, error } = normalizeRule({ ...Object.fromEntries(SUGGESTION_KEYS.map(k => [k, suggestion[k]])), note: `Accepted suggestion. ${suggestion.reason}` });
      if (error) return res.status(500).json({ error });
      await save(name, rule, 'accepted', req.auth.username);
      res.json({ field: name, rule, status: 'accepted' });
    } catch (error) { next(error); }
  });
  // Reject the suggestion: the field keeps hex → decimal and is marked reviewed.
  router.post('/conversions/:field/reject', admin, async (req, res, next) => {
    try {
      const name = field(req, res); if (!name) return;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : '';
      const rule = { ...baselineRule(name), note: reason ? `Suggestion rejected: ${reason}` : 'Suggestion rejected; kept hex → decimal.' };
      await save(name, rule, 'rejected', req.auth.username);
      res.json({ field: name, rule, status: 'rejected' });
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
