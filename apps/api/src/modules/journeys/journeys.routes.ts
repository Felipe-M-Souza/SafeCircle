import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "../../config/env.js";
import { journeyTransitionsTotal, liveLocationUpdatesTotal } from "../../observability/metrics.js";
import { journeyRateLimit } from "../../plugins/rate-limit.js";
import { errors, type AppError } from "../../shared/errors.js";
import { parseIdempotencyKey } from "../../shared/idempotency.js";
import { liveLocationUpdateSchema } from "../alerts/alerts.schemas.js";
import {
  getJourneyLiveLocationHistory,
  getJourneyRoute,
  getJourneyLiveLocationState,
  sendJourneyLiveLocationUpdate,
  startJourneyLiveLocation,
  stopJourneyLiveLocation,
} from "./journey-live-location.service.js";
import {
  createJourneySchema,
  JOURNEY_MAX_GROUPS,
  listJourneysQuerySchema,
} from "./journeys.schemas.js";
import {
  arriveJourney,
  cancelJourney,
  createJourney,
  getJourney,
  listGroupJourneys,
  listMyJourneys,
  removeJourneyGroup,
} from "./journeys.service.js";

export interface JourneysRoutesOptions {
  appConfig: Config;
  /** Sobrescreve MULTI_GROUP_JOURNEYS_ENABLED (testes). */
  multiGroupEnabled?: boolean;
}

const uuid = z.string().uuid();

function parseUuid(value: unknown, notFound: () => AppError): string {
  const result = uuid.safeParse(value);
  if (!result.success) throw notFound();
  return result.data;
}

/**
 * Rotas do Trajeto Seguro (Phase 8).
 * Fluxo: autenticar → validar → serviço (commit) → resposta → evento realtime
 * em segundo plano (falha nunca desfaz a operação). O vencimento é do
 * scheduler server-side. Eventos de localização NUNCA carregam coordenadas.
 */
export async function journeysRoutes(
  app: FastifyInstance,
  options: JourneysRoutesOptions,
): Promise<void> {
  app.addHook("preHandler", app.authenticate);

  /** Correlaciona os efeitos enfileirados com a requisição que os originou. */
  const actionOptions = (request: FastifyRequest) => ({
    requestId: typeof request.id === "string" ? request.id : null,
  });

  const journeyIdOf = (request: { params: unknown }) =>
    parseUuid((request.params as { journeyId: string }).journeyId, errors.journeyNotFound);

  const multiGroupEnabled =
    options.multiGroupEnabled ?? options.appConfig.multiGroupJourneys.enabled;

  // --- Capacidades (ADR 0021) ---

  /**
   * O app decide se oferece a escolha de vários grupos. API antiga → 404 e o
   * app segue com um grupo só. Nada sobre grupos de ninguém aqui.
   */
  app.get("/journeys/capabilities", async () => ({
    multiGroup: multiGroupEnabled,
    maxGroups: multiGroupEnabled ? JOURNEY_MAX_GROUPS : 1,
  }));

  // --- Trajeto ---

  app.post(
    "/journeys",
    { config: { rateLimit: journeyRateLimit(options.appConfig.rateLimitProfile) } },
    async (request, reply) => {
      const input = createJourneySchema.parse(request.body);
      const idempotencyKey = parseIdempotencyKey(request.headers["idempotency-key"]);
      const { journey, replayed } = await createJourney(
        app.db,
        request.auth.userId,
        input,
        idempotencyKey,
        new Date(),
        { ...actionOptions(request), multiGroupEnabled },
      );
      if (replayed) {
        // Replay idempotente NÃO enfileira nada de novo (ver serviço).
        reply.header("Idempotent-Replayed", "true");
      } else {
        journeyTransitionsTotal.inc({ transition: "created" });
      }
      return reply.status(201).send(journey);
    },
  );

  app.get("/journeys", async (request) => {
    const query = listJourneysQuerySchema.parse(request.query ?? {});
    return listMyJourneys(app.db, request.auth.userId, query.status);
  });

  app.get("/journeys/:journeyId", async (request) => {
    return getJourney(app.db, request.auth.userId, journeyIdOf(request));
  });

  app.post("/journeys/:journeyId/arrive", async (request) => {
    const { journey, changed } = await arriveJourney(
      app.db,
      request.auth.userId,
      journeyIdOf(request),
      new Date(),
      actionOptions(request),
    );
    if (changed) journeyTransitionsTotal.inc({ transition: "arrived" });
    return journey;
  });

  app.post("/journeys/:journeyId/cancel", async (request) => {
    const { journey, changed } = await cancelJourney(
      app.db,
      request.auth.userId,
      journeyIdOf(request),
      new Date(),
      actionOptions(request),
    );
    if (changed) journeyTransitionsTotal.inc({ transition: "cancelled" });
    return journey;
  });

  /**
   * ADR 0021: o dono para de compartilhar o trajeto com UM grupo. Os demais
   * grupos, o trajeto, a localização e o status do aparelho seguem iguais.
   * Último grupo → 409 JOURNEY_LAST_GROUP (cancelar o trajeto é o caminho).
   * Vale com a flag desligada: reduzir o compartilhamento é sempre permitido.
   */
  app.delete("/journeys/:journeyId/groups/:groupId", async (request) => {
    const journeyId = journeyIdOf(request);
    // Grupo malformado: nada a tirar — o mesmo 404 de um trajeto que não se vê.
    const groupId = parseUuid(
      (request.params as { groupId: string }).groupId,
      errors.journeyNotFound,
    );
    const { journey, changed } = await removeJourneyGroup(
      app.db,
      request.auth.userId,
      journeyId,
      groupId,
      new Date(),
      actionOptions(request),
    );
    if (changed) journeyTransitionsTotal.inc({ transition: "group_removed" });
    return journey;
  });

  app.get("/groups/:groupId/journeys", async (request) => {
    const groupId = parseUuid(
      (request.params as { groupId: string }).groupId,
      errors.groupNotFound,
    );
    return listGroupJourneys(app.db, request.auth.userId, groupId);
  });

  // --- Localização ao vivo do trajeto (opt-in) ---

  app.post("/journeys/:journeyId/live-location/start", async (request, reply) => {
    const journeyId = journeyIdOf(request);
    const { session, created } = await startJourneyLiveLocation(
      app.db,
      request.auth.userId,
      journeyId,
      actionOptions(request),
    );
    return reply.status(created ? 201 : 200).send(session);
  });

  app.post("/journeys/:journeyId/live-location", async (request, reply) => {
    const journeyId = journeyIdOf(request);
    const input = liveLocationUpdateSchema.parse(request.body);
    const result = await sendJourneyLiveLocationUpdate(
      app.db,
      request.auth.userId,
      journeyId,
      input,
      new Date(),
      actionOptions(request),
    );
    if (result.replayed) {
      reply.header("Idempotent-Replayed", "true");
    } else {
      // Contagem apenas: nenhuma coordenada vira métrica.
      liveLocationUpdatesTotal.inc({ resource: "journey" });
    }
    return reply
      .status(result.replayed ? 200 : 201)
      .send({ sessionId: result.sessionId, point: result.point });
  });

  app.post("/journeys/:journeyId/live-location/stop", async (request) => {
    const journeyId = journeyIdOf(request);
    const { state } = await stopJourneyLiveLocation(
      app.db,
      request.auth.userId,
      journeyId,
      actionOptions(request),
    );
    return state;
  });

  app.get("/journeys/:journeyId/live-location", async (request) => {
    return getJourneyLiveLocationState(app.db, request.auth.userId, journeyIdOf(request));
  });

  app.get("/journeys/:journeyId/live-location/history", async (request) => {
    return getJourneyLiveLocationHistory(app.db, request.auth.userId, journeyIdOf(request));
  });

  // Trajeto Seguro 2.0 (missão 05.03): rota percorrida e distância.
  app.get("/journeys/:journeyId/live-location/route", async (request) => {
    return getJourneyRoute(app.db, request.auth.userId, journeyIdOf(request));
  });
}
