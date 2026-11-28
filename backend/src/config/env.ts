import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export const env = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
  jwtSecret: process.env.JWT_SECRET || 'vr-clinical-dev-jwt-secret-key-2026-india-diag',
  cookieSecure: process.env.COOKIE_SECURE === 'true',

  db: {
    server: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 1433),
    database: process.env.DB_NAME || 'VoiceReportingDB',
    user: process.env.DB_USER || 'vr_app_user',
    password: process.env.DB_PASSWORD || 'VoiceReport@2026!',
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE !== 'false',
  },

  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiTranscribeModel: process.env.GEMINI_TRANSCRIBE_MODEL || 'gemini-3.5-transcribe',
  geminiReportModel: process.env.GEMINI_REPORT_MODEL || 'gemini-4-hydrogen',
  get isDemoMode(): boolean {
    return !this.geminiApiKey || process.env.DEMO_MODE === 'true';
  },
  uploadsDir: path.resolve(__dirname, '../../uploads'),
};
