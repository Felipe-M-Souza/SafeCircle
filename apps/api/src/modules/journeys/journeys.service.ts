import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  groupMemberships,
  idempotencyKeys,
  safeJourneyGroups,
  safeJourneys,
  trustedGroups,
  users,
  type JourneyStatus,
  type JourneyTransportMode,
} from "../../infrastructure/database/schema.js";
import {
  enqueueJourneyCreatedEffects,
  enqueueJourneyGroupAccessEndedRealtime,
  enqueueJourneyGroupRemovedEffects,
  enqueueJourneyOverdueEffects,
  enqueueJourneyTransitionEffects,
  type DomainActionOptions,
} from "../../outbox/effects.js";
import type { Transaction } from "../../outbox/outbox.service.js";
import { errors } from "../../shared/errors.js";
import { hashRequestPayload } from "../../shared/idempotency.js";
import { requireMembership } from "../groups/authorization.js";
import { loadOwnedSafePlace } from "../safe-places/safe-places.service.js";
import { stopActiveJourneySession } from "./journey-live-location.service.js";
import { stopDeviceStatusForActivity } from "../device-status/device-status.service.js";
import {
  journeyOwnerInGroup,
  loadVisibleJourneyGroups,
  sharesJourneyGroup,
  type JourneyGroupRef,
} from "./journey-access.js";
import {
  JOURNEY_MAX_DURATION_MS,
  JOURNEY_MIN_DURATION_MS,
  normalizeJourneyGroupIds,
  type CreateJourneyInput,
} from "./journeys.schemas.js";

/**
 * Trajeto Seguro (Phase 8).
 *
 * - Somente membro atual cria (externo → GROUP_NOT_FOUND); um trajeto
 *   não-finalizado (ACTIVE ou OVERDUE) por usuário, garantido por índice único
 *   parcial → JOURNEY_ALREADY_ACTIVE.
 * - Multigrupos (ADR 0021): UM trajeto compartilhado com um ou mais grupos
 *   (`safe_journey_groups`). Pedido com qualquer grupo não autorizado é
 *   recusado inteiro (GROUP_NOT_FOUND), sem criar nada. Grupos só entram na
 *   criação; o dono pode tirar um grupo (nunca o último) e perder a
 *   participação num grupo o tira do trajeto — se era o último, o trajeto é
 *   cancelado (`NO_GROUPS`).
 * - Criação idempotente pela infraestrutura de `Idempotency-Key`
 *   (escopo "journeys.create").
 * - Transições: ACTIVE→ARRIVED, ACTIVE→CANCELLED, ACTIVE→OVERDUE (scheduler),
 *   OVERDUE→ARRIVED, OVERDUE→CANCELLED. Sempre por update condicional.
 * - Visibilidade: dono e membros atuais de algum grupo do trajeto; externo →
 *   JOURNEY_NOT_FOUND (anti-IDOR). Cada pessoa só vê os grupos DELA. Somente o
 *   dono confirma chegada/cancela/tira grupos (membro → FORBIDDEN).
 * - Um trajeto atrasado NÃO é emergência confirmada: nunca cria alerta.
 */

export const CREATE_JOURNEY_IDEMPOTENCY_SCOPE = "journeys.create";
export const JOURNEY_RETENTION_DAYS = 90;
export const GROUP_JOURNEYS_LIMIT = 50;
export const MY_JOURNEYS_LIMIT = 100;

const UNFINISHED_UNIQUE_INDEX = "safe_journeys_unfinished_per_user_unique";
const IDEMPOTENCY_KEY_UNIQUE_INDEX = "idempotency_keys_user_scope_key_unique";

type Db = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Tipo do destino. `SAFE_PLACE`: `destinationLabel` é o nome do local (snapshot). */
export type JourneyDestinationKind = "NONE" | "TEXT" | "SAFE_PLACE";

export type JourneyCancellationReason = "OWNER" | "NO_GROUPS";

export interface JourneyView {
  id: string;
  /**
   * Grupo exibido (compatibilidade com o app 0.1.0/6): para o dono, o grupo
   * principal; para os demais, um grupo do trajeto de que a pessoa é membro;
   * na lista de um grupo, esse grupo. Nunca um grupo que ela não vê.
   */
  groupId: string;
  groupName: string;
  /** Grupos do trajeto visíveis para quem pede (dono: todos). ADR 0021. */
  groups: JourneyGroupRef[];
  user: { id: string; name: string };
  status: JourneyStatus;
  destinationLabel: string | null;
  destinationKind: JourneyDestinationKind;
  /** Raio da área de chegada (snapshot). Coordenadas nunca são expostas aqui. */
  destinationRadiusMeters: number | null;
  /** Quando a pessoa entrou na área do destino (uma vez). NÃO é chegada. */
  destinationAreaEnteredAt: string | null;
  expectedArrivalAt: string;
  liveLocationEnabled: boolean;
  startedAt: string;
  arrivedAt: string | null;
  cancelledAt: string | null;
  overdueAt: string | null;
  /** Por que foi cancelado; nulo se não cancelado ou cancelado antes da coluna. */
  cancellationReason: JourneyCancellationReason | null;
  /** Meio de transporte (opcional, missão 05.03). Só apresentação. */
  transportMode: JourneyTransportMode | null;
  createdAt: string;
}

const selection = {
  id: safeJourneys.id,
  groupId: safeJourneys.groupId,
  groupName: trustedGroups.name,
  userId: users.id,
  userName: users.name,
  status: safeJourneys.status,
  destinationLabel: safeJourneys.destinationLabel,
  destinationRadiusMeters: safeJourneys.destinationRadiusMeters,
  destinationAreaEnteredAt: safeJourneys.destinationAreaEnteredAt,
  expectedArrivalAt: safeJourneys.expectedArrivalAt,
  liveLocationEnabled: safeJourneys.liveLocationEnabled,
  startedAt: safeJourneys.startedAt,
  arrivedAt: safeJourneys.arrivedAt,
  cancelledAt: safeJourneys.cancelledAt,
  overdueAt: safeJourneys.overdueAt,
  cancelReason: safeJourneys.cancelReason,
  transportMode: safeJourneys.transportMode,
  createdAt: safeJourneys.createdAt,
};

interface Row {
  id: string;
  groupId: string;
  groupName: string;
  userId: string;
  userName: string;
  status: JourneyStatus;
  destinationLabel: string | null;
  destinationRadiusMeters: number | null;
  destinationAreaEnteredAt: Date | null;
  expectedArrivalAt: Date;
  liveLocationEnabled: boolean;
  startedAt: Date;
  arrivedAt: Date | null;
  cancelledAt: Date | null;
  overdueAt: Date | null;
  cancelReason: JourneyCancellationReason | null;
  transportMode: JourneyTransportMode | null;
  createdAt: Date;
}

function toView(row: Row, shown: JourneyGroupRef, groups: JourneyGroupRef[]): JourneyView {
  return {
    id: row.id,
    groupId: shown.id,
    groupName: shown.name,
    groups,
    user: { id: row.userId, name: row.userName },
    status: row.status,
    destinationLabel: row.destinationLabel,
    destinationKind:
      row.destinationRadiusMeters !== null
        ? "SAFE_PLACE"
        : row.destinationLabel !== null
          ? "TEXT"
          : "NONE",
    destinationRadiusMeters: row.destinationRadiusMeters,
    destinationAreaEnteredAt: row.destinationAreaEnteredAt?.toISOString() ?? null,
    expectedArrivalAt: row.expectedArrivalAt.toISOString(),
    liveLocationEnabled: row.liveLocationEnabled,
    startedAt: row.startedAt.toISOString(),
    arrivedAt: row.arrivedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    overdueAt: row.overdueAt?.toISOString() ?? null,
    cancellationReason: row.cancelReason,
    transportMode: row.transportMode,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Representa os trajetos para `viewerUserId`: cada um com os grupos que ESSA
 * pessoa pode ver e o `groupId` exibido (ver JourneyView). Linha que a pessoa
 * não pode ver é descartada — nunca cai no grupo principal de outra pessoa.
 */
async function toViews(
  db: Db,
  rows: Row[],
  viewerUserId: string,
  contextGroupId?: string,
): Promise<JourneyView[]> {
  const owners = new Map(rows.map((row) => [row.id, row.userId]));
  const visible = await loadVisibleJourneyGroups(
    db,
    rows.map((row) => row.id),
    viewerUserId,
    owners,
  );
  const views: JourneyView[] = [];
  for (const row of rows) {
    const groups = visible.get(row.id) ?? [];
    const shown = contextGroupId
      ? groups.find((group) => group.id === contextGroupId)
      : row.userId === viewerUserId
        ? { id: row.groupId, name: row.groupName }
        : groups[0];
    if (shown) views.push(toView(row, shown, groups));
  }
  return views;
}

function pgErrorField(error: unknown, field: string): unknown {
  const read = (value: unknown): unknown =>
    typeof value === "object" && value !== null && field in value
      ? (value as Record<string, unknown>)[field]
      : undefined;
  return read(error) ?? read((error as { cause?: unknown } | null)?.cause);
}

function uniqueViolationConstraint(error: unknown): string | null {
  if (pgErrorField(error, "code") !== "23505") return null;
  const name = pgErrorField(error, "constraint_name");
  return typeof name === "string" ? name : "";
}

function baseQuery(db: Db) {
  return db
    .select(selection)
    .from(safeJourneys)
    .innerJoin(trustedGroups, eq(trustedGroups.id, safeJourneys.groupId))
    .innerJoin(users, eq(users.id, safeJourneys.userId));
}

async function loadRow(db: Db, journeyId: string): Promise<Row | null> {
  const [row] = await baseQuery(db).where(eq(safeJourneys.id, journeyId)).limit(1);
  return row ?? null;
}

async function loadView(db: Db, journeyId: string, viewerUserId: string): Promise<JourneyView> {
  const row = await loadRow(db, journeyId);
  if (!row) throw errors.journeyNotFound();
  const [view] = await toViews(db, [row], viewerUserId);
  if (!view) throw errors.journeyNotFound();
  return view;
}

/**
 * Dono ou membro atual de algum grupo do trajeto; caso contrário
 * JOURNEY_NOT_FOUND (anti-IDOR).
 */
async function loadAccessibleRow(db: Database, userId: string, journeyId: string): Promise<Row> {
  const row = await loadRow(db, journeyId);
  if (!row) throw errors.journeyNotFound();
  if (row.userId !== userId && !(await sharesJourneyGroup(db, journeyId, userId))) {
    throw errors.journeyNotFound();
  }
  return row;
}

/**
 * Exige que o usuário seja membro atual de TODOS os grupos. Basta um grupo
 * inexistente, externo ou de que saiu para recusar o pedido inteiro, com a
 * mesma resposta (GROUP_NOT_FOUND) — sem dizer qual.
 */
async function requireMembershipInAll(
  db: Db,
  groupIds: string[],
  userId: string,
  lock = false,
): Promise<void> {
  const query = db
    .select({ groupId: groupMemberships.groupId })
    .from(groupMemberships)
    .where(and(eq(groupMemberships.userId, userId), inArray(groupMemberships.groupId, groupIds)));
  // Na transação da criação: trava as participações até o commit, para uma
  // saída concorrente não deixar o trajeto num grupo de que a pessoa já saiu.
  const rows = lock ? await query.for("share") : await query;
  if (new Set(rows.map((row) => row.groupId)).size !== groupIds.length) {
    throw errors.groupNotFound();
  }
}

/** Grupos do trajeto que ainda valem (o dono continua membro de cada um). */
async function journeyGroupIds(db: Db, journeyId: string): Promise<string[]> {
  const rows = await db
    .select({ groupId: safeJourneyGroups.groupId })
    .from(safeJourneyGroups)
    .where(and(eq(safeJourneyGroups.journeyId, journeyId), journeyOwnerInGroup))
    .orderBy(asc(safeJourneyGroups.createdAt), asc(safeJourneyGroups.groupId));
  return rows.map((row) => row.groupId);
}

// ------------------------------------------------------------------
// Criação (idempotente)
// ------------------------------------------------------------------

/** Prazo: futuro, entre 10 minutos e 24 horas a partir do relógio do servidor. */
export function validateExpectedArrival(iso: string, now: Date): Date {
  const expected = new Date(iso);
  if (Number.isNaN(expected.getTime())) throw errors.invalidJourneyExpectedArrival();
  const delta = expected.getTime() - now.getTime();
  if (delta <= 0) {
    throw errors.invalidJourneyExpectedArrival("A chegada prevista precisa estar no futuro.");
  }
  if (delta < JOURNEY_MIN_DURATION_MS) {
    throw errors.invalidJourneyExpectedArrival("O prazo mínimo do trajeto é de 10 minutos.");
  }
  if (delta > JOURNEY_MAX_DURATION_MS) {
    throw errors.invalidJourneyExpectedArrival("O prazo máximo do trajeto é de 24 horas.");
  }
  return expected;
}

async function findIdempotencyKey(db: Db, userId: string, key: string) {
  const [row] = await db
    .select({ requestHash: idempotencyKeys.requestHash, resourceId: idempotencyKeys.resourceId })
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.userId, userId),
        eq(idempotencyKeys.scope, CREATE_JOURNEY_IDEMPOTENCY_SCOPE),
        eq(idempotencyKeys.key, key),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function replay(
  db: Db,
  existing: { requestHash: string; resourceId: string | null },
  requestHash: string,
  userId: string,
): Promise<{ journey: JourneyView; replayed: true }> {
  if (existing.requestHash !== requestHash) throw errors.idempotencyKeyReused();
  if (!existing.resourceId) throw new Error("Chave de idempotência sem recurso associado.");
  return { journey: await loadView(db, existing.resourceId, userId), replayed: true };
}

export interface CreateJourneyOptions extends DomainActionOptions {
  /** MULTI_GROUP_JOURNEYS_ENABLED (ADR 0021): permite mais de um grupo. */
  multiGroupEnabled?: boolean;
}

export async function createJourney(
  db: Database,
  userId: string,
  input: CreateJourneyInput,
  idempotencyKey: string,
  now: Date = new Date(),
  options: CreateJourneyOptions = {},
): Promise<{ journey: JourneyView; replayed: boolean }> {
  const groupIds = normalizeJourneyGroupIds(input);
  // Todos os grupos, antes de qualquer coisa (inclusive do replay): um pedido
  // com um grupo não autorizado não revela nem reencontra nada.
  await requireMembershipInAll(db, groupIds, userId);
  // A intenção idempotente: um grupo tem o MESMO formato do legado (`groupId`
  // e `groupIds: [id]` são o mesmo pedido); vários grupos entram ordenados
  // (a ordem do pedido não muda a intenção).
  const groupIntent =
    groupIds.length === 1
      ? { groupId: input.groupId ?? groupIds[0] }
      : { groupIds: [...groupIds].sort() };
  const textDestination = input.destinationLabel ?? null;
  const destinationSafePlaceId = input.destinationSafePlaceId ?? null;
  const liveLocationEnabled = input.liveLocationEnabled;
  let expectedArrivalAt: Date;
  let requestHash: string;
  if (input.durationMinutes !== undefined) {
    // Duração relativa: o servidor é a autoridade do relógio (o `now` desta
    // operação). O hash idempotente representa a INTENÇÃO (duração), nunca o
    // horário calculado — um retry com a mesma chave reencontra o recurso.
    expectedArrivalAt = new Date(now.getTime() + input.durationMinutes * 60_000);
    // Local Seguro entra no hash pelo ID (intenção), nunca pelo snapshot.
    requestHash = hashRequestPayload({
      ...groupIntent,
      destinationLabel: textDestination,
      durationMinutes: input.durationMinutes,
      liveLocationEnabled,
      ...(destinationSafePlaceId ? { destinationSafePlaceId } : {}),
      // Só entra no hash quando escolhido: pedidos sem meio de transporte
      // continuam com o mesmo hash de antes da coluna (retries antigos valem).
      ...(input.transportMode ? { transportMode: input.transportMode } : {}),
    });
  } else {
    // Legado: horário absoluto enviado pelo cliente (validação de sempre).
    expectedArrivalAt = validateExpectedArrival(input.expectedArrivalAt ?? "", now);
    requestHash = hashRequestPayload({
      ...groupIntent,
      destinationLabel: textDestination,
      expectedArrivalAt: expectedArrivalAt.toISOString(),
      liveLocationEnabled,
      ...(destinationSafePlaceId ? { destinationSafePlaceId } : {}),
      // Só entra no hash quando escolhido: pedidos sem meio de transporte
      // continuam com o mesmo hash de antes da coluna (retries antigos valem).
      ...(input.transportMode ? { transportMode: input.transportMode } : {}),
    });
  }

  const existing = await findIdempotencyKey(db, userId, idempotencyKey);
  // Replay vem ANTES da checagem do local: um retry continua funcionando mesmo
  // que o local tenha sido editado/apagado depois da criação (snapshot).
  if (existing) return replay(db, existing, requestHash, userId);
  // A flag só controla CRIAR com vários grupos (o replay acima continua valendo).
  if (groupIds.length > 1 && !options.multiGroupEnabled) {
    throw errors.multiGroupJourneyUnavailable();
  }

  try {
    const journeyId = await db.transaction(async (tx) => {
      // Revalida TODOS os grupos dentro da transação, com trava (ver acima).
      await requireMembershipInAll(tx, groupIds, userId, true);
      // Snapshot do Local Seguro (só do PRÓPRIO usuário; de outro → 404).
      const place = destinationSafePlaceId
        ? await loadOwnedSafePlace(tx, userId, destinationSafePlaceId)
        : null;
      const destinationLabel = place ? place.name : textDestination;
      await tx.insert(idempotencyKeys).values({
        userId,
        scope: CREATE_JOURNEY_IDEMPOTENCY_SCOPE,
        key: idempotencyKey,
        requestHash,
      });
      const [created] = await tx
        .insert(safeJourneys)
        .values({
          userId,
          // Grupo principal: o primeiro do pedido.
          groupId: groupIds[0] as string,
          status: "ACTIVE",
          destinationLabel,
          expectedArrivalAt,
          liveLocationEnabled,
          destinationSafePlaceId: place?.id ?? null,
          destinationLatitude: place?.latitude ?? null,
          destinationLongitude: place?.longitude ?? null,
          destinationRadiusMeters: place?.radiusMeters ?? null,
          transportMode: input.transportMode ?? null,
        })
        .returning({ id: safeJourneys.id });
      if (!created) throw new Error("Falha ao criar trajeto.");
      // Os grupos do trajeto, na ordem do pedido (o horário desempata a ordem).
      await tx.insert(safeJourneyGroups).values(
        groupIds.map((groupId, index) => ({
          journeyId: created.id,
          groupId,
          createdAt: new Date(now.getTime() + index),
        })),
      );
      await tx
        .update(idempotencyKeys)
        .set({ resourceId: created.id })
        .where(
          and(
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.scope, CREATE_JOURNEY_IDEMPOTENCY_SCOPE),
            eq(idempotencyKeys.key, idempotencyKey),
          ),
        );
      // Phase 10: efeitos na MESMA transação do trajeto.
      await enqueueJourneyCreatedEffects(tx, {
        journeyId: created.id,
        groupId: groupIds[0] as string,
        groupCount: groupIds.length,
        ownerUserId: userId,
        actorUserId: userId,
        hasDestination: destinationLabel !== null,
        liveLocationEnabled,
        destinationKind: place ? "safe_place" : destinationLabel !== null ? "text" : "none",
        requestId: options.requestId ?? null,
      });
      return created.id;
    });
    return { journey: await loadView(db, journeyId, userId), replayed: false };
  } catch (error) {
    const constraint = uniqueViolationConstraint(error);
    if (constraint === UNFINISHED_UNIQUE_INDEX) throw errors.journeyAlreadyActive();
    if (constraint === IDEMPOTENCY_KEY_UNIQUE_INDEX) {
      const winner = await findIdempotencyKey(db, userId, idempotencyKey);
      if (winner) return replay(db, winner, requestHash, userId);
    }
    throw error;
  }
}

// ------------------------------------------------------------------
// Leitura
// ------------------------------------------------------------------

export async function listMyJourneys(
  db: Database,
  userId: string,
  status?: JourneyStatus,
): Promise<JourneyView[]> {
  const rows = await baseQuery(db)
    .where(
      status
        ? and(eq(safeJourneys.userId, userId), eq(safeJourneys.status, status))
        : eq(safeJourneys.userId, userId),
    )
    .orderBy(desc(safeJourneys.createdAt))
    .limit(MY_JOURNEYS_LIMIT);
  return toViews(db, rows, userId);
}

export async function getJourney(
  db: Database,
  userId: string,
  journeyId: string,
): Promise<JourneyView> {
  const row = await loadAccessibleRow(db, userId, journeyId);
  const [view] = await toViews(db, [row], userId);
  if (!view) throw errors.journeyNotFound();
  return view;
}

/**
 * Trajetos compartilhados com o grupo AGORA (membros atuais), os mais recentes
 * primeiro, com limite. Um trajeto de que o grupo foi tirado some daqui, assim
 * como os de quem não é mais membro do grupo (inclusive o histórico).
 */
export async function listGroupJourneys(
  db: Database,
  userId: string,
  rawGroupId: string,
): Promise<JourneyView[]> {
  // O grupo exibido é comparado com ids do banco (minúsculas): normaliza a URL.
  const groupId = rawGroupId.toLowerCase();
  await requireMembership(db, groupId, userId);
  const rows = await baseQuery(db)
    .innerJoin(
      safeJourneyGroups,
      and(
        eq(safeJourneyGroups.journeyId, safeJourneys.id),
        eq(safeJourneyGroups.groupId, groupId),
        journeyOwnerInGroup,
      ),
    )
    .orderBy(desc(safeJourneys.createdAt))
    .limit(GROUP_JOURNEYS_LIMIT);
  return toViews(db, rows, userId, groupId);
}

// ------------------------------------------------------------------
// Transições do dono
// ------------------------------------------------------------------

export interface JourneyTransitionResult {
  journey: JourneyView;
  /** Verdadeiro quando o estado persistido mudou (publica evento). */
  changed: boolean;
}

async function loadOwned(db: Database, userId: string, journeyId: string): Promise<Row> {
  const row = await loadAccessibleRow(db, userId, journeyId);
  if (row.userId !== userId) throw errors.forbidden();
  return row;
}

/**
 * ACTIVE|OVERDUE -> ARRIVED; já ARRIVED devolve o estado atual (idempotente).
 * Ao confirmar a chegada, encerra a sessão de localização ativa na mesma
 * transação (nunca continuar rastreando depois de chegar).
 */
export async function arriveJourney(
  db: Database,
  userId: string,
  journeyId: string,
  now: Date = new Date(),
  options: DomainActionOptions = {},
): Promise<JourneyTransitionResult> {
  const row = await loadOwned(db, userId, journeyId);
  if (row.status === "ARRIVED") {
    return { journey: await loadView(db, journeyId, userId), changed: false };
  }
  if (row.status === "CANCELLED") throw errors.invalidJourneyTransition();

  const changed = await db.transaction(async (tx) => {
    const updated = await tx
      .update(safeJourneys)
      .set({ status: "ARRIVED", arrivedAt: now, updatedAt: now })
      .where(
        and(eq(safeJourneys.id, journeyId), inArray(safeJourneys.status, ["ACTIVE", "OVERDUE"])),
      )
      .returning({ id: safeJourneys.id });
    if (updated.length === 0) return false;
    await stopActiveJourneySession(tx, journeyId, now);
    // ADR 0020: trajeto encerrado encerra o status do aparelho e apaga a amostra.
    await stopDeviceStatusForActivity(
      tx,
      { kind: "journey", id: journeyId },
      { actorUserId: userId, requestId: options.requestId ?? null, now },
    );
    // Phase 10: efeitos no MESMO COMMIT da transição.
    await enqueueJourneyTransitionEffects(tx, {
      journeyId,
      groupId: row.groupId,
      ownerUserId: row.userId,
      actorUserId: userId,
      transition: "ARRIVED",
      requestId: options.requestId ?? null,
    });
    return true;
  });

  if (!changed) {
    const current = await loadView(db, journeyId, userId);
    if (current.status === "ARRIVED") return { journey: current, changed: false };
    throw errors.invalidJourneyTransition();
  }
  return { journey: await loadView(db, journeyId, userId), changed: true };
}

/**
 * ACTIVE|OVERDUE -> CANCELLED; já CANCELLED devolve o estado atual
 * (idempotente). Encerra a sessão de localização ativa na mesma transação.
 */
export async function cancelJourney(
  db: Database,
  userId: string,
  journeyId: string,
  now: Date = new Date(),
  options: DomainActionOptions = {},
): Promise<JourneyTransitionResult> {
  const row = await loadOwned(db, userId, journeyId);
  if (row.status === "CANCELLED") {
    return { journey: await loadView(db, journeyId, userId), changed: false };
  }
  if (row.status === "ARRIVED") throw errors.invalidJourneyTransition();

  const changed = await db.transaction(async (tx) => {
    const updated = await tx
      .update(safeJourneys)
      .set({ status: "CANCELLED", cancelledAt: now, cancelReason: "OWNER", updatedAt: now })
      .where(
        and(eq(safeJourneys.id, journeyId), inArray(safeJourneys.status, ["ACTIVE", "OVERDUE"])),
      )
      .returning({ id: safeJourneys.id });
    if (updated.length === 0) return false;
    await stopActiveJourneySession(tx, journeyId, now);
    // ADR 0020: trajeto encerrado encerra o status do aparelho e apaga a amostra.
    await stopDeviceStatusForActivity(
      tx,
      { kind: "journey", id: journeyId },
      { actorUserId: userId, requestId: options.requestId ?? null, now },
    );
    // Phase 10: efeitos no MESMO COMMIT da transição.
    await enqueueJourneyTransitionEffects(tx, {
      journeyId,
      groupId: row.groupId,
      ownerUserId: row.userId,
      actorUserId: userId,
      transition: "CANCELLED",
      requestId: options.requestId ?? null,
    });
    return true;
  });

  if (!changed) {
    const current = await loadView(db, journeyId, userId);
    if (current.status === "CANCELLED") return { journey: current, changed: false };
    throw errors.invalidJourneyTransition();
  }
  return { journey: await loadView(db, journeyId, userId), changed: true };
}

// ------------------------------------------------------------------
// Grupos do trajeto (ADR 0021)
// ------------------------------------------------------------------

/**
 * Tira o grupo do trajeto e, se ele era o principal, reaponta o principal para
 * o grupo mais antigo que sobrou. Chamado com o trajeto travado.
 */
async function detachGroup(
  tx: Transaction,
  journey: { id: string; groupId: string },
  groupId: string,
  remaining: string[],
  now: Date,
): Promise<void> {
  await tx
    .delete(safeJourneyGroups)
    .where(
      and(eq(safeJourneyGroups.journeyId, journey.id), eq(safeJourneyGroups.groupId, groupId)),
    );
  const next = remaining[0];
  if (journey.groupId === groupId && next) {
    await tx
      .update(safeJourneys)
      .set({ groupId: next, updatedAt: now })
      .where(eq(safeJourneys.id, journey.id));
  }
}

/**
 * O dono para de compartilhar o trajeto com UM grupo (os outros não mudam: o
 * trajeto, a localização e o status do aparelho continuam). Quem só via pelo
 * grupo tirado perde o acesso na hora. Nunca o último grupo
 * (JOURNEY_LAST_GROUP: para parar de compartilhar com todos, cancela-se o
 * trajeto). Grupo que já não está no trajeto: nada muda (idempotente). Só
 * trajeto em andamento.
 */
export async function removeJourneyGroup(
  db: Database,
  userId: string,
  journeyId: string,
  rawGroupId: string,
  now: Date = new Date(),
  options: DomainActionOptions = {},
): Promise<JourneyTransitionResult> {
  // O banco devolve uuids em minúsculas; a URL pode vir em maiúsculas.
  const groupId = rawGroupId.toLowerCase();
  await loadOwned(db, userId, journeyId);
  const changed = await db.transaction(async (tx) => {
    // Trava o trajeto: remoções concorrentes nunca tiram os dois últimos grupos.
    const [locked] = await tx
      .select({ id: safeJourneys.id, groupId: safeJourneys.groupId, status: safeJourneys.status })
      .from(safeJourneys)
      .where(eq(safeJourneys.id, journeyId))
      .for("update");
    if (!locked) throw errors.journeyNotFound();
    if (locked.status !== "ACTIVE" && locked.status !== "OVERDUE") {
      throw errors.journeyNotActive();
    }
    const current = await journeyGroupIds(tx, journeyId);
    if (!current.includes(groupId)) return false;
    const remaining = current.filter((id) => id !== groupId);
    if (remaining.length === 0) throw errors.journeyLastGroup();
    await detachGroup(tx, locked, groupId, remaining, now);
    await enqueueJourneyGroupRemovedEffects(tx, {
      journeyId,
      groupId,
      ownerUserId: userId,
      actorUserId: userId,
      source: "owner",
      requestId: options.requestId ?? null,
    });
    return true;
  });
  return { journey: await loadView(db, journeyId, userId), changed };
}

/**
 * A pessoa deixou de ser membro do grupo (saiu ou foi removida), dentro da
 * MESMA transação da saída. Os trajetos EM ANDAMENTO dela compartilhados com o
 * grupo deixam de sê-lo; se era o último grupo, o trajeto é cancelado
 * (`NO_GROUPS`): sem ninguém autorizado a ver, não sobra localização nem status
 * do aparelho ativos. As linhas dos trajetos finalizados não mudam (histórico),
 * mas o grupo deixa de vê-los ({@link journeyOwnerInGroup}).
 */
export async function detachJourneysOnMembershipLoss(
  tx: Transaction,
  input: {
    userId: string;
    groupId: string;
    actorUserId: string | null;
    requestId?: string | null;
    now?: Date;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  const requestId = input.requestId ?? null;
  // Codex P2: a rota de grupos preserva a caixa do uuid da URL; o banco
  // devolve minúsculas. Sem normalizar, "sobrou outro grupo" seria verdade
  // para o próprio grupo e o trajeto ficaria ACTIVE sem ninguém autorizado.
  const groupId = input.groupId.toLowerCase();
  const journeys = await tx
    .select({ id: safeJourneys.id, groupId: safeJourneys.groupId })
    .from(safeJourneys)
    .innerJoin(
      safeJourneyGroups,
      and(eq(safeJourneyGroups.journeyId, safeJourneys.id), eq(safeJourneyGroups.groupId, groupId)),
    )
    .where(
      and(
        eq(safeJourneys.userId, input.userId),
        inArray(safeJourneys.status, ["ACTIVE", "OVERDUE"]),
      ),
    )
    .for("update", { of: safeJourneys });
  for (const journey of journeys) {
    const remaining = (await journeyGroupIds(tx, journey.id)).filter((id) => id !== groupId);
    await detachGroup(tx, journey, groupId, remaining, now);
    await enqueueJourneyGroupRemovedEffects(tx, {
      journeyId: journey.id,
      groupId,
      ownerUserId: input.userId,
      actorUserId: input.actorUserId,
      source: "membership_lost",
      requestId,
    });
    if (remaining.length > 0) continue;
    await cancelWithoutGroups(tx, journey, input.userId, input.actorUserId, requestId, now);
  }

  // Finalizados: a associação fica (histórico), mas o grupo deixa de vê-los
  // na hora (journeyOwnerInGroup). Quem está com o detalhe ou a lista aberta
  // precisa saber (revisão Codex P2): só realtime, sem auditoria de "grupo
  // tirado". Os mais recentes — os que a lista do grupo mostra.
  const finished = await tx
    .select({ id: safeJourneys.id })
    .from(safeJourneys)
    .innerJoin(
      safeJourneyGroups,
      and(eq(safeJourneyGroups.journeyId, safeJourneys.id), eq(safeJourneyGroups.groupId, groupId)),
    )
    .where(
      and(
        eq(safeJourneys.userId, input.userId),
        inArray(safeJourneys.status, ["ARRIVED", "CANCELLED"]),
      ),
    )
    .orderBy(desc(safeJourneys.createdAt))
    .limit(GROUP_JOURNEYS_LIMIT);
  for (const journey of finished) {
    await enqueueJourneyGroupAccessEndedRealtime(tx, {
      journeyId: journey.id,
      groupId,
      ownerUserId: input.userId,
      requestId,
    });
  }
}

/**
 * Nenhum grupo autorizado sobrou: cancela (`NO_GROUPS`) e encerra localização e
 * status do aparelho na mesma transação. Só se ainda estiver em andamento.
 */
async function cancelWithoutGroups(
  tx: Transaction,
  journey: { id: string; groupId: string },
  ownerUserId: string,
  actorUserId: string | null,
  requestId: string | null,
  now: Date,
): Promise<void> {
  const cancelled = await tx
    .update(safeJourneys)
    .set({ status: "CANCELLED", cancelledAt: now, cancelReason: "NO_GROUPS", updatedAt: now })
    .where(
      and(eq(safeJourneys.id, journey.id), inArray(safeJourneys.status, ["ACTIVE", "OVERDUE"])),
    )
    .returning({ id: safeJourneys.id });
  if (cancelled.length === 0) return;
  await stopActiveJourneySession(tx, journey.id, now);
  await stopDeviceStatusForActivity(
    tx,
    { kind: "journey", id: journey.id },
    { actorUserId, requestId, now },
  );
  await enqueueJourneyTransitionEffects(tx, {
    journeyId: journey.id,
    groupId: journey.groupId,
    ownerUserId,
    actorUserId,
    transition: "CANCELLED",
    reason: "no_groups",
    requestId,
  });
}

export interface JourneyGroupReconciliation {
  /** Associações desfeitas porque o dono já não era membro do grupo. */
  detached: number;
  /** Trajetos sem associação que receberam o grupo em que foram criados. */
  attached: number;
  /** Trajetos sem associação cancelados (NO_GROUPS). */
  cancelled: number;
}

/**
 * Reconciliação (endurecimento de privacidade — ADR 0021), a cada ciclo do
 * scheduler de trajetos, ANTES do vencimento.
 *
 * A 0015 roda antes de a API nova subir; enquanto isso a API anterior continua
 * no ar sem conhecer `safe_journey_groups`. Nessa janela ela pode:
 *
 * 1. processar a saída ou a remoção de alguém sem desfazer a associação dos
 *    trajetos em andamento — a associação já não dá acesso
 *    ({@link journeyOwnerInGroup}); aqui ela é desfeita como numa saída normal
 *    (cancelando com `NO_GROUPS` se não sobrar grupo);
 * 2. criar um trajeto sem associação — ele recebe o grupo em que foi criado se
 *    o dono ainda é membro dele (nunca outro grupo), ou é cancelado. Isso vale
 *    também se ele já tiver sido finalizado antes da reconciliação (Codex P2):
 *    finalizado e com o dono ainda membro, recebe o grupo de criação, para o
 *    grupo não perder o histórico; senão fica como está. Um cancelado por
 *    `NO_GROUPS` (compartilhamento revogado de propósito) nunca é reassociado.
 *    Só finalizados recentes (`RECONCILE_FINISHED_WINDOW_MS`): a janela é a do
 *    deploy, e os anteriores à 0015 já passaram pelo backfill.
 *
 * Fora dessa janela não há nada a fazer (as duas consultas voltam vazias).
 */
/** Finalizados sem associação só são procurados nesta janela (pelo prazo, indexado). */
const RECONCILE_FINISHED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export async function reconcileJourneyGroups(
  db: Database,
  now: Date,
  batchSize: number,
): Promise<JourneyGroupReconciliation> {
  const result: JourneyGroupReconciliation = { detached: 0, attached: 0, cancelled: 0 };
  const stale = await db
    .selectDistinct({ userId: safeJourneys.userId, groupId: safeJourneyGroups.groupId })
    .from(safeJourneyGroups)
    .innerJoin(safeJourneys, eq(safeJourneys.id, safeJourneyGroups.journeyId))
    .where(
      and(inArray(safeJourneys.status, ["ACTIVE", "OVERDUE"]), sql`not ${journeyOwnerInGroup}`),
    )
    .limit(batchSize);
  for (const pair of stale) {
    const detached = await db.transaction(async (tx) => {
      // Travada: uma volta legítima ao grupo, concorrente, não é desfeita aqui.
      const [membership] = await tx
        .select({ id: groupMemberships.id })
        .from(groupMemberships)
        .where(
          and(eq(groupMemberships.userId, pair.userId), eq(groupMemberships.groupId, pair.groupId)),
        )
        .for("share");
      if (membership) return false;
      await detachJourneysOnMembershipLoss(tx, { ...pair, actorUserId: null, now });
      return true;
    });
    if (detached) result.detached += 1;
  }

  const orphans = await db
    .select({ id: safeJourneys.id })
    .from(safeJourneys)
    .where(
      and(
        or(
          inArray(safeJourneys.status, ["ACTIVE", "OVERDUE"]),
          and(
            inArray(safeJourneys.status, ["ARRIVED", "CANCELLED"]),
            sql`${safeJourneys.cancelReason} is distinct from 'NO_GROUPS'`,
            gte(
              safeJourneys.expectedArrivalAt,
              new Date(now.getTime() - RECONCILE_FINISHED_WINDOW_MS),
            ),
            // Só os que têm conserto (dono ainda no grupo de criação): os
            // demais nunca mudam e não podem ocupar o lote (revisão Codex P2).
            sql`exists (select 1 from ${groupMemberships} where ${groupMemberships.groupId} = ${safeJourneys.groupId} and ${groupMemberships.userId} = ${safeJourneys.userId})`,
          ),
        ),
        sql`not exists (select 1 from ${safeJourneyGroups} where ${safeJourneyGroups.journeyId} = ${safeJourneys.id})`,
      ),
    )
    // Em andamento primeiro (podem vencer e precisam de público), revisão Codex P2.
    .orderBy(
      sql`case when ${safeJourneys.status} in ('ACTIVE', 'OVERDUE') then 0 else 1 end`,
      asc(safeJourneys.expectedArrivalAt),
    )
    .limit(batchSize);
  for (const orphan of orphans) {
    const outcome = await db.transaction(async (tx) => {
      const [journey] = await tx
        .select({
          id: safeJourneys.id,
          userId: safeJourneys.userId,
          groupId: safeJourneys.groupId,
          status: safeJourneys.status,
          cancelReason: safeJourneys.cancelReason,
          createdAt: safeJourneys.createdAt,
        })
        .from(safeJourneys)
        .where(eq(safeJourneys.id, orphan.id))
        .for("update");
      if (!journey || journey.cancelReason === "NO_GROUPS") return null;
      const inProgress = journey.status === "ACTIVE" || journey.status === "OVERDUE";
      const [existing] = await tx
        .select({ groupId: safeJourneyGroups.groupId })
        .from(safeJourneyGroups)
        .where(eq(safeJourneyGroups.journeyId, journey.id))
        .limit(1);
      if (existing) return null;
      const [membership] = await tx
        .select({ id: groupMemberships.id })
        .from(groupMemberships)
        .where(
          and(
            eq(groupMemberships.userId, journey.userId),
            eq(groupMemberships.groupId, journey.groupId),
          ),
        )
        .for("share");
      if (membership) {
        await tx
          .insert(safeJourneyGroups)
          .values({ journeyId: journey.id, groupId: journey.groupId, createdAt: journey.createdAt })
          .onConflictDoNothing();
        return "attached" as const;
      }
      // Finalizado de quem já não é membro: nada a encerrar, nada a associar.
      if (!inProgress) return null;
      await cancelWithoutGroups(tx, journey, journey.userId, null, null, now);
      return "cancelled" as const;
    });
    if (outcome) result[outcome] += 1;
  }
  return result;
}

// ------------------------------------------------------------------
// Vencimento (scheduler) e retenção
// ------------------------------------------------------------------

export interface OverdueJourney {
  id: string;
  userId: string;
  groupId: string;
}

/**
 * ACTIVE -> OVERDUE para prazos vencidos, em lote e de forma atômica: a
 * cláusula `status = 'ACTIVE' AND expected_arrival_at <= now` é reavaliada
 * após o lock de linha, então execuções concorrentes nunca vencem o mesmo
 * trajeto duas vezes. A localização ao vivo NÃO é encerrada aqui: enquanto o
 * trajeto não for finalizado o compartilhamento continua (se opt-in).
 */
export async function markOverdueBatch(
  db: Database,
  now: Date,
  batchSize: number,
): Promise<OverdueJourney[]> {
  // Phase 10: transição e efeitos no MESMO COMMIT (ver checkins.service).
  return db.transaction(async (tx) => {
    const due = tx
      .select({ id: safeJourneys.id })
      .from(safeJourneys)
      .where(
        and(
          eq(safeJourneys.status, "ACTIVE"),
          lte(safeJourneys.expectedArrivalAt, now),
          // Sem nenhum grupo válido (só na janela do deploy, antes do reparo):
          // o vencimento espera a reconciliação, senão o aviso de atraso seria
          // entregue a ninguém e nunca reenviado (revisão Codex P2).
          sql`exists (select 1 from ${safeJourneyGroups} where ${safeJourneyGroups.journeyId} = ${safeJourneys.id} and ${journeyOwnerInGroup})`,
        ),
      )
      .orderBy(safeJourneys.expectedArrivalAt)
      .limit(batchSize);

    const overdue = await tx
      .update(safeJourneys)
      .set({ status: "OVERDUE", overdueAt: now, updatedAt: now })
      .where(
        and(
          inArray(safeJourneys.id, due),
          eq(safeJourneys.status, "ACTIVE"),
          lte(safeJourneys.expectedArrivalAt, now),
        ),
      )
      .returning({
        id: safeJourneys.id,
        userId: safeJourneys.userId,
        groupId: safeJourneys.groupId,
      });

    for (const journey of overdue) {
      await enqueueJourneyOverdueEffects(tx, {
        journeyId: journey.id,
        groupId: journey.groupId,
        ownerUserId: journey.userId,
      });
    }
    return overdue;
  });
}

/**
 * Retenção: apaga trajetos finalizados (ARRIVED/CANCELLED/OVERDUE) cujo
 * encerramento ocorreu há mais de `retentionDays`. Nunca apaga ACTIVE nem
 * OVERDUE em aberto — apenas OVERDUE cujo `overdueAt` é antigo. As sessões e
 * pontos de localização caem por cascade (FK ON DELETE CASCADE).
 */
export async function deleteExpiredJourneys(
  db: Database,
  now: Date = new Date(),
  retentionDays: number = JOURNEY_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(safeJourneys)
    .where(
      and(
        ne(safeJourneys.status, "ACTIVE"),
        sql`coalesce(${safeJourneys.arrivedAt}, ${safeJourneys.cancelledAt}, ${safeJourneys.overdueAt}, ${safeJourneys.updatedAt}) < ${cutoff.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: safeJourneys.id });
  return deleted.length;
}
