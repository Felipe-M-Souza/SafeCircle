import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";
import { E2eClient, SYNTHETIC_POINT, connectWs, uniqueEmail, waitUntil } from "./harness.js";

/**
 * E2E — SOS discreto v1 (ADR 0018), contra o servidor real.
 *
 * DISCREET-SOS-E2E-01: A aciona o SOS discreto → exatamente um alerta ACTIVE
 * com `activationMode = DISCREET` → B vê como emergência normal (sem o modo) →
 * externo recebe 404 → B confirma → A resolve → outbox entregou push, realtime
 * e auditoria, sem coordenadas e sem o modo no realtime.
 *
 * DISCREET-SOS-E2E-02: o SOS normal continua compatível (cliente antigo sem o
 * campo) e um modo não abre um segundo alerta ACTIVE para o outro.
 */
const api = new E2eClient(inject("apiUrl"));
const sql = postgres(inject("databaseUrl"), { max: 1 });

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

interface AlertBody {
  id: string;
  status: string;
  activationMode: string | null;
  location: { latitude: number } | null;
}

describe("E2E SOS discreto", () => {
  it("DISCREET-SOS-E2E-01: fluxo completo entre dois aparelhos", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const bruno = await api.register("Bruno", uniqueEmail("bruno"));
    const externo = await api.register("Externo", uniqueEmail("externo"));
    const groupId = await api.createGroupWith(ana, "Família", [bruno]);
    await api.call("POST", "/me/push-devices", {
      token: bruno.accessToken,
      body: {
        token: `ExponentPushToken[e2e${randomUUID().replace(/-/g, "")}]`,
        platform: "ANDROID",
        deviceId: randomUUID(),
      },
    });
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);

    // 2–4. A aciona o SOS discreto (retry idempotente incluído).
    const key = randomUUID();
    const body = { groupId, activationMode: "DISCREET", location: SYNTHETIC_POINT };
    const created = await api.call<AlertBody>("POST", "/alerts", {
      token: ana.accessToken,
      body,
      idempotencyKey: key,
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    expect(created.json.activationMode).toBe("DISCREET");
    const alertId = created.json.id;

    const retry = await api.call<AlertBody>("POST", "/alerts", {
      token: ana.accessToken,
      body,
      idempotencyKey: key,
    });
    expect(retry.json.id).toBe(alertId);
    expect(retry.headers.get("idempotent-replayed")).toBe("true");

    const rows = await sql<{ status: string; activation_mode: string }[]>`
      SELECT status::text, activation_mode::text FROM emergency_alerts
      WHERE group_id = ${groupId}
    `;
    expect(rows).toEqual([{ status: "ACTIVE", activation_mode: "DISCREET" }]);

    // 5. B vê pelo realtime e pelo REST, como emergência normal.
    const event = await socketBruno.waitFor(
      (e) => e.type === "ALERT_CREATED" && (e.data as { alertId: string }).alertId === alertId,
    );
    expect(JSON.stringify(event)).not.toMatch(/DISCREET|activationMode|latitude/);
    const seenByBruno = await api.call<AlertBody>("GET", `/alerts/${alertId}`, {
      token: bruno.accessToken,
    });
    expect(seenByBruno.status).toBe(200);
    expect(seenByBruno.json.status).toBe("ACTIVE");
    expect(seenByBruno.json.activationMode).toBeNull();
    expect(seenByBruno.json.location?.latitude).toBe(SYNTHETIC_POINT.latitude);

    // 6. Externo: 404, sem revelar existência.
    const read = await api.call<{ code: string }>("GET", `/alerts/${alertId}`, {
      token: externo.accessToken,
    });
    expect(read.status).toBe(404);
    expect(read.json.code).toBe("ALERT_NOT_FOUND");

    // 9. Outbox: um push, um realtime e uma auditoria, todos processados.
    await waitUntil(async () => {
      const effects = await sql<{ event_type: string; status: string }[]>`
        SELECT event_type, status FROM outbox_events WHERE aggregate_id = ${alertId}
      `;
      return (
        effects.length === 3 &&
        effects.every((r) => r.status === "PROCESSED") &&
        effects
          .map((r) => r.event_type)
          .sort()
          .join(",") === "AUDIT_ALERT_CREATED,PUSH_ALERT_CREATED,REALTIME_ALERT_CREATED"
      );
    });
    const [audit] = await sql<{ metadata: unknown }[]>`
      SELECT metadata FROM audit_events
      WHERE event_type = 'ALERT_CREATED' AND target_id = ${alertId}
    `;
    expect(audit?.metadata).toEqual({ activationMode: "DISCREET" });

    // 7. B confirma.
    const ack = await api.call("PUT", `/alerts/${alertId}/acknowledgement`, {
      token: bruno.accessToken,
      body: { type: "GOING_TO_HELP" },
    });
    expect(ack.status).toBe(200);

    // 8. A resolve; B recebe o encerramento.
    const resolved = await api.call<AlertBody>("POST", `/alerts/${alertId}/resolve`, {
      token: ana.accessToken,
    });
    expect(resolved.json.status).toBe("RESOLVED");
    await socketBruno.waitFor((e) => e.type === "ALERT_RESOLVED");

    expect(JSON.stringify(socketBruno.events)).not.toMatch(/latitude|longitude|DISCREET/);
    await socketBruno.close();
  });

  it("DISCREET-SOS-E2E-02: SOS normal compatível e um único ACTIVE entre modos", async () => {
    const ana = await api.register("Ana", uniqueEmail("ana"));
    const groupId = await api.createGroupWith(ana, "Família", []);

    // Cliente antigo: sem activationMode → STANDARD.
    const standard = await api.call<AlertBody>("POST", "/alerts", {
      token: ana.accessToken,
      body: { groupId },
      idempotencyKey: randomUUID(),
    });
    expect(standard.status).toBe(201);
    expect(standard.json.activationMode).toBe("STANDARD");

    const discreet = await api.call<{ code: string }>("POST", "/alerts", {
      token: ana.accessToken,
      body: { groupId, activationMode: "DISCREET" },
      idempotencyKey: randomUUID(),
    });
    expect(discreet.status).toBe(409);
    expect(discreet.json.code).toBe("ALERT_ALREADY_ACTIVE");

    const invalid = await api.call<{ code: string }>("POST", "/alerts", {
      token: ana.accessToken,
      body: { groupId, activationMode: "SILENT" },
      idempotencyKey: randomUUID(),
    });
    expect(invalid.status).toBe(400);
    expect(invalid.json.code).toBe("VALIDATION_ERROR");

    const cancelled = await api.call<AlertBody>("POST", `/alerts/${standard.json.id}/cancel`, {
      token: ana.accessToken,
    });
    expect(cancelled.json.status).toBe("CANCELLED");
  });
});
