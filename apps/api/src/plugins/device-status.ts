import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import type { ActivityDeviceStatusConfig } from "../config/env.js";
import { AuthorWriteLimiter } from "../modules/device-status/author-limiter.js";
import {
  DEVICE_STATUS_PARAMS,
  DEVICE_STATUS_SWEEP_INTERVAL_MS,
} from "../modules/device-status/device-status.config.js";
import {
  sweepDeviceStatus,
  type DeviceStatusSweepResult,
} from "../modules/device-status/device-status.service.js";
import { OverdueScheduler, type Clock } from "../shared/overdue-scheduler.js";

export interface DeviceStatusRuntime {
  /** Lido a cada requisição e a cada varredura. */
  enabled: boolean;
  limiter: AuthorWriteLimiter;
  now: Clock;
}

declare module "fastify" {
  interface FastifyInstance {
    deviceStatus: DeviceStatusRuntime;
    deviceStatusScheduler: OverdueScheduler<DeviceStatusSweepResult>;
  }
}

export interface DeviceStatusPluginOptions {
  config: ActivityDeviceStatusConfig;
  /** Inicia a varredura periódica (desligada nos testes, que chamam runOnce()). */
  autoStart: boolean;
  now?: Clock;
  sweepIntervalMs?: number;
}

/**
 * Status de bateria e conectividade (ADR 0020): configuração em tempo de
 * execução, limite por autor e varredura periódica.
 *
 * A varredura roda mesmo com o recurso DESLIGADO: é ela que encerra os
 * compartilhamentos que estavam ativos quando a operação desligou. Sem
 * compartilhamentos, cada execução são poucas consultas vazias em índices.
 */
export const deviceStatusPlugin = fp(
  async (app: FastifyInstance, options: DeviceStatusPluginOptions) => {
    const now = options.now ?? (() => new Date());
    const runtime: DeviceStatusRuntime = {
      enabled: options.config.enabled,
      limiter: new AuthorWriteLimiter(
        DEVICE_STATUS_PARAMS.authorWritesPerWindow,
        DEVICE_STATUS_PARAMS.authorWindowSeconds * 1000,
        () => now().getTime(),
      ),
      now,
    };
    app.decorate("deviceStatus", runtime);

    const scheduler = new OverdueScheduler<DeviceStatusSweepResult>({
      log: app.log,
      findOverdue: async (at) => {
        const result = await sweepDeviceStatus(app.db, at, { enabled: runtime.enabled });
        const total =
          result.disabled +
          result.signedOut +
          result.activityEnded +
          result.accessLost +
          result.samplesExpired;
        return total > 0 ? [result] : [];
      },
      onOverdue: (result) => {
        // Só contagens: nunca usuário, atividade ou valor de bateria.
        app.log.info(
          { event: "device_status_sweep", ...result },
          "Varredura do status do aparelho encerrou compartilhamentos ou apagou amostras",
        );
      },
      describe: () => ({}),
      label: "status do aparelho",
      metricName: "device_status",
      intervalMs: options.sweepIntervalMs ?? DEVICE_STATUS_SWEEP_INTERVAL_MS,
      batchSize: 1,
      now,
    });
    app.decorate("deviceStatusScheduler", scheduler);

    app.addHook("onReady", async () => {
      app.log.info(
        { event: "device_status_config", enabled: runtime.enabled },
        "Status de bateria e conectividade configurado",
      );
      if (options.autoStart) {
        // Uma varredura já na subida: reiniciar com o recurso desligado encerra
        // na hora os compartilhamentos que estavam ativos (sem esperar 1 min).
        void scheduler.runOnce().catch((error: unknown) => {
          app.log.error({ err: error }, "Falha na varredura inicial do status do aparelho");
        });
        scheduler.start();
      }
    });
    app.addHook("onClose", async () => {
      scheduler.stop();
    });
  },
  { name: "safecircle-device-status", dependencies: ["safecircle-database"] },
);
