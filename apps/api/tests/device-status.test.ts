import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, sessionIdOf, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { newIdempotencyKey, postAlert, SYNTHETIC_LOCATION } from "./helpers/alerts.js";
import { createJourney, journeyAction } from "./helpers/journeys.js";
import { drainOutbox, outboxRows } from "./helpers/outbox.js";
import { registry } from "../src/observability/metrics.js";
import {
  DEVICE_STATUS_PARAMS,
  batteryBand,
  validateDeviceStatusParams,
} from "../src/modules/device-status/device-status.config.js";
import { previewPrivacyCleanup, runPrivacyCleanup } from "../src/scripts/privacy-cleanup.js";

/**
 * Status de bateria e conectividade (ADR 0020) — integração com PostgreSQL
 * real e relógio SIMULADO: desatualização (120 s), intervalo mínimo e
 * retenção (24 h) são provados sem esperar de verdade.
 */

const cleaner = createCleaner();
let offsetMs = 0;
const clock = () => new Date(Date.now() + offsetMs);
let app: FastifyInstance;

beforeAll(async () => {
  app = await createTestApp({ deviceStatus: { enabled: true, now: clock } });
});
afterAll(async () => {
  await app.close();
  await cleaner.close();
});

let owner: TestUser;
let member: TestUser;
let outsider: TestUser;
let groupId: string;

beforeEach(async () => {
  await cleaner.truncate();
  offsetMs = 0;
  app.deviceStatus.enabled = true;
  owner = await registerUser(app, { name: "Felipe" });
  member = await registerUser(app, { name: "Ana" });
  outsider = await registerUser(app);
  groupId = await createGroup(app, owner, "Família");
  await addMember(app, owner, groupId, member);
  await createGroup(app, outsider, "Outro");
});

/** Avança o relógio simulado (segundos). */
function advance(seconds: number): void {
  offsetMs += seconds * 1000;
}

type Kind = "alerts" | "journeys";

async function createSos(mode?: "STANDARD" | "DISCREET"): Promise<string> {
  const res = await postAlert(
    app,
    owner,
    { groupId, location: SYNTHETIC_LOCATION, ...(mode ? { activationMode: mode } : {}) },
    newIdempotencyKey(),
  );
  expect(res.statusCode, res.payload).toBe(201);
  return res.json().id as string;
}

/** Segunda sessão (outro aparelho) da mesma conta. */
async function loginAgain(user: TestUser): Promise<TestUser> {
  const res = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { email: user.email, password: user.password },
  });
  expect(res.statusCode, res.payload).toBe(200);
  const body = res.json();
  return { ...user, accessToken: body.accessToken, refreshToken: body.refreshToken };
}

function start(
  user: TestUser,
  kind: Kind,
  id: string,
  payload: Record<string, unknown> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "POST",
    url: `/${kind}/${id}/device-status/start`,
    headers: authHeaders(user),
    payload,
  });
}

let sequence = 0;
function sample(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  sequence += 1;
  return {
    sequence,
    batteryLevel: 78,
    chargingState: "NOT_CHARGING",
    capturedAt: clock().toISOString(),
    ...overrides,
  };
}

function send(
  user: TestUser,
  kind: Kind,
  id: string,
  payload: Record<string, unknown>,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "PUT",
    url: `/${kind}/${id}/device-status`,
    headers: authHeaders(user),
    payload,
  });
}

function read(user: TestUser, kind: Kind, id: string): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "GET",
    url: `/${kind}/${id}/device-status`,
    headers: authHeaders(user),
  });
}

function stop(
  user: TestUser,
  kind: Kind,
  id: string,
  payload: Record<string, unknown> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "POST",
    url: `/${kind}/${id}/device-status/stop`,
    headers: authHeaders(user),
    payload,
  });
}

/** Ativa e devolve o shareId. */
async function share(user: TestUser, kind: Kind, id: string): Promise<string> {
  const res = await start(user, kind, id);
  expect(res.statusCode, res.payload).toBe(201);
  return res.json().shareId as string;
}

async function rowsFor(id: string) {
  return cleaner.sql<
    Array<{
      status: string;
      stop_reason: string | null;
      battery_level: number | null;
      charging_state: string | null;
      last_received_at: Date | null;
      last_sequence: number;
    }>
  >`
    SELECT status::text, stop_reason::text, battery_level, charging_state::text, last_received_at, last_sequence
    FROM activity_device_status WHERE alert_id = ${id} OR journey_id = ${id} ORDER BY created_at
  `;
}

function closeAlert(user: TestUser, alertId: string, action: "resolve" | "cancel" = "resolve") {
  return app.inject({
    method: "POST",
    url: `/alerts/${alertId}/${action}`,
    headers: authHeaders(user),
  });
}

describe("Parâmetros centralizados", () => {
  it("valores padrão da missão e validação de coerência", () => {
    expect(DEVICE_STATUS_PARAMS).toMatchObject({
      lowBatteryPercent: 20,
      criticalBatteryPercent: 10,
      updateIntervalSeconds: 30,
      staleAfterSeconds: 120,
      retentionSeconds: 24 * 60 * 60,
    });
    expect(validateDeviceStatusParams(DEVICE_STATUS_PARAMS)).toEqual([]);
    expect(
      validateDeviceStatusParams({ ...DEVICE_STATUS_PARAMS, criticalBatteryPercent: 25 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateDeviceStatusParams({ ...DEVICE_STATUS_PARAMS, staleAfterSeconds: 60 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateDeviceStatusParams({ ...DEVICE_STATUS_PARAMS, updateIntervalSeconds: 1 }).length,
    ).toBeGreaterThan(0);
  });

  it("(7) faixas de bateria: 0, 10, 20 e 100%", () => {
    expect(batteryBand(0)).toBe("CRITICAL");
    expect(batteryBand(10)).toBe("CRITICAL");
    expect(batteryBand(11)).toBe("LOW");
    expect(batteryBand(20)).toBe("LOW");
    expect(batteryBand(21)).toBe("NORMAL");
    expect(batteryBand(100)).toBe("NORMAL");
  });
});

describe("Compartilhamento autorizado", () => {
  it("(1) SOS convencional: dono ativa, envia e o membro lê RECENT com bateria e última comunicação", async () => {
    const alertId = await createSos();
    expect((await read(member, "alerts", alertId)).json().status).toBe("UNAVAILABLE");

    const shareId = await share(owner, "alerts", alertId);
    const sent = await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 78 }));
    expect(sent.statusCode, sent.payload).toBe(200);
    expect(sent.json().result).toBe("ACCEPTED");

    const view = (await read(member, "alerts", alertId)).json();
    expect(view).toMatchObject({
      status: "RECENT",
      battery: { level: 78, band: "NORMAL", chargingState: "NOT_CHARGING" },
      params: { staleAfterSeconds: 120, lowBatteryPercent: 20, criticalBatteryPercent: 10 },
      viewer: { isOwner: false, shareId: null, otherSourceActive: false },
    });
    expect(view.lastCommunicationAt).toBe(sent.json().receivedAt);
    // Localização já registrada é reaproveitada (snapshot da ativação).
    expect(view.lastLocationAt).not.toBeNull();
    // O alerta continua ACTIVE e sem nenhuma confirmação humana.
    const acks = await app.inject({
      method: "GET",
      url: `/alerts/${alertId}/acknowledgements`,
      headers: authHeaders(owner),
    });
    expect(acks.json().filter((a: { userId?: string }) => a.userId === owner.userId)).toEqual([]);
  });

  it("(2) SOS discreto: mesmo comportamento e nenhuma pista do modo na resposta", async () => {
    const alertId = await createSos("DISCREET");
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 15 }));
    const res = await read(member, "alerts", alertId);
    expect(res.json()).toMatchObject({ status: "RECENT", battery: { level: 15, band: "LOW" } });
    expect(res.payload).not.toMatch(/DISCREET|discreto|activationMode/i);
  });

  it("(4) Trajeto Seguro ACTIVE e OVERDUE aceitam; chegada encerra e apaga a amostra", async () => {
    const journey = await createJourney(app, owner, groupId);
    const shareId = await share(owner, "journeys", journey.id);
    expect(
      (await send(owner, "journeys", journey.id, sample({ shareId, batteryLevel: 8 }))).json()
        .result,
    ).toBe("ACCEPTED");
    expect((await read(member, "journeys", journey.id)).json().battery).toMatchObject({
      level: 8,
      band: "CRITICAL",
    });

    await cleaner.sql`UPDATE safe_journeys SET status = 'OVERDUE' WHERE id = ${journey.id}`;
    advance(15);
    expect(
      (await send(owner, "journeys", journey.id, sample({ shareId, batteryLevel: 7 }))).json()
        .result,
    ).toBe("ACCEPTED");

    expect((await journeyAction(app, owner, journey.id, "arrive")).statusCode).toBe(200);
    const [row] = await rowsFor(journey.id);
    expect(row).toMatchObject({
      status: "STOPPED",
      stop_reason: "ACTIVITY_ENDED",
      battery_level: null,
      charging_state: null,
      last_received_at: null,
    });
    expect((await read(member, "journeys", journey.id)).json().status).toBe("STOPPED");
    expect((await start(owner, "journeys", journey.id)).json().code).toBe("JOURNEY_NOT_ACTIVE");
  });

  it("(9) estados de carregamento e leitura indisponível (nível nulo)", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    for (const chargingState of ["CHARGING", "FULL", "NOT_CHARGING", "UNKNOWN"]) {
      advance(11);
      const res = await send(owner, "alerts", alertId, sample({ shareId, chargingState }));
      expect(res.json().result).toBe("ACCEPTED");
      expect((await read(member, "alerts", alertId)).json().battery.chargingState).toBe(
        chargingState,
      );
    }
    advance(11);
    await send(
      owner,
      "alerts",
      alertId,
      sample({ shareId, batteryLevel: null, chargingState: "UNKNOWN" }),
    );
    expect((await read(member, "alerts", alertId)).json().battery).toEqual({
      level: null,
      band: null,
      chargingState: "UNKNOWN",
    });
  });
});

describe("Consentimento e autorização", () => {
  it("(5) sem consentimento: nenhuma linha, nada aceito, leitura UNAVAILABLE", async () => {
    const alertId = await createSos();
    const res = await send(
      owner,
      "alerts",
      alertId,
      sample({ shareId: "00000000-0000-4000-8000-000000000000" }),
    );
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("DEVICE_STATUS_NOT_ACTIVE");
    expect(await rowsFor(alertId)).toEqual([]);
    expect((await read(member, "alerts", alertId)).json().status).toBe("UNAVAILABLE");
  });

  it("(14) membro não-dono: 403; externo e ex-membro: 404 igual a atividade inexistente", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    expect((await start(member, "alerts", alertId)).statusCode).toBe(403);
    expect((await send(member, "alerts", alertId, sample({ shareId }))).statusCode).toBe(403);
    expect((await stop(member, "alerts", alertId)).statusCode).toBe(403);

    for (const res of [
      await read(outsider, "alerts", alertId),
      await start(outsider, "alerts", alertId),
      await send(outsider, "alerts", alertId, sample({ shareId })),
      await read(outsider, "alerts", "00000000-0000-4000-8000-000000000001"),
      await read(outsider, "alerts", "nao-e-uuid"),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe("ALERT_NOT_FOUND");
    }

    const leave = await app.inject({
      method: "DELETE",
      url: `/groups/${groupId}/members/me`,
      headers: authHeaders(member),
    });
    expect([200, 204]).toContain(leave.statusCode);
    expect((await read(member, "alerts", alertId)).statusCode).toBe(404);
  });

  it("dono que sai do grupo: compartilhamento encerrado (ACCESS_LOST) e amostra apagada", async () => {
    const admin = await registerUser(app);
    const other = await createGroup(app, admin, "Vizinhos");
    await addMember(app, admin, other, owner);
    const alert = await postAlert(app, owner, { groupId: other }, newIdempotencyKey());
    const alertId = alert.json().id as string;
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId }));

    const left = await app.inject({
      method: "DELETE",
      url: `/groups/${other}/members/me`,
      headers: authHeaders(owner),
    });
    expect([200, 204]).toContain(left.statusCode);
    const [row] = await rowsFor(alertId);
    expect(row).toMatchObject({
      status: "STOPPED",
      stop_reason: "ACCESS_LOST",
      battery_level: null,
    });
  });

  it("(8) validação estrita: fora da faixa, fracionário, texto e campos extras são recusados", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    const invalid: Array<Record<string, unknown>> = [
      { batteryLevel: 101 },
      { batteryLevel: -1 },
      { batteryLevel: 50.5 },
      { batteryLevel: "50" },
      { chargingState: "charging" },
      { chargingState: null },
      { sequence: 0 },
      { sequence: 1.5 },
      { capturedAt: "ontem" },
      { ssid: "MinhaRede" },
      { imei: "123456789012345" },
      { ipAddress: "10.0.0.1" },
    ];
    for (const overrides of invalid) {
      const res = await send(owner, "alerts", alertId, sample({ shareId, ...overrides }));
      expect(res.statusCode, JSON.stringify(overrides)).toBe(400);
      expect(res.json().code).toBe("VALIDATION_ERROR");
    }
    expect(
      (await start(owner, "alerts", alertId, { replaceOtherSource: true, carrier: "x" }))
        .statusCode,
    ).toBe(400);
    expect((await rowsFor(alertId))[0]?.last_received_at).toBeNull();
  });

  it("(28) nada é coletado fora de atividade autorizada: alerta encerrado recusa ativar e enviar", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    expect((await closeAlert(owner, alertId, "cancel")).statusCode).toBe(200);
    expect((await start(owner, "alerts", alertId)).json().code).toBe("ALERT_NOT_ACTIVE");
    const res = await send(owner, "alerts", alertId, sample({ shareId }));
    expect(res.statusCode).toBe(409);
    expect(await rowsFor(alertId)).toMatchObject([{ status: "STOPPED", battery_level: null }]);
  });
});

describe("Recurso desligado no servidor", () => {
  it("(6) desligado: ativar, enviar e ler → 404 DEVICE_STATUS_UNAVAILABLE; revogar continua possível", async () => {
    const alertId = await createSos();
    app.deviceStatus.enabled = false;
    for (const res of [
      await start(owner, "alerts", alertId),
      await send(owner, "alerts", alertId, sample({ shareId: alertId })),
      await read(member, "alerts", alertId),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe("DEVICE_STATUS_UNAVAILABLE");
    }
    expect((await stop(owner, "alerts", alertId)).statusCode).toBe(200);
  });

  it("(6) desligar encerra os ativos na varredura; religar não restaura consentimento nem amostra", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 40 }));

    app.deviceStatus.enabled = false;
    await app.deviceStatusScheduler.runOnce();
    expect(await rowsFor(alertId)).toMatchObject([
      { status: "STOPPED", stop_reason: "DISABLED", battery_level: null, last_received_at: null },
    ]);

    app.deviceStatus.enabled = true;
    await app.deviceStatusScheduler.runOnce();
    const view = (await read(member, "alerts", alertId)).json();
    expect(view.status).toBe("STOPPED");
    expect(view.battery).toBeNull();
    advance(15);
    expect((await send(owner, "alerts", alertId, sample({ shareId }))).statusCode).toBe(409);
  });

  it("(22) SOS é criado normalmente com o recurso desligado e com o limite de telemetria estourado", async () => {
    app.deviceStatus.enabled = false;
    const first = await createSos();
    expect(first).toBeTruthy();
    await closeAlert(owner, first);

    app.deviceStatus.enabled = true;
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    for (let i = 0; i < DEVICE_STATUS_PARAMS.authorWritesPerWindow + 2; i += 1) {
      await send(owner, "alerts", alertId, sample({ shareId }));
    }
    // Limite estourado só afeta o status do aparelho: encerrar e criar SOS seguem.
    expect((await closeAlert(owner, alertId)).statusCode).toBe(200);
    expect(await createSos()).toBeTruthy();
  });
});

describe("Ordem, replay e frequência", () => {
  it("(12) duplicado e fora de ordem são ignorados sem sobrescrever o estado", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    const newer = { shareId, sequence: 5, batteryLevel: 60, chargingState: "CHARGING" };
    expect(
      (await send(owner, "alerts", alertId, { ...newer, capturedAt: clock().toISOString() })).json()
        .result,
    ).toBe("ACCEPTED");
    advance(20);
    const replay = await send(owner, "alerts", alertId, {
      ...newer,
      capturedAt: clock().toISOString(),
    });
    expect(replay.json().result).toBe("DUPLICATE");
    const older = await send(owner, "alerts", alertId, {
      shareId,
      sequence: 3,
      batteryLevel: 90,
      chargingState: "NOT_CHARGING",
      capturedAt: clock().toISOString(),
    });
    expect(older.json().result).toBe("DUPLICATE");
    expect((await read(member, "alerts", alertId)).json().battery).toMatchObject({
      level: 60,
      chargingState: "CHARGING",
    });
    expect((await rowsFor(alertId))[0]?.last_sequence).toBe(5);
  });

  it("(11) amostra atrasada (reconexão) não renova a validade nem substitui o estado", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 50 }));
    const before = (await read(member, "alerts", alertId)).json().lastCommunicationAt;

    advance(130);
    expect((await read(member, "alerts", alertId)).json().status).toBe("STALE");
    // Amostra capturada há 2 minutos, entregue só agora: ignorada.
    const late = await send(
      owner,
      "alerts",
      alertId,
      sample({
        shareId,
        batteryLevel: 49,
        capturedAt: new Date(clock().getTime() - 120_000).toISOString(),
      }),
    );
    expect(late.json().result).toBe("TOO_OLD");
    const view = (await read(member, "alerts", alertId)).json();
    expect(view.status).toBe("STALE");
    expect(view.lastCommunicationAt).toBe(before);
    expect(view.battery.level).toBe(50);

    // Amostra nova na reconexão: volta a RECENT com o valor atual.
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 47 }));
    expect((await read(member, "alerts", alertId)).json()).toMatchObject({
      status: "RECENT",
      battery: { level: 47 },
    });
  });

  it("capturedAt no futuro além da tolerância é inválido", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    const res = await send(
      owner,
      "alerts",
      alertId,
      sample({ shareId, capturedAt: new Date(clock().getTime() + 10 * 60_000).toISOString() }),
    );
    expect(res.statusCode).toBe(400);
  });

  it("(26) intervalo mínimo por compartilhamento (429) e teto por autor somando atividades", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    expect((await send(owner, "alerts", alertId, sample({ shareId }))).statusCode).toBe(200);
    const early = await send(owner, "alerts", alertId, sample({ shareId }));
    expect(early.statusCode).toBe(429);
    expect(early.json().code).toBe("DEVICE_STATUS_TOO_FREQUENT");
    advance(DEVICE_STATUS_PARAMS.minIntervalSeconds);
    expect((await send(owner, "alerts", alertId, sample({ shareId }))).statusCode).toBe(200);

    // Teto por autor: outra atividade do mesmo autor compartilha a cota.
    advance(DEVICE_STATUS_PARAMS.authorWindowSeconds);
    const journey = await createJourney(app, owner, groupId);
    const journeyShare = await share(owner, "journeys", journey.id);
    let limited = 0;
    for (let i = 0; i < DEVICE_STATUS_PARAMS.authorWritesPerWindow + 3; i += 1) {
      const res = await send(owner, "journeys", journey.id, sample({ shareId: journeyShare }));
      if (res.statusCode === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
    // Outro autor não é afetado pela cota de quem abusou.
    const memberAlert = await postAlert(app, member, { groupId }, newIdempotencyKey());
    expect(memberAlert.statusCode).toBe(201);
    expect((await start(member, "alerts", memberAlert.json().id)).statusCode).toBe(201);
  });
});

describe("Desatualização e retenção (relógio simulado)", () => {
  it("(10) RECENT até 120 s; depois STALE com o último valor informado, sem novo evento", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 12 }));
    advance(119);
    expect((await read(member, "alerts", alertId)).json().status).toBe("RECENT");
    advance(2);
    const stale = (await read(member, "alerts", alertId)).json();
    expect(stale.status).toBe("STALE");
    expect(stale.battery.level).toBe(12);
    // Relógio do servidor (simulado), não o do aparelho de quem lê.
    expect(Math.abs(new Date(stale.serverNow).getTime() - clock().getTime())).toBeLessThan(5_000);
  });

  it("(19) amostra sem renovação por 24 h some na leitura e é apagada na varredura e no cleanup", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 33 }));
    advance(24 * 60 * 60 + 1);
    expect((await read(member, "alerts", alertId)).json()).toMatchObject({
      status: "UNAVAILABLE",
      battery: null,
    });
    await app.deviceStatusScheduler.runOnce();
    expect(await rowsFor(alertId)).toMatchObject([
      { status: "ACTIVE", battery_level: null, charging_state: null, last_received_at: null },
    ]);

    // Cleanup consolidado: registro encerrado há mais de 30 dias é removido.
    await closeAlert(owner, alertId);
    const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    const preview = await previewPrivacyCleanup(cleaner.sql, later);
    expect(preview.results.find((r) => r.step === "status_aparelho")?.removed).toEqual({
      samplesExpired: 0,
      stoppedDeleted: 1,
    });
    const report = await runPrivacyCleanup(
      app.db,
      later,
      () => undefined,
      () => undefined,
    );
    expect(report.failures).toEqual([]);
    // A simulação conta exatamente o que a execução remove.
    expect(report.results).toEqual(preview.results);
    expect(await rowsFor(alertId)).toEqual([]);
  });
});

describe("Aparelhos, sessões e conta", () => {
  it("(13) dois aparelhos da mesma conta: o segundo não escreve nem mistura; troca é explícita", async () => {
    const alertId = await createSos();
    const phoneB = await loginAgain(owner);
    const shareA = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId: shareA, batteryLevel: 70 }));

    const conflict = await start(phoneB, "alerts", alertId);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe("DEVICE_STATUS_OTHER_SOURCE");
    // B conhecendo o shareId de A também não escreve.
    advance(11);
    const forged = await send(
      phoneB,
      "alerts",
      alertId,
      sample({ shareId: shareA, batteryLevel: 5 }),
    );
    expect(forged.json().code).toBe("DEVICE_STATUS_NOT_ACTIVE");
    expect((await read(member, "alerts", alertId)).json().battery.level).toBe(70);
    expect((await read(phoneB, "alerts", alertId)).json().viewer).toMatchObject({
      isOwner: true,
      shareId: null,
      otherSourceActive: true,
    });

    // Troca explícita: A é encerrado (REPLACED) e só B escreve daqui em diante.
    const replaced = await start(phoneB, "alerts", alertId, { replaceOtherSource: true });
    expect(replaced.statusCode).toBe(201);
    const shareB = replaced.json().shareId as string;
    expect(shareB).not.toBe(shareA);
    expect((await read(member, "alerts", alertId)).json().status).toBe("UNAVAILABLE");
    advance(11);
    expect((await send(owner, "alerts", alertId, sample({ shareId: shareA }))).statusCode).toBe(
      409,
    );
    expect(
      (await send(phoneB, "alerts", alertId, sample({ shareId: shareB, batteryLevel: 55 }))).json()
        .result,
    ).toBe("ACCEPTED");
    const rows = await rowsFor(alertId);
    expect(rows.map((row) => [row.status, row.stop_reason])).toEqual([
      ["STOPPED", "REPLACED"],
      ["ACTIVE", null],
    ]);
    // Revogação atrasada do aparelho antigo não derruba o novo.
    await stop(owner, "alerts", alertId, { shareId: shareA });
    expect((await read(member, "alerts", alertId)).json().battery.level).toBe(55);
  });

  it("desligar no aparelho revoga tudo desta sessão, inclusive o que o app não restaurou", async () => {
    const alertId = await createSos();
    const journey = await createJourney(app, owner, groupId);
    const alertShare = await share(owner, "alerts", alertId);
    const journeyShare = await share(owner, "journeys", journey.id);
    await send(owner, "alerts", alertId, sample({ shareId: alertShare }));
    await send(owner, "journeys", journey.id, sample({ shareId: journeyShare }));
    // Outra pessoa compartilhando no mesmo grupo não é afetada.
    const other = await postAlert(app, member, { groupId }, newIdempotencyKey());
    const otherShare = await share(member, "alerts", other.json().id);

    const res = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(owner),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ stopped: 2 });
    for (const id of [alertId, journey.id]) {
      expect(await rowsFor(id)).toMatchObject([
        { status: "STOPPED", stop_reason: "STOPPED_BY_USER", battery_level: null },
      ]);
    }
    expect((await read(owner, "alerts", alertId)).json().viewer.shareId).toBeNull();
    expect((await rowsFor(other.json().id))[0]?.status).toBe("ACTIVE");
    expect(otherShare).toBeTruthy();
    // Idempotente e sem efeito para outra sessão do mesmo dono.
    const phoneB = await loginAgain(owner);
    const again = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(phoneB),
    });
    expect(again.json()).toEqual({ stopped: 0 });
    expect((await app.inject({ method: "POST", url: "/me/device-status/stop" })).statusCode).toBe(
      401,
    );
  });

  it("(Codex P2) leitura prefere o compartilhamento ativo mesmo com encerrado de horário mais novo", async () => {
    const alertId = await createSos();
    const phoneB = await loginAgain(owner);
    const shareA = await share(owner, "alerts", alertId);
    const replaced = await start(phoneB, "alerts", alertId, { replaceOtherSource: true });
    const shareB = replaced.json().shareId as string;
    await send(phoneB, "alerts", alertId, sample({ shareId: shareB, batteryLevel: 44 }));
    // Trocas concorrentes processadas fora de ordem: o encerrado fica "mais novo".
    await cleaner.sql`
      UPDATE activity_device_status SET started_at = now() + interval '1 hour',
        created_at = now() + interval '1 hour' WHERE id = ${shareA}
    `;
    const view = (await read(member, "alerts", alertId)).json();
    expect(view.status).toBe("RECENT");
    expect(view.battery.level).toBe(44);
    expect((await read(phoneB, "alerts", alertId)).json().viewer.shareId).toBe(shareB);
  });

  it("revogação do aparelho reenviada depois: vale só para a sessão de origem e até o instante dela", async () => {
    const alertId = await createSos();
    const shareOld = await share(owner, "alerts", alertId);
    const oldSession = sessionIdOf(owner);
    const revokedAt = clock().toISOString();

    // Novo login (outra sessão) autoriza outra atividade.
    const phoneB = await loginAgain(owner);
    const journey = await createJourney(app, owner, groupId);
    advance(5);
    const shareNew = (await start(phoneB, "journeys", journey.id)).json().shareId as string;
    expect(shareNew).toBeTruthy();

    // A revogação persistida da sessão antiga chega pela sessão nova.
    const res = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(phoneB),
      payload: { sourceSessionId: oldSession, startedBefore: revokedAt },
    });
    expect(res.json()).toEqual({ stopped: 1 });
    expect((await rowsFor(alertId))[0]).toMatchObject({ status: "STOPPED" });
    expect((await rowsFor(journey.id))[0]).toMatchObject({ status: "ACTIVE" });
    expect(shareOld).toBeTruthy();

    // Mesma sessão, compartilhamento autorizado DEPOIS do instante: intocado.
    const later = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(phoneB),
      payload: { startedBefore: revokedAt },
    });
    expect(later.json()).toEqual({ stopped: 0 });
    expect((await rowsFor(journey.id))[0]).toMatchObject({ status: "ACTIVE" });

    // Sessão de OUTRA pessoa: nunca alcança compartilhamentos dela.
    const memberAlert = await postAlert(app, member, { groupId }, newIdempotencyKey());
    await share(member, "alerts", memberAlert.json().id);
    const cross = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(owner),
      payload: { sourceSessionId: sessionIdOf(member) },
    });
    expect(cross.json()).toEqual({ stopped: 0 });
    expect((await rowsFor(memberAlert.json().id))[0]).toMatchObject({ status: "ACTIVE" });

    // Corpo estrito.
    const bad = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(owner),
      payload: { sourceSessionId: "x", ssid: "rede" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("(auditoria C) revogação por shareIds: desfecho autoritativo por item, só do próprio usuário, sem depender de acesso", async () => {
    const alertId = await createSos();
    const active = await share(owner, "alerts", alertId);
    const journey = await createJourney(app, owner, groupId);
    const inactive = await share(owner, "journeys", journey.id);
    await stop(owner, "journeys", journey.id);
    const memberAlert = await postAlert(app, member, { groupId }, newIdempotencyKey());
    const othersShare = await share(member, "alerts", memberAlert.json().id);
    const unknown = "00000000-0000-4000-8000-00000000abcd";

    // Dono fora do grupo e recurso desligado: ainda revoga o que é dele.
    await cleaner.sql`DELETE FROM group_memberships WHERE user_id = ${owner.userId} AND group_id = ${groupId}`;
    app.deviceStatus.enabled = false;
    const res = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(owner),
      payload: {
        shareIds: [active, inactive, othersShare, unknown, active],
        ownerUserId: owner.userId,
      },
    });
    expect(res.statusCode, res.payload).toBe(200);
    expect(res.json()).toEqual({
      stopped: 1,
      results: [
        { shareId: active, outcome: "STOPPED" },
        { shareId: inactive, outcome: "ALREADY_INACTIVE" },
        // Compartilhamento de outra pessoa: indistinguível de inexistente.
        { shareId: othersShare, outcome: "NOT_FOUND" },
        { shareId: unknown, outcome: "NOT_FOUND" },
      ],
    });
    expect((await rowsFor(alertId))[0]).toMatchObject({ status: "STOPPED", battery_level: null });
    expect((await rowsFor(memberAlert.json().id))[0]).toMatchObject({ status: "ACTIVE" });

    // Reenvio (resposta perdida): idempotente.
    const again = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(owner),
      payload: { shareIds: [active] },
    });
    expect(again.json()).toEqual({
      stopped: 0,
      results: [{ shareId: active, outcome: "ALREADY_INACTIVE" }],
    });
  });

  it("(auditoria E) conta diferente da que registrou a revogação → 409, sem efeito", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    const res = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(member),
      payload: { shareIds: [shareId], ownerUserId: owner.userId },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("DEVICE_STATUS_ACCOUNT_MISMATCH");
    expect((await rowsFor(alertId))[0]).toMatchObject({ status: "ACTIVE" });
    const mixed = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(owner),
      payload: { shareIds: [shareId], startedBefore: clock().toISOString() },
    });
    expect(mixed.statusCode).toBe(400);
    const tooMany = await app.inject({
      method: "POST",
      url: "/me/device-status/stop",
      headers: authHeaders(owner),
      payload: { shareIds: Array.from({ length: 51 }, () => shareId) },
    });
    expect(tooMany.statusCode).toBe(400);
  });

  it("revogação por compartilhamento é idempotente e funciona com o recurso desligado ou a atividade encerrada", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await closeAlert(owner, alertId);
    app.deviceStatus.enabled = false;
    const phoneB = await loginAgain(owner);
    for (let i = 0; i < 2; i += 1) {
      const res = await stop(phoneB, "alerts", alertId, { shareId });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ changed: false });
    }
  });

  it("mesma sessão retoma (start idempotente) a partir da última sequência", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, { ...sample({ shareId }), sequence: 42 });
    const again = await start(owner, "alerts", alertId);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ shareId, lastSequence: 42 });
    expect((await read(owner, "alerts", alertId)).json().viewer).toMatchObject({
      isOwner: true,
      shareId,
      lastSequence: 42,
    });
  });

  it("(Codex P1) restauração só devolve o compartilhamento ainda ativo desta sessão; nunca cria", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, { ...sample({ shareId }), sequence: 7 });

    // Ainda ativo nesta sessão: devolve o mesmo, sem criar nem auditar.
    const auditsBefore = (await outboxRows(cleaner.sql)).length;
    const restored = await start(owner, "alerts", alertId, { restoreShareId: shareId });
    expect(restored.statusCode, restored.payload).toBe(200);
    expect(restored.json()).toMatchObject({ shareId, lastSequence: 7 });
    expect((await outboxRows(cleaner.sql)).length).toBe(auditsBefore);

    // Revogado: a restauração é recusada e nada nasce.
    expect((await stop(owner, "alerts", alertId, { shareId })).statusCode).toBe(200);
    const refused = await start(owner, "alerts", alertId, { restoreShareId: shareId });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe("DEVICE_STATUS_NOT_RESTORABLE");
    expect((await rowsFor(alertId)).map((row) => row.status)).toEqual(["STOPPED"]);

    // Id de outro (ou inexistente) também não cria.
    const unknown = await start(owner, "alerts", alertId, {
      restoreShareId: "0f0f0f0f-0000-4000-8000-000000000099",
    });
    expect(unknown.statusCode).toBe(409);
    expect((await rowsFor(alertId)).filter((row) => row.status === "ACTIVE")).toEqual([]);

    // Outro aparelho da mesma conta ativo: não restaura nem troca.
    const other = await loginAgain(owner);
    const otherShare = await share(other, "alerts", alertId);
    const notHere = await start(owner, "alerts", alertId, { restoreShareId: otherShare });
    expect(notHere.statusCode).toBe(409);
    expect(notHere.json().code).toBe("DEVICE_STATUS_NOT_RESTORABLE");
    expect((await read(other, "alerts", alertId)).json().viewer.shareId).toBe(otherShare);

    // Restaurar nunca troca de aparelho; criar de novo só com pedido explícito.
    const both = await start(owner, "alerts", alertId, {
      restoreShareId: otherShare,
      replaceOtherSource: true,
    });
    expect(both.statusCode).toBe(400);
    const explicit = await start(owner, "alerts", alertId, { replaceOtherSource: true });
    expect(explicit.statusCode).toBe(201);
  });

  it("(17) logout encerra o compartilhamento da sessão e apaga a amostra", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId }));
    const logout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      payload: { refreshToken: owner.refreshToken },
    });
    expect(logout.statusCode).toBe(204);
    await app.background.flush();
    expect(await rowsFor(alertId)).toMatchObject([
      { status: "STOPPED", stop_reason: "SIGNED_OUT", battery_level: null },
    ]);
  });

  it("sessão revogada por outro caminho é encerrada pela varredura", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId }));
    await cleaner.sql`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = ${owner.userId}`;
    await app.deviceStatusScheduler.runOnce();
    expect(await rowsFor(alertId)).toMatchObject([
      { status: "STOPPED", stop_reason: "SIGNED_OUT" },
    ]);
  });

  it("(18) exclusão de conta remove os registros; exportação traz só os do titular", async () => {
    // Quem compartilha é a Ana (membro): o dono do grupo não pode excluir a conta
    // com outros membros, por regra anterior (Phase 12).
    const res = await postAlert(app, member, { groupId }, newIdempotencyKey());
    const alertId = res.json().id as string;
    const shareId = await share(member, "alerts", alertId);
    await send(member, "alerts", alertId, sample({ shareId, batteryLevel: 64 }));

    const exported = await app.inject({
      method: "GET",
      url: "/me/privacy/export",
      headers: authHeaders(member),
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.json().deviceStatusShares).toMatchObject([
      { resource: "alert", activityId: alertId, status: "ACTIVE", batteryLevel: 64 },
    ]);
    const ownerExport = await app.inject({
      method: "GET",
      url: "/me/privacy/export",
      headers: authHeaders(owner),
    });
    expect(ownerExport.json().deviceStatusShares).toEqual([]);

    await closeAlert(member, alertId);
    const deletion = await app.inject({
      method: "POST",
      url: "/me/delete-account",
      headers: authHeaders(member),
      payload: { password: member.password },
    });
    expect([200, 204], deletion.payload).toContain(deletion.statusCode);
    const [row] = await cleaner.sql<Array<{ total: number }>>`
      SELECT count(*)::int AS total FROM activity_device_status WHERE user_id = ${member.userId}
    `;
    expect(row?.total).toBe(0);
  });
});

describe("Concorrência com encerramento e revogação", () => {
  it("(15) encerramento simultâneo ao envio nunca deixa amostra depois do fim", async () => {
    for (let round = 0; round < 8; round += 1) {
      const alertId = await createSos();
      const shareId = await share(owner, "alerts", alertId);
      advance(11);
      await Promise.all([
        send(owner, "alerts", alertId, sample({ shareId })),
        closeAlert(owner, alertId),
      ]);
      expect(await rowsFor(alertId)).toMatchObject([
        { status: "STOPPED", battery_level: null, last_received_at: null },
      ]);
    }
  });

  it("(16) revogação simultânea ao envio nunca recria a amostra", async () => {
    const alertId = await createSos();
    for (let round = 0; round < 8; round += 1) {
      const shareId = await share(owner, "alerts", alertId);
      advance(11);
      await Promise.all([
        send(owner, "alerts", alertId, sample({ shareId })),
        stop(owner, "alerts", alertId),
      ]);
      const rows = await rowsFor(alertId);
      expect(rows.every((row) => row.status === "STOPPED" && row.battery_level === null)).toBe(
        true,
      );
    }
  });

  it("ativações concorrentes da mesma sessão resultam em um único compartilhamento", async () => {
    const alertId = await createSos();
    const results = await Promise.all([1, 2, 3, 4].map(() => start(owner, "alerts", alertId)));
    const ids = new Set(results.map((res) => res.json().shareId));
    expect(ids.size).toBe(1);
    expect(await rowsFor(alertId)).toHaveLength(1);
  });
});

describe("Realtime, auditoria, métricas e escalonamento", () => {
  it("(23) eventos só com IDs; auditoria só na ativação e no encerramento, nunca por amostra", async () => {
    const alertId = await createSos();
    await drainOutbox(app);
    const pushesBefore = (await outboxRows(cleaner.sql)).filter((row) =>
      row.event_type.startsWith("PUSH_"),
    ).length;
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 9 }));
    advance(11);
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 8 }));
    await stop(owner, "alerts", alertId);

    const realtime = await outboxRows(cleaner.sql, "REALTIME_ACTIVITY_DEVICE_STATUS_UPDATED");
    expect(realtime).toHaveLength(4); // start + 2 amostras + stop
    for (const row of realtime) {
      expect(row.payload).toEqual({ version: 1, alertId, groupId });
    }
    expect(await outboxRows(cleaner.sql, "AUDIT_DEVICE_STATUS_SHARING_STARTED")).toHaveLength(1);
    const stopped = await outboxRows(cleaner.sql, "AUDIT_DEVICE_STATUS_SHARING_STOPPED");
    expect(stopped).toHaveLength(1);
    expect(JSON.stringify(stopped[0]?.payload)).not.toMatch(/battery|level|"8"|"9"/i);
    // Nenhum push por bateria ou conectividade.
    const pushesAfter = (await outboxRows(cleaner.sql)).filter((row) =>
      row.event_type.startsWith("PUSH_"),
    ).length;
    expect(pushesAfter).toBe(pushesBefore);
    await drainOutbox(app);
  });

  it("métricas com rótulos fechados, sem usuário, atividade ou percentual", async () => {
    const alertId = await createSos();
    const shareId = await share(owner, "alerts", alertId);
    await send(owner, "alerts", alertId, sample({ shareId, batteryLevel: 77 }));
    const text = await registry.metrics();
    const lines = text.split("\n").filter((line) => line.includes("device_status"));
    expect(
      lines.some((line) =>
        /device_status_updates_total\{resource="alert",result="accepted"\}/.test(line),
      ),
    ).toBe(true);
    expect(
      lines.some((line) =>
        /device_status_shares_total\{resource="alert",event="started"\}/.test(line),
      ),
    ).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain(owner.userId);
      expect(line).not.toContain(alertId);
      expect(line).not.toMatch(/level="|battery="/);
    }
  });

  it("(25) amostras não confirmam o SOS nem interrompem o escalonamento", async () => {
    const escalationApp = await createTestApp({
      deviceStatus: { enabled: true, now: clock },
      sosEscalation: { enabled: true, stepsSeconds: [30, 60, 120], now: clock },
    });
    try {
      const res = await postAlert(escalationApp, owner, { groupId }, newIdempotencyKey());
      const alertId = res.json().id as string;
      const startRes = await escalationApp.inject({
        method: "POST",
        url: `/alerts/${alertId}/device-status/start`,
        headers: authHeaders(owner),
        payload: {},
      });
      const shareId = startRes.json().shareId as string;
      await escalationApp.inject({
        method: "PUT",
        url: `/alerts/${alertId}/device-status`,
        headers: authHeaders(owner),
        payload: sample({ shareId }),
      });
      const [ack] = await cleaner.sql<Array<{ total: number }>>`
        SELECT count(*)::int AS total FROM alert_acknowledgements
        WHERE alert_id = ${alertId} AND confirmed_at IS NOT NULL
      `;
      expect(ack?.total).toBe(0);
      advance(31);
      await escalationApp.sosEscalationScheduler.runOnce();
      const steps = await cleaner.sql<Array<{ step: number; status: string }>>`
        SELECT step, status::text FROM alert_escalation_steps WHERE alert_id = ${alertId} ORDER BY step
      `;
      expect(steps[0]).toEqual({ step: 1, status: "REQUESTED" });
      const view = await escalationApp.inject({
        method: "GET",
        url: `/alerts/${alertId}`,
        headers: authHeaders(member),
      });
      expect(view.json().escalation.confirmation).toBeNull();
    } finally {
      await escalationApp.close();
    }
  });

  it("(20) versionCode 6: alerta e trajeto mantêm o formato; nenhum campo novo nas respostas antigas", async () => {
    const alertId = await createSos();
    await share(owner, "alerts", alertId);
    const alert = await app.inject({
      method: "GET",
      url: `/alerts/${alertId}`,
      headers: authHeaders(member),
    });
    expect(alert.statusCode).toBe(200);
    expect(alert.payload).not.toMatch(/deviceStatus|battery/i);
    const journey = await createJourney(app, owner, groupId);
    await share(owner, "journeys", journey.id);
    const journeyRes = await app.inject({
      method: "GET",
      url: `/journeys/${journey.id}`,
      headers: authHeaders(member),
    });
    expect(journeyRes.payload).not.toMatch(/deviceStatus|battery/i);
  });
});
