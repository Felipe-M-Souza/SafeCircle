import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  groupMemberships,
  safeJourneyGroups,
  safeJourneys,
  trustedGroups,
  type JourneyStatus,
} from "../../infrastructure/database/schema.js";
import { errors } from "../../shared/errors.js";

type Db = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Acesso a um trajeto pelo usuário autenticado (Phase 8; multigrupos — ADR 0021).
 *
 * Quem vê um trajeto: o dono e os membros ATUAIS de pelo menos um dos grupos
 * com quem ele está compartilhado AGORA (`safe_journey_groups`). Quem não vê
 * (inexistente, externo, ex-membro, membro de um grupo removido do trajeto)
 * recebe JOURNEY_NOT_FOUND — resposta idêntica em todos os casos (anti-IDOR).
 * `safe_journeys.group_id` (grupo principal) nunca decide acesso.
 *
 * Endurecimento: uma associação só vale enquanto o DONO do trajeto continua
 * membro daquele grupo ({@link journeyOwnerInGroup}). Uma linha antiga em
 * `safe_journey_groups` nunca restabelece uma autorização que deixou de existir.
 */
export interface AccessibleJourney {
  id: string;
  /** Grupo principal (compatibilidade). Nunca exposto a quem não é o dono. */
  groupId: string;
  userId: string;
  status: JourneyStatus;
  liveLocationEnabled: boolean;
  /** Snapshot da área do destino (Local Seguro). Uso interno; nunca exposto. */
  destinationLatitude: number | null;
  destinationLongitude: number | null;
  destinationRadiusMeters: number | null;
  destinationAreaEnteredAt: Date | null;
}

/**
 * A associação (linha atual de `safe_journey_groups`) ainda vale: o dono do
 * trajeto continua membro do grupo. Vale para qualquer estado do trajeto —
 * quem saiu de um grupo (ou foi removido) deixa de ser visto por ele, inclusive
 * no histórico e na última localização dentro da retenção. Os dados não são
 * apagados por isso (a retenção segue a mesma).
 *
 * Normalmente a saída já desfaz a associação na mesma transação
 * (`detachJourneysOnMembershipLoss`); este predicado cobre qualquer linha que
 * tenha sobrado — dados anteriores à 0015, a API anterior ainda no ar durante o
 * deploy — até a reconciliação do scheduler desfazê-la.
 */
export const journeyOwnerInGroup = sql`exists (select 1 from ${safeJourneys} as "owner_journey" inner join ${groupMemberships} as "owner_membership" on "owner_membership"."user_id" = "owner_journey"."user_id" where "owner_journey"."id" = ${safeJourneyGroups.journeyId} and "owner_membership"."group_id" = ${safeJourneyGroups.groupId})`;

export interface JourneyGroupRef {
  id: string;
  name: string;
}

/**
 * Grupos do trajeto que `viewerUserId` pode ver, na ordem do compartilhamento
 * (mais antigo primeiro). Dono: todos. Demais: só os grupos de que é membro
 * agora — nunca nome, id ou existência de outro grupo.
 */
export async function loadVisibleJourneyGroups(
  db: Db,
  journeyIds: string[],
  viewerUserId: string,
  ownerByJourney: Map<string, string>,
): Promise<Map<string, JourneyGroupRef[]>> {
  const result = new Map<string, JourneyGroupRef[]>();
  if (journeyIds.length === 0) return result;
  const rows = await db
    .select({
      journeyId: safeJourneyGroups.journeyId,
      id: safeJourneyGroups.groupId,
      name: trustedGroups.name,
      viewerRole: groupMemberships.role,
    })
    .from(safeJourneyGroups)
    .innerJoin(trustedGroups, eq(trustedGroups.id, safeJourneyGroups.groupId))
    .leftJoin(
      groupMemberships,
      and(
        eq(groupMemberships.groupId, safeJourneyGroups.groupId),
        eq(groupMemberships.userId, viewerUserId),
      ),
    )
    .where(and(inArray(safeJourneyGroups.journeyId, journeyIds), journeyOwnerInGroup))
    .orderBy(asc(safeJourneyGroups.createdAt), asc(safeJourneyGroups.groupId));
  for (const row of rows) {
    const isOwner = ownerByJourney.get(row.journeyId) === viewerUserId;
    if (!isOwner && row.viewerRole === null) continue;
    const list = result.get(row.journeyId) ?? [];
    list.push({ id: row.id, name: row.name });
    result.set(row.journeyId, list);
  }
  return result;
}

/** O usuário é membro atual de algum grupo com quem o trajeto está compartilhado? */
export async function sharesJourneyGroup(
  db: Db,
  journeyId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ groupId: safeJourneyGroups.groupId })
    .from(safeJourneyGroups)
    .innerJoin(
      groupMemberships,
      and(
        eq(groupMemberships.groupId, safeJourneyGroups.groupId),
        eq(groupMemberships.userId, userId),
      ),
    )
    .where(and(eq(safeJourneyGroups.journeyId, journeyId), journeyOwnerInGroup))
    .limit(1);
  return row !== undefined;
}

export async function loadAccessibleJourney(
  db: Database,
  userId: string,
  journeyId: string,
): Promise<AccessibleJourney> {
  const [journey] = await db
    .select({
      id: safeJourneys.id,
      groupId: safeJourneys.groupId,
      userId: safeJourneys.userId,
      status: safeJourneys.status,
      liveLocationEnabled: safeJourneys.liveLocationEnabled,
      destinationLatitude: safeJourneys.destinationLatitude,
      destinationLongitude: safeJourneys.destinationLongitude,
      destinationRadiusMeters: safeJourneys.destinationRadiusMeters,
      destinationAreaEnteredAt: safeJourneys.destinationAreaEnteredAt,
    })
    .from(safeJourneys)
    .where(eq(safeJourneys.id, journeyId))
    .limit(1);
  if (!journey) {
    throw errors.journeyNotFound();
  }
  if (journey.userId !== userId && !(await sharesJourneyGroup(db, journeyId, userId))) {
    throw errors.journeyNotFound();
  }
  return journey;
}

/** Membro que não é o dono: 403 (a existência do trajeto já é conhecida por ele). */
export function requireJourneyOwner(journey: AccessibleJourney, userId: string): void {
  if (journey.userId !== userId) {
    throw errors.forbidden();
  }
}

/** Trajeto ainda em andamento (ACTIVE ou OVERDUE) — compartilhamento permitido. */
export function requireTrackableJourney(journey: AccessibleJourney): void {
  if (journey.status !== "ACTIVE" && journey.status !== "OVERDUE") {
    throw errors.journeyNotActive();
  }
}

/** O trajeto precisa ter habilitado o compartilhamento de localização (opt-in). */
export function requireLiveLocationEnabled(journey: AccessibleJourney): void {
  if (!journey.liveLocationEnabled) {
    throw errors.journeyLiveLocationDisabled();
  }
}
