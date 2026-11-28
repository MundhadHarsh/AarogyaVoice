import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { env } from './config/env.js';
import { getPool } from './db/pool.js';
import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import examinationsRoutes from './routes/examinations.js';
import patientsRoutes from './routes/patients.js';
import reportsRoutes from './routes/reports.js';
import templatesRoutes from './routes/templates.js';
import usersRoutes from './routes/users.js';
import voiceRoutes from './routes/voice.js';

export function createApp() {
  const app = express();

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: false,
    }),
  );
  app.use(
    cors({
      origin: env.frontendOrigin,
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '5mb' }));
  app.use('/uploads', express.static(path.resolve(env.uploadsDir)));

  app.get('/api/health', async (_req, res) => {
    try {
      await getPool();
      res.json({ status: 'ok', database: 'connected', isDemoMode: env.isDemoMode });
    } catch (err) {
      res.status(500).json({ status: 'error', message: (err as Error).message });
    }
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/patients', patientsRoutes);
  app.use('/api/examinations', examinationsRoutes);
  app.use('/api/voice', voiceRoutes);
  app.use('/api/reports', reportsRoutes);
  app.use('/api/templates', templatesRoutes);
  app.use('/api/users', usersRoutes);

  return app;
}

const isMain = process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js');
if (isMain) {
  const app = createApp();
  getPool()
    .then(() => {
      app.listen(env.port, () => {
        console.log(
          `VoiceReporting API listening on http://localhost:${env.port} (DemoMode=${env.isDemoMode})`,
        );
      });
    })
    .catch((err) => {
      console.error('Failed to connect to SQL Server:', err);
      process.exit(1);
    });
}
