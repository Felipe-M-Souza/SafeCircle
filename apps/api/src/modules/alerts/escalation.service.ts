import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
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
  sosEscalationDeliveryTotal,
  sosEscalationReconciledTotal,
  sosEscalationStepDelaySeconds,
  sosEscalationStepsTotal,
  sosEscalationUnreconciledOldestAge,
  sosEscalationUnreconciledSteps,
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

/** Por que um reforço já enfileirado NÃO é repassado ao provedor. */
export type EscalationDiscardReason =
  | "disabled"
  | "closed"
  | "acknowledged"
  | "superseded"
  | "already_dispatched"
  | "already_finalized"
  | "no_devices"
  | "expired"
  | "dead";

export type EscalationDeliveryDecision =
  | { send: true }
  | {
      send: false;
      reason: Exclude<EscalationDiscardReason, "no_devices" | "expired" | "dead">;
    };

/**
 * Decisão na hora da ENTREGA do push de reforço (handler da outbox).
 *
 * A outbox entrega cada evento de forma independente e com retry. Se a ENTREGA
 * parou (worker fora, provedor fora) enquanto o scheduler seguiu, as etapas 1,
 * 2 e 3 ficam todas na fila; sem esta checagem, a volta da entrega dispararia
 * os três reforços em sequência. Por isso só é repassada a etapa SOLICITADA
 * MAIS RECENTE do alerta — e só se o recurso continua ligado, o alerta ACTIVE,
 * sem confirmação humana e esta etapa ainda não repassada.
 *
 * Não afeta o push original do SOS nem os retries da etapa vigente.
 */
export async function decideEscalationDelivery(
  db: Database,
  alertId: string,
  step: number,
  enabled: boolean,
): Promise<EscalationDeliveryDecision> {
  if (!enabled) return { send: false, reason: "disabled" };

  const [alert] = await db
    .select({
      status: emergencyAlerts.status,
      groupId: emergencyAlerts.groupId,
      createdByUserId: emergencyAlerts.createdByUserId,
    })
    .from(emergencyAlerts)
    .where(eq(emergencyAlerts.id, alertId))
    .limit(1);
  if (!alert || alert.status !== "ACTIVE") return { send: false, reason: "closed" };
  if (await hasHumanConfirmation(db, alertId, alert.groupId, alert.createdByUserId)) {
    return { send: false, reason: "acknowledged" };
  }

  const steps = await db
    .select({
      step: alertEscalationSteps.step,
      dispatchedAt: alertEscalationSteps.dispatchedAt,
      discardedAt: alertEscalationSteps.discardedAt,
    })
    .from(alertEscalationSteps)
    .where(
      and(eq(alertEscalationSteps.alertId, alertId), eq(alertEscalationSteps.status, "REQUESTED")),
    );
  const latest = steps.reduce((max, row) => Math.max(max, row.step), 0);
  if (step < latest) return { send: false, reason: "superseded" };
  // Retry depois de um envio que já deu certo (ex.: queda antes de marcar o
  // evento como processado): não repete o mesmo reforço.
  if (steps.some((row) => row.step === step && row.dispatchedAt !== null)) {
    return { send: false, reason: "already_dispatched" };
  }
  // Já descartada antes (ex.: expirou ou foi para DEAD e alguém a reprocessou
  // à mão): o desfecho é final, não reenvia um reforço velho.
  if (steps.some((row) => row.step === step && row.discardedAt !== null)) {
    return { send: false, reason: "already_finalized" };
  }
  return { send: true };
}

/**
 * Registra o desfecho da entrega da etapa (só IDs e horários) e, se algo mudou,
 * avisa os apps por realtime NA MESMA TRANSAÇÃO: a tela não faz polling, e o
 * repasse costuma terminar depois do evento realtime do scheduler — sem este
 * aviso ela ficaria em "na fila" mesmo com o reforço já repassado.
 *
 * Devolve `true` só se ESTA chamada gravou o desfecho (update condicional):
 * quem perdeu a corrida (outro worker, a reconciliação) não repete efeitos.
 */
export async function markEscalationDelivery(
  db: Database,
  alertId: string,
  groupId: string,
  step: number,
  outcome: "dispatched" | "discarded",
  now: Date = new Date(),
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(alertEscalationSteps)
      .set(
        outcome === "dispatched"
          ? { dispatchedAt: now, updatedAt: now }
          : { discardedAt: now, updatedAt: now },
      )
      .where(
        and(
          eq(alertEscalationSteps.alertId, alertId),
          eq(alertEscalationSteps.step, step),
          eq(alertEscalationSteps.status, "REQUESTED"),
          isNull(alertEscalationSteps.dispatchedAt),
          isNull(alertEscalationSteps.discardedAt),
        ),
      )
      .returning({ id: alertEscalationSteps.id });
    if (updated.length === 0) return false;
    await enqueueRealtime(tx, "REALTIME_ALERT_ESCALATION_UPDATED", {
      aggregateType: "ALERT",
      aggregateId: alertId,
      groupId,
      payload: { alertId, groupId },
    });
    return true;
  });
}

// ------------------------------------------------------------------
// Reconciliação de reforços encerrados sem desfecho (issue #62)
// ------------------------------------------------------------------

/**
 * Carência depois do encerramento do evento na outbox antes de reconciliar: o
 * próprio worker grava o descarte logo após expirar/DEAD, e a reconciliação
 * não deve disputar esse caminho normal (só cobre quando ele falhou).
 */
export const ESCALATION_RECONCILE_GRACE_MS = 30_000;
/** Lotes por execução: limita o trabalho de um tick mesmo com backlog grande. */
export const ESCALATION_RECONCILE_MAX_BATCHES = 5;

export interface ReconciledEscalation {
  alertId: string;
  groupId: string;
  step: number;
  /** Como o evento da outbox terminou: expirou (PROCESSED sem entrega) ou DEAD. */
  reason: "expired" | "dead";
}

/**
 * Corrige etapas REQUESTED sem desfecho cujo push de reforço está
 * COMPROVADAMENTE encerrado na outbox — o caso em que o finalizador do worker
 * (`finalizeUndeliveredOutboxEvent`) falhou, por exemplo com o banco fora.
 *
 * Prova de encerramento: o próprio evento `PUSH_ALERT_ESCALATION` da etapa,
 * em DEAD ou PROCESSED, há mais de `graceMs`. PROCESSED com a etapa sem
 * desfecho só acontece por expiração: todo caminho de sucesso do handler grava
 * `dispatched_at`/`discarded_at` ANTES de o evento virar PROCESSED.
 * Evento AUSENTE não prova nada (pode ter sido apagado pela retenção, 30/90
 * dias): a etapa fica como está e aparece no gauge de inconsistências.
 *
 * Concorrência — trava a etapa e o evento (`FOR UPDATE ... SKIP LOCKED`) e só
 * então grava o descarte com update condicional:
 * - worker gravando o mesmo descarte: um dos dois grava; o outro não vê linha;
 * - `outbox:retry-dead` em andamento: espera este commit (ou, se veio antes,
 *   o evento já não está em DEAD e sai da consulta). Depois, o handler vê a
 *   etapa descartada (`already_finalized`) e não reenvia — a etapa não é
 *   ressuscitada;
 * - evento PENDING/PROCESSING (retry legítimo, lease válido) nunca é tocado.
 * Nunca espera lock (SKIP LOCKED) e não trava o alerta: sem ciclo com a ordem
 * alerta → etapas do scheduler e do encerramento.
 *
 * Não cria etapa, não enfileira push e independe da flag: só regulariza o
 * estado e avisa os apps (realtime pela outbox, no mesmo commit).
 */
export async function reconcileUndeliveredEscalations(
  db: Database,
  now: Date,
  batchSize: number,
  graceMs: number = ESCALATION_RECONCILE_GRACE_MS,
): Promise<ReconciledEscalation[]> {
  const cutoff = new Date(now.getTime() - graceMs).toISOString();
  const reconciled: ReconciledEscalation[] = [];
  for (let batch = 0; batch < ESCALATION_RECONCILE_MAX_BATCHES; batch += 1) {
    const rows = await db.transaction(async (tx) => {
      // Etapa do payload: mesmo default do handler (`escalationStep ?? 3`);
      // valor não numérico não casa com etapa nenhuma (nunca quebra a consulta).
      const candidates = await tx.execute<{
        step_id: string;
        alert_id: string;
        step: number;
        group_id: string;
        outbox_status: "DEAD" | "PROCESSED";
      }>(sql`
        SELECT s.id AS step_id, s.alert_id, s.step, a.group_id, o.status AS outbox_status
          FROM ${alertEscalationSteps} s
          JOIN ${emergencyAlerts} a ON a.id = s.alert_id
          JOIN outbox_events o
            ON o.event_type = 'PUSH_ALERT_ESCALATION'
           AND o.aggregate_id = s.alert_id
           AND CASE WHEN o.payload ? 'escalationStep'
                    THEN CASE WHEN (o.payload->>'escalationStep') ~ '^[0-9]{1,2}$'
                              THEN (o.payload->>'escalationStep')::int END
                    ELSE 3 END = s.step
         WHERE s.status = 'REQUESTED'
           AND s.dispatched_at IS NULL
           AND s.discarded_at IS NULL
           AND (
             (o.status = 'DEAD' AND o.dead_lettered_at <= ${cutoff}::timestamptz)
             OR (o.status = 'PROCESSED' AND o.processed_at <= ${cutoff}::timestamptz)
           )
         ORDER BY s.processed_at ASC, s.id ASC
         LIMIT ${batchSize}
         FOR UPDATE OF s, o SKIP LOCKED
      `);
      const list = [...candidates];
      if (list.length === 0) return [];

      const updated = await tx
        .update(alertEscalationSteps)
        .set({ discardedAt: now, updatedAt: now })
        .where(
          and(
            inArray(
              alertEscalationSteps.id,
              list.map((row) => row.step_id),
            ),
            eq(alertEscalationSteps.status, "REQUESTED"),
            isNull(alertEscalationSteps.dispatchedAt),
            isNull(alertEscalationSteps.discardedAt),
          ),
        )
        .returning({ id: alertEscalationSteps.id });
      const done = new Set(updated.map((row) => row.id));
      const fixed = list.filter((row) => done.has(row.step_id));

      // Um aviso por alerta (o app recarrega o acompanhamento inteiro).
      const alerts = new Map(fixed.map((row) => [row.alert_id, row.group_id]));
      for (const [alertId, groupId] of alerts) {
        await enqueueRealtime(tx, "REALTIME_ALERT_ESCALATION_UPDATED", {
          aggregateType: "ALERT",
          aggregateId: alertId,
          groupId,
          payload: { alertId, groupId },
        });
      }
      return fixed.map((row): ReconciledEscalation => ({
        alertId: row.alert_id,
        groupId: row.group_id,
        step: Number(row.step),
        reason: row.outbox_status === "DEAD" ? "dead" : "expired",
      }));
    });
    // Métricas só depois do COMMIT e só para o que ESTA execução gravou.
    for (const row of rows) {
      sosEscalationDeliveryTotal.inc({ result: row.reason });
      sosEscalationReconciledTotal.inc({ reason: row.reason });
    }
    reconciled.push(...rows);
    if (rows.length < batchSize) break;
  }
  return reconciled;
}

/**
 * Etapas REQUESTED ainda sem desfecho muito depois da validade do push
 * (TTL + carência): inconsistências que a reconciliação não conseguiu provar
 * (evento apagado pela retenção ou preso fora de DEAD/PROCESSED). Uma consulta
 * agregada; alimenta os gauges a cada execução da reconciliação.
 */
export async function refreshUnreconciledGauge(db: Database, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - ESCALATION_PUSH_TTL_MS - ESCALATION_RECONCILE_GRACE_MS);
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      oldest: sql<Date | null>`min(${alertEscalationSteps.processedAt})`,
    })
    .from(alertEscalationSteps)
    .where(
      and(
        eq(alertEscalationSteps.status, "REQUESTED"),
        isNull(alertEscalationSteps.dispatchedAt),
        isNull(alertEscalationSteps.discardedAt),
        lte(alertEscalationSteps.processedAt, cutoff),
      ),
    );
  const total = Number(row?.total ?? 0);
  sosEscalationUnreconciledSteps.set(total);
  sosEscalationUnreconciledOldestAge.set(
    row?.oldest
      ? Math.max(0, Math.round((now.getTime() - new Date(row.oldest).getTime()) / 1000))
      : 0,
  );
  return total;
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
  // Ligado: só etapas vencidas. Desligado: TODAS as pendentes, vencidas ou não
  // — a desativação encerra o escalonamento dos alertas em andamento, e uma
  // reativação posterior não ressuscita essas etapas.
  const dueFilter = options.enabled
    ? and(eq(alertEscalationSteps.status, "PENDING"), lte(alertEscalationSteps.dueAt, now))
    : eq(alertEscalationSteps.status, "PENDING");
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

      // Atraso só faz sentido para etapas vencidas (desligado inclui futuras).
      for (const step of options.enabled ? steps : []) {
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

  // Desligado: encerra sem envio todas as etapas pendentes do alerta.
  if (!options.enabled) return stop("STOPPED_DISABLED", true);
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

/**
 * Estado do acompanhamento, do mais forte para o mais fraco. Três níveis que
 * NUNCA se confundem (ADR 0019):
 * - REINFORCEMENT_QUEUED: reforço enfileirado na outbox, ainda não repassado;
 * - REINFORCEMENT_DISPATCHED: repassado ao provedor de push (aceito para ao
 *   menos um aparelho) — não é entrega nem leitura comprovada;
 * - CONFIRMED: confirmação humana de um membro.
 */
export type EscalationStatus =
  | "WAITING_CONFIRMATION"
  | "REINFORCEMENT_QUEUED"
  | "REINFORCEMENT_DISPATCHED"
  | "CONFIRMED"
  | "STOPPED"
  | "CLOSED";

export interface EscalationView {
  status: EscalationStatus;
  /** Reforços na fila de envio, dentro da validade (ainda podem sair). */
  reinforcementsQueued: number;
  /** Reforços repassados ao provedor de push — NÃO é entrega comprovada. */
  reinforcementsDispatched: number;
  lastDispatchedAt: string | null;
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
  now: Date = new Date(),
): Promise<Map<string, EscalationView>> {
  const views = new Map<string, EscalationView>();
  if (alerts.length === 0) return views;
  const ids = alerts.map((a) => a.id);

  const steps = await db
    .select({
      alertId: alertEscalationSteps.alertId,
      status: alertEscalationSteps.status,
      processedAt: alertEscalationSteps.processedAt,
      dispatchedAt: alertEscalationSteps.dispatchedAt,
      discardedAt: alertEscalationSteps.discardedAt,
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

  const queueCutoff = now.getTime() - ESCALATION_PUSH_TTL_MS;
  for (const alert of alerts) {
    const own = steps.filter((s) => s.alertId === alert.id);
    if (own.length === 0) continue;
    const dispatched = own.filter((s) => s.dispatchedAt !== null);
    // Na fila = solicitado, sem desfecho de entrega e ainda dentro da validade
    // do push (depois disso a outbox o expira e ele não sai mais).
    const queued = own.filter(
      (s) =>
        s.status === "REQUESTED" &&
        s.dispatchedAt === null &&
        s.discardedAt === null &&
        (s.processedAt?.getTime() ?? 0) > queueCutoff,
    );
    const lastDispatchedAt = dispatched
      .map((s) => s.dispatchedAt!.getTime())
      .reduce((max, value) => Math.max(max, value), 0);
    const confirmation = confirmations.find(
      (c) => c.alertId === alert.id && c.userId !== alert.createdById,
    );
    const hasPending = own.some((s) => s.status === "PENDING");

    let status: EscalationStatus;
    if (alert.status !== "ACTIVE") status = "CLOSED";
    else if (confirmation) status = "CONFIRMED";
    else if (dispatched.length > 0) status = "REINFORCEMENT_DISPATCHED";
    else if (queued.length > 0) status = "REINFORCEMENT_QUEUED";
    else if (hasPending) status = "WAITING_CONFIRMATION";
    else status = "STOPPED";

    views.set(alert.id, {
      status,
      reinforcementsQueued: alert.status === "ACTIVE" && !confirmation ? queued.length : 0,
      reinforcementsDispatched: dispatched.length,
      lastDispatchedAt: lastDispatchedAt > 0 ? new Date(lastDispatchedAt).toISOString() : null,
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
