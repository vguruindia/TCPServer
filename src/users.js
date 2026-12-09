import { Router } from 'express';
import { hashPassword } from './auth.js';
export function createUsersRouter(pool) {
  const router = Router();
  router.use((req, res, next) => {
    if (req.auth?.role !== 'admin') return res.status(403).json({ error: 'Administrator access required' });
    next();
  });
  router.get('/', async (req, res) => {
    const { rows } = await pool.query('SELECT id,username,role,enabled,created_at,last_login_at FROM console_users ORDER BY created_at DESC');
    res.json(rows);
  });
  router.post('/', async (req, res, next) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(username)) return res.status(400).json({ error: 'Username must be 1–128 letters, numbers, dots, underscores or hyphens, starting with a letter or number.' });
    if (typeof password !== 'string' || password.length < 8 || password.length > 1024) return res.status(400).json({ error: 'Password must contain 8–1024 characters.' });
    if (req.body.role !== undefined && req.body.role !== 'user') return res.status(400).json({ error: 'New accounts must have the user role.' });
    const hash = await hashPassword(password);
    try {
      const { rows } = await pool.query("INSERT INTO console_users (username,password_hash,role) VALUES ($1,$2,'user') RETURNING id,username,role,enabled,created_at,last_login_at", [username, hash]);
      res.status(201).json(rows[0]);
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Username already exists' });
      next(error);
    }
  });
  return router;
}
