import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  E2E_PASSWORD,
  E2eClient,
  SYNTHETIC_POINT,
  connectWs,
  e2eDatabaseUrl,
  ensureDatabase,
  resetDatabase,
  startApi,
  uniqueEmail,
  waitUntil,
  type ApiProcess,
  type E2eUser,
} from "./harness.js";

/**
 * E2E — Status de bateria e conectividade (ADR 0020) contra o processo REAL da
 * API (worker da outbox, realtime, varredura) e PostgreSQL descartável.
 *
 * Banco e processo próprios: a instância principal da suíte roda com o recurso
 * DESLIGADO (padrão), e ligar lá mudaria a contagem de eventos dos outros
 * cenários.
 */
const databaseUrl = e2eDatabaseUrl("safecircle_e2e_device_status");
const PORT = Number(process.env.E2E_DEVICE_STATUS_PORT ?? 3460);
const ENABLED = { ACTIVITY_DEVICE_STATUS_ENABLED: "true" };
let sql: postgres.Sql;
let running: ApiProcess | null = null;
let api: E2eClient;

beforeAll(async () => {
  await ensureDatabase(databaseUrl);
  await resetDatabase(databaseUrl);
  sql = postgres(databaseUrl, { max: 1 });
  running = await startApi({ port: PORT, databaseUrl, env: ENABLED });
  api = new E2eClient(running.url);
});
afterAll(async () => {
  await running?.stop();
  await sql.end({ timeout: 5 });
});

async function restart(env: Record<string, string>): Promise<void> {
  await running?.stop();
  running = await startApi({ port: PORT, databaseUrl, env });
  api = new E2eClient(running.url);
}

async function setup(): Promise<{ ana: E2eUser; bruno: E2eUser; groupId: string }> {
  const ana = await api.register("Ana", uniqueEmail("ana"));
  const bruno = await api.register("Bruno", uniqueEmail("bruno"));
  const groupId = await api.createGroupWith(ana, "Família", [bruno]);
  return { ana, bruno, groupId };
}

async function createSos(ana: E2eUser, groupId: string, extra: Record<string, unknown> = {}) {
  const res = await api.call<{ id: string }>("POST", "/alerts", {
    token: ana.accessToken,
    body: { groupId, location: { ...SYNTHETIC_POINT }, ...extra },
    idempotencyKey: randomUUID(),
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.id;
}

interface StartBody {
  shareId: string;
  lastSequence: number;
  params: { updateIntervalSeconds: number; staleAfterSeconds: number };
}

async function startShare(user: E2eUser, base: string): Promise<StartBody> {
  const res = await api.call<StartBody>("POST", `${base}/device-status/start`, {
    token: user.accessToken,
    body: {},
  });
  expect([200, 201], JSON.stringify(res.json)).toContain(res.status);
  return res.json;
}

function sendSample(
  user: E2eUser,
  base: string,
  shareId: string,
  sequence: number,
  batteryLevel: number | null,
  chargingState = "NOT_CHARGING",
) {
  return api.call<{ result: string }>("PUT", `${base}/device-status`, {
    token: user.accessToken,
    body: { shareId, sequence, batteryLevel, chargingState, capturedAt: new Date().toISOString() },
  });
}

function readStatus(user: E2eUser, base: string) {
  return api.call<{
    status: string;
    battery: { level: number | null; band: string | null; chargingState: string } | null;
    lastCommunicationAt: string | null;
    code?: string;
  }>("GET", `${base}/device-status`, { token: user.accessToken });
}

async function rows(activityId: string) {
  return sql<Array<{ status: string; stop_reason: string | null; battery_level: number | null }>>`
    SELECT status::text, stop_reason::text, battery_level FROM activity_device_status
    WHERE alert_id = ${activityId} OR journey_id = ${activityId} ORDER BY created_at
  `;
}

describe("E2E status de bateria e conectividade", () => {
  it("DEVICE-STATUS-E2E-01: SOS convencional, viewer recebe evento só com IDs e lê a bateria", async () => {
    const { ana, bruno, groupId } = await setup();
    const socket = await connectWs(api.baseUrl, bruno.accessToken);
    const alertId = await createSos(ana, groupId);
    const base = `/alerts/${alertId}`;

    const { shareId, params } = await startShare(ana, base);
    expect(params).toMatchObject({ updateIntervalSeconds: 30, staleAfterSeconds: 120 });
    expect((await sendSample(ana, base, shareId, 1, 15, "CHARGING")).json.result).toBe("ACCEPTED");

    const event = await socket.waitFor(
      (e) =>
        e.type === "ACTIVITY_DEVICE_STATUS_UPDATED" &&
        (e.data as { alertId?: string }).alertId === alertId,
    );
    expect(event.data).toEqual({ alertId, groupId });
    expect(JSON.stringify(socket.events)).not.toMatch(/battery|CHARGING|"15"/i);

    const view = await readStatus(bruno, base);
    expect(view.json).toMatchObject({
      status: "RECENT",
      battery: { level: 15, band: "LOW", chargingState: "CHARGING" },
    });

    await api.call("POST", `${base}/resolve`, { token: ana.accessToken });
    expect(await rows(alertId)).toEqual([
      { status: "STOPPED", stop_reason: "ACTIVITY_ENDED", battery_level: null },
    ]);
    expect((await readStatus(bruno, base)).json.status).toBe("STOPPED");
    await socket.close();
  });

  it("DEVICE-STATUS-E2E-02: SOS discreto e Trajeto Seguro; chegada encerra e apaga", async () => {
    const { ana, bruno, groupId } = await setup();
    const alertId = await createSos(ana, groupId, { activationMode: "DISCREET" });
    const alertShare = await startShare(ana, `/alerts/${alertId}`);
    await sendSample(ana, `/alerts/${alertId}`, alertShare.shareId, 1, 9);
    const discreetView = await readStatus(bruno, `/alerts/${alertId}`);
    expect(discreetView.json.battery).toMatchObject({ level: 9, band: "CRITICAL" });
    expect(JSON.stringify(discreetView.json)).not.toMatch(/DISCREET|discreto/i);
    await api.call("POST", `/alerts/${alertId}/cancel`, { token: ana.accessToken });

    const journey = await api.call<{ id: string }>("POST", "/journeys", {
      token: ana.accessToken,
      body: { groupId, expectedArrivalAt: new Date(Date.now() + 30 * 60_000).toISOString() },
      idempotencyKey: randomUUID(),
    });
    expect(journey.status).toBe(201);
    const base = `/journeys/${journey.json.id}`;
    const { shareId } = await startShare(ana, base);
    await sendSample(ana, base, shareId, 1, 100, "FULL");
    expect((await readStatus(bruno, base)).json).toMatchObject({
      status: "RECENT",
      battery: { level: 100, chargingState: "FULL" },
    });
    await api.call("POST", `${base}/arrive`, { token: ana.accessToken });
    expect((await readStatus(bruno, base)).json.status).toBe("STOPPED");
  });

  it("DEVICE-STATUS-E2E-03: reinício da API preserva só o estado vigente; replay é ignorado", async () => {
    const { ana, bruno, groupId } = await setup();
    const alertId = await createSos(ana, groupId);
    const base = `/alerts/${alertId}`;
    const { shareId } = await startShare(ana, base);
    await sendSample(ana, base, shareId, 7, 44);

    await restart(ENABLED);
    // Mesma sessão retoma a partir da última sequência aceita.
    const resumed = await startShare(ana, base);
    expect(resumed).toMatchObject({ shareId, lastSequence: 7 });
    // Replay da amostra antiga depois do reinício: ignorado, sem sobrescrever.
    expect((await sendSample(ana, base, shareId, 7, 99)).json.result).toBe("DUPLICATE");
    expect((await readStatus(bruno, base)).json.battery?.level).toBe(44);
    await api.call("POST", `${base}/resolve`, { token: ana.accessToken });
  });

  it("DEVICE-STATUS-E2E-04: outro aparelho da mesma conta não mistura; logout encerra", async () => {
    const { ana, bruno, groupId } = await setup();
    const alertId = await createSos(ana, groupId);
    const base = `/alerts/${alertId}`;
    const { shareId } = await startShare(ana, base);
    await sendSample(ana, base, shareId, 1, 70);

    const second = await api.login(ana.email, E2E_PASSWORD);
    const phoneB = {
      ...ana,
      accessToken: second.json.accessToken,
      refreshToken: second.json.refreshToken,
    };
    const conflict = await api.call<{ code: string }>("POST", `${base}/device-status/start`, {
      token: phoneB.accessToken,
      body: {},
    });
    expect(conflict.status).toBe(409);
    expect(conflict.json.code).toBe("DEVICE_STATUS_OTHER_SOURCE");
    expect((await sendSample(phoneB, base, shareId, 2, 5)).status).toBe(409);
    expect((await readStatus(bruno, base)).json.battery?.level).toBe(70);

    await api.call("POST", "/auth/logout", { body: { refreshToken: ana.refreshToken } });
    await waitUntil(async () => (await rows(alertId))[0]?.status === "STOPPED", 10_000, 100);
    expect(await rows(alertId)).toEqual([
      { status: "STOPPED", stop_reason: "SIGNED_OUT", battery_level: null },
    ]);
    await api.call("POST", `${base}/resolve`, { token: phoneB.accessToken });
  });

  it("DEVICE-STATUS-E2E-05: desligar no servidor encerra na subida; SOS continua funcionando", async () => {
    const { ana, bruno, groupId } = await setup();
    const alertId = await createSos(ana, groupId);
    const base = `/alerts/${alertId}`;
    const { shareId } = await startShare(ana, base);
    await sendSample(ana, base, shareId, 1, 52);

    await restart({ ACTIVITY_DEVICE_STATUS_ENABLED: "false" });
    await waitUntil(async () => (await rows(alertId))[0]?.status === "STOPPED", 10_000, 100);
    expect(await rows(alertId)).toEqual([
      { status: "STOPPED", stop_reason: "DISABLED", battery_level: null },
    ]);
    const disabled = await readStatus(bruno, base);
    expect(disabled.status).toBe(404);
    expect(disabled.json.code).toBe("DEVICE_STATUS_UNAVAILABLE");
    // Cliente antigo (versionCode 6) e cliente novo: SOS e encerramento seguem.
    await api.call("POST", `${base}/resolve`, { token: ana.accessToken });
    const next = await createSos(ana, groupId);
    expect(next).toBeTruthy();
    await api.call("POST", `/alerts/${next}/resolve`, { token: ana.accessToken });

    // Religar não restaura consentimento nem amostra.
    await restart(ENABLED);
    expect((await readStatus(bruno, base)).json.status).toBe("STOPPED");
  });
});
