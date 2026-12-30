import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import {
  journeyLocationSessions,
  journeyLocationUpdates,
  safeJourneys,
  type LiveLocationSessionStatus,
} from "../../infrastructure/database/schema.js";
import { journeyDestinationAreaEnteredTotal } from "../../observability/metrics.js";
import { isWithinRadius } from "../../shared/geo.js";
import type { Transaction } from "../../outbox/outbox.service.js";
import {
  enqueueJourneyDestinationAreaEnteredEffects,
  enqueueLiveLocationStartedEffects,
  enqueueLiveLocationStoppedEffects,
  enqueueLiveLocationUpdatedEffects,
  type DomainActionOptions,
} from "../../outbox/effects.js";
import { errors } from "../../shared/errors.js";
import { buildJourneyRoute, type JourneyRouteView } from "./journey-route.js";
import type { LiveLocationUpdateInput } from "../alerts/alerts.schemas.js";
import {
  CAPTURED_AT_MAX_FUTURE_MS,
  CAPTURED_AT_MAX_PAST_MS,
  LIVE_LOCATION_HISTORY_LIMIT,
  LIVE_LOCATION_HISTORY_WINDOW_MS,
  LIVE_LOCATION_MIN_INTERVAL_MS,
  LOCATION_RETENTION_DAYS,
  type LiveLocationHistoryView,
  type LiveLocationPointView,
  type LiveLocationSessionView,
  type LiveLocationStateView,
} from "../alerts/live-location.service.js";
import {
  loadAccessibleJourney,
  requireJourneyOwner,
  type AccessibleJourney,
  requireLiveLocationEnabled,
  requireTrackableJourney,
} from "./journey-access.js";

/**
 * Localização ao vivo do trajeto (Phase 8) — tabelas próprias
 * (`journey_location_*`), nunca as de alerta.
 *
 * - Opt-in explícito: só trajetos com `liveLocationEnabled` aceitam sessão.
 * - Somente o dono inicia, envia e para; membros atuais leem.
 * - Uma sessão ACTIVE por trajeto (índice único parcial); start idempotente.
 * - Pontos idempotentes por (sessionId, clientUpdateId); throttling reutiliza
 *   os mesmos limites da Phase 6.
 * - Enquanto o trajeto está em andamento (ACTIVE ou OVERDUE) o
 *   compartilhamento continua; ARRIVED/CANCELLED encerram a sessão (na mesma
 *   transação da transição — ver journeys.service).
 * - Retenção: dados de localização apagados 30 dias após o encerramento.
 */

type Db = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

const sessionSelection = {
  id: journeyLocationSessions.id,
  status: journeyLocationSessions.status,
  startedAt: journeyLocationSessions.startedAt,
  stoppedAt: journeyLocationSessions.stoppedAt,
};

const pointSelection = {
  latitude: journeyLocationUpdates.latitude,
  longitude: journeyLocationUpdates.longitude,
  accuracy: journeyLocationUpdates.accuracy,
  altitude: journeyLocationUpdates.altitude,
  heading: journeyLocationUpdates.heading,
  speed: journeyLocationUpdates.speed,
  capturedAt: journeyLocationUpdates.capturedAt,
  createdAt: journeyLocationUpdates.createdAt,
};

type SessionRow = {
  id: string;
  status: LiveLocationSessionStatus;
  startedAt: Date;
  stoppedAt: Date | null;
};
type PointRow = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  altitude: number | null;
  heading: number | null;
  speed: number | null;
  capturedAt: Date;
  createdAt: Date;
};

function isUniqueViolation(error: unknown): boolean {
  const code = (value: unknown): unknown =>
    typeof value === "object" && value !== null && "code" in value
      ? (value as { code?: unknown }).code
      : undefined;
  return code(error) === "23505" || code((error as { cause?: unknown } | null)?.cause) === "23505";
}

function toSessionView(row: SessionRow): LiveLocationSessionView {
  return {
    sessionId: row.id,
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    stoppedAt: row.stoppedAt?.toISOString() ?? null,
  };
}

function toPointView(row: PointRow): LiveLocationPointView {
  return {
    latitude: row.latitude,
    longitude: row.longitude,
    accuracy: row.accuracy,
    altitude: row.altitude,
    heading: row.heading,
    speed: row.speed,
    capturedAt: row.capturedAt.toISOString(),
    receivedAt: row.createdAt.toISOString(),
  };
}

async function findActiveSession(db: Db, journeyId: string): Promise<SessionRow | null> {
  const [row] = await db
    .select(sessionSelection)
    .from(journeyLocationSessions)
    .where(
      and(
        eq(journeyLocationSessions.journeyId, journeyId),
        eq(journeyLocationSessions.status, "ACTIVE"),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function findLatestSession(db: Db, journeyId: string): Promise<SessionRow | null> {
  const [row] = await db
    .select(sessionSelection)
    .from(journeyLocationSessions)
    .where(eq(journeyLocationSessions.journeyId, journeyId))
    .orderBy(desc(journeyLocationSessions.startedAt), desc(journeyLocationSessions.createdAt))
    .limit(1);
  return row ?? null;
}

async function findLatestPoint(db: Db, sessionId: string): Promise<PointRow | null> {
  const [row] = await db
    .select(pointSelection)
    .from(journeyLocationUpdates)
    .where(eq(journeyLocationUpdates.sessionId, sessionId))
    .orderBy(desc(journeyLocationUpdates.createdAt), desc(journeyLocationUpdates.id))
    .limit(1);
  return row ?? null;
}

// ------------------------------------------------------------------
// Dono: iniciar / enviar / parar
// ------------------------------------------------------------------

export async function startJourneyLiveLocation(
  db: Database,
  userId: string,
  journeyId: string,
  options: DomainActionOptions = {},
): Promise<{ session: LiveLocationSessionView; created: boolean }> {
  const journey = await loadAccessibleJourney(db, userId, journeyId);
  requireJourneyOwner(journey, userId);
  requireTrackableJourney(journey);
  requireLiveLocationEnabled(journey);

  const existing = await findActiveSession(db, journeyId);
  if (existing) {
    return { session: toSessionView(existing), created: false };
  }
  try {
    // Phase 10: sessão e efeitos no MESMO COMMIT.
    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(journeyLocationSessions)
        .values({ journeyId, userId, status: "ACTIVE" })
        .returning(sessionSelection);
      if (!row) {
        throw new Error("Falha ao iniciar localização do trajeto.");
      }
      await enqueueLiveLocationStartedEffects(tx, {
        resource: "journey",
        resourceId: journeyId,
        groupId: journey.groupId,
        sessionId: row.id,
        actorUserId: userId,
        requestId: options.requestId ?? null,
      });
      return row;
    });
    return { session: toSessionView(created), created: true };
  } catch (error) {
    if (isUniqueViolation(error)) {
      const winner = await findActiveSession(db, journeyId);
      if (winner) {
        return { session: toSessionView(winner), created: false };
      }
    }
    throw error;
  }
}

export interface SendJourneyLocationResult {
  sessionId: string;
  point: LiveLocationPointView;
  replayed: boolean;
  /** Verdadeiro só no ponto que registrou a entrada na área do destino. */
  destinationAreaEntered: boolean;
}

/**
 * Entrada na área do destino (Locais Seguros v1, ADR 0017).
 *
 * Chamado dentro da transação que gravou um ponto NOVO. Se o ponto está a até
 * `raio` metros do centro do snapshot, grava `destination_area_entered_at` por
 * update CONDICIONAL (`IS NULL` e trajeto em andamento) e enfileira os efeitos
 * no mesmo commit. O `WHERE` é reavaliado após o lock de linha do PostgreSQL:
 * dois pontos concorrentes dentro da área nunca registram duas entradas, e um
 * retry do mesmo ponto nem chega aqui (o ponto não é inserido de novo).
 *
 * O trajeto NÃO muda de status: entrar no raio não é chegar em segurança.
 */
async function recordDestinationAreaEntry(
  tx: Transaction,
  journey: AccessibleJourney,
  point: { latitude: number; longitude: number },
  now: Date,
  requestId: string | null,
): Promise<boolean> {
  if (
    journey.destinationLatitude === null ||
    journey.destinationLongitude === null ||
    journey.destinationRadiusMeters === null ||
    journey.destinationAreaEnteredAt !== null
  ) {
    return false;
  }
  const center = {
    latitude: journey.destinationLatitude,
    longitude: journey.destinationLongitude,
  };
  if (!isWithinRadius(point, center, journey.destinationRadiusMeters)) return false;

  const entered = await tx
    .update(safeJourneys)
    .set({ destinationAreaEnteredAt: now, updatedAt: now })
    .where(
      and(
        eq(safeJourneys.id, journey.id),
        isNull(safeJourneys.destinationAreaEnteredAt),
        inArray(safeJourneys.status, ["ACTIVE", "OVERDUE"]),
      ),
    )
    .returning({ id: safeJourneys.id });
  if (entered.length === 0) return false;

  await enqueueJourneyDestinationAreaEnteredEffects(tx, {
    journeyId: journey.id,
    groupId: journey.groupId,
    ownerUserId: journey.userId,
    requestId,
  });
  return true;
}

export async function sendJourneyLiveLocationUpdate(
  db: Database,
  userId: string,
  journeyId: string,
  input: LiveLocationUpdateInput,
  now: Date = new Date(),
  options: DomainActionOptions = {},
): Promise<SendJourneyLocationResult> {
  const journey = await loadAccessibleJourney(db, userId, journeyId);
  requireJourneyOwner(journey, userId);
  requireTrackableJourney(journey);
  requireLiveLocationEnabled(journey);

  const capturedAt = new Date(input.capturedAt);
  const delta = capturedAt.getTime() - now.getTime();
  if (delta > CAPTURED_AT_MAX_FUTURE_MS || delta < -CAPTURED_AT_MAX_PAST_MS) {
    throw errors.validation([{ path: "capturedAt", message: "Data de captura inválida." }]);
  }

  const session = await findActiveSession(db, journeyId);
  if (!session) {
    throw errors.journeyLiveLocationNotActive();
  }

  const findExisting = async (): Promise<PointRow | null> => {
    const [row] = await db
      .select(pointSelection)
      .from(journeyLocationUpdates)
      .where(
        and(
          eq(journeyLocationUpdates.sessionId, session.id),
          eq(journeyLocationUpdates.clientUpdateId, input.clientUpdateId),
        ),
      )
      .limit(1);
    return row ?? null;
  };

  const existing = await findExisting();
  if (existing) {
    return {
      sessionId: session.id,
      point: toPointView(existing),
      replayed: true,
      destinationAreaEntered: false,
    };
  }

  const latest = await findLatestPoint(db, session.id);
  if (latest && now.getTime() - latest.createdAt.getTime() < LIVE_LOCATION_MIN_INTERVAL_MS) {
    // Corrida com um retry concorrente do mesmo ponto: replay (200), nunca 429.
    const raced = await findExisting();
    if (raced) {
      return {
        sessionId: session.id,
        point: toPointView(raced),
        replayed: true,
        destinationAreaEntered: false,
      };
    }
    throw errors.locationUpdateTooFrequent();
  }

  // Phase 10: ponto e evento realtime no MESMO COMMIT (e, se for o caso, a
  // entrada na área do destino — Locais Seguros v1).
  const { inserted, areaEntered } = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(journeyLocationUpdates)
      .values({
        sessionId: session.id,
        journeyId,
        clientUpdateId: input.clientUpdateId,
        latitude: input.latitude,
        longitude: input.longitude,
        accuracy: input.accuracy ?? null,
        altitude: input.altitude ?? null,
        heading: input.heading ?? null,
        speed: input.speed ?? null,
        capturedAt,
      })
      .onConflictDoNothing({
        target: [journeyLocationUpdates.sessionId, journeyLocationUpdates.clientUpdateId],
      })
      .returning(pointSelection);

    // Retry idempotente (row ausente) não republica: o evento já foi enfileirado.
    let entered = false;
    if (row) {
      await enqueueLiveLocationUpdatedEffects(tx, {
        resource: "journey",
        resourceId: journeyId,
        groupId: journey.groupId,
        sessionId: session.id,
        actorUserId: userId,
        requestId: options.requestId ?? null,
      });
      entered = await recordDestinationAreaEntry(
        tx,
        journey,
        { latitude: row.latitude, longitude: row.longitude },
        now,
        options.requestId ?? null,
      );
    }
    return { inserted: row, areaEntered: entered };
  });

  if (inserted) {
    // Contagem apenas — nunca usuário, local ou coordenada como label.
    if (areaEntered) journeyDestinationAreaEnteredTotal.inc();
    return {
      sessionId: session.id,
      point: toPointView(inserted),
      replayed: false,
      destinationAreaEntered: areaEntered,
    };
  }
  const winner = await findExisting();
  if (!winner) {
    throw new Error("Falha ao gravar ponto de localização do trajeto.");
  }
  return {
    sessionId: session.id,
    point: toPointView(winner),
    replayed: true,
    destinationAreaEntered: false,
  };
}

export async function stopJourneyLiveLocation(
  db: Database,
  userId: string,
  journeyId: string,
  options: DomainActionOptions = {},
): Promise<{ state: LiveLocationStateView; changed: boolean }> {
  const journey = await loadAccessibleJourney(db, userId, journeyId);
  requireJourneyOwner(journey, userId);

  const now = new Date();
  // Phase 10: parada e efeitos no MESMO COMMIT.
  const stopped = await db.transaction(async (tx) => {
    const rows = await tx
      .update(journeyLocationSessions)
      .set({ status: "STOPPED", stoppedAt: now, updatedAt: now })
      .where(
        and(
          eq(journeyLocationSessions.journeyId, journeyId),
          eq(journeyLocationSessions.status, "ACTIVE"),
        ),
      )
      .returning({ id: journeyLocationSessions.id });

    const sessionId = rows[0]?.id;
    if (sessionId) {
      await enqueueLiveLocationStoppedEffects(tx, {
        resource: "journey",
        resourceId: journeyId,
        groupId: journey.groupId,
        sessionId,
        actorUserId: userId,
        source: "manual",
        requestId: options.requestId ?? null,
      });
    }
    return rows;
  });

  return { state: await buildState(db, journeyId), changed: stopped.length > 0 };
}

/**
 * Encerramento automático: para a sessão ACTIVE do trajeto (chamado dentro da
 * transação que confirma a chegada ou cancela). Devolve o id da sessão parada.
 */
export async function stopActiveJourneySession(
  db: Db,
  journeyId: string,
  now: Date = new Date(),
): Promise<string | null> {
  const [stopped] = await db
    .update(journeyLocationSessions)
    .set({ status: "STOPPED", stoppedAt: now, updatedAt: now })
    .where(
      and(
        eq(journeyLocationSessions.journeyId, journeyId),
        eq(journeyLocationSessions.status, "ACTIVE"),
      ),
    )
    .returning({ id: journeyLocationSessions.id });
  return stopped?.id ?? null;
}

// ------------------------------------------------------------------
// Membros: estado atual e histórico recente
// ------------------------------------------------------------------

async function buildState(db: Database, journeyId: string): Promise<LiveLocationStateView> {
  const session = await findLatestSession(db, journeyId);
  if (!session) {
    return { status: "INACTIVE", sessionId: null, startedAt: null, stoppedAt: null, latest: null };
  }
  const latest = await findLatestPoint(db, session.id);
  return {
    status: session.status,
    sessionId: session.id,
    startedAt: session.startedAt.toISOString(),
    stoppedAt: session.stoppedAt?.toISOString() ?? null,
    latest: latest ? toPointView(latest) : null,
  };
}

export async function getJourneyLiveLocationState(
  db: Database,
  userId: string,
  journeyId: string,
): Promise<LiveLocationStateView> {
  await loadAccessibleJourney(db, userId, journeyId);
  return buildState(db, journeyId);
}

export async function getJourneyLiveLocationHistory(
  db: Database,
  userId: string,
  journeyId: string,
  now: Date = new Date(),
): Promise<LiveLocationHistoryView> {
  await loadAccessibleJourney(db, userId, journeyId);
  const session = await findLatestSession(db, journeyId);
  if (!session) {
    return { sessionId: null, points: [] };
  }
  const cutoff = new Date(now.getTime() - LIVE_LOCATION_HISTORY_WINDOW_MS);
  const rows = await db
    .select(pointSelection)
    .from(journeyLocationUpdates)
    .where(
      and(
        eq(journeyLocationUpdates.sessionId, session.id),
        gte(journeyLocationUpdates.createdAt, cutoff),
      ),
    )
    .orderBy(desc(journeyLocationUpdates.createdAt), desc(journeyLocationUpdates.id))
    .limit(LIVE_LOCATION_HISTORY_LIMIT);
  return { sessionId: session.id, points: rows.reverse().map(toPointView) };
}

/**
 * Máximo de pontos lidos para montar a rota. Um trajeto de 24 h com um ponto a
 * cada 5 s tem ~17 mil; acima disso entram os MAIS RECENTES (o caminho chega
 * até a posição atual, Codex P2) e `truncated` avisa.
 */
export const ROUTE_MAX_SOURCE_POINTS = 20_000;

/**
 * Rota percorrida desde o início (Trajeto Seguro 2.0, missão 05.03).
 *
 * Mesmas regras de acesso do histórico: o dono e os membros atuais de um
 * grupo do trajeto (anti-IDOR → 404). Usa SÓ os pontos já gravados, de todas
 * as sessões do trajeto. Some junto com eles na retenção (30 dias após o
 * encerramento). Nada é gravado aqui, e nenhum serviço externo de rotas é
 * consultado.
 */
export async function getJourneyRoute(
  db: Database,
  userId: string,
  journeyId: string,
): Promise<JourneyRouteView> {
  await loadAccessibleJourney(db, userId, journeyId);
  const rows = await db
    .select({
      sessionId: journeyLocationUpdates.sessionId,
      latitude: journeyLocationUpdates.latitude,
      longitude: journeyLocationUpdates.longitude,
      accuracy: journeyLocationUpdates.accuracy,
      capturedAt: journeyLocationUpdates.capturedAt,
    })
    .from(journeyLocationUpdates)
    .where(eq(journeyLocationUpdates.journeyId, journeyId))
    .orderBy(desc(journeyLocationUpdates.capturedAt), desc(journeyLocationUpdates.id))
    .limit(ROUTE_MAX_SOURCE_POINTS + 1);
  const truncated = rows.length > ROUTE_MAX_SOURCE_POINTS;
  // buildJourneyRoute ordena por horário; a ordem da consulta só escolhe QUAIS.
  return buildJourneyRoute(truncated ? rows.slice(0, ROUTE_MAX_SOURCE_POINTS) : rows, {
    truncated,
  });
}

// ------------------------------------------------------------------
// Retenção
// ------------------------------------------------------------------

export interface JourneyLocationCleanupSummary {
  journeys: number;
  updates: number;
  sessions: number;
}

/**
 * Apaga SOMENTE dados de localização (pontos e sessões) de trajetos
 * encerrados (ARRIVED/CANCELLED) há mais de `retentionDays`. Trajetos ACTIVE
 * ou OVERDUE em aberto nunca são tocados. Não apaga o trajeto em si (isso é da
 * retenção de 90 dias em journeys.service).
 */
export async function deleteExpiredJourneyLocationData(
  db: Database,
  now: Date = new Date(),
  retentionDays: number = LOCATION_RETENTION_DAYS,
): Promise<JourneyLocationCleanupSummary> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const expired = await db
    .select({ id: safeJourneys.id })
    .from(safeJourneys)
    .where(
      and(
        inArray(safeJourneys.status, ["ARRIVED", "CANCELLED"]),
        or(lt(safeJourneys.arrivedAt, cutoff), lt(safeJourneys.cancelledAt, cutoff)),
      ),
    );
  const journeyIds = expired.map((row) => row.id);
  if (journeyIds.length === 0) {
    return { journeys: 0, updates: 0, sessions: 0 };
  }

  return db.transaction(async (tx) => {
    const updates = await tx
      .delete(journeyLocationUpdates)
      .where(inArray(journeyLocationUpdates.journeyId, journeyIds))
      .returning({ id: journeyLocationUpdates.id });
    const sessions = await tx
      .delete(journeyLocationSessions)
      .where(inArray(journeyLocationSessions.journeyId, journeyIds))
      .returning({ id: journeyLocationSessions.id });
    return {
      journeys: journeyIds.length,
      updates: updates.length,
      sessions: sessions.length,
    };
  });
}

/** Contagem de pontos de uma sessão (testes/observabilidade; sem coordenadas). */
export async function countJourneySessionPoints(db: Database, sessionId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(journeyLocationUpdates)
    .where(eq(journeyLocationUpdates.sessionId, sessionId));
  return row?.count ?? 0;
}
