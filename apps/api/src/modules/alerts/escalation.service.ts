import { and, asc, eq, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  alertAcknowledgements,
  alertEscalationSteps,
  emergencyAlerts,
  groupMemberships,
  users,
  type AlertEscalationStepStatus,
  type AlertStatus,
} from "../../infrastructure/database/schema.js";
import {
  safeLabel,
  sosEscalationStepDelaySeconds,
  sosEscalationStepsTotal,
} from "../../observability/metrics.js";
import { enqueueAudit, enqueueRealtime } from "../../outbox/effects.js";
import { enqueueOutboxEvent, type Transaction } from "../../outbox/outbox.service.js";
import { outboxEnqueuedTotal } from "../../observability/metrics.js";

/**
 * Escalonamento automático de SOS v1 (ADR 0019).
 *
 * Modelo: três linhas em `alert_escalation_steps` por alerta (etapas 1–3),
 * criadas na MESMA transação do alerta quando o recurso está ligado. O prazo
 * vive no banco; o scheduler só varre etapas PENDING vencidas.
 *
 * Garantias:
 * - **sem duplicata**: `UNIQUE (alert_id, step)` + `FOR UPDATE SKIP LOCKED` +
 *   transição condicional a partir de PENDING. Dois ticks ou duas instâncias
 *   nunca solicitam o mesmo reforço duas vezes;
 * - **confirmação vence**: confirmar, resolver ou cancelar interrompe as etapas
 *   PENDING na mesma transação da ação. Como o UPDATE espera o lock do
 *   scheduler, ou a etapa já foi solicitada (antes da confirmação) ou é
 *   interrompida — nunca as duas coisas;
 * - **sem rajada**: quando várias etapas do mesmo alerta venceram juntas
 *   (servidor fora do ar), só a mais recente é solicitada; as anteriores ficam
 *   SUPERSEDED;
 * - **revalidação**: antes de solicitar, o alerta precisa estar ACTIVE, sem
 *   confirmação humana e com ao menos um outro membro atual.
 */

/** Validade do push de reforço na outbox (retries só dentro desta janela). */
export const ESCALATION_PUSH_TTL_MS = 5 * 60 * 1000;

export type EscalationStopReason = Extract<
  AlertEscalationStepStatus,
  "STOPPED_ACKNOWLEDGED" | "STOPPED_CLOSED" | "STOPPED_NO_RECIPIENTS" | "STOPPED_DISABLED"
>;

/** Desfecho como rótulo de métrica (conjunto fechado). */
const OUTCOME_LABEL: Record<Exclude<AlertEscalationStepStatus, "PENDING">, string> = {
  REQUESTED: "requested",
  SUPERSEDED: "superseded",
  STOPPED_ACKNOWLEDGED: "acknowledged",
  STOPPED_CLOSED: "closed",
  STOPPED_NO_RECIPIENTS: "no_recipients",
  STOPPED_DISABLED: "disabled",
};

/** Motivo de interrupção como metadata de auditoria (allow-listed, curto). */
const REASON_LABEL: Record<EscalationStopReason, string> = {
  STOPPED_ACKNOWLEDGED: "acknowledged",
  STOPPED_CLOSED: "closed",
  STOPPED_NO_RECIPIENTS: "no_recipients",
  STOPPED_DISABLED: "disabled",
};

function recordStep(step: number, outcome: Exclude<AlertEscalationStepStatus, "PENDING">): void {
  sosEscalationStepsTotal.inc({ step: safeLabel(String(step)), outcome: OUTCOME_LABEL[outcome] });
}

// ------------------------------------------------------------------
// Programação (na criação do alerta)
// ------------------------------------------------------------------

/**
 * Programa as três etapas a partir do `now()` da transação — o mesmo instante
 * gravado em `emergency_alerts.activated_at` (default `now()` na mesma tx).
 */
export async function scheduleEscalation(
  tx: Transaction,
  input: {
    alertId: string;
    groupId: string;
    actorUserId: string;
    stepsSeconds: readonly [number, number, number];
    requestId?: string | null;
  },
): Promise<void> {
  await tx.insert(alertEscalationSteps).values(
    input.stepsSeconds.map((seconds, index) => ({
      alertId: input.alertId,
      step: index + 1,
      dueAt: sql`now() + make_interval(secs => ${seconds})`,
    })),
  );
  await enqueueAudit(tx, "AUDIT_ALERT_ESCALATION_STARTED", {
    aggregateType: "ALERT",
    aggregateId: input.alertId,
    groupId: input.groupId,
    actorUserId: input.actorUserId,
    targetType: "ALERT",
    targetId: input.alertId,
    requestId: input.requestId ?? null,
  });
}

// ------------------------------------------------------------------
// Interrupção (confirmação, encerramento)
// ------------------------------------------------------------------

/**
 * Interrompe todas as etapas PENDING do alerta. Chamado na transação da
 * confirmação humana ou do encerramento. Sem etapas pendentes (recurso
 * desligado, alerta antigo, já interrompido) não faz nada.
 */
export async function stopPendingEscalation(
  tx: Transaction,
  input: {
    alertId: string;
    groupId: string;
    reason: EscalationStopReason;
    actorUserId: string | null;
    requestId?: string | null;
  },
): Promise<number> {
  const now = new Date();
  const stopped = await tx
    .update(alertEscalationSteps)
    .set({ status: input.reason, processedAt: now, updatedAt: now })
    .where(
      and(
        eq(alertEscalationSteps.alertId, input.alertId),
        eq(alertEscalationSteps.status, "PENDING"),
      ),
    )
    .returning({ step: alertEscalationSteps.step });

  if (stopped.length === 0) return 0;
  for (const row of stopped) recordStep(row.step, input.reason);

  await enqueueRealtime(tx, "REALTIME_ALERT_ESCALATION_UPDATED", {
    aggregateType: "ALERT",
    aggregateId: input.alertId,
    groupId: input.groupId,
    requestId: input.requestId ?? null,
    payload: { alertId: input.alertId, groupId: input.groupId },
  });
  await enqueueAudit(tx, "AUDIT_ALERT_ESCALATION_STOPPED", {
    aggregateType: "ALERT",
    aggregateId: input.alertId,
    groupId: input.groupId,
    actorUserId: input.actorUserId,
    targetType: "ALERT",
    targetId: input.alertId,
    metadata: { reason: REASON_LABEL[input.reason], stepsStopped: stopped.length },
    requestId: input.requestId ?? null,
  });
  return stopped.length;
}

// ------------------------------------------------------------------
// Elegibilidade (usada pelo scheduler e pelo handler de push)
// ------------------------------------------------------------------

type Db = Database | Transaction;

/**
 * Existe confirmação humana de um membro ATUAL que não é o criador? O
 * "visto" automático não preenche `confirmed_at`, então não conta.
 */
export async function hasHumanConfirmation(
  db: Db,
  alertId: string,
  groupId: string,
  creatorUserId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: alertAcknowledgements.id })
    .from(alertAcknowledgements)
    .innerJoin(
      groupMemberships,
      and(
        eq(groupMemberships.groupId, groupId),
        eq(groupMemberships.userId, alertAcknowledgements.userId),
      ),
    )
    .where(
      and(
        eq(alertAcknowledgements.alertId, alertId),
        isNotNull(alertAcknowledgements.confirmedAt),
        ne(alertAcknowledgements.userId, creatorUserId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function hasOtherCurrentMembers(
  db: Db,
  groupId: string,
  creatorUserId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ userId: groupMemberships.userId })
    .from(groupMemberships)
    .where(and(eq(groupMemberships.groupId, groupId), ne(groupMemberships.userId, creatorUserId)))
    .limit(1);
  return row !== undefined;
}

/**
 * Revalidação na hora da ENTREGA do push (o handler da outbox chama isto): o
 * alerta continua ACTIVE e sem confirmação humana? Se não, o reforço já
 * enfileirado é descartado sem enviar.
 */
export async function isEscalationStillWanted(db: Database, alertId: string): Promise<boolean> {
  const [alert] = await db
    .select({
      status: emergencyAlerts.status,
      groupId: emergencyAlerts.groupId,
      createdByUserId: emergencyAlerts.createdByUserId,
    })
    .from(emergencyAlerts)
    .where(eq(emergencyAlerts.id, alertId))
    .limit(1);
  if (!alert || alert.status !== "ACTIVE") return false;
  return !(await hasHumanConfirmation(db, alertId, alert.groupId, alert.createdByUserId));
}

// ------------------------------------------------------------------
// Processamento das etapas vencidas (scheduler)
// ------------------------------------------------------------------

export interface ProcessedEscalation {
  alertId: string;
  groupId: string | null;
  /** Etapa solicitada, quando houve reforço. */
  requestedStep: number | null;
  outcome: Exclude<AlertEscalationStepStatus, "PENDING">;
  /** Quantas etapas este processamento finalizou (inclui SUPERSEDED). */
  stepsFinalized: number;
}

export interface ProcessEscalationOptions {
  enabled: boolean;
}

/**
 * Processa um lote de ALERTAS com etapas vencidas, em UMA transação.
 *
 * A unidade de trabalho é o alerta, não a linha: o lote escolhe alertas e, para
 * cada um, trava a linha do alerta (`FOR UPDATE SKIP LOCKED`) e depois TODAS
 * as suas etapas vencidas. Assim a regra anti-rajada vale mesmo com backlog
 * maior que o lote — as etapas de um alerta nunca se dividem entre lotes.
 * Alerta travado por outro processamento (outro tick, outra instância, ou um
 * resolve/cancel em andamento) é pulado; o próximo tick o pega.
 *
 * Ordem de locks: alerta → etapas. Resolve/cancel seguem a mesma ordem, e a
 * confirmação trava só etapas — sem ciclo, sem deadlock.
 */
export async function processDueEscalationSteps(
  db: Database,
  now: Date,
  batchSize: number,
  options: ProcessEscalationOptions,
): Promise<ProcessedEscalation[]> {
  const dueFilter = and(
    eq(alertEscalationSteps.status, "PENDING"),
    lte(alertEscalationSteps.dueAt, now),
  );
  return db.transaction(async (tx) => {
    const firstDue = sql<Date>`min(${alertEscalationSteps.dueAt})`;
    const candidates = await tx
      .select({ alertId: alertEscalationSteps.alertId })
      .from(alertEscalationSteps)
      .where(dueFilter)
      .groupBy(alertEscalationSteps.alertId)
      .orderBy(asc(firstDue))
      .limit(batchSize);

    const results: ProcessedEscalation[] = [];
    for (const { alertId } of candidates) {
      const [alert] = await tx
        .select({
          status: emergencyAlerts.status,
          groupId: emergencyAlerts.groupId,
          createdByUserId: emergencyAlerts.createdByUserId,
        })
        .from(emergencyAlerts)
        .where(eq(emergencyAlerts.id, alertId))
        .for("update", { skipLocked: true });
      if (!alert) continue; // em uso por outro processamento: próximo tick

      // Todas as etapas vencidas do alerta, não só as que couberam no lote.
      const steps = await tx
        .select({
          id: alertEscalationSteps.id,
          step: alertEscalationSteps.step,
          dueAt: alertEscalationSteps.dueAt,
        })
        .from(alertEscalationSteps)
        .where(and(eq(alertEscalationSteps.alertId, alertId), dueFilter))
        .orderBy(asc(alertEscalationSteps.step))
        .for("update");
      if (steps.length === 0) continue; // outro processamento já tratou

      for (const step of steps) {
        sosEscalationStepDelaySeconds.observe(
          Math.max(0, (now.getTime() - step.dueAt.getTime()) / 1000),
        );
      }
      results.push(await processAlertSteps(tx, alertId, alert, steps, now, options));
    }
    return results;
  });
}

async function finalize(
  tx: Transaction,
  ids: string[],
  status: Exclude<AlertEscalationStepStatus, "PENDING">,
  now: Date,
): Promise<number> {
  if (ids.length === 0) return 0;
  const updated = await tx
    .update(alertEscalationSteps)
    .set({ status, processedAt: now, updatedAt: now })
    .where(and(inArray(alertEscalationSteps.id, ids), eq(alertEscalationSteps.status, "PENDING")))
    .returning({ step: alertEscalationSteps.step });
  for (const row of updated) recordStep(row.step, status);
  return updated.length;
}

async function processAlertSteps(
  tx: Transaction,
  alertId: string,
  alert: { status: AlertStatus; groupId: string; createdByUserId: string },
  dueSteps: Array<{ id: string; step: number }>,
  now: Date,
  options: ProcessEscalationOptions,
): Promise<ProcessedEscalation> {
  const dueIds = dueSteps.map((s) => s.id);

  // Interrompe as etapas do alerta (vencidas e, quando o motivo é definitivo,
  // também as futuras) e registra o motivo uma única vez.
  const stop = async (reason: EscalationStopReason, includeFuture: boolean) => {
    let finalized = 0;
    if (includeFuture) {
      // Encerra TODAS as PENDING do alerta (as vencidas já estão travadas por
      // esta transação), com um único evento de auditoria e de realtime.
      finalized = await stopPendingEscalation(tx, {
        alertId,
        groupId: alert.groupId,
        reason,
        actorUserId: null,
      });
    } else if ((finalized = await finalize(tx, dueIds, reason, now)) > 0) {
      // Mesmo aviso que stopPendingEscalation publica: sem ele, uma tela aberta
      // continuaria mostrando "aguardando" (o app não faz polling).
      await enqueueRealtime(tx, "REALTIME_ALERT_ESCALATION_UPDATED", {
        aggregateType: "ALERT",
        aggregateId: alertId,
        groupId: alert.groupId,
        payload: { alertId, groupId: alert.groupId },
      });
      await enqueueAudit(tx, "AUDIT_ALERT_ESCALATION_STOPPED", {
        aggregateType: "ALERT",
        aggregateId: alertId,
        groupId: alert.groupId,
        actorUserId: null,
        targetType: "ALERT",
        targetId: alertId,
        metadata: { reason: REASON_LABEL[reason], stepsStopped: finalized },
      });
    }
    return {
      alertId,
      groupId: alert.groupId,
      requestedStep: null,
      outcome: reason,
      stepsFinalized: finalized,
    } satisfies ProcessedEscalation;
  };

  // Desligado: as etapas que vencem são encerradas sem envio. As futuras
  // continuam PENDING e seguem a configuração vigente quando vencerem.
  if (!options.enabled) return stop("STOPPED_DISABLED", false);
  if (alert.status !== "ACTIVE") return stop("STOPPED_CLOSED", true);
  if (await hasHumanConfirmation(tx, alertId, alert.groupId, alert.createdByUserId)) {
    return stop("STOPPED_ACKNOWLEDGED", true);
  }
  if (!(await hasOtherCurrentMembers(tx, alert.groupId, alert.createdByUserId))) {
    return stop("STOPPED_NO_RECIPIENTS", true);
  }

  // Só a etapa vencida mais recente é solicitada; as anteriores são puladas.
  const latest = dueSteps[dueSteps.length - 1]!;
  const superseded = dueSteps.slice(0, -1).map((s) => s.id);
  let finalized = await finalize(tx, superseded, "SUPERSEDED", now);
  const requested = await finalize(tx, [latest.id], "REQUESTED", now);
  finalized += requested;
  if (requested === 0) {
    return {
      alertId,
      groupId: alert.groupId,
      requestedStep: null,
      outcome: "SUPERSEDED",
      stepsFinalized: finalized,
    };
  }

  // Push, realtime e auditoria no MESMO COMMIT da transição (outbox).
  await enqueueOutboxEvent(tx, {
    eventType: "PUSH_ALERT_ESCALATION",
    aggregateType: "ALERT",
    aggregateId: alertId,
    groupId: alert.groupId,
    // Reforço atrasado demais deixa de fazer sentido: a próxima etapa (ou o
    // alerta já visível no app) cobre o caso. 5 min, em vez dos 20 do push.
    ttlMs: ESCALATION_PUSH_TTL_MS,
    payload: {
      actorUserId: alert.createdByUserId,
      groupId: alert.groupId,
      resourceId: alertId,
      escalationStep: latest.step,
    },
  });
  outboxEnqueuedTotal.inc({ event_type: "PUSH_ALERT_ESCALATION" });
  await enqueueRealtime(tx, "REALTIME_ALERT_ESCALATION_UPDATED", {
    aggregateType: "ALERT",
    aggregateId: alertId,
    groupId: alert.groupId,
    payload: { alertId, groupId: alert.groupId },
  });
  await enqueueAudit(tx, "AUDIT_ALERT_ESCALATION_STEP_REQUESTED", {
    aggregateType: "ALERT",
    aggregateId: alertId,
    groupId: alert.groupId,
    actorUserId: null,
    targetType: "ALERT",
    targetId: alertId,
    metadata: { step: latest.step },
  });

  return {
    alertId,
    groupId: alert.groupId,
    requestedStep: latest.step,
    outcome: "REQUESTED",
    stepsFinalized: finalized,
  };
}

// ------------------------------------------------------------------
// Visão para a API (o app NÃO deduz estados de temporizadores locais)
// ------------------------------------------------------------------

export type EscalationStatus =
  "WAITING_CONFIRMATION" | "REINFORCEMENT_REQUESTED" | "CONFIRMED" | "STOPPED" | "CLOSED";

export interface EscalationView {
  status: EscalationStatus;
  /** Reforços SOLICITADOS ao provedor de push — não é entrega comprovada. */
  reinforcementsRequested: number;
  lastRequestedAt: string | null;
  /** Primeira confirmação humana de um membro (não o "visto" automático). */
  confirmation: { user: { id: string; name: string }; confirmedAt: string } | null;
}

/**
 * Monta a visão do escalonamento para cada alerta que TEM etapas. Alertas sem
 * etapas (recurso desligado na criação, alertas antigos) ficam fora do mapa e
 * a API devolve `escalation: null` — comportamento idêntico ao anterior.
 */
export async function loadEscalationViews(
  db: Db,
  alerts: Array<{ id: string; status: AlertStatus; createdById: string }>,
): Promise<Map<string, EscalationView>> {
  const views = new Map<string, EscalationView>();
  if (alerts.length === 0) return views;
  const ids = alerts.map((a) => a.id);

  const steps = await db
    .select({
      alertId: alertEscalationSteps.alertId,
      status: alertEscalationSteps.status,
      processedAt: alertEscalationSteps.processedAt,
    })
    .from(alertEscalationSteps)
    .where(inArray(alertEscalationSteps.alertId, ids));
  if (steps.length === 0) return views;

  const confirmations = await db
    .select({
      alertId: alertAcknowledgements.alertId,
      userId: users.id,
      userName: users.name,
      confirmedAt: alertAcknowledgements.confirmedAt,
    })
    .from(alertAcknowledgements)
    .innerJoin(users, eq(users.id, alertAcknowledgements.userId))
    .where(
      and(
        inArray(alertAcknowledgements.alertId, ids),
        isNotNull(alertAcknowledgements.confirmedAt),
      ),
    )
    .orderBy(asc(alertAcknowledgements.confirmedAt));

  for (const alert of alerts) {
    const own = steps.filter((s) => s.alertId === alert.id);
    if (own.length === 0) continue;
    const requested = own.filter((s) => s.status === "REQUESTED");
    const lastRequestedAt = requested
      .map((s) => s.processedAt?.getTime() ?? 0)
      .reduce((max, value) => Math.max(max, value), 0);
    const confirmation = confirmations.find(
      (c) => c.alertId === alert.id && c.userId !== alert.createdById,
    );
    const hasPending = own.some((s) => s.status === "PENDING");

    let status: EscalationStatus;
    if (alert.status !== "ACTIVE") status = "CLOSED";
    else if (confirmation) status = "CONFIRMED";
    else if (requested.length > 0) status = "REINFORCEMENT_REQUESTED";
    else if (hasPending) status = "WAITING_CONFIRMATION";
    else status = "STOPPED";

    views.set(alert.id, {
      status,
      reinforcementsRequested: requested.length,
      lastRequestedAt: lastRequestedAt > 0 ? new Date(lastRequestedAt).toISOString() : null,
      confirmation: confirmation
        ? {
            user: { id: confirmation.userId, name: confirmation.userName },
            confirmedAt: confirmation.confirmedAt!.toISOString(),
          }
        : null,
    });
  }
  return views;
}
