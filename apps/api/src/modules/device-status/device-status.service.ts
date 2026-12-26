import { and, desc, eq, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  activityDeviceStatus,
  alertLocationUpdates,
  alertLocations,
  authSessions,
  emergencyAlerts,
  groupMemberships,
  journeyLocationUpdates,
  safeJourneyGroups,
  safeJourneys,
} from "../../infrastructure/database/schema.js";
import {
  deviceStatusSamplesExpiredTotal,
  deviceStatusSharesTotal,
} from "../../observability/metrics.js";
import { enqueueAudit, enqueueRealtime, type DomainActionOptions } from "../../outbox/effects.js";
import type { Transaction } from "../../outbox/outbox.service.js";
import { errors } from "../../shared/errors.js";
import { loadAccessibleAlert } from "../alerts/alert-access.js";
import { loadAccessibleJourney } from "../journeys/journey-access.js";
import {
  DEVICE_STATUS_PARAMS,
  batteryBand,
  type BatteryBand,
  type DeviceStatusParams,
} from "./device-status.config.js";
import type {
  ChargingStateValue,
  DeviceStatusSampleInput,
  StartDeviceStatusInput,
  StopDeviceStatusForDeviceInput,
} from "./device-status.schemas.js";

/**
 * Quem compartilha ainda é membro de ALGUM grupo do trajeto (ADR 0021)?
 *
 * Trajeto ainda sem NENHUMA associação (criado pela API anterior durante o
 * deploy, antes da reconciliação): vale o grupo de criação. Encerrar aqui seria
 * definitivo, e a reconciliação ainda vai associá-lo (a bateria segue) ou
 * cancelá-lo (e aí a bateria é encerrada) — revisão Codex P2.
 */
const sharerInSomeJourneyGroup = sql`(exists (select 1 from ${safeJourneyGroups} inner join ${groupMemberships} on ${groupMemberships.groupId} = ${safeJourneyGroups.groupId} where ${safeJourneyGroups.journeyId} = ${activityDeviceStatus.journeyId} and ${groupMemberships.userId} = ${activityDeviceStatus.userId}) or (not exists (select 1 from ${safeJourneyGroups} where ${safeJourneyGroups.journeyId} = ${activityDeviceStatus.journeyId}) and exists (select 1 from ${safeJourneys} inner join ${groupMemberships} on ${groupMemberships.groupId} = ${safeJourneys.groupId} where ${safeJourneys.id} = ${activityDeviceStatus.journeyId} and ${groupMemberships.userId} = ${activityDeviceStatus.userId})))`;

/**
 * Status de bateria e conectividade de uma atividade (ADR 0020).
 *
 * Um serviço só para SOS (convencional ou discreto — o modo nunca aparece
 * aqui) e Trajeto Seguro. As regras:
 *
 * - **Consentimento:** só existe compartilhamento depois que o dono ativa.
 *   Ninguém mais ativa, envia ou troca a origem.
 * - **Origem:** a sessão de login que ativou. Outro aparelho da mesma conta
 *   recebe DEVICE_STATUS_OTHER_SOURCE até trocar a origem explicitamente.
 * - **Última amostra só:** cada envio sobrescreve o anterior; `last_sequence`
 *   impede que replay ou amostra fora de ordem volte o estado, e
 *   `last_received_at` (relógio do servidor) é a "última comunicação".
 * - **Encerramento:** fim da atividade, revogação, troca de aparelho, logout,
 *   perda de acesso ou recurso desligado marcam STOPPED e apagam a amostra na
 *   mesma instrução — um envio concorrente espera o lock da linha, reavalia o
 *   `WHERE status = 'ACTIVE'` e não recria nada.
 * - **Leitura:** membros atuais do grupo (externo e ex-membro → 404, igual a
 *   atividade inexistente). O estado (RECENT/STALE/...) é calculado com o
 *   relógio do servidor; a ausência de comunicação nunca vira "desligado".
 */

export type ActivityKind = "alert" | "journey";

export interface ActivityRef {
  kind: ActivityKind;
  id: string;
}

export interface RequestAuth {
  userId: string;
  sessionId: string;
}

export type DeviceStatusStopReason =
  "STOPPED_BY_USER" | "ACTIVITY_ENDED" | "REPLACED" | "SIGNED_OUT" | "ACCESS_LOST" | "DISABLED";

/** Rótulo de métrica/auditoria (minúsculo, conjunto fechado). */
const REASON_LABEL: Record<DeviceStatusStopReason, string> = {
  STOPPED_BY_USER: "stopped_by_user",
  ACTIVITY_ENDED: "activity_ended",
  REPLACED: "replaced",
  SIGNED_OUT: "signed_out",
  ACCESS_LOST: "access_lost",
  DISABLED: "disabled",
};

type Db = Database | Transaction;

interface ActivityInfo extends ActivityRef {
  groupId: string;
  ownerUserId: string;
  /** Alerta ACTIVE; trajeto ACTIVE ou OVERDUE. */
  open: boolean;
}

async function loadActivity(db: Database, userId: string, ref: ActivityRef): Promise<ActivityInfo> {
  if (ref.kind === "alert") {
    const alert = await loadAccessibleAlert(db, userId, ref.id);
    return {
      ...ref,
      groupId: alert.groupId,
      ownerUserId: alert.createdByUserId,
      open: alert.status === "ACTIVE",
    };
  }
  const journey = await loadAccessibleJourney(db, userId, ref.id);
  return {
    ...ref,
    groupId: journey.groupId,
    ownerUserId: journey.userId,
    open: journey.status === "ACTIVE" || journey.status === "OVERDUE",
  };
}

function requireOwner(activity: ActivityInfo, userId: string): void {
  if (activity.ownerUserId !== userId) throw errors.forbidden();
}

function notOpenError(kind: ActivityKind) {
  return kind === "alert" ? errors.alertNotActive() : errors.journeyNotActive();
}

/**
 * Trava a linha da atividade em modo compartilhado e diz se ela segue aberta.
 * Um encerramento concorrente (que faz UPDATE na mesma linha) espera este
 * commit ou é esperado por ele — nunca há compartilhamento novo de atividade
 * encerrada.
 */
async function lockOpenActivity(tx: Transaction, ref: ActivityRef): Promise<boolean> {
  if (ref.kind === "alert") {
    const [row] = await tx
      .select({ status: emergencyAlerts.status })
      .from(emergencyAlerts)
      .where(eq(emergencyAlerts.id, ref.id))
      .for("share");
    return row?.status === "ACTIVE";
  }
  const [row] = await tx
    .select({ status: safeJourneys.status })
    .from(safeJourneys)
    .where(eq(safeJourneys.id, ref.id))
    .for("share");
  return row?.status === "ACTIVE" || row?.status === "OVERDUE";
}

function activityColumn(kind: ActivityKind) {
  return kind === "alert" ? activityDeviceStatus.alertId : activityDeviceStatus.journeyId;
}

function resourceLabel(kind: ActivityKind): string {
  return kind === "alert" ? "alert" : "journey";
}

function isUniqueViolation(error: unknown): boolean {
  const code = (value: unknown): unknown =>
    typeof value === "object" && value !== null && "code" in value
      ? (value as { code?: unknown }).code
      : undefined;
  return code(error) === "23505" || code((error as { cause?: unknown } | null)?.cause) === "23505";
}

/** Só IDs: o app busca o estado autorizado via REST. */
async function enqueueStatusChanged(
  tx: Transaction,
  ref: ActivityRef,
  groupId: string,
  requestId: string | null,
): Promise<void> {
  await enqueueRealtime(tx, "REALTIME_ACTIVITY_DEVICE_STATUS_UPDATED", {
    aggregateType: ref.kind === "alert" ? "ALERT" : "JOURNEY",
    aggregateId: ref.id,
    groupId,
    requestId,
    payload: ref.kind === "alert" ? { alertId: ref.id, groupId } : { journeyId: ref.id, groupId },
  });
}

/** Colunas da amostra zeradas: encerrar, revogar e expirar apagam o dado. */
const WIPED_SAMPLE = {
  batteryLevel: null,
  chargingState: null,
  sampleCapturedAt: null,
  lastReceivedAt: null,
} as const;

// ------------------------------------------------------------------
// Encerramento (comum a todos os motivos)
// ------------------------------------------------------------------

interface StoppedShare {
  id: string;
  alertId: string | null;
  journeyId: string | null;
}

/**
 * Encerra os compartilhamentos ACTIVE que casam com `condition`, apaga a
 * amostra e enfileira realtime + auditoria por atividade, tudo na transação
 * recebida. Devolve quantos foram encerrados.
 */
async function stopSharesWhere(
  tx: Transaction,
  condition: SQL | undefined,
  reason: DeviceStatusStopReason,
  context: { actorUserId: string | null; requestId: string | null; now: Date },
): Promise<number> {
  const stopped: StoppedShare[] = await tx
    .update(activityDeviceStatus)
    .set({
      status: "STOPPED",
      stopReason: reason,
      stoppedAt: context.now,
      updatedAt: context.now,
      ...WIPED_SAMPLE,
    })
    .where(and(eq(activityDeviceStatus.status, "ACTIVE"), condition))
    .returning({
      id: activityDeviceStatus.id,
      alertId: activityDeviceStatus.alertId,
      journeyId: activityDeviceStatus.journeyId,
    });
  if (stopped.length === 0) return 0;

  const groups = await groupIdsFor(tx, stopped);
  for (const share of stopped) {
    const ref: ActivityRef = share.alertId
      ? { kind: "alert", id: share.alertId }
      : { kind: "journey", id: share.journeyId as string };
    const groupId = groups.get(ref.id);
    deviceStatusSharesTotal.inc({ resource: resourceLabel(ref.kind), event: REASON_LABEL[reason] });
    if (!groupId) continue;
    await enqueueStatusChanged(tx, ref, groupId, context.requestId);
    await enqueueAudit(tx, "AUDIT_DEVICE_STATUS_SHARING_STOPPED", {
      aggregateType: ref.kind === "alert" ? "ALERT" : "JOURNEY",
      aggregateId: ref.id,
      groupId,
      actorUserId: context.actorUserId,
      targetType: ref.kind === "alert" ? "ALERT" : "JOURNEY",
      targetId: ref.id,
      metadata: { resource: resourceLabel(ref.kind), reason: REASON_LABEL[reason] },
      requestId: context.requestId,
    });
  }
  return stopped.length;
}

async function groupIdsFor(
  db: Db,
  shares: Array<{ alertId: string | null; journeyId: string | null }>,
): Promise<Map<string, string>> {
  const alertIds = shares.flatMap((share) => (share.alertId ? [share.alertId] : []));
  const journeyIds = shares.flatMap((share) => (share.journeyId ? [share.journeyId] : []));
  const result = new Map<string, string>();
  if (alertIds.length > 0) {
    const rows = await db
      .select({ id: emergencyAlerts.id, groupId: emergencyAlerts.groupId })
      .from(emergencyAlerts)
      .where(inArray(emergencyAlerts.id, alertIds));
    for (const row of rows) result.set(row.id, row.groupId);
  }
  if (journeyIds.length > 0) {
    const rows = await db
      .select({ id: safeJourneys.id, groupId: safeJourneys.groupId })
      .from(safeJourneys)
      .where(inArray(safeJourneys.id, journeyIds));
    for (const row of rows) result.set(row.id, row.groupId);
  }
  return result;
}

/**
 * Fim da atividade: chamado DENTRO da transação que encerra o alerta ou o
 * trajeto (mesmo commit, como a localização ao vivo).
 */
export function stopDeviceStatusForActivity(
  tx: Transaction,
  ref: ActivityRef,
  context: { actorUserId: string | null; requestId?: string | null; now?: Date },
): Promise<number> {
  return stopSharesWhere(tx, eq(activityColumn(ref.kind), ref.id), "ACTIVITY_ENDED", {
    actorUserId: context.actorUserId,
    requestId: context.requestId ?? null,
    now: context.now ?? new Date(),
  });
}

/**
 * A pessoa saiu do grupo (ou foi removida): os compartilhamentos dela em
 * atividades desse grupo terminam na mesma transação.
 */
export function stopDeviceStatusForUserInGroup(
  tx: Transaction,
  input: { userId: string; groupId: string; actorUserId: string | null; requestId?: string | null },
): Promise<number> {
  const inGroupAlerts = sql`exists (select 1 from ${emergencyAlerts} where ${emergencyAlerts.id} = ${activityDeviceStatus.alertId} and ${emergencyAlerts.groupId} = ${input.groupId})`;
  // Trajeto (ADR 0021): pode estar em vários grupos. Só termina quando quem
  // compartilha não está mais em NENHUM grupo do trajeto (normalmente o trajeto
  // já foi cancelado por falta de grupos, ver detachJourneysOnMembershipLoss).
  const inGroupJourneys = sql`exists (select 1 from ${safeJourneys} where ${safeJourneys.id} = ${activityDeviceStatus.journeyId} and not ${sharerInSomeJourneyGroup})`;
  return stopSharesWhere(
    tx,
    and(eq(activityDeviceStatus.userId, input.userId), or(inGroupAlerts, inGroupJourneys)),
    "ACCESS_LOST",
    { actorUserId: input.actorUserId, requestId: input.requestId ?? null, now: new Date() },
  );
}

/** Logout / sessões revogadas: a origem deixou de existir. */
export async function stopDeviceStatusForSessions(
  db: Database,
  sessionIds: string[],
  context: { actorUserId: string | null; requestId?: string | null } = { actorUserId: null },
): Promise<number> {
  if (sessionIds.length === 0) return 0;
  return db.transaction((tx) =>
    stopSharesWhere(
      tx,
      and(inArray(activityDeviceStatus.sourceSessionId, sessionIds)),
      "SIGNED_OUT",
      { actorUserId: context.actorUserId, requestId: context.requestId ?? null, now: new Date() },
    ),
  );
}

// ------------------------------------------------------------------
// Dono: ativar, enviar, parar
// ------------------------------------------------------------------

export interface StartDeviceStatusResult {
  shareId: string;
  /** Última sequência aceita: o app continua a partir dela (retomada). */
  lastSequence: number;
  serverNow: string;
  params: {
    updateIntervalSeconds: number;
    minIntervalSeconds: number;
    staleAfterSeconds: number;
    maxSampleAgeSeconds: number;
  };
  created: boolean;
}

function startResult(
  row: { id: string; lastSequence: number },
  now: Date,
  created: boolean,
  params: DeviceStatusParams,
): StartDeviceStatusResult {
  return {
    shareId: row.id,
    lastSequence: row.lastSequence,
    serverNow: now.toISOString(),
    params: {
      updateIntervalSeconds: params.updateIntervalSeconds,
      minIntervalSeconds: params.minIntervalSeconds,
      staleAfterSeconds: params.staleAfterSeconds,
      maxSampleAgeSeconds: params.maxSampleAgeSeconds,
    },
    created,
  };
}

const shareSelection = {
  id: activityDeviceStatus.id,
  userId: activityDeviceStatus.userId,
  sourceSessionId: activityDeviceStatus.sourceSessionId,
  status: activityDeviceStatus.status,
  lastSequence: activityDeviceStatus.lastSequence,
};

/**
 * Ativa o compartilhamento (consentimento do dono). Idempotente para a mesma
 * sessão: devolve o compartilhamento existente e a última sequência, para que
 * o app retome depois de reiniciar. Outra sessão (outro aparelho) só assume
 * com `replaceOtherSource: true`, que encerra a origem anterior (REPLACED).
 */
export async function startDeviceStatus(
  db: Database,
  auth: RequestAuth,
  ref: ActivityRef,
  input: StartDeviceStatusInput,
  options: DomainActionOptions & { now?: Date; params?: DeviceStatusParams } = {},
): Promise<StartDeviceStatusResult> {
  const now = options.now ?? new Date();
  const params = options.params ?? DEVICE_STATUS_PARAMS;
  const requestId = options.requestId ?? null;
  const activity = await loadActivity(db, auth.userId, ref);
  requireOwner(activity, auth.userId);
  if (!activity.open) throw notOpenError(ref.kind);

  const attempt = () =>
    db.transaction(async (tx) => {
      if (!(await lockOpenActivity(tx, ref))) throw notOpenError(ref.kind);
      const [current] = await tx
        .select(shareSelection)
        .from(activityDeviceStatus)
        .where(and(eq(activityColumn(ref.kind), ref.id), eq(activityDeviceStatus.status, "ACTIVE")))
        .for("update");
      const ownedHere =
        current?.sourceSessionId === auth.sessionId && current?.userId === auth.userId;
      // Restauração (retomada automática): só o MESMO compartilhamento, ainda
      // ativo nesta sessão. Revogado, encerrado, trocado ou de outro aparelho
      // → nada é criado; voltar a compartilhar exige ativação explícita.
      if (input.restoreShareId !== undefined) {
        if (current && ownedHere && current.id === input.restoreShareId) {
          return startResult(current, now, false, params);
        }
        throw errors.deviceStatusNotRestorable();
      }
      if (current) {
        if (ownedHere) return startResult(current, now, false, params);
        if (input.replaceOtherSource !== true) throw errors.deviceStatusOtherSource();
        await stopSharesWhere(tx, eq(activityDeviceStatus.id, current.id), "REPLACED", {
          actorUserId: auth.userId,
          requestId,
          now,
        });
      }
      const [created] = await tx
        .insert(activityDeviceStatus)
        .values({
          ...(ref.kind === "alert" ? { alertId: ref.id } : { journeyId: ref.id }),
          userId: auth.userId,
          sourceSessionId: auth.sessionId,
          status: "ACTIVE",
          startedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning(shareSelection);
      if (!created) throw new Error("Falha ao ativar o status do aparelho.");
      deviceStatusSharesTotal.inc({ resource: resourceLabel(ref.kind), event: "started" });
      await enqueueStatusChanged(tx, ref, activity.groupId, requestId);
      await enqueueAudit(tx, "AUDIT_DEVICE_STATUS_SHARING_STARTED", {
        aggregateType: ref.kind === "alert" ? "ALERT" : "JOURNEY",
        aggregateId: ref.id,
        groupId: activity.groupId,
        actorUserId: auth.userId,
        targetType: ref.kind === "alert" ? "ALERT" : "JOURNEY",
        targetId: ref.id,
        metadata: {
          resource: resourceLabel(ref.kind),
          ...(current ? { source: "replaced_other_device" } : {}),
        },
        requestId,
      });
      return startResult(created, now, true, params);
    });

  try {
    return await attempt();
  } catch (error) {
    // Dois starts concorrentes: o índice único parcial deixa um vencedor.
    if (isUniqueViolation(error)) return attempt();
    throw error;
  }
}

export type SampleResult = "ACCEPTED" | "DUPLICATE" | "TOO_OLD";

export interface RecordSampleResult {
  result: SampleResult;
  /** Instante (servidor) em que a amostra foi aceita; nulo se ignorada. */
  receivedAt: string | null;
  serverNow: string;
}

/**
 * Grava a última amostra. Uma instrução só (`UPDATE ... WHERE`) decide tudo:
 * compartilhamento ACTIVE, mesma origem e mesmo dono, sequência maior que a
 * gravada e intervalo mínimo respeitado. Se nada mudou, classifica o motivo:
 * replay/fora de ordem é ignorado sem erro; outra origem ou compartilhamento
 * encerrado → DEVICE_STATUS_NOT_ACTIVE (o app para); cedo demais → 429.
 */
export async function recordDeviceStatusSample(
  db: Database,
  auth: RequestAuth,
  ref: ActivityRef,
  input: DeviceStatusSampleInput,
  options: DomainActionOptions & { now?: Date; params?: DeviceStatusParams } = {},
): Promise<RecordSampleResult> {
  const now = options.now ?? new Date();
  const params = options.params ?? DEVICE_STATUS_PARAMS;
  const activity = await loadActivity(db, auth.userId, ref);
  requireOwner(activity, auth.userId);
  if (!activity.open) throw notOpenError(ref.kind);

  const capturedAt = new Date(input.capturedAt);
  const skewMs = capturedAt.getTime() - now.getTime();
  if (skewMs > params.maxFutureSkewSeconds * 1000) {
    throw errors.validation([{ path: "capturedAt", message: "Data de captura inválida." }]);
  }
  const serverNow = now.toISOString();
  // Amostra atrasada (ficou presa na rede, por exemplo) não renova a validade.
  if (-skewMs > params.maxSampleAgeSeconds * 1000) {
    return { result: "TOO_OLD", receivedAt: null, serverNow };
  }

  const earliest = new Date(now.getTime() - params.minIntervalSeconds * 1000);
  const accepted = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(activityDeviceStatus)
      .set({
        batteryLevel: input.batteryLevel,
        chargingState: input.chargingState,
        lastSequence: input.sequence,
        sampleCapturedAt: capturedAt,
        lastReceivedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(activityDeviceStatus.id, input.shareId),
          eq(activityColumn(ref.kind), ref.id),
          eq(activityDeviceStatus.status, "ACTIVE"),
          eq(activityDeviceStatus.userId, auth.userId),
          eq(activityDeviceStatus.sourceSessionId, auth.sessionId),
          lt(activityDeviceStatus.lastSequence, input.sequence),
          or(
            isNull(activityDeviceStatus.lastReceivedAt),
            lte(activityDeviceStatus.lastReceivedAt, earliest),
          ),
        ),
      )
      .returning({ id: activityDeviceStatus.id });
    if (row) await enqueueStatusChanged(tx, ref, activity.groupId, options.requestId ?? null);
    return row !== undefined;
  });
  if (accepted) return { result: "ACCEPTED", receivedAt: serverNow, serverNow };

  const [share] = await db
    .select(shareSelection)
    .from(activityDeviceStatus)
    .where(and(eq(activityDeviceStatus.id, input.shareId), eq(activityColumn(ref.kind), ref.id)))
    .limit(1);
  if (
    !share ||
    share.status !== "ACTIVE" ||
    share.userId !== auth.userId ||
    share.sourceSessionId !== auth.sessionId
  ) {
    throw errors.deviceStatusNotActive();
  }
  if (input.sequence <= share.lastSequence) {
    return { result: "DUPLICATE", receivedAt: null, serverNow };
  }
  throw errors.deviceStatusTooFrequent();
}

/**
 * Revogação pelo dono, de qualquer aparelho dele. Idempotente. Com `shareId`,
 * só encerra se ainda for aquele compartilhamento: a revogação atrasada de um
 * aparelho que já foi substituído não derruba o compartilhamento novo.
 */
export async function stopDeviceStatus(
  db: Database,
  userId: string,
  ref: ActivityRef,
  shareId: string | undefined,
  options: DomainActionOptions & { now?: Date } = {},
): Promise<{ changed: boolean }> {
  const activity = await loadActivity(db, userId, ref);
  requireOwner(activity, userId);
  const now = options.now ?? new Date();
  const changed = await db.transaction((tx) =>
    stopSharesWhere(
      tx,
      and(
        eq(activityColumn(ref.kind), ref.id),
        eq(activityDeviceStatus.userId, userId),
        shareId ? eq(activityDeviceStatus.id, shareId) : undefined,
      ),
      "STOPPED_BY_USER",
      { actorUserId: userId, requestId: options.requestId ?? null, now },
    ),
  );
  return { changed: changed > 0 };
}

/**
 * Revoga TODOS os compartilhamentos ativos cuja origem é esta sessão (o
 * aparelho que pede). Usado quando a pessoa desliga "Bateria e conexão": o app
 * pode ter compartilhamentos que ainda não restaurou na memória (reinício), e
 * eles também precisam parar. Idempotente.
 */
export type ShareRevocationOutcome = "STOPPED" | "ALREADY_INACTIVE" | "NOT_FOUND";

export async function stopDeviceStatusForCurrentSession(
  db: Database,
  auth: RequestAuth,
  input: StopDeviceStatusForDeviceInput = {},
  options: DomainActionOptions & { now?: Date } = {},
): Promise<{
  stopped: number;
  results?: Array<{ shareId: string; outcome: ShareRevocationOutcome }>;
}> {
  const now = options.now ?? new Date();
  if (input.ownerUserId && input.ownerUserId !== auth.userId) {
    throw errors.deviceStatusAccountMismatch();
  }
  if (input.shareIds) {
    return stopSharesById(db, auth, [...new Set(input.shareIds)], {
      requestId: options.requestId ?? null,
      now,
    });
  }
  // Revogação persistida no aparelho e reenviada depois (ADR 0020 §8): ela vale
  // para a sessão que a registrou — que pode não ser a atual, depois de um novo
  // login — e só para compartilhamentos iniciados até o momento dela. Sempre
  // restrita aos compartilhamentos do PRÓPRIO usuário.
  const sessionId = input.sourceSessionId ?? auth.sessionId;
  const stopped = await db.transaction((tx) =>
    stopSharesWhere(
      tx,
      and(
        eq(activityDeviceStatus.userId, auth.userId),
        eq(activityDeviceStatus.sourceSessionId, sessionId),
        input.startedBefore
          ? lte(activityDeviceStatus.startedAt, new Date(input.startedBefore))
          : undefined,
      ),
      "STOPPED_BY_USER",
      { actorUserId: auth.userId, requestId: options.requestId ?? null, now },
    ),
  );
  return { stopped };
}

/**
 * Revogação por identificador, para o reenvio do registro durável do app.
 * Independe de acesso ao grupo e do recurso estar ligado: só olha
 * compartilhamentos do PRÓPRIO usuário. Desfecho por item, autoritativo:
 * - STOPPED: estava ativo e foi encerrado agora;
 * - ALREADY_INACTIVE: já estava encerrado (revogado antes, trocado por outro
 *   aparelho, atividade encerrada, logout, recurso desligado);
 * - NOT_FOUND: não existe para este usuário (apagado com a atividade ou a
 *   conta, ou nunca foi dele) — nada a revogar.
 */
async function stopSharesById(
  db: Database,
  auth: RequestAuth,
  shareIds: string[],
  context: { requestId: string | null; now: Date },
): Promise<{
  stopped: number;
  results: Array<{ shareId: string; outcome: ShareRevocationOutcome }>;
}> {
  return db.transaction(async (tx) => {
    const owned = await tx
      .select({ id: activityDeviceStatus.id })
      .from(activityDeviceStatus)
      .where(
        and(
          inArray(activityDeviceStatus.id, shareIds),
          eq(activityDeviceStatus.userId, auth.userId),
        ),
      )
      .for("update");
    const ownedIds = new Set(owned.map((row) => row.id));
    const stoppedNow = new Set<string>();
    if (ownedIds.size > 0) {
      const stopped = await tx
        .select({ id: activityDeviceStatus.id })
        .from(activityDeviceStatus)
        .where(
          and(
            inArray(activityDeviceStatus.id, [...ownedIds]),
            eq(activityDeviceStatus.status, "ACTIVE"),
          ),
        );
      for (const row of stopped) stoppedNow.add(row.id);
      await stopSharesWhere(
        tx,
        and(
          inArray(activityDeviceStatus.id, [...ownedIds]),
          eq(activityDeviceStatus.userId, auth.userId),
        ),
        "STOPPED_BY_USER",
        { actorUserId: auth.userId, requestId: context.requestId, now: context.now },
      );
    }
    return {
      stopped: stoppedNow.size,
      results: shareIds.map((shareId) => ({
        shareId,
        outcome: stoppedNow.has(shareId)
          ? ("STOPPED" as const)
          : ownedIds.has(shareId)
            ? ("ALREADY_INACTIVE" as const)
            : ("NOT_FOUND" as const),
      })),
    };
  });
}

// ------------------------------------------------------------------
// Leitura (membros atuais)
// ------------------------------------------------------------------

export type DeviceStatusState = "UNAVAILABLE" | "RECENT" | "STALE" | "STOPPED";

export interface DeviceStatusView {
  status: DeviceStatusState;
  /** Última amostra válida. Em STALE é o ÚLTIMO VALOR INFORMADO, não o atual. */
  battery: {
    level: number | null;
    band: BatteryBand | null;
    chargingState: ChargingStateValue;
  } | null;
  /** Última comunicação recebida pelo servidor da origem autorizada. */
  lastCommunicationAt: string | null;
  /** Último ponto de localização já registrado nesta atividade (reuso). */
  lastLocationAt: string | null;
  serverNow: string;
  params: {
    staleAfterSeconds: number;
    lowBatteryPercent: number;
    criticalBatteryPercent: number;
  };
  /** Só faz sentido para o dono; para os demais membros vem tudo nulo/falso. */
  viewer: {
    isOwner: boolean;
    /** Compartilhamento ativo cuja origem é ESTA sessão (retomada no app). */
    shareId: string | null;
    lastSequence: number | null;
    /** Outro aparelho do dono compartilha agora (oferecer troca explícita). */
    otherSourceActive: boolean;
  };
}

async function lastLocationAt(db: Database, ref: ActivityRef): Promise<Date | null> {
  if (ref.kind === "alert") {
    const [live] = await db
      .select({ at: sql<Date | null>`max(${alertLocationUpdates.createdAt})` })
      .from(alertLocationUpdates)
      .where(eq(alertLocationUpdates.alertId, ref.id));
    if (live?.at) return new Date(live.at);
    const [initial] = await db
      .select({ at: alertLocations.createdAt })
      .from(alertLocations)
      .where(eq(alertLocations.alertId, ref.id))
      .orderBy(desc(alertLocations.createdAt))
      .limit(1);
    return initial?.at ?? null;
  }
  const [live] = await db
    .select({ at: sql<Date | null>`max(${journeyLocationUpdates.createdAt})` })
    .from(journeyLocationUpdates)
    .where(eq(journeyLocationUpdates.journeyId, ref.id));
  return live?.at ? new Date(live.at) : null;
}

export async function getDeviceStatus(
  db: Database,
  auth: RequestAuth,
  ref: ActivityRef,
  options: { now?: Date; params?: DeviceStatusParams } = {},
): Promise<DeviceStatusView> {
  const now = options.now ?? new Date();
  const params = options.params ?? DEVICE_STATUS_PARAMS;
  const activity = await loadActivity(db, auth.userId, ref);
  const isOwner = activity.ownerUserId === auth.userId;

  const [share] = await db
    .select({
      ...shareSelection,
      batteryLevel: activityDeviceStatus.batteryLevel,
      chargingState: activityDeviceStatus.chargingState,
      lastReceivedAt: activityDeviceStatus.lastReceivedAt,
    })
    .from(activityDeviceStatus)
    .where(eq(activityColumn(ref.kind), ref.id))
    // O compartilhamento ATIVO vem primeiro (no máximo um, pelo índice único);
    // só sem ele vale o mais recente encerrado. Trocas concorrentes podem
    // deixar o ativo com horário anterior ao de um encerrado.
    .orderBy(
      sql`(${activityDeviceStatus.status} = 'ACTIVE') desc`,
      desc(activityDeviceStatus.startedAt),
      desc(activityDeviceStatus.createdAt),
    )
    .limit(1);

  const location = await lastLocationAt(db, ref);
  const view: DeviceStatusView = {
    status: "UNAVAILABLE",
    battery: null,
    lastCommunicationAt: null,
    lastLocationAt: location?.toISOString() ?? null,
    serverNow: now.toISOString(),
    params: {
      staleAfterSeconds: params.staleAfterSeconds,
      lowBatteryPercent: params.lowBatteryPercent,
      criticalBatteryPercent: params.criticalBatteryPercent,
    },
    viewer: { isOwner, shareId: null, lastSequence: null, otherSourceActive: false },
  };
  if (!share) return view;
  if (share.status === "STOPPED") return { ...view, status: "STOPPED" };

  if (isOwner) {
    const fromThisSession = share.sourceSessionId === auth.sessionId;
    view.viewer = {
      isOwner,
      shareId: fromThisSession ? share.id : null,
      lastSequence: fromThisSession ? share.lastSequence : null,
      otherSourceActive: !fromThisSession,
    };
  }

  const receivedAt = share.lastReceivedAt;
  const ageMs = receivedAt ? now.getTime() - receivedAt.getTime() : null;
  // Sem amostra, ou amostra além da retenção (a varredura apaga em seguida).
  if (receivedAt === null || ageMs === null || ageMs > params.retentionSeconds * 1000) {
    return view;
  }
  return {
    ...view,
    status: ageMs > params.staleAfterSeconds * 1000 ? "STALE" : "RECENT",
    battery: share.chargingState
      ? {
          level: share.batteryLevel,
          band: share.batteryLevel === null ? null : batteryBand(share.batteryLevel, params),
          chargingState: share.chargingState,
        }
      : null,
    lastCommunicationAt: receivedAt.toISOString(),
  };
}

// ------------------------------------------------------------------
// Varredura periódica e retenção
// ------------------------------------------------------------------

export interface DeviceStatusSweepResult {
  disabled: number;
  signedOut: number;
  activityEnded: number;
  accessLost: number;
  samplesExpired: number;
}

/**
 * Varredura (scheduler, a cada minuto). Rede de segurança para o que não
 * passa por uma rota:
 *
 * - recurso desligado → encerra TODOS os compartilhamentos (DISABLED). Ao
 *   religar, nada volta: consentimento e amostra não são restaurados;
 * - sessão de origem revogada, expirada ou apagada → SIGNED_OUT;
 * - atividade encerrada sem passar pelo serviço → ACTIVITY_ENDED;
 * - dono que não é mais membro do grupo → ACCESS_LOST;
 * - amostra sem renovação além da retenção (24 h) → apagada, mesmo com a
 *   atividade aberta (o compartilhamento continua, sem dado).
 */
export async function sweepDeviceStatus(
  db: Database,
  now: Date,
  options: { enabled: boolean; params?: DeviceStatusParams },
): Promise<DeviceStatusSweepResult> {
  const params = options.params ?? DEVICE_STATUS_PARAMS;
  const context = { actorUserId: null, requestId: null, now };
  const result: DeviceStatusSweepResult = {
    disabled: 0,
    signedOut: 0,
    activityEnded: 0,
    accessLost: 0,
    samplesExpired: 0,
  };

  if (!options.enabled) {
    result.disabled = await db.transaction((tx) =>
      stopSharesWhere(tx, sql`true`, "DISABLED", context),
    );
    return result;
  }

  result.signedOut = await db.transaction((tx) =>
    stopSharesWhere(
      tx,
      or(
        isNull(activityDeviceStatus.sourceSessionId),
        sql`exists (select 1 from ${authSessions} where ${authSessions.id} = ${activityDeviceStatus.sourceSessionId} and (${authSessions.revokedAt} is not null or ${authSessions.expiresAt} <= ${now.toISOString()}::timestamptz))`,
      ),
      "SIGNED_OUT",
      context,
    ),
  );

  result.activityEnded = await db.transaction((tx) =>
    stopSharesWhere(
      tx,
      or(
        sql`exists (select 1 from ${emergencyAlerts} where ${emergencyAlerts.id} = ${activityDeviceStatus.alertId} and ${emergencyAlerts.status} <> 'ACTIVE')`,
        sql`exists (select 1 from ${safeJourneys} where ${safeJourneys.id} = ${activityDeviceStatus.journeyId} and ${safeJourneys.status} not in ('ACTIVE', 'OVERDUE'))`,
      ),
      "ACTIVITY_ENDED",
      context,
    ),
  );

  const memberOf = (groupColumn: unknown) =>
    sql`exists (select 1 from ${groupMemberships} where ${groupMemberships.groupId} = ${groupColumn} and ${groupMemberships.userId} = ${activityDeviceStatus.userId})`;
  result.accessLost = await db.transaction((tx) =>
    stopSharesWhere(
      tx,
      or(
        sql`exists (select 1 from ${emergencyAlerts} where ${emergencyAlerts.id} = ${activityDeviceStatus.alertId} and not ${memberOf(emergencyAlerts.groupId)})`,
        sql`${activityDeviceStatus.journeyId} is not null and not ${sharerInSomeJourneyGroup}`,
      ),
      "ACCESS_LOST",
      context,
    ),
  );

  result.samplesExpired = await expireStaleSamples(db, now, params);
  return result;
}

/** Apaga amostras não renovadas dentro da retenção máxima (24 h). */
export async function expireStaleSamples(
  db: Database,
  now: Date,
  params: DeviceStatusParams = DEVICE_STATUS_PARAMS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - params.retentionSeconds * 1000);
  return db.transaction(async (tx) => {
    const expired = await tx
      .update(activityDeviceStatus)
      .set({ ...WIPED_SAMPLE, updatedAt: now })
      .where(
        and(
          eq(activityDeviceStatus.status, "ACTIVE"),
          isNotNull(activityDeviceStatus.lastReceivedAt),
          lt(activityDeviceStatus.lastReceivedAt, cutoff),
        ),
      )
      .returning({
        alertId: activityDeviceStatus.alertId,
        journeyId: activityDeviceStatus.journeyId,
      });
    if (expired.length === 0) return 0;
    deviceStatusSamplesExpiredTotal.inc(expired.length);
    const groups = await groupIdsFor(tx, expired);
    for (const row of expired) {
      const ref: ActivityRef = row.alertId
        ? { kind: "alert", id: row.alertId }
        : { kind: "journey", id: row.journeyId as string };
      const groupId = groups.get(ref.id);
      if (groupId) await enqueueStatusChanged(tx, ref, groupId, null);
    }
    return expired.length;
  });
}

/**
 * Retenção (`pnpm privacy:cleanup`): apaga amostras vencidas e os registros de
 * compartilhamentos ENCERRADOS há mais de `stoppedRetentionDays` (eles já não
 * têm amostra; guardam só início e fim).
 */
export async function deleteExpiredDeviceStatusData(
  db: Database,
  now: Date = new Date(),
  params: DeviceStatusParams = DEVICE_STATUS_PARAMS,
): Promise<{ samplesExpired: number; stoppedDeleted: number }> {
  const samplesExpired = await expireStaleSamples(db, now, params);
  const cutoff = new Date(now.getTime() - params.stoppedRetentionDays * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(activityDeviceStatus)
    .where(
      and(eq(activityDeviceStatus.status, "STOPPED"), lt(activityDeviceStatus.stoppedAt, cutoff)),
    )
    .returning({ id: activityDeviceStatus.id });
  return { samplesExpired, stoppedDeleted: deleted.length };
}

// ------------------------------------------------------------------
// Exportação de dados pessoais
// ------------------------------------------------------------------

export interface DeviceStatusExportRow {
  resource: ActivityKind;
  activityId: string;
  status: "ACTIVE" | "STOPPED";
  stopReason: DeviceStatusStopReason | null;
  startedAt: string;
  stoppedAt: string | null;
  batteryLevel: number | null;
  chargingState: ChargingStateValue | null;
  lastCommunicationAt: string | null;
}

export async function exportDeviceStatusForUser(
  db: Database,
  userId: string,
): Promise<DeviceStatusExportRow[]> {
  const rows = await db
    .select({
      alertId: activityDeviceStatus.alertId,
      journeyId: activityDeviceStatus.journeyId,
      status: activityDeviceStatus.status,
      stopReason: activityDeviceStatus.stopReason,
      startedAt: activityDeviceStatus.startedAt,
      stoppedAt: activityDeviceStatus.stoppedAt,
      batteryLevel: activityDeviceStatus.batteryLevel,
      chargingState: activityDeviceStatus.chargingState,
      lastReceivedAt: activityDeviceStatus.lastReceivedAt,
    })
    .from(activityDeviceStatus)
    .where(eq(activityDeviceStatus.userId, userId))
    .orderBy(desc(activityDeviceStatus.startedAt));
  return rows.map((row) => ({
    resource: row.alertId ? "alert" : "journey",
    activityId: (row.alertId ?? row.journeyId) as string,
    status: row.status,
    stopReason: row.stopReason,
    startedAt: row.startedAt.toISOString(),
    stoppedAt: row.stoppedAt?.toISOString() ?? null,
    batteryLevel: row.batteryLevel,
    chargingState: row.chargingState,
    lastCommunicationAt: row.lastReceivedAt?.toISOString() ?? null,
  }));
}
