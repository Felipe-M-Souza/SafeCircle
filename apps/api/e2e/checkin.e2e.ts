import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { describe, expect, inject, it } from "vitest";
import { E2eClient, connectWs, uniqueEmail, waitUntil } from "./harness.js";

/**
 * E2E — Check-in (Phase 12 §30): A cria → B vê → A confirma SAFE → B vê SAFE;
 * e o vencimento acelerado: A cria → prazo "vence" no banco → scheduler real
 * (1 s no ambiente E2E) marca OVERDUE → B recebe realtime e push (noop) →
 * A confirma depois. Ninguém espera 15 minutos aqui.
 */
const api = new E2eClient(inject("apiUrl"));
const sql = postgres(inject("databaseUrl"), { max: 1 });

const dueIn = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

describe("E2E check-in", () => {
  it("cria, o grupo vê, confirma SAFE, o grupo vê SAFE", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);

    const created = await api.call<{ id: string; status: string }>("POST", "/checkins", {
      token: ana.accessToken,
      body: { groupId, dueAt: dueIn(30) },
      idempotencyKey: randomUUID(),
    });
    expect(created.status).toBe(201);
    const checkinId = created.json.id;
    await socketBruno.waitFor((e) => e.type === "CHECKIN_CREATED");

    const seen = await api.call<{ status: string; user: { id: string } }>(
      "GET",
      `/checkins/${checkinId}`,
      { token: bruno.accessToken },
    );
    expect(seen.json.status).toBe("ACTIVE");
    expect(seen.json.user.id).toBe(ana.id);

    // Bruno não confirma o check-in da Ana (autoria), só lê.
    const forbidden = await api.call<{ code: string }>("POST", `/checkins/${checkinId}/safe`, {
      token: bruno.accessToken,
    });
    expect(forbidden.status).toBe(403);

    const safe = await api.call<{ status: string }>("POST", `/checkins/${checkinId}/safe`, {
      token: ana.accessToken,
    });
    expect(safe.json.status).toBe("SAFE");
    await socketBruno.waitFor((e) => e.type === "CHECKIN_SAFE");
    const list = await api.call<Array<{ id: string; status: string }>>(
      "GET",
      `/groups/${groupId}/checkins`,
      { token: bruno.accessToken },
    );
    expect(list.json.find((c) => c.id === checkinId)?.status).toBe("SAFE");
    await socketBruno.close();
  });

  it("vencimento acelerado: o scheduler real marca OVERDUE, o grupo é avisado, A confirma depois", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    await api.call("POST", "/me/push-devices", {
      token: bruno.accessToken,
      body: {
        token: `ExponentPushToken[e2e${randomUUID().replace(/-/g, "")}]`,
        platform: "IOS",
        deviceId: randomUUID(),
      },
    });
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);

    const created = await api.call<{ id: string }>("POST", "/checkins", {
      token: ana.accessToken,
      body: { groupId, dueAt: dueIn(10) },
      idempotencyKey: randomUUID(),
    });
    const checkinId = created.json.id;

    // Relógio do servidor é a autoridade: o prazo "vence" no banco, não no cliente.
    await sql`UPDATE safety_checkins SET due_at = now() - interval '1 minute' WHERE id = ${checkinId}`;

    await socketBruno.waitFor((e) => e.type === "CHECKIN_OVERDUE", 20_000);
    const overdue = await api.call<{ status: string; overdueAt: string | null }>(
      "GET",
      `/checkins/${checkinId}`,
      { token: bruno.accessToken },
    );
    expect(overdue.json.status).toBe("OVERDUE");
    expect(overdue.json.overdueAt).not.toBeNull();

    // Regressão RC (CHECKIN-OVERDUE-ANDROID-01): a Home da dona usa
    // GET /checkins?status=ACTIVE|OVERDUE — o check-in sai de "ativo" e NÃO
    // vira SAFE sozinho.
    const ownerActive = await api.call<unknown[]>("GET", "/checkins?status=ACTIVE", {
      token: ana.accessToken,
    });
    const ownerOverdue = await api.call<Array<{ id: string; confirmedAt: string | null }>>(
      "GET",
      "/checkins?status=OVERDUE",
      { token: ana.accessToken },
    );
    expect(ownerActive.json).toEqual([]);
    expect(ownerOverdue.json.map((c) => c.id)).toEqual([checkinId]);
    expect(ownerOverdue.json[0]?.confirmedAt).toBeNull();

    // O push do vencimento saiu pela outbox (provedor noop marca como enviado).
    await waitUntil(async () => {
      const [row] = await sql<{ status: string }[]>`
        SELECT status FROM outbox_events
         WHERE aggregate_id = ${checkinId} AND event_type = 'PUSH_CHECKIN_OVERDUE'
      `;
      return row?.status === "PROCESSED";
    }, 20_000);

    // Efeitos únicos: o scheduler real rodou vários ciclos desde o vencimento.
    const effects = await sql<{ event_type: string; count: number }[]>`
      SELECT event_type, count(*)::int AS count FROM outbox_events
       WHERE aggregate_id = ${checkinId} AND event_type LIKE '%CHECKIN_OVERDUE'
       GROUP BY event_type ORDER BY event_type
    `;
    expect(effects).toEqual([
      { event_type: "AUDIT_CHECKIN_OVERDUE", count: 1 },
      { event_type: "PUSH_CHECKIN_OVERDUE", count: 1 },
      { event_type: "REALTIME_CHECKIN_OVERDUE", count: 1 },
    ]);
    expect(socketBruno.events.filter((e) => e.type === "CHECKIN_OVERDUE")).toHaveLength(1);

    // Confirmar depois de vencido continua possível: OVERDUE -> SAFE.
    const safe = await api.call<{ status: string }>("POST", `/checkins/${checkinId}/safe`, {
      token: ana.accessToken,
    });
    expect(safe.status).toBe(200);
    expect(safe.json.status).toBe("SAFE");
    await socketBruno.waitFor((e) => e.type === "CHECKIN_SAFE");
    const final = await api.call<{ status: string }>("GET", `/checkins/${checkinId}`, {
      token: bruno.accessToken,
    });
    expect(final.json.status).toBe("SAFE");
    await socketBruno.close();
  });

  it("retry idempotente do POST não cria segundo check-in", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const groupId = await api.createGroupWith(ana, "Só eu");
    const key = randomUUID();
    const dueAt = dueIn(20);
    const first = await api.call<{ id: string }>("POST", "/checkins", {
      token: ana.accessToken,
      body: { groupId, dueAt },
      idempotencyKey: key,
    });
    const retry = await api.call<{ id: string }>("POST", "/checkins", {
      token: ana.accessToken,
      body: { groupId, dueAt },
      idempotencyKey: key,
    });
    expect(retry.json.id).toBe(first.json.id);
    const mine = await api.call<Array<{ id: string }>>("GET", "/checkins", {
      token: ana.accessToken,
    });
    expect(mine.json.filter((c) => c.id === first.json.id)).toHaveLength(1);
    await api.call("POST", `/checkins/${first.json.id}/cancel`, { token: ana.accessToken });
  });

  it("RC: durationMinutes=5 é aceito; o servidor calcula o prazo e o scheduler vence", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);

    const before = Date.now();
    const created = await api.call<{ id: string; status: string; dueAt: string }>(
      "POST",
      "/checkins",
      {
        token: ana.accessToken,
        body: { groupId, durationMinutes: 5 },
        idempotencyKey: randomUUID(),
      },
    );
    const after = Date.now();
    expect(created.status).toBe(201);
    expect(created.json.status).toBe("ACTIVE");
    const due = Date.parse(created.json.dueAt);
    expect(due).toBeGreaterThanOrEqual(before + 5 * 60_000 - 1_000);
    expect(due).toBeLessThanOrEqual(after + 5 * 60_000 + 1_000);

    const four = await api.call<{ code: string }>("POST", "/checkins", {
      token: bruno.accessToken,
      body: { groupId, durationMinutes: 4 },
      idempotencyKey: randomUUID(),
    });
    expect(four.status).toBe(400);
    expect(four.json.code).toBe("VALIDATION_ERROR");

    // Sem esperar 5 minutos: o prazo "vence" no banco e o scheduler real age.
    const checkinId = created.json.id;
    await sql`UPDATE safety_checkins SET due_at = now() - interval '1 minute' WHERE id = ${checkinId}`;
    await socketBruno.waitFor((e) => e.type === "CHECKIN_OVERDUE", 20_000);
    const overdue = await api.call<{ status: string }>("GET", `/checkins/${checkinId}`, {
      token: bruno.accessToken,
    });
    expect(overdue.json.status).toBe("OVERDUE");
    await api.call("POST", `/checkins/${checkinId}/safe`, { token: ana.accessToken });
    await socketBruno.close();
  });
});
