import { ApiError, type DeviceStatusStart } from "../../lib/api";
import type { BatterySnapshot } from "../battery";
import {
  DeviceStatusController,
  getDeviceStatusController,
  hasPendingDeviceRevocation,
  reconcileRevocations,
  resetDeviceStatusRegistry,
  resyncAllDeviceStatus,
  revokeAllDeviceStatusForThisDevice,
  type DeviceStatusDeps,
} from "../DeviceStatusController";
import {
  ledgerKeyFor,
  ledgerSlotKeyFor,
  revocationLedger,
  sessionIdFromAccessToken,
  type LedgerStorage,
} from "../revocation-ledger";

/**
 * Revogação offline DURÁVEL (ADR 0020 §8). "Encerrar o processo" é simulado
 * zerando tudo que vive em memória (controllers e registro) e mantendo só o
 * armazenamento — exatamente o que sobrevive a um app encerrado ou a um
 * aparelho reiniciado. Relógio simulado.
 */

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const SESSION_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SHARE_OLD = "0f0f0f0f-0000-4000-8000-000000000001";
const SHARE_NEW = "0f0f0f0f-0000-4000-8000-000000000002";

const offline = () => new ApiError("NETWORK", "offline", 0);

function start(shareId = SHARE_OLD): DeviceStatusStart {
  return {
    shareId,
    lastSequence: 0,
    serverNow: new Date().toISOString(),
    params: {
      updateIntervalSeconds: 30,
      minIntervalSeconds: 10,
      staleAfterSeconds: 120,
      maxSampleAgeSeconds: 60,
    },
  };
}

function storage(): LedgerStorage & {
  data: Map<string, string>;
  failRead: boolean;
  failWrite: boolean;
} {
  const data = new Map<string, string>();
  const store = {
    data,
    failRead: false,
    failWrite: false,
    getItem: async (key: string) => {
      if (store.failRead) throw new Error("leitura falhou");
      return data.get(key) ?? null;
    },
    setItem: async (key: string, value: string) => {
      if (store.failWrite) throw new Error("escrita falhou");
      data.set(key, value);
    },
    deleteItem: async (key: string) => {
      if (store.failWrite) throw new Error("escrita falhou");
      data.delete(key);
    },
  };
  return store;
}

/** Tudo que está gravado para a conta, somando os blocos. */
function savedEntries(store: { data: Map<string, string> }, userId = USER_A): unknown[] {
  const all: unknown[] = [];
  for (let slot = 0; slot < 8; slot += 1) {
    const raw = store.data.get(ledgerSlotKeyFor(userId, slot));
    if (raw) all.push(...(JSON.parse(raw) as unknown[]));
  }
  return all;
}

function makeApi(overrides: Record<string, jest.Mock> = {}) {
  const api = {
    startDeviceStatus: jest.fn(async (_k: string, _id: string, _r?: boolean) => start()),
    sendDeviceStatus: jest.fn(async (_k: string, _id: string, _input: unknown) => ({
      result: "ACCEPTED" as const,
      receivedAt: null,
      serverNow: new Date().toISOString(),
    })),
    stopDeviceStatus: jest.fn(async (_k: string, _id: string, _shareId?: string) => ({
      changed: true,
    })),
    stopDeviceStatusForThisDevice: jest.fn(
      async (_input?: { sourceSessionId?: string; startedBefore?: string }) => ({ stopped: 1 }),
    ),
    // Emula o servidor: o desfecho por item vem do mock por atividade; qualquer
    // erro falha o lote inteiro (como uma falha HTTP faria).
    revokeDeviceStatusShares: jest.fn(async (input: { shareIds: string[] }) => {
      const results: Array<{ shareId: string; outcome: "STOPPED" | "ALREADY_INACTIVE" }> = [];
      for (const shareId of input.shareIds) {
        const entry = revocationLedger
          .list()
          .find((item) => item.type === "share" && item.shareId === shareId);
        const kind = entry?.type === "share" ? entry.kind : "alert";
        const activityId = entry?.type === "share" ? entry.activityId : "?";
        const answer = (await api.stopDeviceStatus(kind, activityId, shareId)) as {
          changed: boolean;
        };
        results.push({ shareId, outcome: answer.changed ? "STOPPED" : "ALREADY_INACTIVE" });
      }
      return { stopped: results.filter((r) => r.outcome === "STOPPED").length, results };
    }),
    ...overrides,
  };
  return api;
}

function deps(): DeviceStatusDeps {
  return {
    readBattery: async (): Promise<BatterySnapshot> => ({
      batteryLevel: 50,
      chargingState: "NOT_CHARGING",
    }),
    addTick: () => () => undefined,
    watchCharging: () => ({ remove: () => undefined }),
    addAppStateListener: () => ({ remove: () => undefined }),
    isForeground: () => true,
  };
}

async function flush() {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

/** Encerra o "processo": só o armazenamento sobrevive. */
async function restartApp(store: LedgerStorage, userId = USER_A, sessionId = SESSION_1) {
  resetDeviceStatusRegistry();
  revocationLedger.reset(store);
  await revocationLedger.bind(userId, sessionId);
}

/** Ativa e para sem conexão: a revogação fica pendente e gravada. */
async function stopOffline(api: ReturnType<typeof makeApi>, activityId = "alert-1") {
  const controller = getDeviceStatusController("alert", activityId, api, deps());
  await controller.start();
  await flush();
  api.stopDeviceStatus.mockRejectedValueOnce(offline());
  await controller.stop({ notifyBackend: true });
  return controller;
}

describe("Revogação offline persistente", () => {
  let store: ReturnType<typeof storage>;

  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    store = storage();
    await restartApp(store);
  });
  afterEach(() => {
    resetDeviceStatusRegistry();
    jest.useRealTimers();
  });

  it("(1/2/3) parar offline → encerrar o processo → reiniciar → reconectar: a revogação chega ao servidor", async () => {
    const api = makeApi();
    const controller = await stopOffline(api);
    // Coleta parou na hora, sem nenhum envio novo.
    expect(controller.getSnapshot().state).toBe("STOPPED");
    const saved = savedEntries(store);
    expect(saved).toEqual([
      expect.objectContaining({
        type: "share",
        shareId: SHARE_OLD,
        kind: "alert",
        activityId: "alert-1",
        sessionId: SESSION_1,
      }),
    ]);
    // Só identificadores: nada de bateria, localização ou token.
    expect(JSON.stringify(saved)).not.toMatch(/battery|latitude|longitude|token|50/i);

    await restartApp(store);
    expect(revocationLedger.hasActivityRevocation("alert", "alert-1")).toBe(true);

    const fresh = makeApi();
    await resyncAllDeviceStatus(fresh);
    expect(fresh.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", SHARE_OLD);
    expect(revocationLedger.list()).toEqual([]);
    expect(savedEntries(store)).toEqual([]);
  });

  it("(4) falha temporária mantém a pendência; sem laço de tentativas", async () => {
    const api = makeApi();
    await stopOffline(api);
    const failing = makeApi({
      stopDeviceStatus: jest
        .fn()
        .mockRejectedValueOnce(new ApiError("INTERNAL_ERROR", "x", 500))
        .mockRejectedValueOnce(new ApiError("RATE_LIMITED", "x", 429))
        .mockRejectedValueOnce(new ApiError("UNAUTHORIZED", "x", 401))
        .mockResolvedValue({ changed: true }),
    });
    for (let i = 0; i < 3; i += 1) {
      await reconcileRevocations(failing);
      expect(revocationLedger.list()).toHaveLength(1);
    }
    // Uma tentativa por gatilho; nenhum timer agenda outras.
    expect(failing.stopDeviceStatus).toHaveBeenCalledTimes(3);
    jest.advanceTimersByTime(60 * 60 * 1000);
    await flush();
    expect(failing.stopDeviceStatus).toHaveBeenCalledTimes(3);
    await reconcileRevocations(failing);
    expect(revocationLedger.list()).toEqual([]);
  });

  it("(5) revogação duplicada: um registro só e reenvio idempotente", async () => {
    const api = makeApi();
    const controller = await stopOffline(api);
    api.stopDeviceStatus.mockRejectedValueOnce(offline());
    await controller.stop({ notifyBackend: true });
    expect(revocationLedger.list()).toHaveLength(1);
    // Rodadas concorrentes compartilham a mesma tentativa.
    const ok = makeApi({ stopDeviceStatus: jest.fn(async () => ({ changed: false })) });
    await Promise.all([reconcileRevocations(ok), reconcileRevocations(ok)]);
    expect(ok.stopDeviceStatus).toHaveBeenCalledTimes(1);
    expect(revocationLedger.list()).toEqual([]);
  });

  it("(6) troca de conta: outra conta nunca lê nem reenvia a revogação da primeira", async () => {
    const api = makeApi();
    await stopOffline(api);
    await restartApp(store, USER_B, SESSION_2);
    expect(revocationLedger.list()).toEqual([]);
    const apiB = makeApi();
    await reconcileRevocations(apiB);
    expect(apiB.stopDeviceStatus).not.toHaveBeenCalled();
    expect(savedEntries(store)).toHaveLength(1);

    // De volta à conta A: a pendência reaparece e é reenviada.
    await restartApp(store, USER_A, SESSION_2);
    await reconcileRevocations(apiB);
    expect(apiB.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", SHARE_OLD);
  });

  it("(7) sessão substituída: a revogação do aparelho vai para a sessão de ORIGEM, não a atual", async () => {
    const api = makeApi({
      stopDeviceStatusForThisDevice: jest.fn().mockRejectedValueOnce(offline()),
    });
    await revokeAllDeviceStatusForThisDevice(api, Date.parse("2026-12-24T12:00:00.000Z"));
    expect(hasPendingDeviceRevocation()).toBe(true);

    await restartApp(store, USER_A, SESSION_2); // novo login, outra sessão
    const fresh = makeApi();
    await reconcileRevocations(fresh);
    expect(fresh.stopDeviceStatusForThisDevice).toHaveBeenCalledWith({
      sourceSessionId: SESSION_1,
      startedBefore: "2026-12-24T12:02:00.000Z",
      ownerUserId: USER_A,
    });
    expect(hasPendingDeviceRevocation()).toBe(false);
  });

  it("(8/10/11) outro aparelho assumiu, atividade encerrada ou apagada, recurso desligado: só o desfecho autoritativo remove", async () => {
    for (const outcome of ["ALREADY_INACTIVE", "NOT_FOUND", "STOPPED"] as const) {
      await restartApp(store);
      await stopOffline(makeApi());
      expect(revocationLedger.list()).toHaveLength(1);
      const api = makeApi({
        revokeDeviceStatusShares: jest.fn(async (input: { shareIds: string[] }) => ({
          stopped: 0,
          results: input.shareIds.map((shareId) => ({ shareId, outcome })),
        })),
      });
      await reconcileRevocations(api);
      expect(api.revokeDeviceStatusShares).toHaveBeenCalledWith({
        shareIds: [SHARE_OLD],
        ownerUserId: USER_A,
      });
      expect(revocationLedger.list()).toEqual([]);
    }
    // Sem acesso (403/404) ou rota ausente NÃO provam nada: continua pendente.
    for (const error of [
      new ApiError("ALERT_NOT_FOUND", "x", 404),
      new ApiError("FORBIDDEN", "x", 403),
      new ApiError("NOT_FOUND", "x", 404),
    ]) {
      await restartApp(storage());
      await stopOffline(makeApi());
      const api = makeApi({ revokeDeviceStatusShares: jest.fn(async () => Promise.reject(error)) });
      await reconcileRevocations(api);
      expect(revocationLedger.list()).toHaveLength(1);
    }
  });

  it("(8/9) revogação antiga nunca alcança o compartilhamento novo: só o shareId revogado é enviado", async () => {
    await stopOffline(makeApi());
    await restartApp(store);
    // Ativar de novo: resolve a revogação ANTES; o novo compartilhamento nasce depois.
    const api = makeApi({
      startDeviceStatus: jest.fn(async () => start(SHARE_NEW)),
    });
    const controller = getDeviceStatusController("alert", "alert-1", api, deps());
    expect(await controller.start()).toBe(true);
    expect(api.stopDeviceStatus).toHaveBeenCalledTimes(1);
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", SHARE_OLD);
    expect(api.stopDeviceStatus.mock.invocationCallOrder[0]!).toBeLessThan(
      api.startDeviceStatus.mock.invocationCallOrder[0]!,
    );
    // Reconectar depois não reenvia nada: a pendência já foi resolvida.
    await resyncAllDeviceStatus(api);
    expect(api.stopDeviceStatus).toHaveBeenCalledTimes(1);
    await flush();
    expect(api.sendDeviceStatus.mock.calls.at(-1)?.[2]).toMatchObject({ shareId: SHARE_NEW });
  });

  it("(9) ainda sem rede depois de reiniciar: não ativa (nem pelo toque) até resolver a revogação", async () => {
    await stopOffline(makeApi());
    await restartApp(store);
    const api = makeApi({ stopDeviceStatus: jest.fn(async () => Promise.reject(offline())) });
    const controller = getDeviceStatusController("alert", "alert-1", api, deps());
    expect(await controller.start()).toBe(false);
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({ state: "IDLE", degraded: true });
  });

  it("(12) corrida envio × revogação: envio em voo do compartilhamento revogado não gera outro envio", async () => {
    let resolveSend: (value: unknown) => void = () => undefined;
    const api = makeApi({
      sendDeviceStatus: jest.fn(() => new Promise((r) => (resolveSend = r))),
      stopDeviceStatus: jest.fn(async () => Promise.reject(offline())),
    });
    const controller = getDeviceStatusController("alert", "alert-1", api, deps());
    await controller.start(); // 1º envio fica em voo
    await flush();
    await controller.stop({ notifyBackend: true });
    resolveSend({ result: "ACCEPTED", receivedAt: null, serverNow: new Date().toISOString() });
    await flush();
    jest.advanceTimersByTime(5 * 60_000);
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);
    expect(revocationLedger.hasShareRevocation(SHARE_OLD)).toBe(true);

    // Mesmo um controller que ainda tivesse o compartilhamento não envia mais.
    const other = new DeviceStatusController("alert", "alert-1", makeApi(), deps());
    const sendSpy = jest.spyOn(other, "sendNow");
    expect(other.canAutoResume()).toBe(false);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("(13) retomada automática bloqueada enquanto houver revogação persistida (e com falha de leitura)", async () => {
    await stopOffline(makeApi());
    await restartApp(store);
    const controller = new DeviceStatusController("alert", "alert-1", makeApi(), deps());
    expect(controller.canAutoResume()).toBe(false);
    // Outra atividade sem pendência pode retomar…
    const otherActivity = new DeviceStatusController("journey", "j-9", makeApi(), deps());
    expect(otherActivity.canAutoResume()).toBe(true);
    // …mas não se a leitura do registro falhou (não dá para saber o que havia).
    store.failRead = true;
    await restartApp(store);
    expect(revocationLedger.readFailed).toBe(true);
    expect(new DeviceStatusController("journey", "j-9", makeApi(), deps()).canAutoResume()).toBe(
      false,
    );
  });

  it("(14) falha de escrita: a revogação vale em memória, é tentada e a coleta para", async () => {
    store.failWrite = true;
    const api = makeApi();
    const controller = getDeviceStatusController("alert", "alert-1", api, deps());
    await controller.start();
    await flush();
    api.stopDeviceStatus.mockRejectedValueOnce(offline());
    await controller.stop({ notifyBackend: true });
    expect(revocationLedger.writeFailed).toBe(true);
    expect(controller.getSnapshot().state).toBe("STOPPED");
    expect(revocationLedger.hasShareRevocation(SHARE_OLD)).toBe(true);
    // Rede volta no mesmo processo: confirmada e retirada da memória.
    store.failWrite = false;
    await resyncAllDeviceStatus(makeApi());
    expect(revocationLedger.list()).toEqual([]);
  });

  it("registro limitado e itens inválidos no armazenamento são ignorados", async () => {
    store.data.set(
      ledgerKeyFor(USER_A),
      JSON.stringify([
        {
          type: "share",
          shareId: "nao-uuid",
          kind: "alert",
          activityId: "a",
          sessionId: null,
          createdAt: "x",
        },
        { type: "outro" },
        "lixo",
      ]),
    );
    await restartApp(store);
    expect(revocationLedger.list()).toEqual([]);
    store.data.set(ledgerKeyFor(USER_A), "{não é json");
    await restartApp(store);
    expect(revocationLedger.list()).toEqual([]);
    expect(revocationLedger.readFailed).toBe(true);
  });

  it("registro da versão anterior (bloco único) é lido e migrado para os blocos", async () => {
    store.data.set(
      ledgerKeyFor(USER_A),
      JSON.stringify([
        {
          type: "share",
          shareId: SHARE_OLD,
          kind: "alert",
          activityId: "alert-1",
          sessionId: SESSION_1,
          createdAt: "2026-12-24T11:00:00.000Z",
        },
      ]),
    );
    await restartApp(store);
    expect(revocationLedger.hasShareRevocation(SHARE_OLD)).toBe(true);
    await revocationLedger.add({
      type: "share",
      shareId: SHARE_NEW,
      kind: "alert",
      activityId: "alert-2",
      sessionId: SESSION_1,
      createdAt: new Date().toISOString(),
    });
    expect(store.data.has(ledgerKeyFor(USER_A))).toBe(false);
    expect(savedEntries(store)).toHaveLength(2);
  });

  it("sessão vem do access token sem guardar o token", () => {
    // base64url de {"sub":USER_A,"sid":SESSION_1}
    const payload =
      "eyJzdWIiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJzaWQiOiJhYWFhYWFhYS1hYWFhLTRhYWEtOGFhYS1hYWFhYWFhYWFhYWEifQ";
    expect(sessionIdFromAccessToken(`x.${payload}.y`)).toBe(SESSION_1);
    expect(sessionIdFromAccessToken("x.lixo.y")).toBeNull();
    expect(sessionIdFromAccessToken(null)).toBeNull();
  });

  it("exclusão de conta limpa o registro da conta", async () => {
    await stopOffline(makeApi());
    await revocationLedger.clear(USER_A);
    expect(savedEntries(store)).toEqual([]);
    expect([...store.data.keys()]).toEqual([]);
    expect(revocationLedger.list()).toEqual([]);
  });
});
