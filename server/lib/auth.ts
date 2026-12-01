import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/index';
import { sessions, users } from '../db/schema';

export const SESSION_COOKIE = 'visor_session';
const SESSION_DAYS = 7;
export const MOBILE_SESSION_DAYS = 30;

export function extractSessionToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookieToken = req.cookies[SESSION_COOKIE];
  return cookieToken || null;
}

export function isBearerRequest(req: FastifyRequest): boolean {
  const mode = req.headers['x-auth-mode'];
  return typeof mode === 'string' && mode.toLowerCase() === 'bearer';
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(
  userId: string,
  reply: FastifyReply,
  opts?: { days?: number; setCookie?: boolean },
): string {
  const token = crypto.randomBytes(32).toString('hex');
  const days = opts?.days ?? SESSION_DAYS;
  const now = new Date();
  const expires = new Date(now.getTime() + days * 86400 * 1000);
  db.insert(sessions)
    .values({
      id: crypto.randomUUID(),
      userId,
      tokenHash: hashToken(token),
      expiresAt: expires.toISOString(),
      createdAt: now.toISOString(),
    })
    .run();

  if (opts?.setCookie !== false) {
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: days * 86400,
      secure: process.env.NODE_ENV === 'production',
    });
  }
  return token;
}

export function destroySession(req: FastifyRequest, reply: FastifyReply): void {
  const token = extractSessionToken(req);
  if (token) {
    db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).run();
  }
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  isSystemAdmin: boolean;
  status: 'invited' | 'active' | 'disabled';
}

export function getAuthUser(req: FastifyRequest): AuthUser | null {
  const token = extractSessionToken(req);
  if (!token) return null;
  const session = db
    .select()
    .from(sessions)
    .where(eq(sessions.tokenHash, hashToken(token)))
    .get();
  if (!session) return null;
  if (new Date(session.expiresAt).getTime() < Date.now()) {
    db.delete(sessions).where(eq(sessions.id, session.id)).run();
    return null;
  }
  const user = db.select().from(users).where(eq(users.id, session.userId)).get();
  if (!user || user.status !== 'active') return null;
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    isSystemAdmin: user.isSystemAdmin,
    status: user.status,
  };
}

export function requireAuth(req: FastifyRequest, reply: FastifyReply): AuthUser | null {
  const user = getAuthUser(req);
  if (!user) {
    void reply.code(401).send({ error: 'Debes iniciar sesión para continuar.' });
    return null;
  }
  return user;
}
