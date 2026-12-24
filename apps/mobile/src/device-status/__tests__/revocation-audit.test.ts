import { ApiError, type DeviceStatusStart } from "../../lib/api";
import type { BatterySnapshot } from "../battery";
import {
  DeviceStatusController,
  getDeviceStatusController,
  reconcileRevocations,
  resetDeviceStatusRegistry,
  type DeviceStatusDeps,
} from "../DeviceStatusController";
import { revocationLedger, type LedgerStorage } from "../revocation-ledger";

/**
 * Auditoria do registro de revogações (achados A, B, C, E). Cada teste
 * reproduz um cenário concreto; "encerrar o processo" = zerar tudo que vive em
 * memória e manter só o armazenamento.
 */

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const SESSION_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const offline = () => new ApiError("NETWORK", "offline", 0);

function shareIdOf(i: number): string {
  return `0f0f0f0f-0000-4000-8000-${String(i).padStart(12, "0")}`;
}

function startFor(shareId: string): DeviceStatusStart {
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

type Store = LedgerStorage & {
  data: Map<string, string>;
  failRead: boolean;
  failWrite: boolean;
  /** Falha só nas chaves que casam (ex.: blocos sim, marcador não). */
  failWriteFor: (key: string) => boolean;
  /** Simula o limite prático do secure-store (~2 KB por valor). */
  maxValueBytes: number;
};

function storage(): Store {
  const data = new Map<string, string>();
  const store: Store = {
    data,
    failRead: false,
    failWrite: false,
    failWriteFor: () => false,
    maxValueBytes: 2048,
    getItem: async (key) => {
      if (store.failRead) throw new Error("leitura falhou");
      return data.get(key) ?? null;
    },
    setItem: async (key, value) => {
      if (store.failWrite || store.failWriteFor(key)) throw new Error("escrita falhou");
      if (value.length > store.maxValueBytes) throw new Error("valor grande demais");
      data.set(key, value);
    },
    deleteItem: async (key) => {
      if (store.failWrite || store.failWriteFor(key)) throw new Error("escrita falhou");
      data.delete(key);
    },
  };
  return store;
}

function makeApi(overrides: Record<string, jest.Mock> = {}) {
  let next = 0;
  return {
    startDeviceStatus: jest.fn(async () => startFor(shareIdOf(++next))),
    sendDeviceStatus: jest.fn(async () => ({
      result: "ACCEPTED" as const,
      receivedAt: null,
      serverNow: new Date().toISOString(),
    })),
    stopDeviceStatus: jest.fn(async () => ({ changed: true })),
    stopDeviceStatusForThisDevice: jest.fn(async () => ({ stopped: 1 })),
    revokeDeviceStatusShares: jest.fn(async (input: { shareIds: string[] }) => ({
      stopped: input.shareIds.length,
      results: input.shareIds.map((shareId) => ({ shareId, outcome: "STOPPED" as const })),
    })) as jest.Mock,
    ...overrides,
  };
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

async function restartApp(store: LedgerStorage, userId = USER_A, sessionId = SESSION_1) {
  resetDeviceStatusRegistry();
  revocationLedger.reset(store);
  await revocationLedger.bind(userId, sessionId);
}

/** Ativa e para sem conexão numa atividade (revogação pendente). */
async function stopOffline(api: ReturnType<typeof makeApi>, activityId: string) {
  const controller = getDeviceStatusController("journey", activityId, api, deps());
  await controller.start();
  await flush();
  const offlineStop = () => Promise.reject(offline());
  api.stopDeviceStatus.mockImplementationOnce(offlineStop);
  api.revokeDeviceStatusShares.mockImplementationOnce(offlineStop);
  await controller.stop({ notifyBackend: true });
}

describe("Auditoria do registro de revogações", () => {
  let store: Store;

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

  it("(A) mais de 10 revogações pendentes: nenhuma é descartada nem permite retomada depois de reiniciar", async () => {
    const api = makeApi();
    const total = 14;
    for (let i = 0; i < total; i += 1) await stopOffline(api, `j-${i}`);
    expect(revocationLedger.list()).toHaveLength(total);

    await restartApp(store);
    for (let i = 0; i < total; i += 1) {
      const controller = new DeviceStatusController("journey", `j-${i}`, makeApi(), deps());
      expect(controller.canAutoResume()).toBe(false);
    }
    // Ao reconectar, todas chegam ao servidor.
    const online = makeApi();
    await reconcileRevocations(online);
    expect(revocationLedger.list()).toEqual([]);
    const sent = online.revokeDeviceStatusShares.mock.calls.flatMap((call) => call[0].shareIds);
    expect(new Set(sent).size).toBe(total);
  });

  it("(C) 403/404 genéricos (proxy, rota, sem acesso) NÃO apagam a intenção de revogação", async () => {
    for (const error of [
      new ApiError("NOT_FOUND", "Recurso não encontrado.", 404),
      new ApiError("HTTP_ERROR", "Not Found", 404),
      new ApiError("ALERT_NOT_FOUND", "x", 404),
      new ApiError("FORBIDDEN", "x", 403),
      new ApiError("ORIGIN_NOT_ALLOWED", "x", 403),
      new ApiError("VALIDATION_ERROR", "x", 400),
    ]) {
      await restartApp(storage());
      await stopOffline(makeApi(), "j-1");
      const api = makeApi({
        stopDeviceStatus: jest.fn(async () => Promise.reject(error)),
        revokeDeviceStatusShares: jest.fn(async () => Promise.reject(error)),
      });
      await reconcileRevocations(api);
      expect(revocationLedger.list()).toHaveLength(1);
    }
  });

  it("(C) só o resultado autoritativo por compartilhamento remove a pendência", async () => {
    await stopOffline(makeApi(), "j-1");
    await stopOffline(makeApi(), "j-2");
    await stopOffline(makeApi(), "j-3");
    const [a, b, c] = revocationLedger
      .list()
      .map((entry) => (entry.type === "share" ? entry.shareId : ""));
    const api = makeApi({
      revokeDeviceStatusShares: jest.fn(async () => ({
        results: [
          { shareId: a, outcome: "STOPPED" },
          { shareId: b, outcome: "ALREADY_INACTIVE" }, // ex.: outro aparelho assumiu
          { shareId: c, outcome: "NOT_FOUND" }, // apagado (atividade/conta removida)
        ],
      })),
    });
    await reconcileRevocations(api);
    expect(revocationLedger.list()).toEqual([]);
    expect(api.revokeDeviceStatusShares).toHaveBeenCalledWith({
      shareIds: [a, b, c],
      ownerUserId: USER_A,
    });
  });

  it("(B) falha ao gravar os blocos + encerramento abrupto: o marcador impede retomar qualquer coisa da sessão", async () => {
    store.failWriteFor = (key) => key.startsWith("safecircle.deviceStatusRevocations.");
    await stopOffline(makeApi(), "j-1");
    expect(revocationLedger.writeFailed).toBe(true);
    expect(revocationLedger.durabilityLost).toBe(true);
    store.failWriteFor = () => false;
    await restartApp(store); // processo encerrado; intenção não ficou gravada
    expect(revocationLedger.list()).toEqual([]);
    expect(revocationLedger.durabilityLost).toBe(true);
    for (const id of ["j-1", "j-2"]) {
      const controller = new DeviceStatusController("journey", id, makeApi(), deps());
      expect(controller.canAutoResume()).toBe(false);
    }
  });

  it("(B) armazenamento totalmente indisponível: limitação documentada — tentativa imediata, coleta parada, sem SOS bloqueado", async () => {
    store.failWrite = true;
    const api = makeApi();
    const controller = getDeviceStatusController("journey", "j-1", api, deps());
    await controller.start();
    await flush();
    api.stopDeviceStatus.mockRejectedValueOnce(offline());
    await controller.stop({ notifyBackend: true });
    // Coleta parada e tentativa feita na hora; a intenção vale em memória.
    expect(controller.getSnapshot().state).toBe("STOPPED");
    expect(api.stopDeviceStatus).toHaveBeenCalledTimes(1);
    expect(revocationLedger.hasActivityRevocation("journey", "j-1")).toBe(true);
    // Reconectar no MESMO processo ainda entrega a revogação.
    store.failWrite = false;
    const online = makeApi();
    await reconcileRevocations(online);
    expect(online.revokeDeviceStatusShares).toHaveBeenCalledTimes(1);
    expect(revocationLedger.list()).toEqual([]);
  });

  it("(B) marcador de durabilidade perdida vale só para a sessão em que aconteceu", async () => {
    store.failWrite = true;
    await stopOffline(makeApi(), "j-1");
    store.failWrite = false;
    // Novo login (outra sessão): compartilhamentos da sessão antiga não são
    // retomáveis por esta sessão; a trava não precisa mais valer.
    await restartApp(store, USER_A, SESSION_2);
    const controller = new DeviceStatusController("journey", "j-9", makeApi(), deps());
    expect(controller.canAutoResume()).toBe(true);
  });

  it("(E) revogação registrada durante uma rodada de reenvio também é enviada antes de ativar", async () => {
    await stopOffline(makeApi(), "j-1");
    let releaseFirst: () => void = () => undefined;
    const api = makeApi({
      revokeDeviceStatusShares: jest
        .fn()
        .mockImplementationOnce(
          (input: { shareIds: string[] }) =>
            new Promise((resolve) => {
              releaseFirst = () =>
                resolve({
                  results: input.shareIds.map((shareId) => ({ shareId, outcome: "STOPPED" })),
                });
            }),
        )
        .mockImplementation(async (input: { shareIds: string[] }) => ({
          results: input.shareIds.map((shareId) => ({ shareId, outcome: "STOPPED" })),
        })),
    });
    const round = reconcileRevocations(api);
    await flush();
    await stopOffline(makeApi(), "j-2"); // entra durante a rodada
    const controller = getDeviceStatusController("journey", "j-2", api, deps());
    const starting = controller.start();
    releaseFirst();
    await round;
    expect(await starting).toBe(true);
    expect(revocationLedger.list()).toEqual([]);
  });

  it("(E) troca de conta durante o reenvio: a resposta não mexe na conta nova nem apaga a antiga", async () => {
    await stopOffline(makeApi(), "j-1");
    let resolveIt: (value: unknown) => void = () => undefined;
    const api = makeApi({
      revokeDeviceStatusShares: jest.fn(() => new Promise((r) => (resolveIt = r))),
    });
    const round = reconcileRevocations(api);
    await flush();
    const pending = revocationLedger.list()[0];
    await revocationLedger.bind(USER_B, SESSION_2);
    resolveIt({
      results: [
        { shareId: pending?.type === "share" ? pending.shareId : "", outcome: "NOT_FOUND" },
      ],
    });
    await round;
    expect(revocationLedger.list()).toEqual([]);
    // A pendência da conta A continua guardada para quando ela voltar.
    await revocationLedger.bind(USER_A, SESSION_1);
    expect(revocationLedger.list()).toHaveLength(1);
  });

  it("(E) conta diferente no servidor (token trocado): 409 mantém a pendência", async () => {
    await stopOffline(makeApi(), "j-1");
    const api = makeApi({
      revokeDeviceStatusShares: jest.fn(async () =>
        Promise.reject(new ApiError("DEVICE_STATUS_ACCOUNT_MISMATCH", "x", 409)),
      ),
    });
    await reconcileRevocations(api);
    expect(revocationLedger.list()).toHaveLength(1);
  });

  it("(E) resposta perdida depois de o servidor revogar: reenvio idempotente remove", async () => {
    await stopOffline(makeApi(), "j-1");
    const api = makeApi({
      revokeDeviceStatusShares: jest
        .fn()
        .mockRejectedValueOnce(offline()) // servidor revogou, resposta se perdeu
        .mockImplementation(async (input: { shareIds: string[] }) => ({
          results: input.shareIds.map((shareId) => ({ shareId, outcome: "ALREADY_INACTIVE" })),
        })),
    });
    await reconcileRevocations(api);
    expect(revocationLedger.list()).toHaveLength(1);
    await reconcileRevocations(api);
    await reconcileRevocations(api);
    expect(revocationLedger.list()).toEqual([]);
    expect(api.revokeDeviceStatusShares).toHaveBeenCalledTimes(2);
  });
});
