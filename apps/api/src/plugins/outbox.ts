import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { OutboxWorker } from "../outbox/outbox-worker.js";
import { PushReceiptChecker } from "../modules/notifications/push-receipts.service.js";

declare module "fastify" {
  interface FastifyInstance {
    outboxWorker: OutboxWorker;
    /** Consulta dos recibos de push (ADR 0023). */
    pushReceiptChecker: PushReceiptChecker;
  }
}

export interface OutboxPluginOptions {
  /** Inicia o worker com o servidor (desligado nos testes, que chamam runOnce()). */
  autoStart: boolean;
  /** Deep link público do app, usado nos e-mails (Phase 13). */
  appSiteUrl: string;
  emailReplyTo?: string;
  pollIntervalMs?: number;
  batchSize?: number;
  concurrency?: number;
  leaseMs?: number;
}

/**
 * Integra o worker da outbox ao lifecycle do Fastify (Phase 10).
 *
 * O worker roda no mesmo processo da API **nesta fase**, mas não depende de
 * nada do Fastify além das dependências injetadas aqui: mover para um processo
 * separado é trocar quem chama `start()`.
 *
 * No shutdown ele para de reivindicar eventos novos e aguarda os handlers em
 * andamento por um tempo limitado — o que não concluir volta a ser elegível
 * pela recuperação de lease, sem trabalho perdido e sem espera infinita.
 */
export const outboxPlugin = fp(
  async (app: FastifyInstance, options: OutboxPluginOptions) => {
    const worker = new OutboxWorker({
      db: app.db,
      pushProvider: app.pushProvider,
      emailProvider: app.emailProvider,
      realtime: app.realtime,
      appSiteUrl: options.appSiteUrl,
      ...(options.emailReplyTo ? { emailReplyTo: options.emailReplyTo } : {}),
      // ADR 0019: lido a cada entrega — desligar o recurso descarta os reforços
      // que ainda estão na fila (o push original do SOS não é afetado).
      isSosEscalationEnabled: () => app.sosEscalation?.enabled ?? false,
      log: app.log,
      pollIntervalMs: options.pollIntervalMs,
      batchSize: options.batchSize,
      concurrency: options.concurrency,
      leaseMs: options.leaseMs,
    });

    app.decorate("outboxWorker", worker);

    // Acompanha o worker: sem envio não há recibo, e uma falha aqui nunca
    // atrasa a entrega (é outro ciclo, sobre outra tabela).
    const receiptChecker = new PushReceiptChecker({
      db: app.db,
      pushProvider: app.pushProvider,
      log: app.log,
    });
    app.decorate("pushReceiptChecker", receiptChecker);

    app.addHook("onReady", async () => {
      if (options.autoStart) {
        worker.start();
        receiptChecker.start();
      } else {
        app.log.warn(
          { event: "outbox_worker_disabled" },
          "Worker da outbox desabilitado: efeitos assíncronos ficam pendentes no banco",
        );
      }
    });
    app.addHook("onClose", async () => {
      receiptChecker.stop();
      await worker.stop();
    });
  },
  {
    name: "safecircle-outbox",
    dependencies: ["safecircle-database", "safecircle-realtime"],
  },
);
