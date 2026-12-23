import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../../infrastructure/database/client.js";
import {
  DEFAULT_SCHEDULER_BATCH_SIZE,
  OverdueScheduler,
  type Clock,
} from "../../shared/overdue-scheduler.js";
import { processDueEscalationSteps, type ProcessedEscalation } from "./escalation.service.js";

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
