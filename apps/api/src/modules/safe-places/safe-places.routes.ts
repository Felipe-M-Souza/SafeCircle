import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "../../config/env.js";
import { safePlacesCreatedTotal } from "../../observability/metrics.js";
import { safePlaceWriteRateLimit } from "../../plugins/rate-limit.js";
import { errors } from "../../shared/errors.js";
import { createSafePlaceSchema, updateSafePlaceSchema } from "./safe-places.schemas.js";
import {
  createSafePlace,
  deleteSafePlace,
  getSafePlace,
  listSafePlaces,
  updateSafePlace,
} from "./safe-places.service.js";

export interface SafePlacesRoutesOptions {
  appConfig: Config;
}

const uuid = z.string().uuid();

/**
 * Rotas de Locais Seguros (ADR 0017). Todas exigem autenticação e operam
 * SOMENTE sobre os locais do próprio usuário (id de terceiro → 404).
 * Nenhuma rota loga corpo de requisição ou coordenadas.
 */
export async function safePlacesRoutes(
  app: FastifyInstance,
  options: SafePlacesRoutesOptions,
): Promise<void> {
  app.addHook("preHandler", app.authenticate);

  const writeLimit = {
    config: { rateLimit: safePlaceWriteRateLimit(options.appConfig.rateLimitProfile) },
  };
  const actionOptions = (request: FastifyRequest) => ({
    requestId: typeof request.id === "string" ? request.id : null,
  });
  const safePlaceIdOf = (request: { params: unknown }) => {
    const result = uuid.safeParse((request.params as { safePlaceId: string }).safePlaceId);
    if (!result.success) throw errors.safePlaceNotFound();
    return result.data;
  };

  app.post("/safe-places", writeLimit, async (request, reply) => {
    const input = createSafePlaceSchema.parse(request.body);
    const place = await createSafePlace(app.db, request.auth.userId, input, actionOptions(request));
    safePlacesCreatedTotal.inc();
    return reply.status(201).send(place);
  });

  app.get("/safe-places", async (request) => {
    return listSafePlaces(app.db, request.auth.userId);
  });

  app.get("/safe-places/:safePlaceId", async (request) => {
    return getSafePlace(app.db, request.auth.userId, safePlaceIdOf(request));
  });

  app.patch("/safe-places/:safePlaceId", writeLimit, async (request) => {
    const safePlaceId = safePlaceIdOf(request);
    const input = updateSafePlaceSchema.parse(request.body);
    return updateSafePlace(
      app.db,
      request.auth.userId,
      safePlaceId,
      input,
      new Date(),
      actionOptions(request),
    );
  });

  app.delete("/safe-places/:safePlaceId", writeLimit, async (request, reply) => {
    await deleteSafePlace(
      app.db,
      request.auth.userId,
      safePlaceIdOf(request),
      actionOptions(request),
    );
    return reply.status(204).send();
  });
}
