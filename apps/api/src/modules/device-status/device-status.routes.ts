import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { deviceStatusUpdatesTotal } from "../../observability/metrics.js";
import { AppError, errors } from "../../shared/errors.js";
import {
  deviceStatusSampleSchema,
  startDeviceStatusSchema,
  stopDeviceStatusForDeviceSchema,
  stopDeviceStatusSchema,
} from "./device-status.schemas.js";
import {
  getDeviceStatus,
  recordDeviceStatusSample,
  startDeviceStatus,
  stopDeviceStatus,
  stopDeviceStatusForCurrentSession,
  type ActivityKind,
  type ActivityRef,
} from "./device-status.service.js";

const uuid = z.string().uuid();

/**
 * Rotas do status de bateria e conectividade (ADR 0020), iguais para SOS e
 * Trajeto Seguro:
 *
 * - `POST .../device-status/start` — dono ativa (consentimento);
 * - `PUT  .../device-status` — dono envia a última amostra;
 * - `POST .../device-status/stop` — dono revoga (funciona mesmo com o recurso
 *   desligado: revogar nunca é bloqueado);
 * - `GET  .../device-status` — membros atuais leem.
 *
 * Recurso desligado → 404 DEVICE_STATUS_UNAVAILABLE em ativar, enviar e ler:
 * o app trata como "sem suporte" e não insiste. As rotas de SOS, confirmação e
 * encerramento não passam por nenhum limite daqui.
 */
export async function deviceStatusRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", app.authenticate);

  const actionOptions = (request: FastifyRequest) => ({
    requestId: typeof request.id === "string" ? request.id : null,
  });

  const requireEnabled = () => {
    if (!app.deviceStatus.enabled) throw errors.deviceStatusUnavailable();
  };

  const requireWriteBudget = (request: FastifyRequest, resource: string) => {
    if (!app.deviceStatus.limiter.tryConsume(request.auth.userId)) {
      deviceStatusUpdatesTotal.inc({ resource, result: "rate_limited" });
      throw errors.deviceStatusTooFrequent();
    }
  };

  const resources: Array<{ kind: ActivityKind; base: string; param: string }> = [
    { kind: "alert", base: "/alerts/:alertId/device-status", param: "alertId" },
    { kind: "journey", base: "/journeys/:journeyId/device-status", param: "journeyId" },
  ];

  // Desligar "Bateria e conexão" no aparelho: revoga tudo que tem esta sessão
  // como origem, inclusive o que o app ainda não restaurou. Sempre permitido.
  app.post("/me/device-status/stop", async (request) => {
    const input = stopDeviceStatusForDeviceSchema.parse(request.body ?? {});
    return stopDeviceStatusForCurrentSession(
      app.db,
      { userId: request.auth.userId, sessionId: request.auth.sessionId },
      input,
      { ...actionOptions(request), now: app.deviceStatus.now() },
    );
  });

  for (const { kind, base, param } of resources) {
    /** IDs inválidos → 404 da atividade (anti-IDOR), nunca erro de SQL. */
    const refOf = (request: { params: unknown }): ActivityRef => {
      const parsed = uuid.safeParse((request.params as Record<string, unknown>)[param]);
      if (!parsed.success) {
        throw kind === "alert" ? errors.alertNotFound() : errors.journeyNotFound();
      }
      return { kind, id: parsed.data };
    };
    const auth = (request: FastifyRequest) => ({
      userId: request.auth.userId,
      sessionId: request.auth.sessionId,
    });

    app.post(`${base}/start`, async (request, reply) => {
      requireEnabled();
      const ref = refOf(request);
      const input = startDeviceStatusSchema.parse(request.body ?? {});
      requireWriteBudget(request, kind);
      const result = await startDeviceStatus(app.db, auth(request), ref, input, {
        ...actionOptions(request),
        now: app.deviceStatus.now(),
      });
      const { created, ...body } = result;
      return reply.status(created ? 201 : 200).send(body);
    });

    app.put(base, async (request) => {
      requireEnabled();
      const ref = refOf(request);
      const input = deviceStatusSampleSchema.parse(request.body);
      requireWriteBudget(request, kind);
      try {
        const result = await recordDeviceStatusSample(app.db, auth(request), ref, input, {
          ...actionOptions(request),
          now: app.deviceStatus.now(),
        });
        deviceStatusUpdatesTotal.inc({
          resource: kind,
          result:
            result.result === "ACCEPTED"
              ? "accepted"
              : result.result === "DUPLICATE"
                ? "duplicate"
                : "too_old",
        });
        return result;
      } catch (error) {
        const result =
          error instanceof AppError
            ? error.statusCode === 429
              ? "rate_limited"
              : "rejected"
            : "failed";
        deviceStatusUpdatesTotal.inc({ resource: kind, result });
        throw error;
      }
    });

    app.post(`${base}/stop`, async (request) => {
      const ref = refOf(request);
      const input = stopDeviceStatusSchema.parse(request.body ?? {});
      return stopDeviceStatus(app.db, request.auth.userId, ref, input.shareId, {
        ...actionOptions(request),
        now: app.deviceStatus.now(),
      });
    });

    app.get(base, async (request) => {
      requireEnabled();
      return getDeviceStatus(app.db, auth(request), refOf(request), {
        now: app.deviceStatus.now(),
      });
    });
  }
}
