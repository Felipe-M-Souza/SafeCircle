import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { describe, expect, inject, it } from "vitest";
import { E2eClient, SYNTHETIC_POINT, connectWs, uniqueEmail, waitUntil } from "./harness.js";

/**
 * E2E — Trajeto (Phase 12 §29, §31): A inicia → B vê → localização ao vivo
 * opt-in (A envia ponto, B recebe atualização sem coordenada no realtime e
 * lê a posição pelo REST) → A confirma ARRIVED → B vê ARRIVED; e o atraso
 * acelerado pelo scheduler real.
 */
const api = new E2eClient(inject("apiUrl"));
const sql = postgres(inject("databaseUrl"), { max: 1 });

const arriveIn = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

describe("E2E trajeto", () => {
  it("inicia, compartilha localização, o grupo acompanha, chega em segurança", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);

    const created = await api.call<{ id: string; status: string }>("POST", "/journeys", {
      token: ana.accessToken,
      body: {
        groupId,
        destinationLabel: "Destino sintético",
        expectedArrivalAt: arriveIn(30),
        liveLocationEnabled: true,
      },
      idempotencyKey: randomUUID(),
    });
    expect(created.status).toBe(201);
    const journeyId = created.json.id;
    await socketBruno.waitFor((e) => e.type === "JOURNEY_CREATED");

    // A ativa a localização ao vivo e envia um ponto.
    const start = await api.call("POST", `/journeys/${journeyId}/live-location/start`, {
      token: ana.accessToken,
    });
    expect(start.status).toBe(201);
    const point = await api.call("POST", `/journeys/${journeyId}/live-location`, {
      token: ana.accessToken,
      body: {
        clientUpdateId: randomUUID(),
        ...SYNTHETIC_POINT,
        capturedAt: new Date().toISOString(),
      },
    });
    expect(point.status).toBe(201);

    // B recebe a atualização (só ids) e lê a posição pelo REST.
    const update = await socketBruno.waitFor((e) => e.type === "JOURNEY_LOCATION_UPDATED");
    expect(JSON.stringify(update)).not.toContain(String(SYNTHETIC_POINT.latitude));
    const live = await api.call<{ status: string; latest: { latitude: number } | null }>(
      "GET",
      `/journeys/${journeyId}/live-location`,
      { token: bruno.accessToken },
    );
    expect(live.json.status).toBe("ACTIVE");
    expect(live.json.latest?.latitude).toBe(SYNTHETIC_POINT.latitude);

    // Só a dona envia ponto; Bruno recebe 403.
    const forbidden = await api.call("POST", `/journeys/${journeyId}/live-location`, {
      token: bruno.accessToken,
      body: {
        clientUpdateId: randomUUID(),
        ...SYNTHETIC_POINT,
        capturedAt: new Date().toISOString(),
      },
    });
    expect(forbidden.status).toBe(403);

    // A chega; a sessão de localização encerra junto; B vê ARRIVED.
    const arrived = await api.call<{ status: string }>("POST", `/journeys/${journeyId}/arrive`, {
      token: ana.accessToken,
    });
    expect(arrived.json.status).toBe("ARRIVED");
    await socketBruno.waitFor((e) => e.type === "JOURNEY_ARRIVED");
    const after = await api.call<{ status: string }>(
      "GET",
      `/journeys/${journeyId}/live-location`,
      { token: bruno.accessToken },
    );
    expect(after.json.status).toBe("STOPPED");
    const view = await api.call<{ status: string }>("GET", `/journeys/${journeyId}`, {
      token: bruno.accessToken,
    });
    expect(view.json.status).toBe("ARRIVED");
    expect(JSON.stringify(socketBruno.events)).not.toMatch(/latitude|longitude/);
    await socketBruno.close();
  });

  it("atraso acelerado: scheduler marca OVERDUE, grupo é avisado, push sai pela outbox", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);

    const created = await api.call<{ id: string }>("POST", "/journeys", {
      token: ana.accessToken,
      body: { groupId, expectedArrivalAt: arriveIn(15) },
      idempotencyKey: randomUUID(),
    });
    const journeyId = created.json.id;
    await sql`UPDATE safe_journeys SET expected_arrival_at = now() - interval '1 minute' WHERE id = ${journeyId}`;

    await socketBruno.waitFor((e) => e.type === "JOURNEY_OVERDUE", 20_000);
    const overdue = await api.call<{ status: string }>("GET", `/journeys/${journeyId}`, {
      token: bruno.accessToken,
    });
    expect(overdue.json.status).toBe("OVERDUE");

    // Regressão RC (JOURNEY-OVERDUE-ANDROID-01): a Home da dona usa
    // GET /journeys?status=ACTIVE|OVERDUE — o trajeto sai de "em andamento" e
    // NÃO vira ARRIVED sozinho.
    const ownerActive = await api.call<unknown[]>("GET", "/journeys?status=ACTIVE", {
      token: ana.accessToken,
    });
    const ownerOverdue = await api.call<Array<{ id: string; arrivedAt: string | null }>>(
      "GET",
      "/journeys?status=OVERDUE",
      { token: ana.accessToken },
    );
    expect(ownerActive.json).toEqual([]);
    expect(ownerOverdue.json.map((j) => j.id)).toEqual([journeyId]);
    expect(ownerOverdue.json[0]?.arrivedAt).toBeNull();
    await waitUntil(async () => {
      const [row] = await sql<{ status: string }[]>`
        SELECT status FROM outbox_events
         WHERE aggregate_id = ${journeyId} AND event_type = 'PUSH_JOURNEY_OVERDUE'
      `;
      return row?.status === "PROCESSED";
    }, 20_000);

    // Atraso não vira SOS: nenhum alerta foi criado.
    const alerts = await api.call<unknown[]>("GET", "/alerts", { token: bruno.accessToken });
    expect(alerts.json).toEqual([]);

    // Efeitos únicos: o scheduler real rodou vários ciclos desde o vencimento.
    const effects = await sql<{ event_type: string; count: number }[]>`
      SELECT event_type, count(*)::int AS count FROM outbox_events
       WHERE aggregate_id = ${journeyId} AND event_type LIKE '%JOURNEY_OVERDUE'
       GROUP BY event_type ORDER BY event_type
    `;
    expect(effects).toEqual([
      { event_type: "AUDIT_JOURNEY_OVERDUE", count: 1 },
      { event_type: "PUSH_JOURNEY_OVERDUE", count: 1 },
      { event_type: "REALTIME_JOURNEY_OVERDUE", count: 1 },
    ]);
    expect(socketBruno.events.filter((e) => e.type === "JOURNEY_OVERDUE")).toHaveLength(1);

    // OVERDUE -> ARRIVED quando a dona confirma que está em segurança.
    const arrived = await api.call<{ status: string }>("POST", `/journeys/${journeyId}/arrive`, {
      token: ana.accessToken,
    });
    expect(arrived.json.status).toBe("ARRIVED");
    await socketBruno.waitFor((e) => e.type === "JOURNEY_ARRIVED");
    const final = await api.call<{ status: string }>("GET", `/journeys/${journeyId}`, {
      token: ana.accessToken,
    });
    expect(final.json.status).toBe("ARRIVED");
    await socketBruno.close();
  });

  it("RC: durationMinutes=10 é aceito; o servidor calcula o prazo e o scheduler vence", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);

    const before = Date.now();
    const created = await api.call<{ id: string; status: string; expectedArrivalAt: string }>(
      "POST",
      "/journeys",
      {
        token: ana.accessToken,
        body: { groupId, durationMinutes: 10, liveLocationEnabled: false },
        idempotencyKey: randomUUID(),
      },
    );
    const after = Date.now();
    expect(created.status).toBe(201);
    expect(created.json.status).toBe("ACTIVE");
    // Prazo = relógio do servidor no recebimento + 10 min (mesma máquina no E2E).
    const due = Date.parse(created.json.expectedArrivalAt);
    expect(due).toBeGreaterThanOrEqual(before + 10 * 60_000 - 1_000);
    expect(due).toBeLessThanOrEqual(after + 10 * 60_000 + 1_000);

    const nine = await api.call<{ code: string }>("POST", "/journeys", {
      token: bruno.accessToken,
      body: { groupId, durationMinutes: 9 },
      idempotencyKey: randomUUID(),
    });
    expect(nine.status).toBe(400);
    expect(nine.json.code).toBe("VALIDATION_ERROR");

    // Sem esperar 10 minutos: o prazo "vence" no banco e o scheduler real age.
    const journeyId = created.json.id;
    await sql`UPDATE safe_journeys SET expected_arrival_at = now() - interval '1 minute' WHERE id = ${journeyId}`;
    await socketBruno.waitFor((e) => e.type === "JOURNEY_OVERDUE", 20_000);
    const overdue = await api.call<{ status: string }>("GET", `/journeys/${journeyId}`, {
      token: bruno.accessToken,
    });
    expect(overdue.json.status).toBe("OVERDUE");
    await api.call("POST", `/journeys/${journeyId}/arrive`, { token: ana.accessToken });
    await socketBruno.close();
  });
});
