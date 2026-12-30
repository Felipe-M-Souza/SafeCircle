import { and, asc, count, eq, exists, inArray, or } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  emergencyAlerts,
  groupInvitations,
  groupMemberships,
  safeJourneyGroups,
  safeJourneys,
  safetyCheckins,
  trustedGroups,
} from "../../infrastructure/database/schema.js";
import { enqueueAudit, enqueueRealtime, type DomainActionOptions } from "../../outbox/effects.js";
import type { Transaction } from "../../outbox/outbox.service.js";
import { errors } from "../../shared/errors.js";
import { requireGroupRole } from "./authorization.js";

type Db = Database | Transaction;

export interface GroupActiveResources {
  alerts: number;
  checkins: number;
  journeys: number;
}

/** Comparação tolerante a espaços e maiúsculas, nunca a outro nome. */
export function confirmationMatches(groupName: string, typed: string): boolean {
  const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
  return normalize(groupName) === normalize(typed);
}

/**
 * Atividades em andamento que impedem a exclusão: SOS `ACTIVE`, check-in
 * `ACTIVE`/`OVERDUE` e trajeto `ACTIVE`/`OVERDUE` — também o trajeto de outro
 * grupo principal que inclui ESTE grupo (ADR 0021): quem acompanha por aqui
 * perderia o acesso no meio do caminho.
 */
export async function countActiveGroupResources(
  db: Db,
  groupId: string,
): Promise<GroupActiveResources> {
  const [alerts] = await db
    .select({ total: count() })
    .from(emergencyAlerts)
    .where(and(eq(emergencyAlerts.groupId, groupId), eq(emergencyAlerts.status, "ACTIVE")));
  const [checkins] = await db
    .select({ total: count() })
    .from(safetyCheckins)
    .where(
      and(
        eq(safetyCheckins.groupId, groupId),
        inArray(safetyCheckins.status, ["ACTIVE", "OVERDUE"]),
      ),
    );
  const [journeys] = await db
    .select({ total: count() })
    .from(safeJourneys)
    .where(
      and(
        inArray(safeJourneys.status, ["ACTIVE", "OVERDUE"]),
        or(
          eq(safeJourneys.groupId, groupId),
          exists(
            db
              .select({ one: safeJourneyGroups.journeyId })
              .from(safeJourneyGroups)
              .where(
                and(
                  eq(safeJourneyGroups.journeyId, safeJourneys.id),
                  eq(safeJourneyGroups.groupId, groupId),
                ),
              ),
          ),
        ),
      ),
    );
  return {
    alerts: Number(alerts?.total ?? 0),
    checkins: Number(checkins?.total ?? 0),
    journeys: Number(journeys?.total ?? 0),
  };
}

export interface GroupDeletionPreview {
  /** Nome ATUAL (a confirmação é por ele; pode ter sido renomeado). */
  name: string;
  memberCount: number;
  pendingInvitations: number;
  active: GroupActiveResources;
  canDelete: boolean;
}

/** O que a exclusão faria agora — só para o OWNER (a tela explica antes). */
export async function getGroupDeletionPreview(
  db: Database,
  userId: string,
  groupId: string,
): Promise<GroupDeletionPreview> {
  await requireGroupRole(db, groupId, userId, ["OWNER"]);
  const [group] = await db
    .select({ name: trustedGroups.name })
    .from(trustedGroups)
    .where(eq(trustedGroups.id, groupId));
  const [members] = await db
    .select({ total: count() })
    .from(groupMemberships)
    .where(eq(groupMemberships.groupId, groupId));
  const [invitations] = await db
    .select({ total: count() })
    .from(groupInvitations)
    .where(and(eq(groupInvitations.groupId, groupId), eq(groupInvitations.status, "PENDING")));
  const active = await countActiveGroupResources(db, groupId);
  return {
    name: group?.name ?? "",
    memberCount: Number(members?.total ?? 0),
    pendingInvitations: Number(invitations?.total ?? 0),
    active,
    canDelete: active.alerts + active.checkins + active.journeys === 0,
  };
}

/**
 * Exclui o grupo (missão 05.03). Só o OWNER — ADMIN e MEMBER recebem 403,
 * quem não é membro 404 (anti-IDOR). Não há delegação ao ADMIN na v1.
 *
 * Exclusão FÍSICA, como já acontece com o grupo de uma pessoa só na exclusão
 * de conta (ADR 0012): memberships, convites (pendentes deixam de valer),
 * foto, alertas, check-ins e trajetos ENCERRADOS do grupo vão em cascata. Um
 * trajeto que também está em outro grupo é preservado (gatilho do ADR 0021).
 * A trilha de auditoria fica, sem o vínculo ao grupo (SET NULL).
 *
 * Corrida, duplicidade e ordem de locks (Codex P2):
 * 1. Papel conferido SEM lock primeiro (quem não é dono não trava nada).
 * 2. Trava as PARTICIPAÇÕES do grupo (`FOR UPDATE`, por id), depois os
 *    CONVITES (aceitar trava o convite antes de inserir a participação) e SÓ
 *    DEPOIS a linha do grupo — a mesma ordem da criação de trajeto, que trava as
 *    participações (`FOR SHARE`) antes de inserir (FK no grupo). Assim não há
 *    deadlock: um trajeto criado ao mesmo tempo termina antes (e a exclusão o
 *    vê e responde 409) ou espera e falha por não haver mais participação.
 * 3. Com tudo travado, papel, nome e bloqueios são conferidos de novo.
 * Um segundo pedido de exclusão espera e recebe 404.
 */
export async function deleteGroup(
  db: Database,
  userId: string,
  groupId: string,
  confirmName: string,
  options: DomainActionOptions = {},
): Promise<void> {
  await db.transaction(async (tx) => {
    await requireGroupRole(tx, groupId, userId, ["OWNER"]);
    await tx
      .select({ id: groupMemberships.id })
      .from(groupMemberships)
      .where(eq(groupMemberships.groupId, groupId))
      .orderBy(asc(groupMemberships.id))
      .for("update");
    // Codex P2: convites também ANTES do grupo — aceitar um convite trava o
    // convite e depois precisa do lock de FK no grupo (nova participação).
    await tx
      .select({ id: groupInvitations.id })
      .from(groupInvitations)
      .where(eq(groupInvitations.groupId, groupId))
      .orderBy(asc(groupInvitations.id))
      .for("update");
    const [group] = await tx
      .select({ id: trustedGroups.id, name: trustedGroups.name })
      .from(trustedGroups)
      .where(eq(trustedGroups.id, groupId))
      .for("update");
    if (!group) throw errors.groupNotFound();
    await requireGroupRole(tx, groupId, userId, ["OWNER"]);

    if (!confirmationMatches(group.name, confirmName)) {
      throw errors.groupDeleteConfirmationMismatch();
    }

    const active = await countActiveGroupResources(tx, groupId);
    if (active.alerts + active.checkins + active.journeys > 0) {
      throw errors.groupDeletionBlockedByActiveResources(active);
    }

    const members = await tx
      .select({ userId: groupMemberships.userId })
      .from(groupMemberships)
      .where(eq(groupMemberships.groupId, groupId));
    const [invitations] = await tx
      .select({ total: count() })
      .from(groupInvitations)
      .where(and(eq(groupInvitations.groupId, groupId), eq(groupInvitations.status, "PENDING")));

    const requestId = options.requestId ?? null;
    // Cada membro (inclusive o dono, nos outros aparelhos) recebe o aviso
    // direcionado: depois do commit não há mais "membros do grupo" a consultar.
    for (const member of members) {
      await enqueueRealtime(tx, "REALTIME_GROUP_MEMBERSHIP_CHANGED", {
        aggregateType: "GROUP",
        aggregateId: groupId,
        groupId,
        requestId,
        payload: { groupId, targetUserId: member.userId, userId: member.userId },
      });
    }
    // Sem `groupId` na trilha (a FK não aceitaria depois); o alvo guarda o id.
    await enqueueAudit(tx, "AUDIT_GROUP_DELETED", {
      aggregateType: "GROUP",
      aggregateId: groupId,
      groupId: null,
      actorUserId: userId,
      targetType: "GROUP",
      targetId: groupId,
      requestId,
      metadata: {
        memberCount: members.length,
        invitationsRevoked: Number(invitations?.total ?? 0),
      },
    });

    await tx.delete(trustedGroups).where(eq(trustedGroups.id, groupId));
  });
}
