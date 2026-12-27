import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../../infrastructure/database/client.js";
import {
  DEFAULT_SCHEDULER_BATCH_SIZE,
  OverdueScheduler,
  type Clock,
} from "../../shared/overdue-scheduler.js";
import {
  processDueEscalationSteps,
  reconcileUndeliveredEscalations,
  refreshUnreconciledGauge,
  type ProcessedEscalation,
  type ReconciledEscalation,
} from "./escalation.service.js";

/**
 * Scheduler do escalonamento de SOS (ADR 0019): polling sobre o PostgreSQL,
 * reaproveitando o motor genérico {@link OverdueScheduler}.
 *
 * Restart da API ou do worker não perde nada: as etapas e seus prazos vivem
 * no banco, e o próximo tick processa o que venceu enquanto o processo estava
 * fora (com a regra anti-rajada do serviço).
 */
export interface EscalationSchedulerOptions {
  db: Database;
  log: FastifyBaseLogger;
  /** Lido a cada tick: desligar não exige reiniciar para parar novos reforços. */
  isEnabled: () => boolean;
  onProcessed?: (item: ProcessedEscalation) => Promise<void> | void;
  intervalMs?: number;
  batchSize?: number;
  now?: Clock;
}

export const DEFAULT_ESCALATION_POLL_INTERVAL_MS = 5_000;

export class EscalationScheduler extends OverdueScheduler<ProcessedEscalation> {
  constructor(options: EscalationSchedulerOptions) {
    super({
      log: options.log,
      findOverdue: (now, batchSize) =>
        processDueEscalationSteps(options.db, now, batchSize, { enabled: options.isEnabled() }),
      onOverdue: options.onProcessed ?? (() => undefined),
      describe: (item) => ({ alertId: item.alertId, outcome: item.outcome }),
      label: "escalonamento de SOS",
      metricName: "sos_escalation",
      intervalMs: options.intervalMs ?? DEFAULT_ESCALATION_POLL_INTERVAL_MS,
      batchSize: options.batchSize ?? DEFAULT_SCHEDULER_BATCH_SIZE,
      now: options.now,
    });
  }
}

export interface EscalationReconcilerOptions {
  db: Database;
  log: FastifyBaseLogger;
  onReconciled?: (item: ReconciledEscalation) => Promise<void> | void;
  intervalMs?: number;
  batchSize?: number;
  /** Carência após o encerramento do evento (padrão: 30 s). */
  graceMs?: number;
  now?: Clock;
}

export const DEFAULT_ESCALATION_RECONCILE_INTERVAL_MS = 60_000;

/**
 * Reconciliação periódica do escalonamento (issue #62), sobre o mesmo motor
 * {@link OverdueScheduler}: regulariza etapas cujo push já foi encerrado na
 * outbox (expirado ou DEAD) sem que o descarte tenha sido gravado. Roda com o
 * recurso ligado OU desligado — ela não envia nada, só corrige o estado.
 * Estado vive no banco: reiniciar a API não perde nada, e uma falha de banco
 * num tick é retentada no próximo.
 */
export class EscalationReconciler extends OverdueScheduler<ReconciledEscalation> {
  constructor(options: EscalationReconcilerOptions) {
    super({
      log: options.log,
      findOverdue: async (now, batchSize) => {
        const fixed = await reconcileUndeliveredEscalations(
          options.db,
          now,
          batchSize,
          options.graceMs,
        );
        // Depois de corrigir: o que sobrar é o que não deu para provar.
        await refreshUnreconciledGauge(options.db, now);
        return fixed;
      },
      onOverdue: options.onReconciled ?? (() => undefined),
      describe: (item) => ({ alertId: item.alertId, step: item.step, reason: item.reason }),
      label: "reconciliação do escalonamento de SOS",
      metricName: "sos_escalation_reconciliation",
      intervalMs: options.intervalMs ?? DEFAULT_ESCALATION_RECONCILE_INTERVAL_MS,
      batchSize: options.batchSize ?? DEFAULT_SCHEDULER_BATCH_SIZE,
      now: options.now,
    });
  }
}
