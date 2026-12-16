import { and, asc, count, eq, sql } from "drizzle-orm";
import type { Database } from "../../infrastructure/database/client.js";
import { safePlaces, users } from "../../infrastructure/database/schema.js";
import { enqueueSafePlaceAuditEffect, type DomainActionOptions } from "../../outbox/effects.js";
import { errors } from "../../shared/errors.js";
import {
  SAFE_PLACES_PER_USER_LIMIT,
  type CreateSafePlaceInput,
  type UpdateSafePlaceInput,
} from "./safe-places.schemas.js";

/**
 * Locais Seguros (ADR 0017).
 *
 * - Somente o dono lê, edita e apaga. Qualquer outro usuário recebe
 *   SAFE_PLACE_NOT_FOUND (404) — nunca 403, para não confirmar a existência.
 * - Limite de 20 por usuário, garantido sob lock da linha do usuário: duas
 *   criações concorrentes nunca passam juntas do limite.
 * - Efeitos (auditoria sem nome/coordenadas) no MESMO COMMIT, via outbox.
 * - Coordenadas só saem no detalhe/criação/edição (o dono precisa delas para
 *   editar no mapa); a listagem devolve só nome e raio.
 */

type Db = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface SafePlaceSummaryView {
  id: string;
  name: string;
  radiusMeters: number;
  createdAt: string;
  updatedAt: string;
}

export interface SafePlaceView extends SafePlaceSummaryView {
  latitude: number;
  longitude: number;
}

interface Row {
  id: string;
  userId: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  createdAt: Date;
  updatedAt: Date;
}

const selection = {
  id: safePlaces.id,
  userId: safePlaces.userId,
  name: safePlaces.name,
  latitude: safePlaces.latitude,
  longitude: safePlaces.longitude,
  radiusMeters: safePlaces.radiusMeters,
  createdAt: safePlaces.createdAt,
  updatedAt: safePlaces.updatedAt,
};

function toSummary(row: Row): SafePlaceSummaryView {
  return {
    id: row.id,
    name: row.name,
    radiusMeters: row.radiusMeters,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toView(row: Row): SafePlaceView {
  return { ...toSummary(row), latitude: row.latitude, longitude: row.longitude };
}

/** Local do PRÓPRIO usuário; de outro usuário ou inexistente → 404. */
export async function loadOwnedSafePlace(
  db: Db,
  userId: string,
  safePlaceId: string,
): Promise<Row> {
  const [row] = await db
    .select(selection)
    .from(safePlaces)
    .where(and(eq(safePlaces.id, safePlaceId), eq(safePlaces.userId, userId)))
    .limit(1);
  if (!row) throw errors.safePlaceNotFound();
  return row;
}

export async function listSafePlaces(
  db: Database,
  userId: string,
): Promise<SafePlaceSummaryView[]> {
  const rows = await db
    .select(selection)
    .from(safePlaces)
    .where(eq(safePlaces.userId, userId))
    .orderBy(asc(safePlaces.name), asc(safePlaces.createdAt));
  return rows.map(toSummary);
}

export async function getSafePlace(
  db: Database,
  userId: string,
  safePlaceId: string,
): Promise<SafePlaceView> {
  return toView(await loadOwnedSafePlace(db, userId, safePlaceId));
}

export async function createSafePlace(
  db: Database,
  userId: string,
  input: CreateSafePlaceInput,
  options: DomainActionOptions = {},
): Promise<SafePlaceView> {
  const row = await db.transaction(async (tx) => {
    // Serializa criações do mesmo usuário: o limite vale mesmo sob concorrência.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const [current] = await tx
      .select({ total: count() })
      .from(safePlaces)
      .where(eq(safePlaces.userId, userId));
    if (Number(current?.total ?? 0) >= SAFE_PLACES_PER_USER_LIMIT) {
      throw errors.safePlaceLimitReached(SAFE_PLACES_PER_USER_LIMIT);
    }
    const [created] = await tx
      .insert(safePlaces)
      .values({
        userId,
        name: input.name,
        latitude: input.latitude,
        longitude: input.longitude,
        radiusMeters: input.radiusMeters,
      })
      .returning(selection);
    if (!created) throw new Error("Falha ao criar Local Seguro.");
    await enqueueSafePlaceAuditEffect(tx, {
      action: "CREATED",
      safePlaceId: created.id,
      actorUserId: userId,
      requestId: options.requestId ?? null,
    });
    return created;
  });
  return toView(row);
}

export async function updateSafePlace(
  db: Database,
  userId: string,
  safePlaceId: string,
  input: UpdateSafePlaceInput,
  now: Date = new Date(),
  options: DomainActionOptions = {},
): Promise<SafePlaceView> {
  const row = await db.transaction(async (tx) => {
    // Só colunas explícitas — nunca espalhar o body (mass assignment).
    const changes: Partial<Pick<Row, "name" | "latitude" | "longitude" | "radiusMeters">> = {};
    if (input.name !== undefined) changes.name = input.name;
    if (input.latitude !== undefined) changes.latitude = input.latitude;
    if (input.longitude !== undefined) changes.longitude = input.longitude;
    if (input.radiusMeters !== undefined) changes.radiusMeters = input.radiusMeters;
    const [updated] = await tx
      .update(safePlaces)
      .set({ ...changes, updatedAt: now })
      .where(and(eq(safePlaces.id, safePlaceId), eq(safePlaces.userId, userId)))
      .returning(selection);
    if (!updated) throw errors.safePlaceNotFound();
    await enqueueSafePlaceAuditEffect(tx, {
      action: "UPDATED",
      safePlaceId,
      actorUserId: userId,
      requestId: options.requestId ?? null,
    });
    return updated;
  });
  return toView(row);
}

/**
 * Apaga o local. Trajetos que o usaram mantêm o snapshot (nome, área) e só
 * perdem a referência (`destination_safe_place_id` → NULL, via FK).
 */
export async function deleteSafePlace(
  db: Database,
  userId: string,
  safePlaceId: string,
  options: DomainActionOptions = {},
): Promise<void> {
  await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(safePlaces)
      .where(and(eq(safePlaces.id, safePlaceId), eq(safePlaces.userId, userId)))
      .returning({ id: safePlaces.id });
    if (deleted.length === 0) throw errors.safePlaceNotFound();
    await enqueueSafePlaceAuditEffect(tx, {
      action: "DELETED",
      safePlaceId,
      actorUserId: userId,
      requestId: options.requestId ?? null,
    });
  });
}

/** Quantidade de locais do usuário (exportação/exclusão de conta; sem dados). */
export async function countSafePlaces(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(safePlaces)
    .where(eq(safePlaces.userId, userId));
  return row?.total ?? 0;
}
