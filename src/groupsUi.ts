import {
  api,
  type PendingInvitation,
  type ProjectAccess,
  type ProjectGroup,
  type ProjectUser,
} from './api';

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Falta el elemento ${id}`);
  return found as T;
}

export interface GroupsModalCallbacks {
  getProjectId: () => string | null;
  onDataChanged: (data: {
    access: ProjectAccess;
    groups: ProjectGroup[];
    members: ProjectUser[];
  }) => void;
  onNotify: (msg: string) => void;
}

export function createGroupsModalController(cb: GroupsModalCallbacks) {
  const searchInput = el<HTMLInputElement>('groups-search');
  const countEl = el<HTMLElement>('groups-count');
  const adminForms = el<HTMLElement>('groups-admin-forms');
  const createGroupForm = el<HTMLFormElement>('create-group-form');
  const newGroupName = el<HTMLInputElement>('new-group-name');
  const permCreate = el<HTMLInputElement>('perm-create');
  const permApprove = el<HTMLInputElement>('perm-approve');
  const permUpload = el<HTMLInputElement>('perm-upload');
  const permManage = el<HTMLInputElement>('perm-manage');
  const inviteForm = el<HTMLFormElement>('invite-user-form');
  const invEmail = el<HTMLInputElement>('inv-email');
  const invName = el<HTMLInputElement>('inv-name');
  const invGroup = el<HTMLSelectElement>('inv-group');
  const invRole = el<HTMLSelectElement>('inv-role');
  const invLinkBox = el<HTMLElement>('inv-link-box');
  const invLinkInput = el<HTMLInputElement>('inv-link-input');
  const invLinkCopy = el<HTMLButtonElement>('inv-link-copy');
  const errorEl = el<HTMLElement>('groups-error');
  const grid = el<HTMLElement>('groups-grid');
  const pendingBox = el<HTMLElement>('pending-invites-box');
  const pendingList = el<HTMLUListElement>('pending-invites-list');

  let currentGroups: ProjectGroup[] = [];
  let currentMembers: ProjectUser[] = [];
  let currentInvites: PendingInvitation[] = [];
  let canManage = false;

  function showError(msg: string): void {
    errorEl.textContent = msg;
    errorEl.hidden = !msg;
  }

  async function refresh(): Promise<{
    access: ProjectAccess;
    groups: ProjectGroup[];
    members: ProjectUser[];
  } | null> {
    const projectId = cb.getProjectId();
    if (!projectId) return null;
    showError('');
    const data = await api.getProjectGroups(projectId);
    currentGroups = data.groups;
    currentMembers = data.members;
    currentInvites = data.invitations;
    canManage = data.access.isAdmin || data.access.permissions.canManageGroups;
    adminForms.hidden = !canManage;
    pendingBox.hidden = !canManage;
    populateGroupSelect();
    renderGrid();
    renderPendingInvites();
    cb.onDataChanged({ access: data.access, groups: data.groups, members: data.members });
    return { access: data.access, groups: data.groups, members: data.members };
  }

  function populateGroupSelect(): void {
    const prev = invGroup.value;
    invGroup.replaceChildren();
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = 'Sin grupo específico';
    invGroup.append(empty);
    for (const g of currentGroups) {
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = g.name;
      invGroup.append(opt);
    }
    invGroup.value = currentGroups.some((g) => g.id === prev) ? prev : currentGroups[0]?.id ?? '';
  }

  function renderGrid(): void {
    const q = searchInput.value.trim().toLowerCase();
    const filtered = currentGroups.filter((g) => {
      if (!q) return true;
      if (g.name.toLowerCase().includes(q)) return true;
      return g.members.some(
        (m) => m.fullName.toLowerCase().includes(q) || m.email.toLowerCase().includes(q),
      );
    });

    countEl.textContent = `Mostrando ${filtered.length} de ${currentGroups.length} grupos`;
    grid.replaceChildren();

    const projectId = cb.getProjectId();
    for (const group of filtered) {
      const card = document.createElement('article');
      card.className = 'group-card';

      const head = document.createElement('div');
      head.className = 'group-card-head';
      const title = document.createElement('h4');
      title.textContent = group.name;
      head.append(title);

      if (canManage && projectId) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'icon-btn';
        del.title = 'Eliminar grupo';
        del.textContent = '✕';
        del.addEventListener('click', async () => {
          try {
            await api.deleteGroup(projectId, group.id);
            await refresh();
          } catch (e) {
            showError(e instanceof Error ? e.message : 'No se pudo eliminar el grupo.');
          }
        });
        head.append(del);
      }

      const perms = document.createElement('div');
      perms.className = 'group-perms';
      const permLabels: Array<[boolean, string]> = [
        [group.permissions.canCreateIssues, 'Incidencias'],
        [group.permissions.canApproveIssues, 'Revisor'],
        [group.permissions.canUploadDocuments, 'Archivos'],
        [group.permissions.canManageGroups, 'Admin'],
      ];
      for (const [enabled, label] of permLabels) {
        if (!enabled) continue;
        const badge = document.createElement('span');
        badge.className = 'incid-badge';
        badge.textContent = label;
        perms.append(badge);
      }

      card.append(head, perms);

      if (group.members.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'group-empty';
        empty.textContent = 'Grupo vacío';
        card.append(empty);
      } else {
        const ul = document.createElement('ul');
        ul.className = 'group-member-list';
        for (const m of group.members) {
          const li = document.createElement('li');
          const left = document.createElement('span');
          const nameSpan = document.createElement('span');
          nameSpan.textContent = m.fullName;
          if (m.status === 'invited') nameSpan.className = 'member-invited-name';
          left.append(nameSpan);
          if (m.status === 'invited') {
            const tag = document.createElement('span');
            tag.className = 'member-invited-tag';
            tag.textContent = 'Invitado';
            left.append(tag);
          }
          li.append(left);

          if (canManage && projectId) {
            const rm = document.createElement('button');
            rm.type = 'button';
            rm.className = 'icon-btn';
            rm.title = `Quitar a ${m.fullName} de ${group.name}`;
            rm.textContent = '×';
            rm.addEventListener('click', async () => {
              try {
                await api.removeGroupMember(projectId, group.id, m.userId);
                await refresh();
              } catch (e) {
                showError(e instanceof Error ? e.message : 'No se pudo quitar miembro.');
              }
            });
            li.append(rm);
          }
          ul.append(li);
        }
        card.append(ul);
      }

      if (canManage && projectId) {
        const existingIds = new Set(group.members.map((m) => m.userId));
        const candidates = currentMembers.filter((u) => !existingIds.has(u.id));
        if (candidates.length > 0) {
          const addRow = document.createElement('div');
          addRow.className = 'group-add-row';
          const sel = document.createElement('select');
          sel.className = 'filter-select';
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.textContent = '+ Añadir persona…';
          sel.append(placeholder);
          for (const u of candidates) {
            const opt = document.createElement('option');
            opt.value = u.id;
            opt.textContent = u.status === 'invited' ? `${u.fullName} (Invitado)` : u.fullName;
            sel.append(opt);
          }
          sel.addEventListener('change', async () => {
            if (!sel.value) return;
            try {
              await api.addGroupMember(projectId, group.id, sel.value);
              await refresh();
            } catch (e) {
              showError(e instanceof Error ? e.message : 'No se pudo añadir miembro.');
            }
          });
          addRow.append(sel);
          card.append(addRow);
        }
      }

      grid.append(card);
    }
  }

  function renderPendingInvites(): void {
    pendingList.replaceChildren();
    const projectId = cb.getProjectId();
    if (currentInvites.length === 0) {
      const li = document.createElement('li');
      li.textContent = 'No hay invitaciones pendientes';
      pendingList.append(li);
      return;
    }
    for (const inv of currentInvites) {
      const li = document.createElement('li');
      const label = document.createElement('span');
      const groupName = currentGroups.find((g) => g.id === inv.groupId)?.name;
      label.textContent = `${inv.fullName || inv.email} (${inv.email})${groupName ? ` · ${groupName}` : ''}`;

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'mini-btn';
      copy.textContent = 'Copiar enlace';
      copy.addEventListener('click', async () => {
        const url = `${window.location.origin}/#invite=${inv.token}`;
        await navigator.clipboard.writeText(url).catch(() => {});
        cb.onNotify('Enlace de invitación copiado');
      });

      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'icon-btn';
      revoke.title = 'Revocar invitación';
      revoke.textContent = '✕';
      revoke.addEventListener('click', async () => {
        if (!projectId) return;
        await api.revokeInvitation(projectId, inv.id);
        await refresh();
      });

      li.append(label, copy, revoke);
      pendingList.append(li);
    }
  }

  createGroupForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const projectId = cb.getProjectId();
    if (!projectId) return;
    showError('');
    try {
      await api.createGroup(projectId, {
        name: newGroupName.value,
        permissions: {
          canCreateIssues: permCreate.checked,
          canApproveIssues: permApprove.checked,
          canUploadDocuments: permUpload.checked,
          canManageGroups: permManage.checked,
          canViewAllIssues: true,
        },
      });
      newGroupName.value = '';
      await refresh();
      cb.onNotify('Grupo creado');
    } catch (e) {
      showError(e instanceof Error ? e.message : 'No se pudo crear el grupo.');
    }
  });

  inviteForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const projectId = cb.getProjectId();
    if (!projectId) return;
    showError('');
    try {
      const res = await api.createInvitation(projectId, {
        email: invEmail.value,
        fullName: invName.value,
        groupId: invGroup.value || undefined,
        projectRole: invRole.value as ProjectUser['projectRole'],
      });
      invEmail.value = '';
      invName.value = '';
      const fullUrl = `${window.location.origin}${res.invitation.invitePath}`;
      invLinkInput.value = fullUrl;
      invLinkBox.hidden = res.invitation.alreadyActive;
      await refresh();
      cb.onNotify(
        res.invitation.alreadyActive
          ? 'Usuario ya activo añadido al proyecto y grupo'
          : 'Invitación creada: comparte el enlace para que defina su contraseña',
      );
    } catch (e) {
      showError(e instanceof Error ? e.message : 'No se pudo invitar al usuario.');
    }
  });

  invLinkCopy.addEventListener('click', async () => {
    if (!invLinkInput.value) return;
    await navigator.clipboard.writeText(invLinkInput.value).catch(() => {});
    cb.onNotify('Enlace de invitación copiado');
  });

  searchInput.addEventListener('input', renderGrid);
  return {
    // La sección "Grupos e invitados" vive dentro del modal de Ajustes.
    refresh: async () => {
      invLinkBox.hidden = true;
      return refresh();
    },
  };
}
