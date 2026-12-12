import express from 'express';
import cors from 'cors';
import compression from 'compression';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { initDatabase, getDbType } from './db.js';
import { runFullInboundSync, startPeriodicSync, getSyncStatus } from './syncEngine.js';

import authRoutes, { attachUser } from './routes/auth.js';
import studentRoutes from './routes/students.js';
import batchRoutes from './routes/batches.js';
import taskRoutes from './routes/tasks.js';
import classRoutes from './routes/classes.js';
import headRoutes from './routes/heads.js';
import performanceRoutes from './routes/performance.js';
import operationRoutes from './routes/operations.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

dotenv.config({ path: path.resolve(__dirname, '.env') });
dotenv.config({ path: path.resolve(ROOT_DIR, '.env') });

const app = express();
const PORT = process.env.PORT || 10000;

app.use(compression());
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Request logger (suppresses uptime/health bot polling)
app.use((req, _res, next) => {
  const pathUrl = (req.url || '').split('?')[0];
  if (/^\/(api\/(v1\/)?)?(health|ping|uptime)$/.test(pathUrl)) {
    return next();
  }
  console.log(`[API] ${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

// ==========================================
// 1. HEALTH & KEEP-ALIVE ENDPOINTS (UptimeRobot)
// ==========================================
app.all(
  ['/health', '/api/health', '/api/v1/health', '/ping', '/api/ping', '/uptime', '/api/uptime'],
  (_req, res) => {
    res.status(200).json({
      status: 'ok',
      uptime: process.uptime(),
      dbType: getDbType(),
      timestamp: new Date().toISOString(),
    });
  }
);

// ==========================================
// 2. SYNC STATUS & TRIGGER ENDPOINTS
// ==========================================
app.get(['/api/sync/status', '/api/v1/sync/status'], async (_req, res) => {
  try {
    const status = await getSyncStatus();
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/v1/sync/cron/status', async (_req, res) => {
  const status = await getSyncStatus();
  res.json({
    status: 'ACTIVE',
    jobs: [
      { name: 'Periodic Google Sheets Auto Sync', schedule: `Every ${process.env.SYNC_INTERVAL_MINUTES || 15} minutes` },
      { name: 'On-Demand Sync Trigger', schedule: 'POST /api/sync/trigger' },
    ],
    ...status,
    timestamp: new Date().toISOString(),
  });
});

app.post(
  ['/api/sync/trigger', '/api/v1/sync/trigger', '/api/v1/sync/process', '/api/v1/sync/cron/run-sync'],
  async (_req, res) => {
    try {
      const result = await runFullInboundSync();
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  }
);

app.post('/api/v1/sync/webhook', (req, res) => {
  const payload = req.body || {};
  console.log(`[Sheets Webhook] Sheet "${payload.sheetName}" updated; triggering async inbound sync.`);
  setTimeout(() => runFullInboundSync().catch(() => {}), 200);
  res.json({
    received: true,
    spreadsheet: payload.spreadsheetName || '',
    sheetName: payload.sheetName || '',
    timestamp: new Date().toISOString(),
    status: 'PROCESSED',
  });
});

app.get('/api/v1/sync/logs', async (_req, res) => {
  const status = await getSyncStatus();
  res.json([status]);
});

// ==========================================
// 3. API v1 ROUTES (Academic Head ERP)
// ==========================================
const apiV1 = express.Router();
apiV1.use(attachUser);
apiV1.use(authRoutes);
apiV1.use(studentRoutes);
apiV1.use(batchRoutes);
apiV1.use(taskRoutes);
apiV1.use(classRoutes);
apiV1.use(headRoutes);
apiV1.use(performanceRoutes);
apiV1.use(operationRoutes);

app.use('/api/v1', apiV1);
// Also mount root aliases under /api for convenience
app.use('/api', apiV1);

// ==========================================
// 4. STATIC SPA / ROOT STATUS FALLBACK
// ==========================================
const staticOutPath = path.resolve(ROOT_DIR, 'apps/frontend/out');
const distPath = path.resolve(ROOT_DIR, 'dist');
const activeStaticDir = fs.existsSync(staticOutPath) ? staticOutPath : (fs.existsSync(distPath) ? distPath : null);

if (activeStaticDir) {
  app.use(express.static(activeStaticDir));
  app.get('*', (req, res, next) => {
    if (req.url.startsWith('/api')) return next();
    res.sendFile(path.join(activeStaticDir, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.json({
      service: 'Prime Academic Manager Unified Express Backend',
      status: 'running',
      dbType: getDbType(),
      apiBase: '/api/v1',
      health: '/health',
      syncTrigger: 'POST /api/sync/trigger',
    });
  });
}

// ==========================================
// 5. BOOTSTRAP SEQUENCE
// ==========================================
async function startServer() {
  try {
    const dbInfo = await initDatabase();
    app.listen(PORT, () => {
      console.log(`🚀 [Server] Academic Manager Unified Backend running on http://localhost:${PORT} (DB: ${dbInfo.dbType})`);

      const syncMinsRaw = process.env.SYNC_INTERVAL_MINUTES ?? '15';
      const syncMins = parseInt(syncMinsRaw, 10);
      if (Number.isNaN(syncMins) || syncMins > 0) {
        startPeriodicSync(Number.isNaN(syncMins) ? 15 : syncMins);
      } else {
        console.log('[Sync] Periodic background sync disabled (SYNC_INTERVAL_MINUTES=0).');
      }

      if (process.env.SYNC_ON_STARTUP !== 'false') {
        console.log('[Sync] Scheduling initial background sync from Google Sheets (non-blocking)...');
        setTimeout(() => {
          runFullInboundSync().catch((err) => {
            console.error('[Sync] Initial startup sync failed:', err.message);
          });
        }, 1000);
      } else {
        console.log('[Sync] Startup sync skipped (SYNC_ON_STARTUP=false). Use POST /api/sync/trigger to sync.');
      }
    });
  } catch (err) {
    console.error('🔥 [Server] Fatal failure during startup:', err);
    process.exit(1);
  }
}

startServer();
