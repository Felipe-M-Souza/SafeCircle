import { ApiError, type DeviceStatusStart } from "../../lib/api";
import type { BatterySnapshot } from "../battery";
import {
  DeviceStatusController,
  getDeviceStatusController,
  reconcileRevocations,
  resetDeviceStatusRegistry,
  revokeAllDeviceStatusForThisDevice,
  type DeviceStatusDeps,
} from "../DeviceStatusController";
import {
  LEDGER_SLOT_COUNT,
  ledgerLostKeyFor,
  ledgerSlotKeyFor,
  revocationLedger,
  type LedgerStorage,
  type Revocation,
} from "../revocation-ledger";

/**
 * Concorrência na gravação do registro de revogações (achado P2 do Codex).
 * O armazenamento "segura" cada gravação até o teste liberá-la, para concluir
 * escritas fora de ordem: se duas gravações correrem em paralelo, a mais
 * antiga terminando por último sobrescreve a mais nova.
 */

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const SESSION_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const offline = () => new ApiError("NETWORK", "offline", 0);

function shareIdOf(i: number): string {
  return `0f0f0f0f-0000-4000-8000-${String(i).padStart(12, "0")}`;
}

function shareEntry(i: number): Revocation {
  return {
    type: "share",
    shareId: shareIdOf(i),
    kind: "journey",
    activityId: `j-${i}`,
    sessionId: SESSION_1,
    createdAt: "2026-12-24T12:00:00.000Z",
  };
}

interface PendingWrite {
  apply: () => void;
  done: () => void;
}

type DeferredStore = LedgerStorage & {
  data: Map<string, string>;
  /** Segura as gravações até `drainNewestFirst` liberar. */
  hold: boolean;
  pending: PendingWrite[];
  /** Maior número de gravações em voo ao mesmo tempo. */
  maxInFlight: number;
  /** Leitura que falha (ex.: um bloco ilegível). */
  failReadFor: (key: string) => boolean;
  /** Leituras seguradas até `releaseReads`. */
  holdReadFor: (key: string) => boolean;
  heldReads: Array<() => void>;
};

function deferredStorage(): DeferredStore {
  const data = new Map<string, string>();
  const store: DeferredStore = {
    data,
    hold: false,
    pending: [],
    maxInFlight: 0,
    failReadFor: () => false,
    holdReadFor: () => false,
    heldReads: [],
    getItem: async (key) => {
      if (store.holdReadFor(key)) {
        await new Promise<void>((resolve) => store.heldReads.push(resolve));
      }
      if (store.failReadFor(key)) throw new Error("leitura falhou");
      return data.get(key) ?? null;
    },
    setItem: (key, value) => write(() => data.set(key, value)),
    deleteItem: (key) => write(() => data.delete(key)),
  };
  function write(apply: () => void): Promise<void> {
    if (!store.hold) {
      apply();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      store.pending.push({ apply, done: resolve });
      store.maxInFlight = Math.max(store.maxInFlight, store.pending.length);
    });
  }
  return store;
}

async function flush() {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

/** Conclui as gravações em voo da MAIS NOVA para a mais antiga. */
async function drainNewestFirst(store: DeferredStore) {
  for (;;) {
    await flush();
    if (store.pending.length === 0) return;
    const batch = store.pending.splice(0).reverse();
    for (const write of batch) {
      write.apply();
      write.done();
      await flush();
    }
  }
}

function savedEntries(store: DeferredStore, userId = USER_A): Revocation[] {
  const all: Revocation[] = [];
  for (let slot = 0; slot < LEDGER_SLOT_COUNT; slot += 1) {
    const raw = store.data.get(ledgerSlotKeyFor(userId, slot));
    if (raw) all.push(...(JSON.parse(raw) as Revocation[]));
  }
  return all;
}

function sharesSaved(store: DeferredStore, userId = USER_A): string[] {
  return savedEntries(store, userId)
    .map((entry) => (entry.type === "share" ? entry.shareId : ""))
    .sort();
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

function makeApi(shareNumber: number) {
  return {
    startDeviceStatus: jest.fn(async () => startFor(shareIdOf(shareNumber))),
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

async function releaseReads(store: DeferredStore) {
  store.holdReadFor = () => false;
  for (;;) {
    await flush();
    const held = store.heldReads.splice(0);
    if (held.length === 0) return;
    for (const resolve of held) resolve();
  }
}

async function restartApp(store: LedgerStorage, userId = USER_A, sessionId = SESSION_1) {
  resetDeviceStatusRegistry();
  revocationLedger.reset(store);
  await revocationLedger.bind(userId, sessionId);
}

describe("Registro de revogações: gravações concorrentes", () => {
  let store: DeferredStore;

  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    store = deferredStorage();
    await restartApp(store);
  });
  afterEach(() => {
    resetDeviceStatusRegistry();
    jest.useRealTimers();
  });

  it("(Codex P2) duas revogações concorrentes com gravações concluídas fora de ordem: ambas sobrevivem ao reinício", async () => {
    store.hold = true;
    const first = revocationLedger.add(shareEntry(1));
    const second = revocationLedger.add(shareEntry(2));
    await drainNewestFirst(store);
    await Promise.all([first, second]);

    expect(store.maxInFlight).toBe(1); // uma gravação por vez
    expect(revocationLedger.writeFailed).toBe(false);
    expect(sharesSaved(store)).toEqual([shareIdOf(1), shareIdOf(2)]);

    store.hold = false;
    await restartApp(store);
    expect(revocationLedger.list()).toHaveLength(2);
  });

  it("várias paradas offline concorrentes → reinício → nada retoma sozinho → reconexão entrega todas", async () => {
    const total = 6;
    const controllers: DeviceStatusController[] = [];
    for (let i = 1; i <= total; i += 1) {
      const api = makeApi(i);
      const controller = getDeviceStatusController("journey", `j-${i}`, api, deps());
      await controller.start();
      await flush();
      api.stopDeviceStatus.mockRejectedValueOnce(offline());
      api.revokeDeviceStatusShares.mockRejectedValueOnce(offline());
      controllers.push(controller);
    }

    store.hold = true;
    const stops = controllers.map((controller) => controller.stop({ notifyBackend: true }));
    await drainNewestFirst(store);
    await Promise.all(stops);
    store.hold = false;

    expect(store.maxInFlight).toBe(1);
    expect(revocationLedger.writeFailed).toBe(false);
    expect(revocationLedger.durabilityLost).toBe(false);
    const expected = Array.from({ length: total }, (_, i) => shareIdOf(i + 1)).sort();
    expect(sharesSaved(store)).toEqual(expected);

    // Processo encerrado sem rede; ao reabrir, nenhuma atividade retoma sozinha.
    await restartApp(store);
    expect(revocationLedger.list()).toHaveLength(total);
    for (let i = 1; i <= total; i += 1) {
      const controller = new DeviceStatusController("journey", `j-${i}`, makeApi(i), deps());
      expect(controller.canAutoResume()).toBe(false);
    }

    // Conexão volta: todas as revogações chegam e o registro esvazia.
    const online = makeApi(99);
    await reconcileRevocations(online);
    const sent = online.revokeDeviceStatusShares.mock.calls.flatMap(
      (call) => (call[0] as { shareIds: string[] }).shareIds,
    );
    expect([...sent].sort()).toEqual(expected);
    expect(revocationLedger.list()).toEqual([]);
    expect(savedEntries(store)).toEqual([]);

    await restartApp(store);
    expect(revocationLedger.list()).toEqual([]);
  });

  it("registrar e remover em paralelo, concluindo fora de ordem: o armazenamento termina igual à memória", async () => {
    store.hold = true;
    const ops = [
      revocationLedger.add(shareEntry(1)),
      revocationLedger.add(shareEntry(2)),
      revocationLedger.remove(shareEntry(1)),
      revocationLedger.add(shareEntry(3)),
    ];
    await drainNewestFirst(store);
    await Promise.all(ops);
    store.hold = false;

    expect(sharesSaved(store)).toEqual([shareIdOf(2), shareIdOf(3)]);
    await restartApp(store);
    expect(
      revocationLedger
        .list()
        .map((entry) => (entry.type === "share" ? entry.shareId : ""))
        .sort(),
    ).toEqual([shareIdOf(2), shareIdOf(3)]);
  });

  it("revogação registrada enquanto o registro ainda carrega não apaga as pendências já gravadas", async () => {
    await revocationLedger.add(shareEntry(1));
    resetDeviceStatusRegistry();
    revocationLedger.reset(store);
    store.hold = true;
    const loading = revocationLedger.bind(USER_A, SESSION_1);
    const added = revocationLedger.add(shareEntry(2)); // antes de a leitura terminar
    await drainNewestFirst(store);
    await Promise.all([loading, added]);
    store.hold = false;

    expect(sharesSaved(store)).toEqual([shareIdOf(1), shareIdOf(2)]);
  });

  it("troca de conta com gravação em voo: a revogação da conta anterior continua gravada só para ela", async () => {
    store.hold = true;
    const added = revocationLedger.add(shareEntry(1));
    const switched = revocationLedger.bind(USER_B, SESSION_1);
    await drainNewestFirst(store);
    await Promise.all([added, switched]);
    store.hold = false;

    expect(revocationLedger.list()).toEqual([]);
    expect(savedEntries(store, USER_B)).toEqual([]);
    expect(sharesSaved(store, USER_A)).toEqual([shareIdOf(1)]);
    await revocationLedger.bind(USER_A, SESSION_1);
    expect(revocationLedger.hasShareRevocation(shareIdOf(1))).toBe(true);
  });

  it("exclusão de conta com gravação em voo: nada da conta sobra no armazenamento", async () => {
    store.hold = true;
    const added = revocationLedger.add(shareEntry(1));
    const cleared = revocationLedger.clear(USER_A);
    await drainNewestFirst(store);
    await Promise.all([added, cleared]);
    store.hold = false;

    expect([...store.data.keys()]).toEqual([]);
  });

  it("(Codex P2) bloco ilegível na abertura: nova revogação não sobrescreve o que não foi lido", async () => {
    await revocationLedger.add(shareEntry(1));
    const slot0 = ledgerSlotKeyFor(USER_A, 0);
    store.failReadFor = (key) => key === slot0;
    await restartApp(store);
    expect(revocationLedger.readFailed).toBe(true);
    expect(revocationLedger.list()).toEqual([]);

    // Leitura volta a funcionar antes da próxima gravação: recupera e soma.
    store.failReadFor = () => false;
    await revocationLedger.add(shareEntry(2));
    expect(sharesSaved(store)).toEqual([shareIdOf(1), shareIdOf(2)]);
    expect(revocationLedger.readFailed).toBe(false);
    expect(revocationLedger.hasShareRevocation(shareIdOf(1))).toBe(true);
    await restartApp(store);
    expect(revocationLedger.list()).toHaveLength(2);
  });

  it("(Codex P2) bloco continua ilegível: não grava por cima e deixa trava durável para o reinício", async () => {
    await revocationLedger.add(shareEntry(1));
    const slot0 = ledgerSlotKeyFor(USER_A, 0);
    store.failReadFor = (key) => key === slot0;
    await restartApp(store);
    await revocationLedger.add(shareEntry(2));
    expect(revocationLedger.hasShareRevocation(shareIdOf(2))).toBe(true);
    expect(revocationLedger.writeFailed).toBe(true);
    expect(revocationLedger.durabilityLost).toBe(true);
    expect(sharesSaved(store)).toEqual([shareIdOf(1)]); // intacto

    // Reinício com a leitura de volta: a revogação original continua lá e a
    // trava impede retomar qualquer coisa da sessão.
    store.failReadFor = () => false;
    await restartApp(store);
    expect(revocationLedger.hasShareRevocation(shareIdOf(1))).toBe(true);
    expect(revocationLedger.durabilityLost).toBe(true);
    const controller = new DeviceStatusController("journey", "j-2", makeApi(2), deps());
    expect(controller.canAutoResume()).toBe(false);
  });

  it("(Codex P2) troca de conta enquanto a abertura apaga o marcador antigo: a conta nova só fica pronta depois da própria leitura", async () => {
    // Conta B tem uma revogação gravada; conta A tem marcador de outra sessão.
    await revocationLedger.bind(USER_B, SESSION_1);
    await revocationLedger.add(shareEntry(7));
    store.data.set(ledgerLostKeyFor(USER_A), "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    resetDeviceStatusRegistry();
    revocationLedger.reset(store);

    store.hold = true; // segura a exclusão do marcador de A
    const loadingA = revocationLedger.bind(USER_A, SESSION_1);
    await flush();
    expect(store.pending).toHaveLength(1);
    store.holdReadFor = (key) => key.includes(USER_B);
    const loadingB = revocationLedger.bind(USER_B, SESSION_1);
    await drainNewestFirst(store);
    await loadingA;
    await flush();
    expect(revocationLedger.currentUserId()).toBe(USER_B);
    expect(revocationLedger.isReady()).toBe(false);

    await releaseReads(store);
    await loadingB;
    expect(revocationLedger.isReady()).toBe(true);
    expect(revocationLedger.hasShareRevocation(shareIdOf(7))).toBe(true);
    store.hold = false;
  });

  it("(Codex P2) desligar com o armazenamento lento: a coleta para na hora e a intenção é gravada antes do servidor", async () => {
    const api = makeApi(1);
    const controller = getDeviceStatusController("journey", "j-1", api, deps());
    await controller.start();
    await flush();
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    const sentBefore = api.sendDeviceStatus.mock.calls.length;

    store.hold = true; // secure-store lento: nenhuma gravação conclui ainda
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    await flush();
    expect(controller.getSnapshot().state).toBe("STOPPED");
    expect(revocationLedger.hasDeviceRevocation()).toBe(true);
    // Nenhuma chamada de revogação ao servidor antes de a intenção ser gravada.
    expect(api.stopDeviceStatus).not.toHaveBeenCalled();
    expect(api.stopDeviceStatusForThisDevice).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(api.sendDeviceStatus.mock.calls.length).toBe(sentBefore);

    await drainNewestFirst(store);
    await revoking;
    store.hold = false;
    expect(api.stopDeviceStatusForThisDevice).toHaveBeenCalledTimes(1);
    expect(api.sendDeviceStatus.mock.calls.length).toBe(sentBefore);
    expect(revocationLedger.list()).toEqual([]);
  });
});
