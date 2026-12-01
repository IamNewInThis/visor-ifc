import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { initDatabase } from './db/init';
import { authRoutes } from './routes/auth';
import { projectRoutes } from './routes/projects';
import { documentRoutes } from './routes/documents';
import { filterRoutes } from './routes/filters';
import { issueRoutes } from './routes/issues';
import { planCatalogRoutes } from './routes/planCatalog';

const { seededAdmin } = initDatabase();

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL ?? 'warn' },
  bodyLimit: 20 * 1024 * 1024,
});

// CORS para app móvil Capacitor (http/https/capacitor://localhost) y desarrollo LAN
const extraOrigins = new Set(
  (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

function isAllowedOrigin(origin: string): boolean {
  if (extraOrigins.has(origin)) return true;
  return /^(https?|capacitor):\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/i.test(
    origin,
  );
}

app.addHook('onRequest', async (req, reply) => {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
    reply.header('Access-Control-Allow-Credentials', 'true');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    reply.header(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Range, X-Auth-Mode, X-Client-Id',
    );
    reply.header(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Accept-Ranges, ETag',
    );
  }
  if (req.method === 'OPTIONS') {
    return reply.code(204).send();
  }
});

await app.register(cookie);
await app.register(multipart, {
  limits: {
    fileSize: 250 * 1024 * 1024, // 250 MB para modelos IFC grandes
    files: 1,
  },
});

app.get('/api/health', async () => ({ ok: true, serverTime: new Date().toISOString() }));

await app.register(authRoutes);
await app.register(projectRoutes);
await app.register(documentRoutes);
await app.register(filterRoutes);
await app.register(issueRoutes);
await app.register(planCatalogRoutes);

// En producción sirve el bundle compilado en dist/
const distDir = path.resolve(process.cwd(), 'dist');
if (process.env.SERVE_STATIC === '1' && fs.existsSync(distDir)) {
  await app.register(fastifyStatic, { root: distDir });
}

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '127.0.0.1';

await app.listen({ port, host });
console.log(`API Visor IFC escuchando en http://${host}:${port}`);
if (host === '0.0.0.0') {
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const info of entries ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        console.log(`  → Acceso WiFi LAN / móvil: http://${info.address}:${port}`);
      }
    }
  }
}
if (seededAdmin) {
  console.log(`Usuario admin inicial creado → correo: ${seededAdmin.email} | contraseña: ${seededAdmin.password}`);
}
