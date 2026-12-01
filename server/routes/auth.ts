import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/index';
import { groupMembers, groups, invitations, projectMembers, projects, users } from '../db/schema';
import {
  MOBILE_SESSION_DAYS,
  createSession,
  destroySession,
  getAuthUser,
  hashPassword,
  isBearerRequest,
  verifyPassword,
} from '../lib/auth';

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/auth/me', async (req) => {
    const user = getAuthUser(req);
    return { user };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: string; password?: string };
    const email = (body.email ?? '').trim().toLowerCase();
    const password = body.password ?? '';
    if (!email || !password) {
      return reply.code(400).send({ error: 'Ingresa tu correo y contraseña.' });
    }
    const user = db.select().from(users).where(eq(users.email, email)).get();
    if (!user || user.status !== 'active' || !verifyPassword(password, user.passwordHash)) {
      return reply.code(401).send({ error: 'Correo o contraseña incorrectos.' });
    }
    const wantsBearer = isBearerRequest(req);
    const token = createSession(user.id, reply, {
      days: wantsBearer ? MOBILE_SESSION_DAYS : undefined,
    });
    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        isSystemAdmin: user.isSystemAdmin,
        status: user.status,
      },
      ...(wantsBearer ? { token } : {}),
    };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    destroySession(req, reply);
    return { ok: true };
  });

  app.get('/api/auth/invite/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const invite = db.select().from(invitations).where(eq(invitations.token, token)).get();
    if (!invite || invite.status !== 'pending') {
      return reply.code(404).send({ error: 'Invitación no válida o ya utilizada.' });
    }
    if (new Date(invite.expiresAt).getTime() < Date.now()) {
      db.update(invitations).set({ status: 'expired' }).where(eq(invitations.id, invite.id)).run();
      return reply.code(410).send({ error: 'Esta invitación expiró.' });
    }
    const project = db.select().from(projects).where(eq(projects.id, invite.projectId)).get();
    const group = invite.groupId
      ? db.select().from(groups).where(eq(groups.id, invite.groupId)).get()
      : null;
    const existing = db.select().from(users).where(eq(users.email, invite.email)).get();
    return {
      invitation: {
        email: invite.email,
        fullName: invite.fullName || existing?.fullName || '',
        projectName: project?.name ?? 'Proyecto',
        groupName: group?.name ?? null,
        alreadyActive: existing?.status === 'active',
      },
    };
  });

  app.post('/api/auth/accept-invite', async (req, reply) => {
    const body = (req.body ?? {}) as { token?: string; fullName?: string; password?: string };
    const token = (body.token ?? '').trim();
    const fullName = (body.fullName ?? '').trim();
    const password = body.password ?? '';
    if (!token) return reply.code(400).send({ error: 'Token de invitación faltante.' });

    const invite = db.select().from(invitations).where(eq(invitations.token, token)).get();
    if (!invite || invite.status !== 'pending') {
      return reply.code(404).send({ error: 'Invitación no válida o ya utilizada.' });
    }
    if (new Date(invite.expiresAt).getTime() < Date.now()) {
      db.update(invitations).set({ status: 'expired' }).where(eq(invitations.id, invite.id)).run();
      return reply.code(410).send({ error: 'Esta invitación expiró.' });
    }

    const now = new Date().toISOString();
    let user = db.select().from(users).where(eq(users.email, invite.email)).get();

    if (!user || user.status === 'invited') {
      if (password.length < 6) {
        return reply.code(400).send({ error: 'La contraseña debe tener al menos 6 caracteres.' });
      }
      const nameToUse = fullName || invite.fullName || invite.email.split('@')[0];
      if (!user) {
        const userId = crypto.randomUUID();
        db.insert(users)
          .values({
            id: userId,
            email: invite.email,
            fullName: nameToUse,
            passwordHash: hashPassword(password),
            isSystemAdmin: false,
            status: 'active',
            createdAt: now,
            updatedAt: now,
          })
          .run();
        user = db.select().from(users).where(eq(users.id, userId)).get()!;
      } else {
        db.update(users)
          .set({
            fullName: nameToUse,
            passwordHash: hashPassword(password),
            status: 'active',
            updatedAt: now,
          })
          .where(eq(users.id, user.id))
          .run();
        user = db.select().from(users).where(eq(users.id, user.id)).get()!;
      }
    }

    db.insert(projectMembers)
      .values({
        projectId: invite.projectId,
        userId: user.id,
        projectRole: invite.projectRole,
        joinedAt: now,
      })
      .onConflictDoNothing()
      .run();

    if (invite.groupId) {
      db.insert(groupMembers)
        .values({
          groupId: invite.groupId,
          userId: user.id,
          isGroupAdmin: invite.roleInGroup === 'group_admin',
          addedAt: now,
        })
        .onConflictDoNothing()
        .run();
    }

    db.update(invitations).set({ status: 'accepted' }).where(eq(invitations.id, invite.id)).run();
    const wantsBearer = isBearerRequest(req);
    const sessionToken = createSession(user.id, reply, {
      days: wantsBearer ? MOBILE_SESSION_DAYS : undefined,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        isSystemAdmin: user.isSystemAdmin,
        status: user.status,
      },
      projectId: invite.projectId,
      ...(wantsBearer ? { token: sessionToken } : {}),
    };
  });
}
