import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  E2eClient,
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
} from "./harness.js";

/**
 * E2E — Escalonamento automático de SOS (ADR 0019), contra o processo REAL da
 * API (scheduler + worker da outbox), com prazos curtos (2, 4 e 6 s).
 *
 * Usa banco e processo próprios: a instância principal da suíte roda com o
 * recurso DESLIGADO (padrão), e ligar lá mudaria a contagem de eventos dos
 * outros cenários de SOS.
 */
const databaseUrl = e2eDatabaseUrl("safecircle_e2e_escalation");
const PORT = Number(process.env.E2E_ESCALATION_PORT ?? 3459);
const ESCALATION_ENV = {
  SOS_ESCALATION_ENABLED: "true",
  SOS_ESCALATION_STEPS_SECONDS: "2,4,6",
  SOS_ESCALATION_POLL_INTERVAL_MS: "1000",
};
let sql: postgres.Sql;
let running: ApiProcess | null = null;
let api: E2eClient;

beforeAll(async () => {
  await ensureDatabase(databaseUrl);
  await resetDatabase(databaseUrl);
  sql = postgres(databaseUrl, { max: 1 });
  running = await startApi({ port: PORT, databaseUrl, env: ESCALATION_ENV });
  api = new E2eClient(running.url);
});
afterAll(async () => {
  await running?.stop();
  await sql.end({ timeout: 5 });
});

async function setup(): Promise<{ ana: E2eUser; bruno: E2eUser; groupId: string }> {
  const ana = await api.register("Ana", uniqueEmail("ana"));
  const bruno = await api.register("Bruno", uniqueEmail("bruno"));
  const groupId = await api.createGroupWith(ana, "Família", [bruno]);
  await api.call("POST", "/me/push-devices", {
    token: bruno.accessToken,
    body: {
      token: `ExponentPushToken[e2e${randomUUID().replace(/-/g, "")}]`,
      platform: "ANDROID",
      deviceId: randomUUID(),
    },
  });
  return { ana, bruno, groupId };
}

async function createSos(ana: E2eUser, groupId: string, extra: Record<string, unknown> = {}) {
  const res = await api.call<{ id: string }>("POST", "/alerts", {
    token: ana.accessToken,
    body: { groupId, ...extra },
    idempotencyKey: randomUUID(),
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.id;
}

async function stepStatuses(alertId: string): Promise<string[]> {
  const rows = await sql<{ status: string }[]>`
    SELECT status::text FROM alert_escalation_steps WHERE alert_id = ${alertId} ORDER BY step
  `;
  return rows.map((r) => r.status);
}

async function processedReinforcements(alertId: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM outbox_events
    WHERE event_type = 'PUSH_ALERT_ESCALATION' AND aggregate_id = ${alertId} AND status = 'PROCESSED'
  `;
  return row?.count ?? 0;
}

describe("E2E escalonamento de SOS", () => {
  it("SOS-ESCALATION-E2E-01: sem confirmação, três reforços pelo servidor e nenhum alerta novo", async () => {
    const { ana, bruno, groupId } = await setup();
    const alertId = await createSos(ana, groupId);

    await waitUntil(async () => (await processedReinforcements(alertId)) === 3, 20_000, 250);
    expect(await stepStatuses(alertId)).toEqual(["REQUESTED", "REQUESTED", "REQUESTED"]);

    const view = await api.call<{
      status: string;
      escalation: { status: string; reinforcementsDispatched: number };
    }>("GET", `/alerts/${alertId}`, { token: bruno.accessToken });
    expect(view.json.status).toBe("ACTIVE");
    expect(view.json.escalation).toMatchObject({
      status: "REINFORCEMENT_DISPATCHED",
      reinforcementsDispatched: 3,
    });
    const [alerts] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM emergency_alerts WHERE group_id = ${groupId}
    `;
    expect(alerts?.count).toBe(1);
    await api.call("POST", `/alerts/${alertId}/resolve`, { token: ana.accessToken });
  });

  it("SOS-ESCALATION-E2E-02: confirmar após o 1º reforço interrompe os seguintes", async () => {
    const { ana, bruno, groupId } = await setup();
    const alertId = await createSos(ana, groupId);
    await waitUntil(async () => (await processedReinforcements(alertId)) === 1, 15_000, 100);

    const ack = await api.call("PUT", `/alerts/${alertId}/acknowledgement`, {
      token: bruno.accessToken,
      body: { type: "GOING_TO_HELP" },
    });
    expect(ack.status).toBe(200);
    await sleep(7_000);

    const statuses = await stepStatuses(alertId);
    expect(statuses[0]).toBe("REQUESTED");
    // Corrida possível só na fronteira do 2º prazo: ele saiu antes da confirmação
    // ou foi interrompido. O 3º nunca sai.
    expect(statuses[2]).toBe("STOPPED_ACKNOWLEDGED");
    expect(await processedReinforcements(alertId)).toBeLessThanOrEqual(2);
    const view = await api.call<{ escalation: { status: string; confirmation: unknown } }>(
      "GET",
      `/alerts/${alertId}`,
      { token: ana.accessToken },
    );
    expect(view.json.escalation.status).toBe("CONFIRMED");
    await api.call("POST", `/alerts/${alertId}/resolve`, { token: ana.accessToken });
  });

  it("SOS-ESCALATION-E2E-03: SOS discreto escala sem o aparelho de quem pediu ajuda", async () => {
    const { ana, bruno, groupId } = await setup();
    const socketBruno = await connectWs(api.baseUrl, bruno.accessToken);
    const alertId = await createSos(ana, groupId, { activationMode: "DISCREET" });
    // Daqui em diante Ana não faz mais nenhuma requisição ("aparelho desconectado").

    await waitUntil(async () => (await processedReinforcements(alertId)) >= 1, 15_000, 100);
    const event = await socketBruno.waitFor(
      (e) =>
        e.type === "ALERT_ESCALATION_UPDATED" &&
        (e.data as { alertId: string }).alertId === alertId,
    );
    expect(event.data).toEqual({ alertId, groupId });
    expect(JSON.stringify(socketBruno.events)).not.toMatch(/DISCREET|latitude|longitude/);
    await socketBruno.close();
    await api.call("POST", `/alerts/${alertId}/cancel`, { token: ana.accessToken });
  });

  it("SOS-ESCALATION-E2E-04: cancelar antes do 1º reforço interrompe tudo", async () => {
    const { ana, groupId } = await setup();
    const alertId = await createSos(ana, groupId);
    await api.call("POST", `/alerts/${alertId}/cancel`, { token: ana.accessToken });
    await sleep(7_000);
    expect(await processedReinforcements(alertId)).toBe(0);
    expect(await stepStatuses(alertId)).toEqual([
      "STOPPED_CLOSED",
      "STOPPED_CLOSED",
      "STOPPED_CLOSED",
    ]);
  });

  it("SOS-ESCALATION-E2E-05: API fora do ar durante os prazos volta com UM reforço, sem rajada", async () => {
    const { ana, groupId } = await setup();
    const alertId = await createSos(ana, groupId);
    await running!.stop();
    await sleep(7_500); // os três prazos vencem com a API parada
    running = await startApi({ port: PORT, databaseUrl, env: ESCALATION_ENV });
    api = new E2eClient(running.url);

    await waitUntil(async () => (await processedReinforcements(alertId)) === 1, 15_000, 100);
    await sleep(2_000);
    expect(await processedReinforcements(alertId)).toBe(1);
    expect(await stepStatuses(alertId)).toEqual(["SUPERSEDED", "SUPERSEDED", "REQUESTED"]);
    await api.call("POST", `/alerts/${alertId}/resolve`, { token: ana.accessToken });
  });
});
