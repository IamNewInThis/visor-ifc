import fs from 'node:fs';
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

await app.register(cookie);
await app.register(multipart, {
  limits: {
    fileSize: 250 * 1024 * 1024, // 250 MB para modelos IFC grandes
    files: 1,
  },
});

app.get('/api/health', async () => ({ ok: true }));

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
if (seededAdmin) {
  console.log(`Usuario admin inicial creado → correo: ${seededAdmin.email} | contraseña: ${seededAdmin.password}`);
}
