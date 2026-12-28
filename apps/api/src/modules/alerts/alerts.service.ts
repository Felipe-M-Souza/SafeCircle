import { and, desc, eq, inArray } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  alertLocations,
  emergencyAlerts,
  groupMemberships,
  idempotencyKeys,
  trustedGroups,
  users,
  type AlertActivationMode,
  type AlertNotificationStatus,
  type AlertStatus,
} from "../../infrastructure/database/schema.js";
import {
  enqueueAlertCreatedEffects,
  enqueueAlertTransitionEffects,
  type DomainActionOptions,
} from "../../outbox/effects.js";
import { errors } from "../../shared/errors.js";
import { hashRequestPayload } from "../../shared/idempotency.js";
import { findMembershipRole, requireMembership } from "../groups/authorization.js";
import type { CreateAlertInput } from "./alerts.schemas.js";
import { stopActiveSessionForAlert } from "./live-location.service.js";
import {
  loadNotificationStatuses,
  recordPendingNotificationStatus,
} from "./notification-status.service.js";
import { stopDeviceStatusForActivity } from "../device-status/device-status.service.js";
import {
  loadEscalationViews,
  scheduleEscalation,
  stopPendingEscalation,
  type EscalationView,
} from "./escalation.service.js";
import {
  sosEscalationStartedTotal,
  sosEscalationStepsScheduledTotal,
} from "../../observability/metrics.js";

/** Escopo da chave de idempotência da criação de alerta. */
export const CREATE_ALERT_IDEMPOTENCY_SCOPE = "alerts.create";

const ACTIVE_ALERT_UNIQUE_INDEX = "emergency_alerts_active_per_user_group_unique";
const IDEMPOTENCY_KEY_UNIQUE_INDEX = "idempotency_keys_user_scope_key_unique";

export interface AlertLocationView {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  capturedAt: string;
}

/**
 * Representação do alerta devolvida pela API. Contém apenas o necessário:
 * nunca e-mail, hashes, sessões ou dados técnicos de autenticação.
 */
export interface AlertView {
  id: string;
  groupId: string;
  groupName: string;
  status: AlertStatus;
  createdBy: { id: string; name: string };
  activatedAt: string;
  resolvedAt: string | null;
  cancelledAt: string | null;
  location: AlertLocationView | null;
  /**
   * SOS discreto v1 (ADR 0018). Só o CRIADOR recebe o modo de acionamento;
   * para os demais membros é `null`. O grupo vê a emergência normalmente — o
   * modo é um detalhe de apresentação do aparelho de quem pediu ajuda e não
   * acrescenta nada (nem deve rebaixar a severidade) para quem recebe.
   */
  activationMode: AlertActivationMode | null;
  /**
   * Escalonamento automático (ADR 0019), visível a todos os membros. `null`
   * quando o alerta não tem etapas (recurso desligado na criação ou alerta
   * anterior ao recurso) — resposta idêntica à de antes para esses casos.
   */
  escalation: EscalationView | null;
  /**
   * Encaminhamento das notificações (issue #82, ADR 0024). Só para QUEM CRIOU o
   * alerta; `null` para os demais membros e para alertas anteriores ao recurso
   * ("sem informação"). `FORWARDED` não é entrega nem leitura.
   */
  notificationStatus: AlertNotificationStatus | null;
}

type Db = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

// ------------------------------------------------------------------
// Erros do PostgreSQL
// ------------------------------------------------------------------

function pgErrorField(error: unknown, field: string): unknown {
  const read = (value: unknown): unknown =>
    typeof value === "object" && value !== null && field in value
      ? (value as Record<string, unknown>)[field]
      : undefined;
  // O Drizzle encapsula o erro do driver em DrizzleQueryError (erro real em `cause`).
  return read(error) ?? read((error as { cause?: unknown } | null)?.cause);
}

/** Nome do índice violado em um erro 23505, ou null se não for unique violation. */
function uniqueViolationConstraint(error: unknown): string | null {
  if (pgErrorField(error, "code") !== "23505") {
    return null;
  }
  const name = pgErrorField(error, "constraint_name");
  return typeof name === "string" ? name : "";
}

// ------------------------------------------------------------------
// Leitura
// ------------------------------------------------------------------

const alertSelection = {
  id: emergencyAlerts.id,
  groupId: emergencyAlerts.groupId,
  groupName: trustedGroups.name,
  status: emergencyAlerts.status,
  activationMode: emergencyAlerts.activationMode,
  createdById: users.id,
  createdByName: users.name,
  activatedAt: emergencyAlerts.activatedAt,
  resolvedAt: emergencyAlerts.resolvedAt,
  cancelledAt: emergencyAlerts.cancelledAt,
};

interface AlertRow {
  id: string;
  groupId: string;
  groupName: string;
  status: AlertStatus;
  activationMode: AlertActivationMode;
  createdById: string;
  createdByName: string;
  activatedAt: Date;
  resolvedAt: Date | null;
  cancelledAt: Date | null;
}

/** Busca o snapshot de localização mais recente de cada alerta informado. */
async function loadLatestLocations(
  db: Db,
  alertIds: string[],
): Promise<Map<string, AlertLocationView>> {
  const result = new Map<string, AlertLocationView>();
  if (alertIds.length === 0) {
    return result;
  }
  const rows = await db
    .select({
      alertId: alertLocations.alertId,
      latitude: alertLocations.latitude,
      longitude: alertLocations.longitude,
      accuracy: alertLocations.accuracy,
      capturedAt: alertLocations.capturedAt,
    })
    .from(alertLocations)
    .where(inArray(alertLocations.alertId, alertIds))
    .orderBy(desc(alertLocations.capturedAt), desc(alertLocations.createdAt));

  for (const row of rows) {
    if (!result.has(row.alertId)) {
      result.set(row.alertId, {
        latitude: row.latitude,
        longitude: row.longitude,
        accuracy: row.accuracy,
        capturedAt: row.capturedAt.toISOString(),
      });
    }
  }
  return result;
}

/** `viewerUserId`: quem está consultando — decide se o modo de acionamento é exposto. */
async function toViews(db: Db, rows: AlertRow[], viewerUserId: string): Promise<AlertView[]> {
  const locations = await loadLatestLocations(
    db,
    rows.map((row) => row.id),
  );
  const ownAlertIds = rows.filter((row) => row.createdById === viewerUserId).map((row) => row.id);
  const notificationStatuses = await loadNotificationStatuses(db, ownAlertIds);
  const escalations = await loadEscalationViews(
    db,
    rows.map((row) => ({ id: row.id, status: row.status, createdById: row.createdById })),
  );
  return rows.map((row) => ({
    id: row.id,
    groupId: row.groupId,
    groupName: row.groupName,
    status: row.status,
    createdBy: { id: row.createdById, name: row.createdByName },
    activatedAt: row.activatedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    location: locations.get(row.id) ?? null,
    activationMode: row.createdById === viewerUserId ? row.activationMode : null,
    escalation: escalations.get(row.id) ?? null,
    notificationStatus:
      row.createdById === viewerUserId ? (notificationStatuses.get(row.id) ?? null) : null,
  }));
}

async function loadAlertRow(db: Db, alertId: string): Promise<AlertRow | null> {
  const [row] = await db
    .select(alertSelection)
    .from(emergencyAlerts)
    .innerJoin(trustedGroups, eq(trustedGroups.id, emergencyAlerts.groupId))
    .innerJoin(users, eq(users.id, emergencyAlerts.createdByUserId))
    .where(eq(emergencyAlerts.id, alertId))
    .limit(1);
  return row ?? null;
}

async function loadAlertView(db: Db, alertId: string, viewerUserId: string): Promise<AlertView> {
  const row = await loadAlertRow(db, alertId);
  if (!row) {
    throw errors.alertNotFound();
  }
  const [view] = await toViews(db, [row], viewerUserId);
  if (!view) {
    throw errors.alertNotFound();
  }
  return view;
}

// ------------------------------------------------------------------
// Criação (idempotente e atômica)
// ------------------------------------------------------------------

async function findIdempotencyKey(db: Db, userId: string, key: string) {
  const [row] = await db
    .select({
      id: idempotencyKeys.id,
      requestHash: idempotencyKeys.requestHash,
      resourceId: idempotencyKeys.resourceId,
    })
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.userId, userId),
        eq(idempotencyKeys.scope, CREATE_ALERT_IDEMPOTENCY_SCOPE),
        eq(idempotencyKeys.key, key),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function replayAlert(
  db: Db,
  existing: { requestHash: string; resourceId: string | null },
  requestHash: string,
  userId: string,
): Promise<{ alert: AlertView; replayed: true }> {
  if (existing.requestHash !== requestHash) {
    throw errors.idempotencyKeyReused();
  }
  if (!existing.resourceId) {
    // A chave e o alerta são gravados na mesma transação; isto não deve ocorrer.
    throw new Error("Chave de idempotência sem recurso associado.");
  }
  return { alert: await loadAlertView(db, existing.resourceId, userId), replayed: true };
}

/**
 * Hash da intenção lógica da criação (idempotência).
 *
 * STANDARD mantém EXATAMENTE o payload canônico anterior ao SOS discreto
 * (`{ groupId, location }`): chaves gravadas antes da mudança continuam
 * casando no replay, e omitir o campo equivale a enviar STANDARD. DISCREET
 * entra no hash, então reutilizar a mesma chave trocando o modo é outra
 * intenção → IDEMPOTENCY_KEY_REUSED.
 */
export function createAlertRequestHash(
  groupId: string,
  location: CreateAlertInput["location"] | null,
  activationMode: AlertActivationMode,
): string {
  return activationMode === "STANDARD"
    ? hashRequestPayload({ groupId, location })
    : hashRequestPayload({ groupId, location, activationMode });
}

/**
 * Cria um alerta ACTIVE para o usuário no grupo informado.
 *
 * Garantias:
 * - membership verificada no backend (não-membro → GROUP_NOT_FOUND, anti-IDOR);
 * - idempotência persistente por (usuário, operação, chave): retry devolve o
 *   mesmo alerta sem criar um novo incidente, mesmo após reinício da API;
 * - um único alerta ACTIVE por (usuário, grupo), garantido por índice parcial;
 * - alerta, localização (opcional) e chave são gravados em uma única transação.
 *
 * Localização é opcional: a ausência de GPS nunca impede o pedido de ajuda.
 */
export interface CreateAlertOptions extends DomainActionOptions {
  /**
   * Escalonamento automático (ADR 0019). Ausente/nulo = recurso desligado:
   * nenhuma etapa é criada e o alerta se comporta exatamente como antes.
   */
  escalation?: { stepsSeconds: readonly [number, number, number] } | null;
}

export async function createAlert(
  db: Database,
  userId: string,
  input: CreateAlertInput,
  idempotencyKey: string,
  options: CreateAlertOptions = {},
): Promise<{ alert: AlertView; replayed: boolean }> {
  const location = input.location ?? null;
  const activationMode = input.activationMode ?? "STANDARD";
  const requestHash = createAlertRequestHash(input.groupId, location, activationMode);

  // 1. Autorização: o groupId do cliente só vale se houver membership.
  await requireMembership(db, input.groupId, userId);

  // 2. Retry da mesma intenção → devolve o alerta já criado.
  const existing = await findIdempotencyKey(db, userId, idempotencyKey);
  if (existing) {
    return replayAlert(db, existing, requestHash, userId);
  }

  // 3. Criação atômica. A chave é reservada primeiro: sob concorrência com a
  //    mesma chave, a segunda transação aguarda a primeira e falha por unicidade,
  //    caindo no replay abaixo. Se a criação falhar, a chave é desfeita junto.
  try {
    const alertId = await db.transaction(async (tx) => {
      await tx.insert(idempotencyKeys).values({
        userId,
        scope: CREATE_ALERT_IDEMPOTENCY_SCOPE,
        key: idempotencyKey,
        requestHash,
      });

      const [alert] = await tx
        .insert(emergencyAlerts)
        .values({
          groupId: input.groupId,
          createdByUserId: userId,
          status: "ACTIVE",
          activationMode,
        })
        .returning({ id: emergencyAlerts.id });
      if (!alert) {
        throw new Error("Falha ao criar alerta.");
      }

      if (location) {
        await tx.insert(alertLocations).values({
          alertId: alert.id,
          latitude: location.latitude,
          longitude: location.longitude,
          accuracy: location.accuracy ?? null,
          capturedAt: location.capturedAt ? new Date(location.capturedAt) : new Date(),
        });
      }

      await tx
        .update(idempotencyKeys)
        .set({ resourceId: alert.id })
        .where(
          and(
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.scope, CREATE_ALERT_IDEMPOTENCY_SCOPE),
            eq(idempotencyKeys.key, idempotencyKey),
          ),
        );

      // Phase 10: os efeitos entram na MESMA transação do alerta. Se o processo
      // cair logo após o COMMIT, push, realtime e auditoria continuam no banco
      // e o worker os entrega depois — em vez de sumirem com o processo.
      await enqueueAlertCreatedEffects(tx, {
        alertId: alert.id,
        groupId: input.groupId,
        actorUserId: userId,
        activationMode,
        requestId: options.requestId ?? null,
      });

      // Issue #82: estado inicial do encaminhamento, num SAVEPOINT — se falhar,
      // só ele é desfeito; o SOS segue e o handler grava o desfecho depois.
      await recordPendingNotificationStatus(tx, alert.id);

      // ADR 0019: as etapas nascem com o alerta, no MESMO COMMIT. Replay
      // idempotente não passa por aqui, então nunca reinicia a contagem.
      if (options.escalation) {
        await scheduleEscalation(tx, {
          alertId: alert.id,
          groupId: input.groupId,
          actorUserId: userId,
          stepsSeconds: options.escalation.stepsSeconds,
          requestId: options.requestId ?? null,
        });
      }

      return alert.id;
    });

    if (options.escalation) {
      sosEscalationStartedTotal.inc();
      options.escalation.stepsSeconds.forEach((_, index) =>
        sosEscalationStepsScheduledTotal.inc({ step: String(index + 1) }),
      );
    }

    return { alert: await loadAlertView(db, alertId, userId), replayed: false };
  } catch (error) {
    const constraint = uniqueViolationConstraint(error);
    if (constraint === ACTIVE_ALERT_UNIQUE_INDEX) {
      throw errors.alertAlreadyActive();
    }
    if (constraint === IDEMPOTENCY_KEY_UNIQUE_INDEX) {
      const winner = await findIdempotencyKey(db, userId, idempotencyKey);
      if (winner) {
        return replayAlert(db, winner, requestHash, userId);
      }
    }
    throw error;
  }
}

// ------------------------------------------------------------------
// Consulta
// ------------------------------------------------------------------

/** Lista alertas apenas dos grupos em que o usuário é membro. */
export async function listAlerts(
  db: Database,
  userId: string,
  status: AlertStatus,
): Promise<AlertView[]> {
  const rows = await db
    .select(alertSelection)
    .from(emergencyAlerts)
    .innerJoin(
      groupMemberships,
      and(
        eq(groupMemberships.groupId, emergencyAlerts.groupId),
        eq(groupMemberships.userId, userId),
      ),
    )
    .innerJoin(trustedGroups, eq(trustedGroups.id, emergencyAlerts.groupId))
    .innerJoin(users, eq(users.id, emergencyAlerts.createdByUserId))
    .where(eq(emergencyAlerts.status, status))
    .orderBy(desc(emergencyAlerts.activatedAt));

  return toViews(db, rows, userId);
}

/**
 * Detalhes do alerta para membros do grupo. Não-membros recebem
 * ALERT_NOT_FOUND (não revelamos a existência do recurso).
 */
export async function getAlert(db: Database, userId: string, alertId: string): Promise<AlertView> {
  const row = await loadAlertRow(db, alertId);
  if (!row) {
    throw errors.alertNotFound();
  }
  const role = await findMembershipRole(db, row.groupId, userId);
  if (!role) {
    throw errors.alertNotFound();
  }
  const [view] = await toViews(db, [row], userId);
  if (!view) {
    throw errors.alertNotFound();
  }
  return view;
}

// ------------------------------------------------------------------
// Ciclo de vida: ACTIVE -> RESOLVED | CANCELLED
// ------------------------------------------------------------------

export interface AlertTransitionResult {
  alert: AlertView;
  /** Sessão de localização ao vivo encerrada junto com o alerta (Phase 6), se havia. */
  stoppedLiveSessionId: string | null;
}

async function closeAlert(
  db: Database,
  userId: string,
  alertId: string,
  target: "RESOLVED" | "CANCELLED",
  options: DomainActionOptions,
): Promise<AlertTransitionResult> {
  const [alert] = await db
    .select({
      id: emergencyAlerts.id,
      groupId: emergencyAlerts.groupId,
      createdByUserId: emergencyAlerts.createdByUserId,
    })
    .from(emergencyAlerts)
    .where(eq(emergencyAlerts.id, alertId))
    .limit(1);

  if (!alert) {
    throw errors.alertNotFound();
  }
  // Externo ao grupo: 404 (anti-IDOR). Membro que não é o criador: 403.
  const role = await findMembershipRole(db, alert.groupId, userId);
  if (!role) {
    throw errors.alertNotFound();
  }
  if (alert.createdByUserId !== userId) {
    throw errors.forbidden();
  }

  // Compare-and-swap: só transita se ainda estiver ACTIVE. Em transição
  // inválida (já encerrado/cancelado) nada é alterado. A sessão de
  // localização ao vivo (Phase 6) é encerrada na MESMA transação: sem alerta
  // ativo não há compartilhamento, independentemente do app.
  const now = new Date();
  const stoppedLiveSessionId = await db.transaction(async (tx) => {
    const updated = await tx
      .update(emergencyAlerts)
      .set(
        target === "RESOLVED"
          ? { status: "RESOLVED", resolvedAt: now, updatedAt: now }
          : { status: "CANCELLED", cancelledAt: now, updatedAt: now },
      )
      .where(and(eq(emergencyAlerts.id, alertId), eq(emergencyAlerts.status, "ACTIVE")))
      .returning({ id: emergencyAlerts.id });

    if (updated.length === 0) {
      throw errors.invalidAlertTransition();
    }
    const stoppedSessionId = await stopActiveSessionForAlert(tx, alertId, now);
    // ADR 0020: sem alerta ativo não há status do aparelho; a amostra é apagada.
    await stopDeviceStatusForActivity(
      tx,
      { kind: "alert", id: alertId },
      { actorUserId: userId, requestId: options.requestId ?? null, now },
    );
    // ADR 0019: encerrar o alerta interrompe os reforços pendentes.
    await stopPendingEscalation(tx, {
      alertId,
      groupId: alert.groupId,
      reason: "STOPPED_CLOSED",
      actorUserId: userId,
      requestId: options.requestId ?? null,
    });

    // Phase 10: realtime e auditoria entram na MESMA transação da transição.
    // Só quem realmente executou a mudança enfileira os efeitos.
    await enqueueAlertTransitionEffects(tx, {
      alertId,
      groupId: alert.groupId,
      actorUserId: userId,
      transition: target,
      stoppedLiveSessionId: stoppedSessionId,
      requestId: options.requestId ?? null,
    });

    return stoppedSessionId;
  });

  return { alert: await loadAlertView(db, alertId, userId), stoppedLiveSessionId };
}

/** Somente o criador: ACTIVE -> RESOLVED (preenche `resolvedAt`). */
export function resolveAlert(
  db: Database,
  userId: string,
  alertId: string,
  options: DomainActionOptions = {},
): Promise<AlertTransitionResult> {
  return closeAlert(db, userId, alertId, "RESOLVED", options);
}

/** Somente o criador: ACTIVE -> CANCELLED (preenche `cancelledAt`). */
export function cancelAlert(
  db: Database,
  userId: string,
  alertId: string,
  options: DomainActionOptions = {},
): Promise<AlertTransitionResult> {
  return closeAlert(db, userId, alertId, "CANCELLED", options);
}
