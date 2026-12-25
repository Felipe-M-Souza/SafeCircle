import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  E2eClient,
  SYNTHETIC_POINT,
  connectWs,
  e2eDatabaseUrl,
  ensureDatabase,
  resetDatabase,
  sleep,
  startApi,
  uniqueEmail,
  waitUntil,
  type ApiProcess,
  type E2eUser,
  type WsClient,
} from "./harness.js";

/**
 * E2E — Trajeto Seguro Multigrupos v1 (ADR 0021) contra o processo REAL da API
 * (worker da outbox, realtime, scheduler) e PostgreSQL descartável.
 *
 * Banco e processo próprios: a suíte principal roda com a flag DESLIGADA
 * (padrão de produção); aqui ela é ligada e, no fim, desligada de novo para
 * provar que os trajetos já criados continuam funcionando.
 */
const databaseUrl = e2eDatabaseUrl("safecircle_e2e_multi_group");
const PORT = Number(process.env.E2E_MULTI_GROUP_PORT ?? 3461);
let sql: postgres.Sql;
let running: ApiProcess | null = null;
let api: E2eClient;

async function start(enabled: boolean): Promise<void> {
  await running?.stop();
  running = await startApi({
    port: PORT,
    databaseUrl,
    env: { MULTI_GROUP_JOURNEYS_ENABLED: enabled ? "true" : "false" },
  });
  api = new E2eClient(running.url);
}

beforeAll(async () => {
  await ensureDatabase(databaseUrl);
  await resetDatabase(databaseUrl);
  sql = postgres(databaseUrl, { max: 1 });
  await start(true);
});
afterAll(async () => {
  await running?.stop();
  await sql.end({ timeout: 5 });
});

interface World {
  ana: E2eUser;
  bia: E2eUser;
  caio: E2eUser;
  eva: E2eUser;
  A: string;
  B: string;
}

/** Ana em A ("Família", de Bia) e B ("Trabalho", de Caio); Eva nos dois. */
async function world(): Promise<World> {
  const ana = await api.register("Ana", uniqueEmail("ana"));
  const bia = await api.register("Bia", uniqueEmail("bia"));
  const caio = await api.register("Caio", uniqueEmail("caio"));
  const eva = await api.register("Eva", uniqueEmail("eva"));
  const A = await api.createGroupWith(bia, "Família", [ana, eva]);
  const B = await api.createGroupWith(caio, "Trabalho", [ana, eva]);
  return { ana, bia, caio, eva, A, B };
}

async function createJourney(user: E2eUser, body: Record<string, unknown>) {
  return api.call<{
    id: string;
    groupId: string;
    groups: Array<{ id: string; name: string }>;
    status: string;
    code?: string;
  }>("POST", "/journeys", {
    token: user.accessToken,
    body: { durationMinutes: 30, ...body },
    idempotencyKey: randomUUID(),
  });
}

const journeyEvent = (type: string, journeyId: string) => (event: Record<string, unknown>) =>
  event.type === type && (event.data as { journeyId?: string }).journeyId === journeyId;

function countOf(socket: WsClient, type: string, journeyId: string): number {
  return socket.events.filter(journeyEvent(type, journeyId)).length;
}

describe("E2E trajeto multigrupos", () => {
  it("MULTI-GROUP-E2E-01: dois grupos, um trajeto; cada pessoa recebe um evento com um grupo dela", async () => {
    const w = await world();
    const [bia, caio, eva] = await Promise.all([
      connectWs(api.baseUrl, w.bia.accessToken),
      connectWs(api.baseUrl, w.caio.accessToken),
      connectWs(api.baseUrl, w.eva.accessToken),
    ]);
    const created = await createJourney(w.ana, { groupIds: [w.A, w.B], liveLocationEnabled: true });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const journeyId = created.json.id;
    expect(created.json.groups.map((g) => g.id)).toEqual([w.A, w.B]);

    expect((await bia.waitFor(journeyEvent("JOURNEY_CREATED", journeyId))).data).toEqual({
      journeyId,
      groupId: w.A,
      userId: w.ana.id,
    });
    expect((await caio.waitFor(journeyEvent("JOURNEY_CREATED", journeyId))).data).toMatchObject({
      groupId: w.B,
    });
    await eva.waitFor(journeyEvent("JOURNEY_CREATED", journeyId));
    await sleep(500);
    expect(countOf(eva, "JOURNEY_CREATED", journeyId)).toBe(1);

    // Isolamento: Bia vê só "Família"; Caio só "Trabalho".
    const seenByBia = await api.call<{ groups: unknown[] }>("GET", `/journeys/${journeyId}`, {
      token: w.bia.accessToken,
    });
    expect(seenByBia.json.groups).toEqual([{ id: w.A, name: "Família" }]);
    expect(JSON.stringify(seenByBia.json)).not.toMatch(new RegExp(`Trabalho|${w.B}`));

    // Localização: uma sessão, lida pelos dois grupos.
    await api.call("POST", `/journeys/${journeyId}/live-location/start`, {
      token: w.ana.accessToken,
    });
    const point = await api.call("POST", `/journeys/${journeyId}/live-location`, {
      token: w.ana.accessToken,
      body: {
        clientUpdateId: randomUUID(),
        ...SYNTHETIC_POINT,
        capturedAt: new Date().toISOString(),
      },
    });
    expect(point.status).toBe(201);
    for (const viewer of [w.bia, w.caio]) {
      const state = await api.call<{ latest: unknown }>(
        "GET",
        `/journeys/${journeyId}/live-location`,
        { token: viewer.accessToken },
      );
      expect(state.json.latest).not.toBeNull();
    }

    // Atraso pelo scheduler real: um vencimento, um evento por pessoa.
    await sql`UPDATE safe_journeys SET expected_arrival_at = now() - interval '1 minute' WHERE id = ${journeyId}`;
    await eva.waitFor(journeyEvent("JOURNEY_OVERDUE", journeyId), 15_000);
    await caio.waitFor(journeyEvent("JOURNEY_OVERDUE", journeyId), 15_000);
    await sleep(1500);
    expect(countOf(eva, "JOURNEY_OVERDUE", journeyId)).toBe(1);
    const [pushEvents] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM outbox_events
       WHERE event_type = 'PUSH_JOURNEY_OVERDUE' AND aggregate_id = ${journeyId}`;
    expect(pushEvents?.count).toBe(1);

    expect(
      (await api.call("POST", `/journeys/${journeyId}/arrive`, { token: w.ana.accessToken }))
        .status,
    ).toBe(200);
    await bia.waitFor(journeyEvent("JOURNEY_ARRIVED", journeyId));
    await caio.waitFor(journeyEvent("JOURNEY_ARRIVED", journeyId));
    await Promise.all([bia.close(), caio.close(), eva.close()]);
  });

  it("MULTI-GROUP-E2E-02: tirar um grupo — o grupo tirado é avisado e perde o acesso; o último não sai", async () => {
    const w = await world();
    const created = await createJourney(w.ana, { groupIds: [w.A, w.B] });
    const journeyId = created.json.id;
    const caio = await connectWs(api.baseUrl, w.caio.accessToken);
    const bia = await connectWs(api.baseUrl, w.bia.accessToken);

    const removed = await api.call<{ groups: unknown[] }>(
      "DELETE",
      `/journeys/${journeyId}/groups/${w.B}`,
      { token: w.ana.accessToken },
    );
    expect(removed.status).toBe(200);
    expect(removed.json.groups).toEqual([{ id: w.A, name: "Família" }]);
    expect((await caio.waitFor(journeyEvent("JOURNEY_GROUP_REMOVED", journeyId))).data).toEqual({
      journeyId,
      groupId: w.B,
      userId: w.ana.id,
    });
    expect(
      (await api.call("GET", `/journeys/${journeyId}`, { token: w.caio.accessToken })).status,
    ).toBe(404);

    const last = await api.call<{ code: string }>(
      "DELETE",
      `/journeys/${journeyId}/groups/${w.A}`,
      { token: w.ana.accessToken },
    );
    expect(last.status).toBe(409);
    expect(last.json.code).toBe("JOURNEY_LAST_GROUP");

    await api.call("POST", `/journeys/${journeyId}/cancel`, { token: w.ana.accessToken });
    await bia.waitFor(journeyEvent("JOURNEY_CANCELLED", journeyId));
    await sleep(500);
    expect(countOf(caio, "JOURNEY_CANCELLED", journeyId)).toBe(0);
    await Promise.all([bia.close(), caio.close()]);
  });

  it("MULTI-GROUP-E2E-03: a dona sai do último grupo — trajeto cancelado (NO_GROUPS), localização parada", async () => {
    const w = await world();
    const created = await createJourney(w.ana, { groupIds: [w.A], liveLocationEnabled: true });
    const journeyId = created.json.id;
    await api.call("POST", `/journeys/${journeyId}/live-location/start`, {
      token: w.ana.accessToken,
    });
    const ana = await connectWs(api.baseUrl, w.ana.accessToken);
    expect(
      (await api.call("DELETE", `/groups/${w.A}/members/me`, { token: w.ana.accessToken })).status,
    ).toBe(204);
    await ana.waitFor(journeyEvent("JOURNEY_CANCELLED", journeyId));
    const view = await api.call<{ status: string; cancellationReason: string }>(
      "GET",
      `/journeys/${journeyId}`,
      { token: w.ana.accessToken },
    );
    expect(view.json).toMatchObject({ status: "CANCELLED", cancellationReason: "NO_GROUPS" });
    const [session] = await sql<{ status: string }[]>`
      SELECT status::text FROM journey_location_sessions WHERE journey_id = ${journeyId}`;
    expect(session?.status).toBe("STOPPED");
    await ana.close();
  });

  it("MULTI-GROUP-E2E-04: flag desligada — vários grupos recusados; legado e trajetos já criados seguem", async () => {
    const w = await world();
    const existing = await createJourney(w.ana, { groupIds: [w.A, w.B] });
    expect(existing.status).toBe(201);
    await start(false);
    try {
      const capabilities = await api.call("GET", "/journeys/capabilities", {
        token: w.ana.accessToken,
      });
      expect(capabilities.json).toEqual({ multiGroup: false, maxGroups: 1 });
      const several = await createJourney(w.eva, { groupIds: [w.A, w.B] });
      expect(several.status).toBe(409);
      expect(several.json.code).toBe("MULTI_GROUP_JOURNEY_UNAVAILABLE");
      // Corpo do app 0.1.0 (6).
      const legacy = await api.call<{ groupId: string; groupName: string }>("POST", "/journeys", {
        token: w.eva.accessToken,
        body: { groupId: w.B, expectedArrivalAt: new Date(Date.now() + 30 * 60_000).toISOString() },
        idempotencyKey: randomUUID(),
      });
      expect(legacy.status).toBe(201);
      expect(legacy.json).toMatchObject({ groupId: w.B, groupName: "Trabalho" });
      // O trajeto com dois grupos, criado com a flag ligada, continua visível
      // pelos dois e pode perder um grupo.
      for (const viewer of [w.bia, w.caio]) {
        expect(
          (await api.call("GET", `/journeys/${existing.json.id}`, { token: viewer.accessToken }))
            .status,
        ).toBe(200);
      }
      expect(
        (
          await api.call("DELETE", `/journeys/${existing.json.id}/groups/${w.B}`, {
            token: w.ana.accessToken,
          })
        ).status,
      ).toBe(200);
      await waitUntil(async () => {
        const rows = await sql`
          SELECT 1 FROM audit_events
           WHERE event_type = 'JOURNEY_GROUP_REMOVED' AND target_id = ${existing.json.id}`;
        return rows.length === 1;
      });
    } finally {
      await start(true);
    }
  });
});
