import { and, asc, countDistinct, eq, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  groupMemberships,
  pushDevices,
  trustedGroupPhotos,
  trustedGroups,
  userProfilePhotos,
  users,
  type GroupRole,
} from "../../infrastructure/database/schema.js";
import {
  enqueueAudit,
  enqueueGroupUpdatedEffect,
  enqueueMembershipChangedEffects,
  enqueueRealtime,
  type DomainActionOptions,
} from "../../outbox/effects.js";
import { errors } from "../../shared/errors.js";
import { findMembershipRole, requireGroupRole, requireMembership } from "./authorization.js";
import { stopDeviceStatusForUserInGroup } from "../device-status/device-status.service.js";
import { detachJourneysOnMembershipLoss } from "../journeys/journeys.service.js";

/**
 * Quantos dos OUTROS membros podem receber notificações agora (issue #82,
 * ADR 0024): `NONE`, `SOME` ou `ALL`, contados por pessoa com ao menos um
 * aparelho ativo. Nunca diz quem. Limite aceito: num grupo de duas pessoas,
 * `NONE`/`ALL` revela a situação da outra — priorizado pela segurança.
 */
export type NotificationReadiness = "NONE" | "SOME" | "ALL";

export interface GroupSummary {
  id: string;
  name: string;
  role: GroupRole;
  memberCount: number;
  createdAt: string;
  notificationReadiness: NotificationReadiness;
  /**
   * Foto do grupo (missão 05.03): só a VERSÃO (ou `null`). A imagem sai em
   * `GET /groups/:id/photo`, autorizada a cada leitura.
   */
  photoVersion: string | null;
}

function readiness(others: number, reachable: number): NotificationReadiness {
  if (reachable === 0) return "NONE";
  return reachable >= others ? "ALL" : "SOME";
}

/** Outros membros com aparelho ativo, por grupo (pessoas, não aparelhos). */
async function countReachableOthers(
  db: Database,
  groupIds: string[],
  viewerUserId: string,
): Promise<Map<string, number>> {
  if (groupIds.length === 0) return new Map();
  const rows = await db
    .select({ groupId: groupMemberships.groupId, count: countDistinct(pushDevices.userId) })
    .from(groupMemberships)
    .innerJoin(
      pushDevices,
      and(eq(pushDevices.userId, groupMemberships.userId), eq(pushDevices.isActive, true)),
    )
    .where(
      and(inArray(groupMemberships.groupId, groupIds), ne(groupMemberships.userId, viewerUserId)),
    )
    .groupBy(groupMemberships.groupId);
  return new Map(rows.map((row) => [row.groupId, Number(row.count)]));
}

export interface GroupMemberView {
  id: string; // userId
  name: string;
  role: GroupRole;
  joinedAt: string;
  /**
   * Foto de perfil (ADR 0022): só a VERSÃO, para o app saber se há foto e
   * invalidar o cache. A imagem sai em rota própria, autorizada a cada leitura.
   * Ausente em respostas que não listam membros.
   */
  profilePhotoVersion?: string | null;
}

async function countMembers(db: Database, groupId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(groupMemberships)
    .where(eq(groupMemberships.groupId, groupId));
  return row?.count ?? 0;
}

export async function createGroup(
  db: Database,
  userId: string,
  name: string,
  options: DomainActionOptions = {},
): Promise<GroupSummary> {
  return db.transaction(async (tx) => {
    const [group] = await tx.insert(trustedGroups).values({ name }).returning({
      id: trustedGroups.id,
      name: trustedGroups.name,
      createdAt: trustedGroups.createdAt,
    });
    if (!group) {
      throw new Error("Falha ao criar grupo.");
    }
    await tx.insert(groupMemberships).values({ groupId: group.id, userId, role: "OWNER" });
    // Phase 10: auditoria no MESMO COMMIT da criação.
    await enqueueAudit(tx, "AUDIT_GROUP_CREATED", {
      aggregateType: "GROUP",
      aggregateId: group.id,
      groupId: group.id,
      actorUserId: userId,
      targetType: "GROUP",
      targetId: group.id,
      requestId: options.requestId ?? null,
    });
    return {
      id: group.id,
      name: group.name,
      role: "OWNER" as const,
      memberCount: 1,
      createdAt: group.createdAt.toISOString(),
      // Grupo recém-criado: ainda não há mais ninguém para avisar.
      notificationReadiness: "NONE" as const,
      photoVersion: null,
    };
  });
}

export async function listMyGroups(db: Database, userId: string): Promise<GroupSummary[]> {
  const rows = await db
    .select({
      id: trustedGroups.id,
      name: trustedGroups.name,
      role: groupMemberships.role,
      createdAt: trustedGroups.createdAt,
      photoVersion: trustedGroupPhotos.version,
    })
    .from(groupMemberships)
    .innerJoin(trustedGroups, eq(trustedGroups.id, groupMemberships.groupId))
    .leftJoin(trustedGroupPhotos, eq(trustedGroupPhotos.groupId, trustedGroups.id))
    .where(eq(groupMemberships.userId, userId));

  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);
  const counts = await db
    .select({ groupId: groupMemberships.groupId, count: sql<number>`count(*)::int` })
    .from(groupMemberships)
    .where(inArray(groupMemberships.groupId, ids))
    .groupBy(groupMemberships.groupId);

  const countByGroup = new Map(counts.map((c) => [c.groupId, c.count]));
  const reachableByGroup = await countReachableOthers(db, ids, userId);

  return rows.map((row) => {
    const memberCount = countByGroup.get(row.id) ?? 0;
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      memberCount,
      createdAt: row.createdAt.toISOString(),
      notificationReadiness: readiness(memberCount - 1, reachableByGroup.get(row.id) ?? 0),
      photoVersion: row.photoVersion ?? null,
    };
  });
}

export async function getGroupDetails(
  db: Database,
  userId: string,
  groupId: string,
): Promise<GroupSummary> {
  const role = await requireMembership(db, groupId, userId);

  const [group] = await db
    .select({
      id: trustedGroups.id,
      name: trustedGroups.name,
      createdAt: trustedGroups.createdAt,
      photoVersion: trustedGroupPhotos.version,
    })
    .from(trustedGroups)
    .leftJoin(trustedGroupPhotos, eq(trustedGroupPhotos.groupId, trustedGroups.id))
    .where(eq(trustedGroups.id, groupId))
    .limit(1);

  if (!group) {
    throw errors.groupNotFound();
  }

  const memberCount = await countMembers(db, groupId);
  const reachable = (await countReachableOthers(db, [groupId], userId)).get(groupId) ?? 0;
  return {
    id: group.id,
    name: group.name,
    role,
    memberCount,
    createdAt: group.createdAt.toISOString(),
    notificationReadiness: readiness(memberCount - 1, reachable),
    photoVersion: group.photoVersion ?? null,
  };
}

export async function updateGroupName(
  db: Database,
  userId: string,
  groupId: string,
  name: string,
): Promise<GroupSummary> {
  await requireGroupRole(db, groupId, userId, ["OWNER", "ADMIN"]);
  await db.transaction(async (tx) => {
    await tx
      .update(trustedGroups)
      .set({ name, updatedAt: new Date() })
      .where(eq(trustedGroups.id, groupId));
    // Missão 05.03: quem está com o grupo aberto vê o nome novo na hora.
    await enqueueGroupUpdatedEffect(tx, { groupId });
  });
  return getGroupDetails(db, userId, groupId);
}

export async function listMembers(
  db: Database,
  userId: string,
  groupId: string,
): Promise<GroupMemberView[]> {
  await requireMembership(db, groupId, userId);

  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      role: groupMemberships.role,
      joinedAt: groupMemberships.createdAt,
      profilePhotoVersion: userProfilePhotos.version,
    })
    .from(groupMemberships)
    .innerJoin(users, eq(users.id, groupMemberships.userId))
    .leftJoin(userProfilePhotos, eq(userProfilePhotos.userId, groupMemberships.userId))
    .where(eq(groupMemberships.groupId, groupId));

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    joinedAt: row.joinedAt.toISOString(),
    profilePhotoVersion: row.profilePhotoVersion ?? null,
  }));
}

export async function leaveGroup(
  db: Database,
  userId: string,
  groupId: string,
  options: DomainActionOptions = {},
): Promise<void> {
  const role = await requireMembership(db, groupId, userId);
  if (role === "OWNER") {
    throw errors.ownerCannotLeaveGroup();
  }
  // Phase 10: saída e efeitos no MESMO COMMIT.
  await db.transaction(async (tx) => {
    await tx
      .delete(groupMemberships)
      .where(and(eq(groupMemberships.groupId, groupId), eq(groupMemberships.userId, userId)));
    // ADR 0021: os trajetos em andamento dela deixam de ser compartilhados com
    // o grupo (e o que ficar sem nenhum grupo é cancelado).
    await detachJourneysOnMembershipLoss(tx, {
      userId,
      groupId,
      actorUserId: userId,
      requestId: options.requestId ?? null,
    });
    // ADR 0020: sem acesso ao grupo, o status do aparelho dela ali termina.
    await stopDeviceStatusForUserInGroup(tx, {
      userId,
      groupId,
      actorUserId: userId,
      requestId: options.requestId ?? null,
    });
    await enqueueMembershipChangedEffects(tx, {
      groupId,
      targetUserId: userId,
      actorUserId: userId,
      auditEventType: "AUDIT_GROUP_MEMBER_REMOVED",
      metadata: { source: "self" },
      requestId: options.requestId ?? null,
    });
  });
}

export async function removeMember(
  db: Database,
  actorUserId: string,
  groupId: string,
  targetUserId: string,
  options: DomainActionOptions = {},
): Promise<void> {
  const actorRole = await requireGroupRole(db, groupId, actorUserId, ["OWNER", "ADMIN"]);
  const targetRole = await findMembershipRole(db, groupId, targetUserId);
  if (!targetRole) {
    throw errors.memberNotFound();
  }
  if (targetRole === "OWNER") {
    throw errors.cannotRemoveOwner();
  }
  // ADMIN só pode remover MEMBER (não outro ADMIN nem OWNER).
  if (actorRole === "ADMIN" && targetRole !== "MEMBER") {
    throw errors.insufficientGroupRole();
  }
  // Phase 10: remoção e efeitos no MESMO COMMIT.
  await db.transaction(async (tx) => {
    await tx
      .delete(groupMemberships)
      .where(and(eq(groupMemberships.groupId, groupId), eq(groupMemberships.userId, targetUserId)));
    await detachJourneysOnMembershipLoss(tx, {
      userId: targetUserId,
      groupId,
      actorUserId,
      requestId: options.requestId ?? null,
    });
    await stopDeviceStatusForUserInGroup(tx, {
      userId: targetUserId,
      groupId,
      actorUserId,
      requestId: options.requestId ?? null,
    });
    await enqueueMembershipChangedEffects(tx, {
      groupId,
      targetUserId,
      actorUserId,
      auditEventType: "AUDIT_GROUP_MEMBER_REMOVED",
      metadata: { source: "admin" },
      requestId: options.requestId ?? null,
    });
  });
}

/**
 * Transfere a propriedade do grupo para outro membro (Phase 12).
 *
 * Existe para que uma pessoa possa sair de vez (excluir a conta) sem precisar
 * expulsar a própria família do grupo. Só o OWNER transfere; o alvo precisa
 * ser membro e não pode ser o próprio OWNER. O antigo dono vira ADMIN — o
 * grupo continua sendo dele para todos os efeitos práticos, exceto a
 * propriedade. Tudo em uma transação: o índice parcial "um OWNER por grupo"
 * exige rebaixar antes de promover.
 */
export async function transferOwnership(
  db: Database,
  actorUserId: string,
  groupId: string,
  targetUserId: string,
  options: DomainActionOptions = {},
): Promise<void> {
  await db.transaction(async (tx) => {
    await requireGroupRole(tx, groupId, actorUserId, ["OWNER"]);
    if (targetUserId === actorUserId) {
      throw errors.ownershipTransferTargetInvalid();
    }
    const targetRole = await findMembershipRole(tx, groupId, targetUserId);
    if (!targetRole) {
      throw errors.memberNotFound();
    }

    // Codex P2: trava as duas participações em ordem de id — a mesma ordem da
    // exclusão do grupo — antes de alterar. Sem isso, transferir e excluir ao
    // mesmo tempo podia dar deadlock (HTTP 500).
    await tx
      .select({ id: groupMemberships.id })
      .from(groupMemberships)
      .where(
        and(
          eq(groupMemberships.groupId, groupId),
          inArray(groupMemberships.userId, [actorUserId, targetUserId]),
        ),
      )
      .orderBy(asc(groupMemberships.id))
      .for("update");
    // Com o lock, confere de novo (uma exclusão ou outra transferência pode ter
    // terminado enquanto esperávamos).
    await requireGroupRole(tx, groupId, actorUserId, ["OWNER"]);
    if (!(await findMembershipRole(tx, groupId, targetUserId))) {
      throw errors.memberNotFound();
    }

    const now = new Date();
    await tx
      .update(groupMemberships)
      .set({ role: "ADMIN", updatedAt: now })
      .where(and(eq(groupMemberships.groupId, groupId), eq(groupMemberships.userId, actorUserId)));
    await tx
      .update(groupMemberships)
      .set({ role: "OWNER", updatedAt: now })
      .where(and(eq(groupMemberships.groupId, groupId), eq(groupMemberships.userId, targetUserId)));

    await enqueueAudit(tx, "AUDIT_GROUP_OWNERSHIP_TRANSFERRED", {
      aggregateType: "GROUP",
      aggregateId: groupId,
      groupId,
      actorUserId,
      targetType: "GROUP_MEMBERSHIP",
      targetId: targetUserId,
      metadata: { role: "OWNER", previousRole: targetRole },
      requestId: options.requestId ?? null,
    });
    // Os dois envolvidos veem o papel mudar sem precisar recarregar.
    for (const userId of [actorUserId, targetUserId]) {
      await enqueueRealtime(tx, "REALTIME_GROUP_MEMBERSHIP_CHANGED", {
        aggregateType: "GROUP",
        aggregateId: groupId,
        groupId,
        requestId: options.requestId ?? null,
        payload: { groupId, targetUserId: userId, userId },
      });
    }
  });
}

export async function changeMemberRole(
  db: Database,
  actorUserId: string,
  groupId: string,
  targetUserId: string,
  newRole: "ADMIN" | "MEMBER",
  options: DomainActionOptions = {},
): Promise<GroupMemberView> {
  return db.transaction(async (tx) => {
    await requireGroupRole(tx, groupId, actorUserId, ["OWNER"]);
    const targetRole = await findMembershipRole(tx, groupId, targetUserId);
    if (!targetRole) {
      throw errors.memberNotFound();
    }
    if (targetRole === "OWNER") {
      // OWNER não pode ser rebaixado nem ter o papel alterado por aqui.
      throw errors.invalidGroupRole();
    }

    await tx
      .update(groupMemberships)
      .set({ role: newRole, updatedAt: new Date() })
      .where(and(eq(groupMemberships.groupId, groupId), eq(groupMemberships.userId, targetUserId)));

    const [row] = await tx
      .select({
        id: users.id,
        name: users.name,
        role: groupMemberships.role,
        joinedAt: groupMemberships.createdAt,
      })
      .from(groupMemberships)
      .innerJoin(users, eq(users.id, groupMemberships.userId))
      .where(and(eq(groupMemberships.groupId, groupId), eq(groupMemberships.userId, targetUserId)))
      .limit(1);

    if (!row) {
      throw errors.memberNotFound();
    }
    // Phase 10: auditoria no MESMO COMMIT da mudança de papel.
    await enqueueAudit(tx, "AUDIT_GROUP_MEMBER_ROLE_CHANGED", {
      aggregateType: "GROUP",
      aggregateId: groupId,
      groupId,
      actorUserId,
      targetType: "GROUP_MEMBERSHIP",
      targetId: targetUserId,
      metadata: { role: newRole },
      requestId: options.requestId ?? null,
    });
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      joinedAt: row.joinedAt.toISOString(),
    };
  });
}
