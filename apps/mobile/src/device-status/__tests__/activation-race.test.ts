import { ApiError, type DeviceStatusStart } from "../../lib/api";
import type { BatterySnapshot } from "../battery";
import {
  DeviceStatusController,
  getDeviceStatusController,
  resetDeviceStatusRegistry,
  stopAllDeviceStatus,
  type DeviceStatusDeps,
} from "../DeviceStatusController";
import { revocationLedger, type LedgerStorage } from "../revocation-ledger";

/**
 * Recuperação automática (DUPLICATE) × reativação explícita × limpeza de
 * órfãos (Codex P2). A ativação é idempotente na mesma sessão: respostas de
 * tentativas diferentes podem trazer o MESMO compartilhamento. Uma resposta
 * obsoleta nunca revoga o que a ativação atual vai adotar; o que ninguém
 * adotar continua sendo revogado.
 */

const USER = "11111111-1111-4111-8111-111111111111";
const SESSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const S1 = "0f0f0f0f-0000-4000-8000-000000000001";
const S2 = "0f0f0f0f-0000-4000-8000-000000000002";
const S3 = "0f0f0f0f-0000-4000-8000-000000000003";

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

interface Deferred {
  resolve: (shareId: string) => void;
  reject: (error: unknown) => void;
}

function makeApi() {
  const pending: Deferred[] = [];
  const api = {
    pending,
    /** Ativações respondem quando o teste manda (na ordem que quiser). */
    startDeviceStatus: jest.fn(
      () =>
        new Promise<DeviceStatusStart>((resolve, reject) => {
          pending.push({ resolve: (shareId) => resolve(startFor(shareId)), reject });
        }),
    ),
    sendDeviceStatus: jest.fn(async () => ({
      result: "ACCEPTED" as "ACCEPTED" | "DUPLICATE",
      receivedAt: null,
      serverNow: new Date().toISOString(),
    })),
    stopDeviceStatus: jest.fn(async () => ({ changed: true })),
    stopDeviceStatusForThisDevice: jest.fn(async () => ({ stopped: 1 })),
    revokeDeviceStatusShares: jest.fn(async (input: { shareIds: string[] }) => ({
      stopped: input.shareIds.length,
      results: input.shareIds.map((shareId) => ({ shareId, outcome: "STOPPED" as const })),
    })),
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

function memoryStorage(): LedgerStorage {
  const data = new Map<string, string>();
  return {
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => {
      data.set(key, value);
    },
    deleteItem: async (key) => {
      data.delete(key);
    },
  };
}

async function flush() {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

function revokedShareIds(api: ReturnType<typeof makeApi>): string[] {
  return [
    ...api.stopDeviceStatus.mock.calls.map((call) => (call as unknown[])[2] as string),
    ...api.revokeDeviceStatusShares.mock.calls.flatMap((call) => call[0].shareIds),
  ];
}

/**
 * Ativo em S1; um envio volta DUPLICATE e a recuperação fica pendente; a
 * pessoa para (S1 revogado) e ativa de novo explicitamente (pendente).
 * Devolve as duas respostas pendentes: [recuperação, reativação].
 */
async function recoveryThenExplicitRestart(api: ReturnType<typeof makeApi>) {
  const controller = new DeviceStatusController("alert", "alert-1", api, deps());
  const started = controller.start();
  await flush();
  api.pending.shift()?.resolve(S1);
  await started;
  await flush();
  api.sendDeviceStatus.mockResolvedValueOnce({
    result: "DUPLICATE",
    receivedAt: null,
    serverNow: new Date().toISOString(),
  });
  await jest.advanceTimersByTimeAsync(30_000); // envio periódico → DUPLICATE
  await flush();
  expect(api.pending).toHaveLength(1); // recuperação em voo
  const recovery = api.pending.shift() as Deferred;

  await controller.stop({ notifyBackend: true });
  expect(revokedShareIds(api)).toEqual([S1]);
  const restarting = controller.start();
  await flush();
  expect(controller.getSnapshot().state).toBe("STARTING");
  expect(api.pending).toHaveLength(1);
  const restart = api.pending.shift() as Deferred;
  return { controller, recovery, restart, restarting };
}

describe("Ativação: recuperação × reativação explícita × órfãos", () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    resetDeviceStatusRegistry();
    revocationLedger.reset(memoryStorage());
    await revocationLedger.bind(USER, SESSION);
  });
  afterEach(() => {
    resetDeviceStatusRegistry();
    jest.useRealTimers();
  });

  it("(Codex P2) recuperação obsoleta chega ANTES da reativação com o mesmo compartilhamento: não o revoga", async () => {
    const api = makeApi();
    const { controller, recovery, restart, restarting } = await recoveryThenExplicitRestart(api);
    recovery.resolve(S2);
    await flush();
    restart.resolve(S2);
    expect(await restarting).toBe(true);
    await flush();

    expect(revokedShareIds(api)).toEqual([S1]);
    expect(revocationLedger.hasShareRevocation(S2)).toBe(false);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    // O primeiro envio do compartilhamento reativado não derruba nada.
    await jest.advanceTimersByTimeAsync(30_000);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
  });

  it("recuperação obsoleta chega DEPOIS da reativação com o mesmo compartilhamento: não o revoga", async () => {
    const api = makeApi();
    const { controller, recovery, restart, restarting } = await recoveryThenExplicitRestart(api);
    restart.resolve(S2);
    expect(await restarting).toBe(true);
    recovery.resolve(S2);
    await flush();
    expect(revokedShareIds(api)).toEqual([S1]);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
  });

  it("reativação adota OUTRO compartilhamento: o da recuperação obsoleta é revogado (órfão real)", async () => {
    const api = makeApi();
    const { controller, recovery, restart, restarting } = await recoveryThenExplicitRestart(api);
    recovery.resolve(S2);
    await flush();
    expect(revokedShareIds(api)).toEqual([S1]); // ainda não: a reativação decide
    restart.resolve(S3);
    expect(await restarting).toBe(true);
    await flush();
    expect(revokedShareIds(api)).toEqual([S1, S2]);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
  });

  it("reativação falha por rede depois da recuperação obsoleta: o compartilhamento obsoleto é revogado", async () => {
    const api = makeApi();
    const { controller, recovery, restart, restarting } = await recoveryThenExplicitRestart(api);
    recovery.resolve(S2);
    await flush();
    restart.reject(new ApiError("NETWORK", "offline", 0));
    expect(await restarting).toBe(false);
    await flush();
    expect(revokedShareIds(api)).toEqual([S1, S2]);
    expect(controller.getSnapshot().state).toBe("IDLE");
  });

  it("parar de novo antes de a reativação responder: o obsoleto e o da reativação são revogados", async () => {
    const api = makeApi();
    const { controller, recovery, restart, restarting } = await recoveryThenExplicitRestart(api);
    recovery.resolve(S2);
    await flush();
    await controller.stop({ notifyBackend: true });
    await flush();
    expect(revokedShareIds(api)).toEqual([S1, S2]);
    restart.resolve(S2);
    expect(await restarting).toBe(false);
    await flush();
    expect(controller.getSnapshot().state).toBe("STOPPED");
    // O compartilhamento devolvido depois de parar também é revogado (idempotente).
    expect(revokedShareIds(api).filter((id) => id === S2).length).toBeGreaterThanOrEqual(1);
    expect(revocationLedger.list()).toEqual([]);
  });

  it("órfão de verdade (parou e não reativou): a recuperação que termina depois é revogada", async () => {
    const api = makeApi();
    const controller = new DeviceStatusController("alert", "alert-1", api, deps());
    const started = controller.start();
    await flush();
    api.pending.shift()?.resolve(S1);
    await started;
    await flush();
    api.sendDeviceStatus.mockResolvedValueOnce({
      result: "DUPLICATE",
      receivedAt: null,
      serverNow: new Date().toISOString(),
    });
    await jest.advanceTimersByTimeAsync(30_000);
    await flush();
    const recovery = api.pending.shift() as Deferred;
    await controller.stop({ notifyBackend: true });
    recovery.resolve(S2);
    await flush();
    expect(revokedShareIds(api)).toEqual([S1, S2]);
    expect(controller.getSnapshot().state).toBe("STOPPED");
  });

  it("ativação superada por parar + ativar de novo: mesmo compartilhamento é adotado, nada revogado", async () => {
    const api = makeApi();
    const controller = new DeviceStatusController("alert", "alert-1", api, deps());
    const first = controller.start();
    await flush();
    const firstResponse = api.pending.shift() as Deferred;
    await controller.stop({ notifyBackend: true }); // sem compartilhamento ainda
    const second = controller.start();
    await flush();
    const secondResponse = api.pending.shift() as Deferred;

    firstResponse.resolve(S2); // obsoleta, com outra ativação em curso
    expect(await first).toBe(false);
    await flush();
    expect(revokedShareIds(api)).toEqual([]);
    secondResponse.resolve(S2);
    expect(await second).toBe(true);
    await flush();
    expect(revokedShareIds(api)).toEqual([]);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
  });

  it("ativação superada devolve um compartilhamento que a atual não adota: é revogado", async () => {
    const api = makeApi();
    const controller = new DeviceStatusController("alert", "alert-1", api, deps());
    const first = controller.start();
    await flush();
    const firstResponse = api.pending.shift() as Deferred;
    await controller.stop({ notifyBackend: true });
    const second = controller.start();
    await flush();
    const secondResponse = api.pending.shift() as Deferred;

    firstResponse.resolve(S2);
    await first;
    secondResponse.resolve(S3);
    expect(await second).toBe(true);
    await flush();
    expect(revokedShareIds(api)).toEqual([S2]);
  });
});

describe("Restauração nunca cria; operação antiga nunca altera a geração nova", () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    resetDeviceStatusRegistry();
    revocationLedger.reset(memoryStorage());
    await revocationLedger.bind(USER, SESSION);
  });
  afterEach(() => {
    resetDeviceStatusRegistry();
    jest.useRealTimers();
  });

  it("(Codex P2) limpeza do órfão termina DEPOIS da nova ativação explícita: não derruba a ativação nova", async () => {
    const api = makeApi();
    // A primeira chamada direta de revogação (a do órfão) fica pendurada.
    let releaseOrphanStop: () => void = () => undefined;
    api.stopDeviceStatus.mockImplementationOnce(
      () => new Promise((resolve) => (releaseOrphanStop = () => resolve({ changed: true }))),
    );
    const controller = new DeviceStatusController("alert", "alert-1", api, deps());
    const started = controller.start();
    await flush();
    api.pending.shift()?.resolve(S1);
    await started;
    await flush();
    api.sendDeviceStatus.mockResolvedValueOnce({
      result: "DUPLICATE",
      receivedAt: null,
      serverNow: new Date().toISOString(),
    });
    await jest.advanceTimersByTimeAsync(30_000);
    await flush();
    // Recuperação ainda atual recebe OUTRO compartilhamento → limpeza do órfão.
    api.pending.shift()?.resolve(S2);
    await flush();

    // A pessoa para e reativa explicitamente enquanto a limpeza espera.
    await controller.stop({ notifyBackend: true });
    const restarting = controller.start();
    await flush();
    api.pending.shift()?.resolve(S3);
    expect(await restarting).toBe(true);
    await flush();
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    const attached = controller.attachedCount();
    expect(attached).toBeGreaterThan(0);

    releaseOrphanStop(); // a limpeza antiga finalmente termina
    await flush();
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    expect(controller.attachedCount()).toBe(attached);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
  });

  it("restaurar: só adota o compartilhamento pedido; servidor recusa → fica parado sem criar nem tentar de novo", async () => {
    const api = makeApi();
    const controller = new DeviceStatusController("alert", "alert-1", api, deps());
    const restoring = controller.restore(S1);
    await flush();
    expect(api.startDeviceStatus).toHaveBeenLastCalledWith("alert", "alert-1", false, S1);
    api.pending.shift()?.reject(new ApiError("DEVICE_STATUS_NOT_RESTORABLE", "x", 409));
    expect(await restoring).toBe(false);
    expect(controller.getSnapshot().state).toBe("IDLE");
    expect(revocationLedger.list()).toEqual([]);
    // Reconexão não transforma a restauração recusada em ativação nova.
    await controller.resync();
    await flush();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it('restaurar sem rede: não fica "querendo" ativar (reconexão não cria compartilhamento)', async () => {
    const api = makeApi();
    const controller = new DeviceStatusController("alert", "alert-1", api, deps());
    const restoring = controller.restore(S1);
    await flush();
    api.pending.shift()?.reject(new ApiError("NETWORK", "offline", 0));
    expect(await restoring).toBe(false);
    await controller.resync();
    await flush();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("restaurar e o servidor devolver OUTRO compartilhamento (API antiga): não adota e revoga", async () => {
    const api = makeApi();
    const controller = new DeviceStatusController("alert", "alert-1", api, deps());
    const restoring = controller.restore(S1);
    await flush();
    api.pending.shift()?.resolve(S2);
    expect(await restoring).toBe(false);
    await flush();
    expect(controller.getSnapshot().state).toBe("IDLE");
    expect(revokedShareIds(api)).toEqual([S2]);
  });

  it("recuperação (DUPLICATE) só restaura: pede o próprio compartilhamento e, se recusado, para sem criar", async () => {
    const api = makeApi();
    const controller = new DeviceStatusController("alert", "alert-1", api, deps());
    const started = controller.start();
    await flush();
    api.pending.shift()?.resolve(S1);
    await started;
    await flush();
    api.sendDeviceStatus.mockResolvedValueOnce({
      result: "DUPLICATE",
      receivedAt: null,
      serverNow: new Date().toISOString(),
    });
    await jest.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(api.startDeviceStatus).toHaveBeenLastCalledWith("alert", "alert-1", false, S1);
    api.pending.shift()?.reject(new ApiError("DEVICE_STATUS_NOT_RESTORABLE", "x", 409));
    await flush();
    expect(controller.getSnapshot().state).toBe("STOPPED");
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(2);
  });

  it("troca de conta com ativação pendente: a resposta não ativa nem mexe no registro da conta nova", async () => {
    const api = makeApi();
    const controller = getDeviceStatusController("alert", "alert-1", api, deps());
    const starting = controller.start();
    await flush();
    const response = api.pending.shift() as Deferred;
    // Logout e login com outra conta enquanto a resposta não chega.
    await stopAllDeviceStatus({ notifyBackend: false });
    await revocationLedger.bind("22222222-2222-4222-8222-222222222222", SESSION);
    response.resolve(S2);
    expect(await starting).toBe(false);
    await flush();
    expect(controller.getSnapshot().state).not.toBe("ACTIVE");
    // Nada é registrado nem enviado em nome da conta nova.
    expect(revocationLedger.list()).toEqual([]);
    expect(revokedShareIds(api)).toEqual([]);
  });
});
