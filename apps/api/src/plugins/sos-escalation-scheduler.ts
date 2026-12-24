import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import type { SosEscalationConfig } from "../config/env.js";
import { EscalationScheduler } from "../modules/alerts/escalation-scheduler.js";
import type { Clock } from "../shared/overdue-scheduler.js";

declare module "fastify" {
  interface FastifyInstance {
    sosEscalationScheduler: EscalationScheduler;
    /** Configuração efetiva do escalonamento (ADR 0019). */
    sosEscalation: SosEscalationConfig;
  }
}

export interface SosEscalationPluginOptions {
  config: SosEscalationConfig;
  /** Inicia o polling com o servidor (desligado nos testes, que chamam runOnce()). */
  autoStart: boolean;
  /** Relógio injetável (testes simulam o tempo sem esperar de verdade). */
  now?: Clock;
}

/**
 * Integra o escalonamento de SOS ao lifecycle do Fastify (ADR 0019).
 *
 * O scheduler roda mesmo com o recurso DESLIGADO: nesse caso ele só encerra,
 * sem envio, as etapas que vencem (STOPPED_DISABLED). Assim desligar o
 * recurso interrompe reforços de alertas criados enquanto ele estava ligado,
 * sem depender de limpeza manual. Sem etapas no banco, cada tick é uma consulta
 * vazia num índice parcial.
 */
export const sosEscalationSchedulerPlugin = fp(
  async (app: FastifyInstance, options: SosEscalationPluginOptions) => {
    app.decorate("sosEscalation", options.config);

    let recoveryLogged = false;
    const scheduler = new EscalationScheduler({
      db: app.db,
      log: app.log,
      isEnabled: () => options.config.enabled,
      intervalMs: options.config.pollIntervalMs,
      now: options.now,
      onProcessed: (item) => {
        // Só IDs e rótulos controlados — nunca nome, token ou localização.
        app.log.info(
          {
            event: "sos_escalation_step_processed",
            alertId: item.alertId,
            outcome: item.outcome,
            step: item.requestedStep,
            stepsFinalized: item.stepsFinalized,
          },
          "Etapa de escalonamento de SOS processada",
        );
        if (!recoveryLogged && item.stepsFinalized > 1) {
          recoveryLogged = true;
          app.log.warn(
            { event: "sos_escalation_recovered_backlog", alertId: item.alertId },
            "Escalonamento retomou etapas vencidas acumuladas (anti-rajada aplicada)",
          );
        }
      },
    });

    app.decorate("sosEscalationScheduler", scheduler);

    app.addHook("onReady", async () => {
      app.log.info(
        {
          event: "sos_escalation_config",
          enabled: options.config.enabled,
          stepsSeconds: options.config.stepsSeconds.join(","),
        },
        "Escalonamento de SOS configurado",
      );
      if (options.autoStart) scheduler.start();
    });
    app.addHook("onClose", async () => {
      scheduler.stop();
    });
  },
  {
    name: "safecircle-sos-escalation-scheduler",
    dependencies: ["safecircle-database"],
  },
);
