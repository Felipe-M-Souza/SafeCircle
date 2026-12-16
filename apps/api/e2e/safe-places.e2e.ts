import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { describe, expect, inject, it } from "vitest";
import { E2eClient, connectWs, uniqueEmail, waitUntil } from "./harness.js";

/**
 * E2E — Locais Seguros v1 (ADR 0017), processo real + banco descartável:
 * cria Local Seguro → trajeto com ele → localização ao vivo → ponto fora →
 * ponto dentro → UMA entrada, efeitos enfileirados e entregues → trajeto segue
 * ACTIVE → a dona confirma ARRIVED manualmente.
 *
 * Coordenadas SINTÉTICAS (oceano). 0,001° de latitude ≈ 111 m.
 */
const api = new E2eClient(inject("apiUrl"));
const sql = postgres(inject("databaseUrl"), { max: 1 });

const CENTER = { latitude: -12.5, longitude: -25.5 };

/** Envelhece o último ponto: o throttling de 2 s não exige sleep no teste. */
async function ageLatestPoint(journeyId: string): Promise<void> {
  await sql`UPDATE journey_location_updates SET created_at = created_at - interval '5 seconds'
    WHERE journey_id = ${journeyId}`;
}

describe("E2E Locais Seguros", () => {
  it("entrada na área do destino avisa o grupo uma vez e não confirma a chegada", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);

    // 1. Ana cria o Local Seguro.
    const place = await api.call<{ id: string; name: string }>("POST", "/safe-places", {
      token: ana.accessToken,
      body: { name: "Casa", ...CENTER, radiusMeters: 150 },
    });
    expect(place.status).toBe(201);
    // Bruno não enxerga o local da Ana.
    const peek = await api.call("GET", `/safe-places/${place.json.id}`, {
      token: bruno.accessToken,
    });
    expect(peek.status).toBe(404);

    // 2. Trajeto com o Local Seguro como destino.
    const created = await api.call<{
      id: string;
      destinationLabel: string;
      destinationKind: string;
      destinationRadiusMeters: number;
    }>("POST", "/journeys", {
      token: ana.accessToken,
      body: {
        groupId,
        durationMinutes: 30,
        destinationSafePlaceId: place.json.id,
        liveLocationEnabled: true,
      },
      idempotencyKey: randomUUID(),
    });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({
      destinationLabel: "Casa",
      destinationKind: "SAFE_PLACE",
      destinationRadiusMeters: 150,
    });
    const journeyId = created.json.id;

    // 3. Localização ao vivo.
    const start = await api.call("POST", `/journeys/${journeyId}/live-location/start`, {
      token: ana.accessToken,
    });
    expect(start.status).toBe(201);

    const sendPoint = async (latitudeOffset: number) => {
      await ageLatestPoint(journeyId);
      return api.call("POST", `/journeys/${journeyId}/live-location`, {
        token: ana.accessToken,
        body: {
          clientUpdateId: randomUUID(),
          latitude: CENTER.latitude + latitudeOffset,
          longitude: CENTER.longitude,
          accuracy: 10,
          capturedAt: new Date().toISOString(),
        },
      });
    };

    // 4. Ponto fora (~2,2 km).
    expect((await sendPoint(0.02)).status).toBe(201);
    // 5. Ponto dentro (~55 m) e outro dentro logo depois.
    expect((await sendPoint(0.0005)).status).toBe(201);
    expect((await sendPoint(0.0001)).status).toBe(201);

    // 6. Uma única entrada; 7. efeitos enfileirados e entregues pelo worker real.
    const entered = await socketBruno.waitFor(
      (e) => e.type === "JOURNEY_DESTINATION_AREA_ENTERED",
      20_000,
    );
    expect(entered.data).toEqual({ journeyId, groupId, userId: ana.id });
    expect(JSON.stringify(entered)).not.toMatch(/-12\.|-25\.|latitude|radius/);

    await waitUntil(async () => {
      const rows = await sql<{ status: string }[]>`
        SELECT status FROM outbox_events
         WHERE aggregate_id = ${journeyId} AND event_type LIKE '%DESTINATION_AREA_ENTERED'`;
      return rows.length === 3 && rows.every((row) => row.status === "PROCESSED");
    }, 20_000);
    const effects = await sql<{ event_type: string; count: number }[]>`
      SELECT event_type, count(*)::int AS count FROM outbox_events
       WHERE aggregate_id = ${journeyId} AND event_type LIKE '%DESTINATION_AREA_ENTERED'
       GROUP BY event_type ORDER BY event_type`;
    expect(effects).toEqual([
      { event_type: "AUDIT_JOURNEY_DESTINATION_AREA_ENTERED", count: 1 },
      { event_type: "PUSH_JOURNEY_DESTINATION_AREA_ENTERED", count: 1 },
      { event_type: "REALTIME_JOURNEY_DESTINATION_AREA_ENTERED", count: 1 },
    ]);
    expect(
      socketBruno.events.filter((e) => e.type === "JOURNEY_DESTINATION_AREA_ENTERED"),
    ).toHaveLength(1);

    // 8. O trajeto continua ACTIVE (entrar no raio não é chegar em segurança).
    const during = await api.call<{
      status: string;
      arrivedAt: string | null;
      destinationAreaEnteredAt: string | null;
    }>("GET", `/journeys/${journeyId}`, { token: bruno.accessToken });
    expect(during.json.status).toBe("ACTIVE");
    expect(during.json.arrivedAt).toBeNull();
    expect(during.json.destinationAreaEnteredAt).not.toBeNull();

    // 9. A dona confirma manualmente.
    const arrived = await api.call<{ status: string }>("POST", `/journeys/${journeyId}/arrive`, {
      token: ana.accessToken,
    });
    expect(arrived.json.status).toBe("ARRIVED");
    await socketBruno.waitFor((e) => e.type === "JOURNEY_ARRIVED");
    await socketBruno.close();
  });
});
