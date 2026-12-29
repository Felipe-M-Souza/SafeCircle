import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import {
  ageLatestJourneyPoint,
  createJourney,
  getJourney,
  postJourney,
  sendJourneyLocation,
  startJourneyLocation,
  syntheticJourneyPoint,
} from "./helpers/journeys.js";
import {
  ROUTE_GAP_MS,
  ROUTE_MAX_RENDER_POINTS,
  buildJourneyRoute,
  distanceMeters,
  type RouteSourcePoint,
} from "../src/modules/journeys/journey-route.js";

/**
 * Trajeto Seguro 2.0 (missão 05.03): rota percorrida, distância e meio de
 * transporte. Coordenadas SINTÉTICAS (oceano), nunca localização real.
 */

const T0 = new Date("2026-12-29T12:00:00.000Z").getTime();
/** ~11,1 m por passo em latitude. */
const STEP = 0.0001;

function pt(
  i: number,
  opts: Partial<RouteSourcePoint> & { dtSec?: number; lat?: number } = {},
): RouteSourcePoint {
  return {
    sessionId: opts.sessionId ?? "s1",
    latitude: opts.lat ?? -30.5 + i * STEP,
    longitude: opts.longitude ?? -40.5,
    accuracy: opts.accuracy === undefined ? 8 : opts.accuracy,
    capturedAt: new Date(T0 + (opts.dtSec ?? i * 5) * 1000),
  };
}

describe("buildJourneyRoute (puro)", () => {
  it("sem pontos: rota vazia, distância 0 e sem início", () => {
    expect(buildJourneyRoute([])).toEqual({
      segments: [],
      start: null,
      distanceMeters: 0,
      gaps: 0,
      pointCount: 0,
      truncated: false,
    });
  });

  it("andando em linha reta: soma a distância percorrida e marca o início", () => {
    const points = Array.from({ length: 11 }, (_, i) => pt(i * 2)); // passos de ~22 m
    const route = buildJourneyRoute(points);
    const expected = distanceMeters(points[0]!, points[10]!);
    expect(route.distanceMeters).toBeGreaterThan(expected - 5);
    expect(route.distanceMeters).toBeLessThan(expected + 5);
    expect(route.start).toEqual({
      latitude: points[0]!.latitude,
      longitude: points[0]!.longitude,
      capturedAt: points[0]!.capturedAt.toISOString(),
    });
    expect(route.segments).toHaveLength(1);
    expect(route.gaps).toBe(0);
  });

  it("parado com GPS oscilando: não acumula distância artificial", () => {
    // 60 amostras (5 min) oscilando ±3 m em volta do mesmo lugar.
    const points = Array.from({ length: 60 }, (_, i) =>
      pt(0, { dtSec: i * 5, lat: -30.5 + (i % 2 === 0 ? 0.00003 : -0.00003), accuracy: 6 }),
    );
    expect(buildJourneyRoute(points).distanceMeters).toBe(0);
  });

  it("pontos fora de ordem e duplicados: ordena pela captura e conta uma vez", () => {
    const ordered = Array.from({ length: 6 }, (_, i) => pt(i * 2));
    const shuffled = [
      ordered[3]!,
      ordered[0]!,
      ordered[5]!,
      ordered[1]!,
      ordered[1]!,
      ordered[4]!,
      ordered[2]!,
    ];
    const a = buildJourneyRoute(ordered);
    const b = buildJourneyRoute(shuffled);
    expect(b.distanceMeters).toBe(a.distanceMeters);
    expect(b.pointCount).toBe(6);
    expect(b.segments[0]!.map((p) => p.capturedAt)).toEqual(
      [...b.segments[0]!.map((p) => p.capturedAt)].sort(),
    );
  });

  it("salto impossível (erro de GPS): descartado, sem somar quilômetros", () => {
    const points = [pt(0), pt(2), pt(4), { ...pt(5), latitude: -29.5 }, pt(6), pt(8)];
    const route = buildJourneyRoute(points);
    expect(route.distanceMeters).toBeLessThan(120);
    expect(route.pointCount).toBe(5);
  });

  it("vários saltos seguidos: o ponto antigo era o erro — recomeça sem somar o salto", () => {
    const bad = { ...pt(0), latitude: -29.5 };
    const good = Array.from({ length: 8 }, (_, i) => pt(i * 2 + 2));
    const route = buildJourneyRoute([bad, ...good]);
    expect(route.distanceMeters).toBeLessThan(200);
    expect(route.segments.at(-1)!.length).toBeGreaterThan(2);
  });

  it("precisão ruim (> 100 m) e coordenadas inválidas ficam de fora", () => {
    const points = [
      pt(0),
      { ...pt(2), accuracy: 250 },
      { ...pt(4), latitude: Number.NaN },
      { ...pt(6), latitude: 123 },
      pt(8),
    ];
    expect(buildJourneyRoute(points).pointCount).toBe(2);
  });

  it("interrupção de conexão (> 2 min sem pontos): trecho novo, sem ligar a linha", () => {
    const before = [pt(0), pt(2), pt(4)];
    const after = [
      pt(10, { dtSec: 30 + ROUTE_GAP_MS / 1000 }),
      pt(12, { dtSec: 35 + ROUTE_GAP_MS / 1000 }),
    ];
    const route = buildJourneyRoute([...before, ...after]);
    expect(route.segments).toHaveLength(2);
    expect(route.gaps).toBe(1);
    // A distância inclui a reta entre os trechos (mínimo comprovado).
    expect(route.distanceMeters).toBeGreaterThan(distanceMeters(before[0]!, after[1]!) - 5);
  });

  it("outra sessão de compartilhamento também abre um trecho novo", () => {
    const route = buildJourneyRoute([
      pt(0),
      pt(2),
      pt(4, { sessionId: "s2" }),
      pt(6, { sessionId: "s2" }),
    ]);
    expect(route.segments).toHaveLength(2);
    expect(route.gaps).toBe(1);
  });

  it(`muitos pontos: no máximo ${ROUTE_MAX_RENDER_POINTS} para desenhar, sem perder início e fim`, () => {
    const points = Array.from({ length: 5000 }, (_, i) => pt(i * 2, { dtSec: i * 5 }));
    const route = buildJourneyRoute(points);
    const drawn = route.segments.flat();
    expect(drawn.length).toBeLessThanOrEqual(ROUTE_MAX_RENDER_POINTS);
    expect(drawn[0]!.capturedAt).toBe(points[0]!.capturedAt.toISOString());
    expect(drawn.at(-1)!.capturedAt).toBe(points.at(-1)!.capturedAt.toISOString());
    expect(route.pointCount).toBe(5000);
  });

  it("Codex P2: muitos trechos (300 × 2 pontos, separados por falhas) respeitam o limite global", () => {
    const points: RouteSourcePoint[] = [];
    for (let seg = 0; seg < 300; seg += 1) {
      const base = seg * 1000; // 1000 s entre trechos > ROUTE_GAP_MS
      points.push(pt(seg * 10, { dtSec: base }), pt(seg * 10 + 2, { dtSec: base + 5 }));
    }
    const route = buildJourneyRoute(points);
    const drawn = route.segments.flat();
    expect(drawn.length).toBeLessThanOrEqual(ROUTE_MAX_RENDER_POINTS);
    // Ficam os trechos mais recentes, inteiros, e o app é avisado.
    expect(drawn.at(-1)!.capturedAt).toBe(points.at(-1)!.capturedAt.toISOString());
    expect(route.segments.every((segment) => segment.length === 2)).toBe(true);
    expect(route.truncated).toBe(true);
    // Início real continua marcado (a fonte não foi cortada).
    expect(route.start?.capturedAt).toBe(points[0]!.capturedAt.toISOString());
  });

  it("fonte cortada (trajeto longuíssimo): sem marcador de início falso e com aviso", () => {
    const points = Array.from({ length: 20 }, (_, i) => pt(i * 2));
    const route = buildJourneyRoute(points, { truncated: true });
    expect(route.start).toBeNull();
    expect(route.truncated).toBe(true);
    expect(route.segments.flat().length).toBeGreaterThan(1);
  });
});

// ------------------------------------------------------------------
// Integração (PostgreSQL real)
// ------------------------------------------------------------------

const cleaner = createCleaner();
let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
  await cleaner.close();
});
beforeEach(async () => {
  await cleaner.truncate();
});

describe("Trajeto Seguro 2.0 — API", () => {
  let owner: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let groupId: string;

  beforeEach(async () => {
    owner = await registerUser(app, { name: "Dona" });
    member = await registerUser(app, { name: "Membro" });
    outsider = await registerUser(app);
    groupId = await createGroup(app, owner, "Família");
    await addMember(app, owner, groupId, member);
    await createGroup(app, outsider, "Outro");
  });

  const route = (user: TestUser, journeyId: string) =>
    app.inject({
      method: "GET",
      url: `/journeys/${journeyId}/live-location/route`,
      headers: authHeaders(user),
    });

  it("meio de transporte opcional: salvo, devolvido e ausente quando não escolhido", async () => {
    const withMode = await createJourney(app, owner, groupId, { transportMode: "BICYCLE" });
    expect(withMode.transportMode).toBe("BICYCLE");
    expect((await getJourney(app, member, withMode.id)).json().transportMode).toBe("BICYCLE");
    await app.inject({
      method: "POST",
      url: `/journeys/${withMode.id}/cancel`,
      headers: authHeaders(owner),
    });
    const without = await createJourney(app, owner, groupId);
    expect(without.transportMode).toBeNull();
  });

  it("meio de transporte inválido: 400", async () => {
    const res = await postJourney(app, owner, {
      groupId,
      durationMinutes: 30,
      transportMode: "FOGUETE",
    });
    expect(res.statusCode).toBe(400);
  });

  it("retry idempotente com o mesmo meio de transporte devolve o mesmo trajeto", async () => {
    const key = randomUUID();
    const payload = { groupId, durationMinutes: 30, transportMode: "WALK" };
    const first = await postJourney(app, owner, payload, key);
    const again = await postJourney(app, owner, payload, key);
    expect(first.statusCode).toBe(201);
    expect(again.json().id).toBe(first.json().id);
  });

  it("rota: dono e membro veem trechos e distância; quem é de fora recebe 404", async () => {
    const journey = await createJourney(app, owner, groupId, { liveLocationEnabled: true });
    expect((await startJourneyLocation(app, owner, journey.id)).statusCode).toBeLessThan(300);
    for (let i = 0; i < 4; i += 1) {
      const res = await sendJourneyLocation(
        app,
        owner,
        journey.id,
        syntheticJourneyPoint(i, {
          capturedAt: new Date(Date.now() - (4 - i) * 5000).toISOString(),
        }),
      );
      expect(res.statusCode).toBeLessThan(300);
      await ageLatestJourneyPoint(cleaner.sql, journey.id);
    }

    for (const viewer of [owner, member]) {
      const res = await route(viewer, journey.id);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.segments).toHaveLength(1);
      expect(body.segments[0]).toHaveLength(4);
      expect(body.start).not.toBeNull();
      // ~3 passos de ~145 m (0,001° em lat e lon).
      expect(body.distanceMeters).toBeGreaterThan(300);
      expect(body.gaps).toBe(0);
      // Só posição e horário: sem precisão, velocidade, ids ou sessão.
      expect(Object.keys(body.segments[0][0]).sort()).toEqual([
        "capturedAt",
        "latitude",
        "longitude",
      ]);
    }
    expect((await route(outsider, journey.id)).statusCode).toBe(404);
    expect((await route(outsider, randomUUID())).statusCode).toBe(404);
  });

  it("trajeto sem localização compartilhada: rota vazia", async () => {
    const journey = await createJourney(app, owner, groupId);
    const body = (await route(member, journey.id)).json();
    expect(body).toMatchObject({ segments: [], start: null, distanceMeters: 0 });
  });
});
