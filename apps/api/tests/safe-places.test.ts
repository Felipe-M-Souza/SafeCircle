import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import { sendJourneyLiveLocationUpdate } from "../src/modules/journeys/journey-live-location.service.js";
import { EARTH_MEAN_RADIUS_METERS, haversineMeters, isWithinRadius } from "../src/shared/geo.js";
import { createTestApp } from "./helpers/app.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import {
  ageLatestJourneyPoint,
  getJourney,
  journeyAction,
  postJourney,
  sendJourneyLocation,
  startJourneyLocation,
} from "./helpers/journeys.js";
import { drainOutbox } from "./helpers/outbox.js";
import { registerActiveDevice } from "./helpers/push.js";
import { createCleaner } from "./helpers/test-db.js";

/**
 * Locais Seguros v1 (ADR 0017). Coordenadas SINTÉTICAS (oceano Atlântico,
 * longe de qualquer endereço real).
 */

const cleaner = createCleaner();
const push = new FakePushProvider();
let app: FastifyInstance;

const CENTER = { latitude: -30.5, longitude: -40.5 };

/** Ponto a `meters` metros ao norte de `CENTER` (meridiano: distância exata). */
function northOf(meters: number) {
  return {
    latitude: CENTER.latitude + (meters / EARTH_MEAN_RADIUS_METERS) * (180 / Math.PI),
    longitude: CENTER.longitude,
  };
}

beforeAll(async () => {
  app = await createTestApp({ pushProvider: push });
});
afterAll(async () => {
  await app.close();
  await cleaner.close();
});
beforeEach(async () => {
  await cleaner.truncate();
  push.reset();
});

function placeRequest(
  user: TestUser,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: Record<string, unknown>,
) {
  return app.inject({ method, url, headers: authHeaders(user), payload });
}

async function createPlace(
  user: TestUser,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; name: string; radiusMeters: number }> {
  const res = await placeRequest(user, "POST", "/safe-places", {
    name: "Casa",
    ...CENTER,
    radiusMeters: 150,
    ...overrides,
  });
  if (res.statusCode !== 201) throw new Error(`Falha ao criar local: ${res.payload}`);
  return res.json();
}

async function outboxTypes(aggregateId?: string): Promise<string[]> {
  const rows = aggregateId
    ? await cleaner.sql<{ event_type: string }[]>`
        SELECT event_type FROM outbox_events WHERE aggregate_id = ${aggregateId} ORDER BY event_type`
    : await cleaner.sql<{ event_type: string }[]>`
        SELECT event_type FROM outbox_events ORDER BY event_type`;
  return rows.map((row) => row.event_type);
}

// ==================================================================
// Distância
// ==================================================================

describe("Haversine", () => {
  it("mede distâncias conhecidas com precisão de centímetros", () => {
    expect(haversineMeters(CENTER, CENTER)).toBe(0);
    expect(haversineMeters(CENTER, northOf(150))).toBeCloseTo(150, 6);
    // 1° de latitude ≈ 111,195 km na esfera média.
    expect(
      haversineMeters({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 }),
    ).toBeCloseTo(111_195.08, 1);
  });

  it("a borda conta como dentro; um centímetro além, fora", () => {
    const edge = northOf(150);
    expect(isWithinRadius(edge, CENTER, haversineMeters(edge, CENTER))).toBe(true);
    expect(isWithinRadius(northOf(149.99), CENTER, 150)).toBe(true);
    expect(isWithinRadius(northOf(150.01), CENTER, 150)).toBe(false);
  });
});

// ==================================================================
// CRUD e propriedade
// ==================================================================

describe("Locais Seguros — CRUD do dono", () => {
  let owner: TestUser;
  let other: TestUser;

  beforeEach(async () => {
    owner = await registerUser(app, { name: "Felipe" });
    other = await registerUser(app, { name: "Outra Pessoa" });
  });

  it("cria, lista (sem coordenadas), detalha, edita e exclui", async () => {
    const created = await placeRequest(owner, "POST", "/safe-places", {
      name: "  Casa   da  Vó ",
      ...CENTER,
      radiusMeters: 150,
    });
    expect(created.statusCode).toBe(201);
    const place = created.json();
    expect(place).toMatchObject({ name: "Casa da Vó", radiusMeters: 150, ...CENTER });
    expect(place.userId).toBeUndefined();

    const list = await placeRequest(owner, "GET", "/safe-places");
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([
      {
        id: place.id,
        name: "Casa da Vó",
        radiusMeters: 150,
        createdAt: place.createdAt,
        updatedAt: place.updatedAt,
      },
    ]);
    // A listagem não carrega coordenadas.
    expect(list.payload).not.toMatch(/latitude|longitude|-30\.5|-40\.5/);

    const detail = await placeRequest(owner, "GET", `/safe-places/${place.id}`);
    expect(detail.json()).toMatchObject({ id: place.id, ...CENTER });

    const patched = await placeRequest(owner, "PATCH", `/safe-places/${place.id}`, {
      name: "Casa",
      radiusMeters: 250,
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ name: "Casa", radiusMeters: 250, ...CENTER });

    const moved = await placeRequest(owner, "PATCH", `/safe-places/${place.id}`, {
      latitude: -30.6,
      longitude: -40.6,
    });
    expect(moved.json()).toMatchObject({ latitude: -30.6, longitude: -40.6, radiusMeters: 250 });

    const deleted = await placeRequest(owner, "DELETE", `/safe-places/${place.id}`);
    expect(deleted.statusCode).toBe(204);
    expect((await placeRequest(owner, "GET", "/safe-places")).json()).toEqual([]);
    expect((await placeRequest(owner, "GET", `/safe-places/${place.id}`)).statusCode).toBe(404);
  });

  it("lista vazia para quem não cadastrou nada", async () => {
    const res = await placeRequest(owner, "GET", "/safe-places");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it("anti-IDOR: local de outra pessoa é 404 em GET, PATCH e DELETE — e nada muda", async () => {
    const place = await createPlace(owner);
    for (const method of ["GET", "PATCH", "DELETE"] as const) {
      const res = await placeRequest(
        other,
        method,
        `/safe-places/${place.id}`,
        method === "PATCH" ? { name: "Invadido" } : undefined,
      );
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe("SAFE_PLACE_NOT_FOUND");
    }
    // Inexistente e malformado: mesma resposta (não revela existência).
    expect((await placeRequest(other, "GET", `/safe-places/${randomUUID()}`)).statusCode).toBe(404);
    expect((await placeRequest(other, "GET", "/safe-places/nao-e-uuid")).statusCode).toBe(404);
    // A outra pessoa não lista os locais do dono.
    expect((await placeRequest(other, "GET", "/safe-places")).json()).toEqual([]);
    expect((await placeRequest(owner, "GET", `/safe-places/${place.id}`)).json().name).toBe("Casa");
  });

  it("sem autenticação: 401", async () => {
    const res = await app.inject({ method: "GET", url: "/safe-places" });
    expect(res.statusCode).toBe(401);
  });

  it("mass assignment: campos de identidade/propriedade são recusados", async () => {
    const res = await placeRequest(owner, "POST", "/safe-places", {
      name: "Casa",
      ...CENTER,
      radiusMeters: 150,
      userId: other.userId,
    });
    expect(res.statusCode).toBe(400);
    const place = await createPlace(owner);
    const patch = await placeRequest(owner, "PATCH", `/safe-places/${place.id}`, {
      userId: other.userId,
    });
    expect(patch.statusCode).toBe(400);
    const [row] = await cleaner.sql<{ user_id: string }[]>`
      SELECT user_id FROM safe_places WHERE id = ${place.id}`;
    expect(row?.user_id).toBe(owner.userId);
  });

  it.each([
    ["latitude acima de 90", { latitude: 90.0001 }],
    ["latitude abaixo de -90", { latitude: -90.0001 }],
    ["longitude acima de 180", { longitude: 180.0001 }],
    ["longitude abaixo de -180", { longitude: -180.0001 }],
    ["latitude em texto", { latitude: "-30.5" }],
    ["raio 49", { radiusMeters: 49 }],
    ["raio 1001", { radiusMeters: 1001 }],
    ["raio decimal", { radiusMeters: 150.5 }],
    ["nome vazio", { name: "   " }],
    ["nome com 61 caracteres", { name: "x".repeat(61) }],
    ["sem raio", { radiusMeters: undefined }],
  ])("valida: %s → 400", async (_label, override) => {
    const res = await placeRequest(owner, "POST", "/safe-places", {
      name: "Casa",
      ...CENTER,
      radiusMeters: 150,
      ...override,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("VALIDATION_ERROR");
  });

  it.each([
    ["raio 50", { radiusMeters: 50 }],
    ["raio 1000", { radiusMeters: 1000 }],
    ["polos e antimeridiano", { latitude: 90, longitude: -180 }],
    ["nome com 60 caracteres", { name: "x".repeat(60) }],
  ])("aceita o limite: %s", async (_label, override) => {
    const res = await placeRequest(owner, "POST", "/safe-places", {
      name: "Casa",
      ...CENTER,
      radiusMeters: 150,
      ...override,
    });
    expect(res.statusCode).toBe(201);
  });

  it("PATCH: latitude sem longitude e corpo vazio são recusados", async () => {
    const place = await createPlace(owner);
    expect(
      (await placeRequest(owner, "PATCH", `/safe-places/${place.id}`, { latitude: -30.6 }))
        .statusCode,
    ).toBe(400);
    expect((await placeRequest(owner, "PATCH", `/safe-places/${place.id}`, {})).statusCode).toBe(
      400,
    );
  });

  it("limite de 20 por usuário (o de outra pessoa não conta)", async () => {
    for (let i = 0; i < 20; i += 1) await createPlace(owner, { name: `Local ${i}` });
    const over = await placeRequest(owner, "POST", "/safe-places", {
      name: "21º",
      ...CENTER,
      radiusMeters: 150,
    });
    expect(over.statusCode).toBe(409);
    expect(over.json().code).toBe("SAFE_PLACE_LIMIT_REACHED");
    expect((await createPlace(other)).name).toBe("Casa");

    // Excluir um libera a vaga.
    const [first] = (await placeRequest(owner, "GET", "/safe-places")).json();
    await placeRequest(owner, "DELETE", `/safe-places/${first.id}`);
    expect((await createPlace(owner, { name: "Novo" })).name).toBe("Novo");
  });

  it("limite sob concorrência: 25 criações simultâneas param em 20", async () => {
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        placeRequest(owner, "POST", "/safe-places", {
          name: `Local ${i}`,
          ...CENTER,
          radiusMeters: 150,
        }),
      ),
    );
    expect(results.filter((res) => res.statusCode === 201)).toHaveLength(20);
    expect(results.filter((res) => res.statusCode === 409)).toHaveLength(5);
    const [row] = await cleaner.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM safe_places WHERE user_id = ${owner.userId}`;
    expect(row?.count).toBe(20);
  });

  it("auditoria de criar/editar/excluir sem nome nem coordenadas", async () => {
    const place = await createPlace(owner, { name: "Casa Secreta" });
    await placeRequest(owner, "PATCH", `/safe-places/${place.id}`, { radiusMeters: 300 });
    await placeRequest(owner, "DELETE", `/safe-places/${place.id}`);
    await drainOutbox(app);
    const rows = await cleaner.sql<
      { event_type: string; target_id: string; metadata: unknown; group_id: string | null }[]
    >`SELECT event_type, target_id, metadata, group_id FROM audit_events
      WHERE target_type = 'SAFE_PLACE' ORDER BY created_at`;
    // `created_at` da auditoria é o momento em que o worker materializa a linha;
    // o outbox processa em lote, sem ordem garantida entre eventos. Comparar o
    // conjunto (cada evento exatamente uma vez), não a ordem.
    expect(rows.map((row) => row.event_type).sort()).toEqual([
      "SAFE_PLACE_CREATED",
      "SAFE_PLACE_DELETED",
      "SAFE_PLACE_UPDATED",
    ]);
    expect(rows.every((row) => row.target_id === place.id && row.group_id === null)).toBe(true);
    const raw = JSON.stringify(rows);
    expect(JSON.stringify(rows.map((row) => row.metadata))).not.toMatch(/300|radius/);
    expect(raw).not.toMatch(/Casa Secreta|-30\.5|-40\.5/);
  });

  it("exclusão da conta apaga os locais em cascata", async () => {
    await createPlace(owner);
    await createPlace(owner, { name: "Trabalho" });
    await cleaner.sql`DELETE FROM users WHERE id = ${owner.userId}`;
    const [row] = await cleaner.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM safe_places WHERE user_id = ${owner.userId}`;
    expect(row?.count).toBe(0);
  });

  it("exportação de dados inclui os próprios locais", async () => {
    await createPlace(owner);
    const res = await app.inject({
      method: "GET",
      url: "/me/privacy/export",
      headers: authHeaders(owner),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().safePlaces).toEqual([
      expect.objectContaining({ name: "Casa", radiusMeters: 150, ...CENTER }),
    ]);
  });
});

// ==================================================================
// Trajeto com Local Seguro
// ==================================================================

describe("Trajeto com Local Seguro como destino", () => {
  let owner: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let groupId: string;

  beforeEach(async () => {
    owner = await registerUser(app, { name: "Felipe" });
    member = await registerUser(app, { name: "Maria" });
    outsider = await registerUser(app, { name: "Fora" });
    groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await drainOutbox(app);
    push.reset();
  });

  async function startJourneyTo(placeId: string, overrides: Record<string, unknown> = {}) {
    const res = await postJourney(app, owner, {
      groupId,
      durationMinutes: 30,
      destinationSafePlaceId: placeId,
      liveLocationEnabled: true,
      ...overrides,
    });
    expect(res.statusCode).toBe(201);
    const journey = res.json();
    expect((await startJourneyLocation(app, owner, journey.id)).statusCode).toBe(201);
    return journey as { id: string };
  }

  async function send(journeyId: string, point: { latitude: number; longitude: number }) {
    await ageLatestJourneyPoint(cleaner.sql, journeyId);
    return sendJourneyLocation(app, owner, journeyId, {
      clientUpdateId: randomUUID(),
      ...point,
      accuracy: 10,
      capturedAt: new Date().toISOString(),
    });
  }

  async function enteredAt(journeyId: string): Promise<Date | null> {
    const [row] = await cleaner.sql<{ destination_area_entered_at: Date | null }[]>`
      SELECT destination_area_entered_at FROM safe_journeys WHERE id = ${journeyId}`;
    return row?.destination_area_entered_at ?? null;
  }

  it("cria com snapshot: nome no destino, raio exposto, coordenadas não", async () => {
    const place = await createPlace(owner, { name: "Casa", radiusMeters: 150 });
    const res = await postJourney(app, owner, {
      groupId,
      durationMinutes: 30,
      destinationSafePlaceId: place.id,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      destinationLabel: "Casa",
      destinationKind: "SAFE_PLACE",
      destinationRadiusMeters: 150,
      destinationAreaEnteredAt: null,
      status: "ACTIVE",
    });
    // Nem o dono nem o membro recebem as coordenadas do destino.
    const asMember = await getJourney(app, member, res.json().id);
    expect(asMember.json()).toMatchObject({
      destinationLabel: "Casa",
      destinationRadiusMeters: 150,
    });
    expect(res.payload + asMember.payload).not.toMatch(/-30\.5|-40\.5|destinationLatitude/);
  });

  it("destino em texto e sem destino continuam funcionando", async () => {
    const text = await postJourney(app, owner, {
      groupId,
      durationMinutes: 30,
      destinationLabel: "Rodoviária",
    });
    expect(text.json()).toMatchObject({
      destinationLabel: "Rodoviária",
      destinationKind: "TEXT",
      destinationRadiusMeters: null,
    });
    await journeyAction(app, owner, text.json().id, "cancel");
    const none = await postJourney(app, owner, { groupId, durationMinutes: 30 });
    expect(none.json()).toMatchObject({ destinationLabel: null, destinationKind: "NONE" });
  });

  it("Local Seguro inexistente ou de outra pessoa → 404, nada é criado", async () => {
    const foreign = await createPlace(outsider, { name: "Casa do outro" });
    for (const id of [randomUUID(), foreign.id]) {
      const res = await postJourney(app, owner, {
        groupId,
        durationMinutes: 30,
        destinationSafePlaceId: id,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe("SAFE_PLACE_NOT_FOUND");
    }
    // Um membro do grupo também não usa o local do dono.
    const ownerPlace = await createPlace(owner);
    const byMember = await postJourney(app, member, {
      groupId,
      durationMinutes: 30,
      destinationSafePlaceId: ownerPlace.id,
    });
    expect(byMember.statusCode).toBe(404);
    const [row] = await cleaner.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM safe_journeys`;
    expect(row?.count).toBe(0);
  });

  it("Local Seguro e destino em texto juntos → 400", async () => {
    const place = await createPlace(owner);
    const res = await postJourney(app, owner, {
      groupId,
      durationMinutes: 30,
      destinationSafePlaceId: place.id,
      destinationLabel: "Casa",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("VALIDATION_ERROR");
  });

  it("editar ou excluir o local depois não muda o trajeto (snapshot)", async () => {
    const place = await createPlace(owner, { name: "Casa", radiusMeters: 150 });
    const journey = await startJourneyTo(place.id);

    await placeRequest(owner, "PATCH", `/safe-places/${place.id}`, {
      name: "Outro nome",
      radiusMeters: 1000,
      latitude: 10,
      longitude: 10,
    });
    let view = (await getJourney(app, owner, journey.id)).json();
    expect(view).toMatchObject({ destinationLabel: "Casa", destinationRadiusMeters: 150 });

    await placeRequest(owner, "DELETE", `/safe-places/${place.id}`);
    view = (await getJourney(app, owner, journey.id)).json();
    expect(view).toMatchObject({ destinationLabel: "Casa", destinationKind: "SAFE_PLACE" });
    const [row] = await cleaner.sql<{ destination_safe_place_id: string | null }[]>`
      SELECT destination_safe_place_id FROM safe_journeys WHERE id = ${journey.id}`;
    expect(row?.destination_safe_place_id).toBeNull();

    // A detecção usa o snapshot original, não o local editado/apagado.
    const res = await send(journey.id, northOf(100));
    expect(res.statusCode).toBe(201);
    expect(await enteredAt(journey.id)).not.toBeNull();
  });

  it("idempotência: retry com a mesma chave depois de apagar o local reencontra o trajeto", async () => {
    const place = await createPlace(owner);
    const key = randomUUID();
    const payload = { groupId, durationMinutes: 30, destinationSafePlaceId: place.id };
    const first = await postJourney(app, owner, payload, key);
    await placeRequest(owner, "DELETE", `/safe-places/${place.id}`);
    const again = await postJourney(app, owner, payload, key);
    expect(again.statusCode).toBe(201);
    expect(again.json().id).toBe(first.json().id);
    // Mesma chave, outro destino → 409.
    const other = await createPlace(owner, { name: "Trabalho" });
    const reused = await postJourney(
      app,
      owner,
      { ...payload, destinationSafePlaceId: other.id },
      key,
    );
    expect(reused.statusCode).toBe(409);
  });

  it("fora → dentro: uma única entrada, trajeto continua ACTIVE, efeitos no mesmo commit", async () => {
    const place = await createPlace(owner, { name: "Casa", radiusMeters: 150 });
    const journey = await startJourneyTo(place.id);
    await drainOutbox(app);

    // Fora (2 km).
    expect((await send(journey.id, northOf(2000))).statusCode).toBe(201);
    expect(await enteredAt(journey.id)).toBeNull();
    expect(await outboxTypes(journey.id)).not.toContain("PUSH_JOURNEY_DESTINATION_AREA_ENTERED");

    // Dentro (100 m).
    expect((await send(journey.id, northOf(100))).statusCode).toBe(201);
    expect(await enteredAt(journey.id)).not.toBeNull();
    // Worker ainda não rodou: os três efeitos já estão duráveis na outbox.
    const types = await outboxTypes(journey.id);
    expect(types.filter((t) => t.includes("DESTINATION_AREA_ENTERED")).sort()).toEqual([
      "AUDIT_JOURNEY_DESTINATION_AREA_ENTERED",
      "PUSH_JOURNEY_DESTINATION_AREA_ENTERED",
      "REALTIME_JOURNEY_DESTINATION_AREA_ENTERED",
    ]);

    // Mais pontos dentro, saindo e voltando: nunca outra entrada.
    await send(journey.id, northOf(50));
    await send(journey.id, northOf(3000));
    await send(journey.id, northOf(10));
    const after = await outboxTypes(journey.id);
    expect(after.filter((t) => t === "PUSH_JOURNEY_DESTINATION_AREA_ENTERED")).toHaveLength(1);

    const view = (await getJourney(app, member, journey.id)).json();
    expect(view.status).toBe("ACTIVE");
    expect(view.destinationAreaEnteredAt).not.toBeNull();
    expect(view.arrivedAt).toBeNull();

    // Chegada continua sendo confirmação humana.
    const arrived = await journeyAction(app, owner, journey.id, "arrive");
    expect(arrived.json().status).toBe("ARRIVED");
  });

  it("borda: 149,99 m entra; 150,01 m não", async () => {
    const place = await createPlace(owner, { radiusMeters: 150 });
    const journey = await startJourneyTo(place.id);
    await send(journey.id, northOf(150.01));
    expect(await enteredAt(journey.id)).toBeNull();
    await send(journey.id, northOf(149.99));
    expect(await enteredAt(journey.id)).not.toBeNull();
  });

  it("muito próximo de fora (raio mínimo 50 m, ponto a 51 m) não entra", async () => {
    const place = await createPlace(owner, { radiusMeters: 50 });
    const journey = await startJourneyTo(place.id);
    await send(journey.id, northOf(51));
    expect(await enteredAt(journey.id)).toBeNull();
    await send(journey.id, northOf(0));
    expect(await enteredAt(journey.id)).not.toBeNull();
  });

  it("retry do mesmo ponto (mesmo clientUpdateId) não duplica a entrada", async () => {
    const place = await createPlace(owner);
    const journey = await startJourneyTo(place.id);
    const point = {
      clientUpdateId: randomUUID(),
      ...northOf(20),
      accuracy: 10,
      capturedAt: new Date().toISOString(),
    };
    const first = await sendJourneyLocation(app, owner, journey.id, point);
    const retry = await sendJourneyLocation(app, owner, journey.id, point);
    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(200);
    expect(
      (await outboxTypes(journey.id)).filter((t) => t === "PUSH_JOURNEY_DESTINATION_AREA_ENTERED"),
    ).toHaveLength(1);
  });

  it("concorrência: pontos simultâneos dentro da área geram UMA entrada", async () => {
    const place = await createPlace(owner);
    const journey = await startJourneyTo(place.id);
    // Direto no serviço, com `now` à frente, para que todos passem do throttling
    // e disputem a mesma linha do trajeto ao mesmo tempo.
    const now = new Date(Date.now() + 60_000);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        sendJourneyLiveLocationUpdate(
          app.db,
          owner.userId,
          journey.id,
          {
            clientUpdateId: randomUUID(),
            ...northOf(10 + i),
            accuracy: 10,
            capturedAt: new Date().toISOString(),
          },
          now,
        ),
      ),
    );
    const accepted = results.filter((r) => r.status === "fulfilled");
    // Todos passam do throttling e disputam a mesma linha do trajeto.
    expect(accepted).toHaveLength(6);
    const entered = accepted.filter(
      (r) => r.status === "fulfilled" && r.value.destinationAreaEntered,
    );
    expect(entered).toHaveLength(1);
    const types = await outboxTypes(journey.id);
    for (const type of [
      "PUSH_JOURNEY_DESTINATION_AREA_ENTERED",
      "REALTIME_JOURNEY_DESTINATION_AREA_ENTERED",
      "AUDIT_JOURNEY_DESTINATION_AREA_ENTERED",
    ]) {
      expect(types.filter((t) => t === type)).toHaveLength(1);
    }
  });

  it("atomicidade: se a outbox falha, nem o ponto nem a entrada ficam gravados", async () => {
    const place = await createPlace(owner);
    const journey = await startJourneyTo(place.id);
    const point = {
      clientUpdateId: randomUUID(),
      ...northOf(20),
      accuracy: 10,
      capturedAt: new Date().toISOString(),
    };
    await cleaner.sql.unsafe(`ALTER TABLE outbox_events ADD CONSTRAINT test_block_area_entered
      CHECK (event_type <> 'PUSH_JOURNEY_DESTINATION_AREA_ENTERED') NOT VALID`);
    try {
      const failed = await sendJourneyLocation(app, owner, journey.id, point);
      expect(failed.statusCode).toBe(500);
      expect(await enteredAt(journey.id)).toBeNull();
      const [row] = await cleaner.sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM journey_location_updates WHERE journey_id = ${journey.id}`;
      expect(row?.count).toBe(0);
    } finally {
      await cleaner.sql.unsafe(
        "ALTER TABLE outbox_events DROP CONSTRAINT IF EXISTS test_block_area_entered",
      );
    }
    // O retry do MESMO ponto, com a outbox de volta, registra tudo junto.
    const ok = await sendJourneyLocation(app, owner, journey.id, point);
    expect(ok.statusCode).toBe(201);
    expect(await enteredAt(journey.id)).not.toBeNull();
  });

  it("trajeto sem Local Seguro nunca registra entrada", async () => {
    const res = await postJourney(app, owner, {
      groupId,
      durationMinutes: 30,
      destinationLabel: "Casa",
      liveLocationEnabled: true,
    });
    const journey = res.json();
    await startJourneyLocation(app, owner, journey.id);
    await send(journey.id, CENTER);
    expect(await enteredAt(journey.id)).toBeNull();
  });

  it("trajeto OVERDUE ainda registra a entrada (e continua OVERDUE)", async () => {
    const place = await createPlace(owner);
    const journey = await startJourneyTo(place.id);
    await cleaner.sql`UPDATE safe_journeys SET expected_arrival_at = now() - interval '1 minute'
      WHERE id = ${journey.id}`;
    await app.journeyScheduler.runOnce();
    await send(journey.id, northOf(5));
    const view = (await getJourney(app, owner, journey.id)).json();
    expect(view.status).toBe("OVERDUE");
    expect(view.destinationAreaEnteredAt).not.toBeNull();
  });

  it("push e realtime: aviso honesto, sem coordenadas, para o grupo exceto o dono", async () => {
    const memberDevice = await registerActiveDevice(app, member);
    await registerActiveDevice(app, owner);
    const place = await createPlace(owner, { name: "Casa", radiusMeters: 150 });
    const journey = await startJourneyTo(place.id);
    await drainOutbox(app);
    push.reset();

    await send(journey.id, northOf(30));
    await drainOutbox(app);

    const areaMessages = push.messages.filter(
      (message) => message.data?.type === "SAFE_JOURNEY_DESTINATION_AREA_ENTERED",
    );
    expect(areaMessages).toHaveLength(1);
    const [message] = areaMessages;
    expect(message!.to).toBe(memberDevice.token);
    expect(message!.title).toBe("Chegou perto do destino");
    expect(message!.body).toBe("Felipe entrou na área de Casa.");
    expect(message!.data).toEqual({
      type: "SAFE_JOURNEY_DESTINATION_AREA_ENTERED",
      journeyId: journey.id,
      groupId,
    });
    const raw = JSON.stringify(areaMessages);
    expect(raw).not.toMatch(/-30\.|-40\.|latitude|longitude|radius|segurança/i);

    const [outbox] = await cleaner.sql<{ payload: unknown }[]>`
      SELECT payload FROM outbox_events
      WHERE event_type = 'REALTIME_JOURNEY_DESTINATION_AREA_ENTERED'`;
    expect(outbox?.payload).toEqual({
      version: 1,
      journeyId: journey.id,
      groupId,
      userId: owner.userId,
    });
  });

  it("push não sai se o trajeto já foi finalizado antes da entrega", async () => {
    await registerActiveDevice(app, member);
    const place = await createPlace(owner);
    const journey = await startJourneyTo(place.id);
    await drainOutbox(app);
    push.reset();
    await send(journey.id, northOf(30));
    await journeyAction(app, owner, journey.id, "arrive");
    await drainOutbox(app);
    expect(
      push.messages.filter((m) => m.data?.type === "SAFE_JOURNEY_DESTINATION_AREA_ENTERED"),
    ).toHaveLength(0);
  });
});
