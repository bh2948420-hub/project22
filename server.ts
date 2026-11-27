import 'dotenv/config';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { initializeDatabase } from './server/db.ts';
import { purgeExpiredSessions } from './server/auth.ts';
import { authRouter } from './server/authRoutes.ts';
import { studyPlanRouter } from './server/studyPlanRoutes.ts';
import { platformRouter } from './server/platformRoutes.ts';
import { materialsRouter } from './server/materialsRoutes.ts';
import { aiTutorRouter } from './server/aiTutorRoutes.ts';
import { quizRouter } from './server/quizRoutes.ts';
import { questRouter } from './server/questRoutes.ts';
import { mindSpaceRouter } from './server/mindSpaceRoutes.ts';
import { reportsRouter } from './server/reportsRoutes.ts';
import { studyHubRouter } from './server/studyHubRoutes.ts';
import { flashcardsRouter } from './server/flashcardsRoutes.ts';
import { adminRouter } from './server/adminRoutes.ts';
import { powerToolsRouter } from './server/powerToolsRoutes.ts';
import { creativeStudioRouter } from './server/creativeStudioRoutes.ts';
import { appliedTechRouter } from './server/appliedTechRoutes.ts';
import { initRealtimeWs } from './server/realtime.ts';
import { HttpError, classifyClientBodyError, requestContextMiddleware, structuredLog } from './server/http.ts';
import type { RequestWithContext } from './server/http.ts';
import { AINotConfiguredError, AIQuotaExceededError, AIUpstreamError, sendAiRouteError } from './server/aiProvider.ts';

initializeDatabase();
purgeExpiredSessions();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.headers['x-no-compression']) return false;
      return compression.filter(req, res);
    },
  })
);

const configuredOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

function isOriginAllowed(origin: string): boolean {
  if (configuredOrigins.includes(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
    if (u.hostname.endsWith('.run.app')) return true;
    if (process.env.APP_URL && origin === new URL(process.env.APP_URL).origin) return true;
  } catch {
    return false;
  }
  return false;
}

app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  res.setHeader('X-DNS-Prefetch-Control', 'off');

  const origin = req.headers.origin;
  if (origin) {
    if (isOriginAllowed(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Request-Id');
      res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id');
    } else if (req.path.startsWith('/api')) {
      res.status(403).json({ error: 'Origin not allowed.', errorAr: 'المصدر غير مصرح به.' });
      return;
    }
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(requestContextMiddleware);
app.use(express.json({ limit: '15mb' }));
app.use(cookieParser());

// Mount clean, modular domain routers
app.use('/api', authRouter);
app.use('/api', studyPlanRouter);
app.use('/api', platformRouter);
app.use('/api', materialsRouter);
app.use('/api', aiTutorRouter);
app.use('/api', quizRouter);
app.use('/api', questRouter);
app.use('/api', mindSpaceRouter);
app.use('/api', reportsRouter);
app.use('/api', studyHubRouter);
app.use('/api', flashcardsRouter);
app.use('/api', adminRouter);
app.use('/api', powerToolsRouter);
app.use('/api', creativeStudioRouter);
app.use('/api', appliedTechRouter);

// Unified JSON error handler distinguishing operational, upload, AI, aborted/body-parser, and internal 500 errors
app.use('/api', (err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const requestId = (req as RequestWithContext).requestId;

  const clientBodyErr = classifyClientBodyError(err);
  if (clientBodyErr) {
    if (clientBodyErr.isAborted) {
      structuredLog('warn', 'api_request_aborted', {
        requestId,
        method: req.method,
        path: req.path,
      });
    }
    if (!res.headersSent && !res.writableEnded) {
      res.status(clientBodyErr.statusCode).json({
        error: clientBodyErr.error,
        errorAr: clientBodyErr.errorAr,
        code: clientBodyErr.code,
        requestId,
      });
    }
    return;
  }

  if (err instanceof multer.MulterError) {
    const isSize = err.code === 'LIMIT_FILE_SIZE';
    if (!res.headersSent && !res.writableEnded) {
      res.status(400).json({
        error: isSize ? 'File exceeds the maximum allowed upload size.' : err.message,
        errorAr: isSize ? 'حجم الملف يتجاوز الحد الأقصى المسموح به للرفع.' : 'حدث خطأ أثناء رفع الملف.',
        requestId,
      });
    }
    return;
  }

  if (
    err instanceof AINotConfiguredError ||
    err instanceof AIQuotaExceededError ||
    err instanceof AIUpstreamError
  ) {
    if (!res.headersSent && !res.writableEnded) {
      sendAiRouteError(res, err);
    }
    return;
  }

  if (err instanceof HttpError) {
    if (err.statusCode >= 500) {
      structuredLog('error', 'api_http_error', {
        requestId,
        method: req.method,
        path: req.path,
        statusCode: err.statusCode,
        message: err.message,
      });
    }
    if (!res.headersSent && !res.writableEnded) {
      res.status(err.statusCode).json({
        error: err.expose ? err.message : 'Unexpected server error.',
        errorAr: err.expose ? err.errorAr : 'حدث خطأ غير متوقع في الخادم.',
        ...(err.code ? { code: err.code } : {}),
        requestId,
      });
    }
    return;
  }

  const errObj = err instanceof Error ? err : new Error(String(err || 'Unknown server error'));
  structuredLog('error', 'api_unhandled_error', {
    requestId,
    method: req.method,
    path: req.path,
    errorName: errObj.name,
    message: errObj.message,
    stack: errObj.stack?.split('\n').slice(0, 5).join(' | '),
  });

  if (!res.headersSent && !res.writableEnded) {
    res.status(500).json({
      error: 'Unexpected server error.',
      errorAr: 'حدث خطأ غير متوقع في الخادم.',
      requestId,
    });
  }
});

// ---------- VITE / STATIC FRONTEND ----------
async function startServer() {
  const server = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    app.get('/manifest.webmanifest', (_req, res) => {
      res.type('application/manifest+json').json({
        id: '/',
        name: 'Smart Edu — Personalized AI Study Buddy',
        short_name: 'SmartEdu',
        description:
          'Smart Edu connects study materials, AI tutoring, adaptive study plans, SM-2 flashcards, quizzes, focus timers, and collaborative study rooms.',
        theme_color: '#17144D',
        background_color: '#0D0A28',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      });
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '365d',
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  initRealtimeWs(server);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Smart Edu server running on http://localhost:${PORT} (WebSocket /ws/hub ready)`);
  });
}

startServer();
