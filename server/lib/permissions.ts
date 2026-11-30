import { and, eq } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { db } from '../db/index';
import {
  DEFAULT_GROUP_PERMISSIONS,
  groupMembers,
  groups,
  projectMembers,
  type GroupPermissions,
} from '../db/schema';
import type { AuthUser } from './auth';

export interface ProjectAccess {
  projectRole: 'project_admin' | 'coordinator' | 'member' | 'viewer';
  groupIds: string[];
  permissions: GroupPermissions;
  isAdmin: boolean;
}

export function getProjectAccess(user: AuthUser, projectId: string): ProjectAccess | null {
  const membership = db
    .select()
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)))
    .get();

  if (!membership && !user.isSystemAdmin) return null;

  const projectRole = user.isSystemAdmin ? 'project_admin' : membership!.projectRole;
  const isAdmin = user.isSystemAdmin || projectRole === 'project_admin';

  const userGroups = db
    .select({
      groupId: groups.id,
      permissionsJson: groups.permissionsJson,
      isGroupAdmin: groupMembers.isGroupAdmin,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groups.projectId, projectId), eq(groupMembers.userId, user.id)))
    .all();

  const merged: GroupPermissions = isAdmin
    ? {
        canCreateIssues: true,
        canApproveIssues: true,
        canUploadDocuments: true,
        canManageGroups: true,
        canViewAllIssues: true,
      }
    : {
        canCreateIssues: projectRole === 'coordinator',
        canApproveIssues: projectRole === 'coordinator',
        canUploadDocuments: projectRole === 'coordinator',
        canManageGroups: false,
        canViewAllIssues: true,
      };

  for (const row of userGroups) {
    try {
      const p = { ...DEFAULT_GROUP_PERMISSIONS, ...(JSON.parse(row.permissionsJson) as Partial<GroupPermissions>) };
      merged.canCreateIssues ||= p.canCreateIssues;
      merged.canApproveIssues ||= p.canApproveIssues;
      merged.canUploadDocuments ||= p.canUploadDocuments;
      merged.canManageGroups ||= p.canManageGroups || row.isGroupAdmin;
      merged.canViewAllIssues ||= p.canViewAllIssues;
    } catch {
      // Ignore malformed JSON
    }
  }

  return {
    projectRole,
    groupIds: userGroups.map((g) => g.groupId),
    permissions: merged,
    isAdmin,
  };
}

export function requireProjectAccess(
  user: AuthUser,
  projectId: string,
  reply: FastifyReply,
): ProjectAccess | null {
  const access = getProjectAccess(user, projectId);
  if (!access) {
    void reply.code(403).send({ error: 'No tienes acceso a esta obra.' });
    return null;
  }
  return access;
}
