import express from 'express';
import jwt from 'jsonwebtoken';
import { query } from '../db.js';
import { fetchRemoteDepartments } from '../googleSheets.js';

const router = express.Router();

const JWT_SECRET = () => process.env.JWT_SECRET || 'prime-academic-head-jwt-secret-2026';
const JWT_REFRESH_SECRET = () => process.env.JWT_REFRESH_SECRET || 'prime-academic-head-refresh-secret-2026';

export function signTokens(user) {
  const payload = {
    sub: user.id,
    username: user.username,
    role: user.role || 'MANAGER',
    name: user.name,
  };
  return {
    accessToken: jwt.sign(payload, JWT_SECRET(), { expiresIn: process.env.JWT_EXPIRATION || '24h' }),
    refreshToken: jwt.sign({ sub: user.id }, JWT_REFRESH_SECRET(), { expiresIn: process.env.JWT_REFRESH_EXPIRATION || '7d' }),
  };
}

export function attachUser(req, _res, next) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    try {
      const decoded = jwt.verify(token, JWT_SECRET());
      req.user = {
        id: decoded.sub,
        username: decoded.username,
        role: decoded.role || 'MANAGER',
        name: decoded.name || decoded.username,
      };
    } catch {
      // ignore invalid token on public endpoints
    }
  }
  if (!req.user) {
    req.user = { id: 'admin_user', username: 'academic', role: 'MANAGER', name: 'Academic Head' };
  }
  next();
}

router.post('/auth/login', async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (!username || !password) {
      return res.status(401).json({ message: 'Username and password are required' });
    }

    // 1. Check synced Academic Department users in DB
    let deptRows = (
      await query(
        `SELECT * FROM departments_auth WHERE LOWER(department_name) = 'academic' AND LOWER(user_id) = LOWER($1)`,
        [username]
      )
    ).rows;

    // 2. Fallback to live Google Sheets if initial sync hasn't finished yet
    if (deptRows.length === 0) {
      const remoteDepts = await fetchRemoteDepartments().catch(() => []);
      const match = remoteDepts.find(
        (d) =>
          String(d.departmentName || '').trim().toUpperCase() === 'ACADEMIC' &&
          String(d.userId || '').trim().toLowerCase() === username.toLowerCase()
      );
      if (match) {
        deptRows = [{
          id: match.departmentId || `dept_${Date.now()}`,
          department_id: match.departmentId,
          department_name: match.departmentName,
          head_name: match.headName,
          head_id: match.headId,
          mobile: match.mobile,
          email: match.email,
          user_id: match.userId,
          password: match.password,
          role: 'MANAGER',
        }];
      }
    }

    let authedUser = null;
    if (deptRows.length > 0 && deptRows[0].password === password) {
      const d = deptRows[0];
      authedUser = {
        id: d.head_id || d.id || d.user_id,
        username: d.user_id,
        name: d.head_name || d.department_name || 'Academic Head',
        email: d.email || '',
        mobile: d.mobile || '',
        post: d.department_name || 'ACADEMIC HEAD',
        role: 'MANAGER',
      };
    } else if (username.toLowerCase() === 'admin' && password === 'admin123') {
      authedUser = {
        id: 'admin_bootstrap',
        username: 'admin',
        name: 'Academic Head Admin',
        email: 'academic@primeclasses.in',
        mobile: '',
        post: 'ACADEMIC MANAGER',
        role: 'ADMIN',
      };
    }

    if (!authedUser) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const tokens = signTokens(authedUser);
    return res.json({
      user: authedUser,
      tokens,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    });
  } catch (err) {
    console.error('[Auth] Login error:', err);
    return res.status(500).json({ message: err.message });
  }
});

router.post('/auth/refresh', async (req, res) => {
  try {
    const refreshToken = req.body?.refreshToken || '';
    const decoded = jwt.verify(refreshToken, JWT_REFRESH_SECRET());
    const user = { id: decoded.sub, username: 'academic', name: 'Academic Head', role: 'MANAGER' };
    const tokens = signTokens(user);
    return res.json({ tokens, ...tokens });
  } catch {
    return res.status(401).json({ message: 'Invalid refresh token' });
  }
});

router.post('/auth/logout', (_req, res) => {
  res.json({ message: 'Logged out successfully' });
});

router.get('/auth/profile', attachUser, (req, res) => {
  res.json(req.user);
});

router.get('/users/me', attachUser, (req, res) => {
  res.json(req.user);
});

router.put('/users/me', attachUser, (req, res) => {
  res.json({ ...req.user, ...req.body });
});

router.get('/users', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM departments_auth`);
  res.json(rows);
});

export default router;
