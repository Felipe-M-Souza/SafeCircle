import { ApiError, type DeviceChargingState, type DeviceStatusStart } from "../../lib/api";
import type { BatterySnapshot } from "../battery";
import { revocationLedger, type LedgerStorage } from "../revocation-ledger";

const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function memoryStorage(initial: Record<string, string> = {}): LedgerStorage & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => {
      data.set(key, value);
    },
    deleteItem: async (key) => {
      data.delete(key);
    },
  };
}
import {
  DeviceStatusController,
  hasPendingDeviceRevocation,
  resyncAllDeviceStatus,
  revokeAllDeviceStatusForThisDevice,
  getDeviceStatusController,
  isDeviceStatusSupportedHint,
  resetDeviceStatusRegistry,
  stopAllDeviceStatus,
  type DeviceStatusDeps,
} from "../DeviceStatusController";

/**
 * Ciclo de coleta e interrupção (ADR 0020), com relógio e timers simulados.
 * Nenhuma leitura de bateria real: a bateria é uma função injetada.
 */

const START: DeviceStatusStart = {
  shareId: "share-1",
  lastSequence: 0,
  serverNow: "2026-12-24T12:00:00.000Z",
  params: {
    updateIntervalSeconds: 30,
    minIntervalSeconds: 10,
    staleAfterSeconds: 120,
    maxSampleAgeSeconds: 60,
  },
};

function makeApi(overrides: Record<string, jest.Mock> = {}) {
  return {
    startDeviceStatus: jest.fn(async (_kind: string, _id: string, _replace?: boolean) => START),
    sendDeviceStatus: jest.fn(async (_kind: string, _id: string, _input: unknown) => ({
      result: "ACCEPTED" as const,
      receivedAt: "2026-12-24T12:00:00.000Z",
      serverNow: "2026-12-24T12:00:00.000Z",
    })),
    stopDeviceStatus: jest.fn(async (_kind: string, _id: string, _shareId?: string) => ({
      changed: true,
    })),
    ...overrides,
  };
}

interface Harness {
  deps: DeviceStatusDeps;
  battery: { current: BatterySnapshot };
  readBattery: jest.Mock;
  tick: () => void;
  charging: (state: DeviceChargingState) => void;
  appState: (state: "active" | "background") => void;
  setForeground: (value: boolean) => void;
  listeners: () => number;
}

function harness(): Harness {
  const battery = {
    current: { batteryLevel: 78, chargingState: "NOT_CHARGING" } as BatterySnapshot,
  };
  const readBattery = jest.fn(async () => ({ ...battery.current }));
  const ticks = new Set<() => void>();
  const chargingListeners = new Set<(state: DeviceChargingState) => void>();
  const appListeners = new Set<(state: "active" | "background") => void>();
  let foreground = true;
  return {
    battery,
    readBattery,
    deps: {
      readBattery,
      addTick: (listener) => {
        ticks.add(listener);
        return () => ticks.delete(listener);
      },
      watchCharging: (listener) => {
        chargingListeners.add(listener);
        return { remove: () => chargingListeners.delete(listener) };
      },
      addAppStateListener: (listener) => {
        appListeners.add(listener as (state: "active" | "background") => void);
        return { remove: () => appListeners.delete(listener as never) };
      },
      isForeground: () => foreground,
      now: () => Date.now(),
    },
    tick: () => ticks.forEach((listener) => listener()),
    charging: (state) => chargingListeners.forEach((listener) => listener(state)),
    appState: (state) => appListeners.forEach((listener) => listener(state)),
    setForeground: (value) => {
      foreground = value;
    },
    listeners: () => ticks.size + chargingListeners.size + appListeners.size,
  };
}

async function flush() {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

async function advance(ms: number) {
  jest.advanceTimersByTime(ms);
  await flush();
}

describe("DeviceStatusController", () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    resetDeviceStatusRegistry();
    revocationLedger.reset(memoryStorage());
    await revocationLedger.bind("user-1", SESSION_A);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("ativa e envia a primeira amostra na hora, com sequência e horário do servidor", async () => {
    const api = makeApi({
      startDeviceStatus: jest.fn(async () => ({
        ...START,
        lastSequence: 4,
        serverNow: "2026-12-24T12:00:05.000Z", // servidor 5 s à frente do aparelho
      })),
    });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);

    expect(await controller.start()).toBe(true);
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);
    expect(api.sendDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", {
      shareId: "share-1",
      sequence: 5,
      batteryLevel: 78,
      chargingState: "NOT_CHARGING",
      capturedAt: "2026-12-24T12:00:05.000Z",
    });
    expect(controller.getSnapshot()).toMatchObject({ state: "ACTIVE", degraded: false });
  });

  it("periódico a cada 30 s só em primeiro plano; em segundo plano o timer é desligado", async () => {
    const api = makeApi();
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    await advance(30_000);
    await advance(30_000);
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(3);

    h.appState("background");
    await advance(5 * 60_000);
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(3);

    // Voltar ao app: amostra nova imediatamente e timer religado.
    h.appState("active");
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(4);
    await advance(30_000);
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(5);
  });

  it("com a tela bloqueada só envia quando a localização ao vivo acorda o app (sem timer próprio)", async () => {
    const api = makeApi();
    const h = harness();
    const controller = new DeviceStatusController("journey", "j-1", api, h.deps);
    await controller.start();
    await flush();
    h.appState("background");
    await advance(10_000);
    h.tick(); // menos de 30 s desde o último envio: ignora
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);
    jest.setSystemTime(Date.now() + 25_000);
    h.tick();
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(2);
  });

  it("mudança de carregamento antecipa o envio, no máximo a cada 15 s", async () => {
    const api = makeApi();
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();

    h.battery.current = { batteryLevel: 78, chargingState: "CHARGING" };
    h.charging("CHARGING");
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1); // cedo demais

    jest.setSystemTime(Date.now() + 15_000);
    h.charging("CHARGING");
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(2);
    expect(api.sendDeviceStatus.mock.calls[1]?.[2]).toMatchObject({ chargingState: "CHARGING" });
  });

  it("(11) rede caiu: nada fica na fila; na reconexão lê a bateria de novo e envia só o estado atual", async () => {
    const sendDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce({ result: "ACCEPTED", receivedAt: null, serverNow: START.serverNow })
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValue({ result: "ACCEPTED", receivedAt: null, serverNow: START.serverNow });
    const api = makeApi({ sendDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    h.battery.current = { batteryLevel: 70, chargingState: "NOT_CHARGING" };
    await advance(30_000);
    h.battery.current = { batteryLevel: 65, chargingState: "NOT_CHARGING" };
    await advance(30_000);
    expect(controller.getSnapshot().degraded).toBe(true);

    h.battery.current = { batteryLevel: 61, chargingState: "CHARGING" };
    await controller.resync();
    expect(sendDeviceStatus).toHaveBeenCalledTimes(4);
    // A última chamada é UMA amostra nova (61%), nunca 70% ou 65% reenviados.
    expect(sendDeviceStatus.mock.calls[3]?.[2]).toMatchObject({
      batteryLevel: 61,
      chargingState: "CHARGING",
      sequence: 4,
    });
    expect(sendDeviceStatus.mock.calls.map((call) => call[2].batteryLevel)).toEqual([
      78, 70, 65, 61,
    ]);
    expect(controller.getSnapshot().degraded).toBe(false);
  });

  it("leitura de bateria indisponível envia 'não informado' sem quebrar", async () => {
    const api = makeApi();
    const h = harness();
    h.readBattery.mockRejectedValueOnce(new Error("sem bateria"));
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    expect(api.sendDeviceStatus.mock.calls[0]?.[2]).toMatchObject({
      batteryLevel: null,
      chargingState: "UNKNOWN",
    });
  });

  it("(21) API sem suporte: para, não insiste e não coleta de novo durante o intervalo", async () => {
    const api = makeApi({
      startDeviceStatus: jest.fn(async () => {
        throw new ApiError("NOT_FOUND", "Rota não encontrada.", 404);
      }),
    });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    expect(await controller.start()).toBe(false);
    expect(controller.getSnapshot().state).toBe("UNSUPPORTED");
    expect(isDeviceStatusSupportedHint()).toBe(false);
    const other = new DeviceStatusController("journey", "j-1", api, h.deps);
    expect(await other.start()).toBe(false);
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(h.readBattery).not.toHaveBeenCalled();
    expect(h.listeners()).toBe(0);
  });

  it("(6) recurso desligado durante o envio: para localmente e remove tudo", async () => {
    const api = makeApi({
      sendDeviceStatus: jest.fn(async () => {
        throw new ApiError("DEVICE_STATUS_UNAVAILABLE", "off", 404);
      }),
    });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    expect(controller.getSnapshot().state).toBe("UNSUPPORTED");
    expect(controller.attachedCount()).toBe(0);
    expect(h.listeners()).toBe(0);
    await advance(10 * 60_000);
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("atividade encerrada ou sem acesso (409/403/404): para sem avisar o servidor", async () => {
    for (const error of [
      new ApiError("DEVICE_STATUS_NOT_ACTIVE", "x", 409),
      new ApiError("ALERT_NOT_ACTIVE", "x", 409),
      new ApiError("FORBIDDEN", "x", 403),
      new ApiError("ALERT_NOT_FOUND", "x", 404),
    ]) {
      resetDeviceStatusRegistry();
      const api = makeApi({ sendDeviceStatus: jest.fn(async () => Promise.reject(error)) });
      const h = harness();
      const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
      await controller.start();
      await flush();
      expect(controller.getSnapshot().state).toBe("STOPPED");
      expect(controller.attachedCount()).toBe(0);
      expect(api.stopDeviceStatus).not.toHaveBeenCalled();
    }
  });

  it("(27) parar remove timers e ouvintes; nenhum envio depois", async () => {
    const api = makeApi();
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    expect(controller.attachedCount()).toBeGreaterThan(0);
    expect(h.listeners()).toBe(3);

    await controller.stop({ notifyBackend: true });
    expect(controller.attachedCount()).toBe(0);
    expect(h.listeners()).toBe(0);
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", "share-1");
    h.tick();
    h.charging("CHARGING");
    await advance(5 * 60_000);
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("revogação sem conexão: coleta para na hora e a revogação é repetida quando a rede volta", async () => {
    const stopDeviceStatus = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValue({ changed: true });
    const api = makeApi({ stopDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();

    await controller.stop({ notifyBackend: true });
    expect(controller.getSnapshot().state).toBe("STOPPED");
    expect(controller.hasPendingRevocation()).toBe(true);
    await advance(2 * 60_000);
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);

    await controller.resync();
    expect(stopDeviceStatus).toHaveBeenCalledTimes(2);
    expect(stopDeviceStatus).toHaveBeenLastCalledWith("alert", "alert-1", "share-1");
    expect(controller.hasPendingRevocation()).toBe(false);
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("revogar enquanto a ativação está em voo não deixa o compartilhamento ligado", async () => {
    let resolveStart: (value: DeviceStatusStart) => void = () => undefined;
    const api = makeApi({
      startDeviceStatus: jest.fn(
        () => new Promise<DeviceStatusStart>((resolve) => (resolveStart = resolve)),
      ),
    });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    const started = controller.start();
    await controller.stop({ notifyBackend: true });
    resolveStart(START);
    expect(await started).toBe(false);
    await flush();
    expect(api.sendDeviceStatus).not.toHaveBeenCalled();
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", "share-1");
    expect(controller.attachedCount()).toBe(0);
  });

  it("(13) outro aparelho compartilhando: estado OTHER_SOURCE; troca só com pedido explícito", async () => {
    const startDeviceStatus = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("DEVICE_STATUS_OTHER_SOURCE", "x", 409))
      .mockResolvedValueOnce({ ...START, shareId: "share-2" });
    const api = makeApi({ startDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    expect(await controller.start()).toBe(false);
    expect(controller.getSnapshot().state).toBe("OTHER_SOURCE");
    expect(api.sendDeviceStatus).not.toHaveBeenCalled();

    expect(await controller.start({ replaceOtherSource: true })).toBe(true);
    expect(startDeviceStatus).toHaveBeenLastCalledWith("alert", "alert-1", true);
    await flush();
    expect(api.sendDeviceStatus.mock.calls[0]?.[2]).toMatchObject({ shareId: "share-2" });
  });

  it("ativação que falha por rede é tentada de novo na reconexão", async () => {
    const startDeviceStatus = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValue(START);
    const api = makeApi({ startDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    expect(await controller.start()).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({ state: "IDLE", degraded: true });
    await controller.resync();
    await flush();
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("(17) logout: stopAll para todos os compartilhamentos e ouvintes", async () => {
    const api = makeApi();
    const h = harness();
    const a = getDeviceStatusController("alert", "a-1", api, h.deps);
    const j = getDeviceStatusController("journey", "j-1", api, h.deps);
    await a.start();
    await j.start();
    await flush();
    await stopAllDeviceStatus({ notifyBackend: false });
    expect(a.getSnapshot().state).toBe("STOPPED");
    expect(j.getSnapshot().state).toBe("STOPPED");
    expect(h.listeners()).toBe(0);
    expect(api.stopDeviceStatus).not.toHaveBeenCalled();
  });

  it("DUPLICATE (sequência atrás do servidor) retoma a partir da última aceita", async () => {
    const startDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(START)
      .mockResolvedValueOnce({ ...START, lastSequence: 40 });
    const sendDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce({ result: "DUPLICATE", receivedAt: null, serverNow: START.serverNow })
      .mockResolvedValue({ result: "ACCEPTED", receivedAt: null, serverNow: START.serverNow });
    const api = makeApi({ startDeviceStatus, sendDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    await advance(30_000);
    expect(sendDeviceStatus.mock.calls[1]?.[2].sequence).toBe(41);
  });

  it("(Codex P2) erro atrasado de um envio do compartilhamento antigo não derruba o novo", async () => {
    let rejectOld: (error: unknown) => void = () => undefined;
    const sendDeviceStatus = jest
      .fn()
      .mockImplementationOnce(() => new Promise((_, reject) => (rejectOld = reject)))
      .mockResolvedValue({ result: "ACCEPTED", receivedAt: null, serverNow: START.serverNow });
    const startDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(START)
      .mockResolvedValueOnce({ ...START, shareId: "share-2" });
    const api = makeApi({ sendDeviceStatus, startDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start(); // envio do share-1 fica em voo
    await flush();
    await controller.stop({ notifyBackend: true });
    expect(await controller.start()).toBe(true);
    rejectOld(new ApiError("DEVICE_STATUS_NOT_ACTIVE", "share-1 encerrado", 409));
    await flush();
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    expect(controller.attachedCount()).toBeGreaterThan(0);
    await advance(30_000);
    expect(sendDeviceStatus.mock.calls.at(-1)?.[2]).toMatchObject({ shareId: "share-2" });
  });

  it("(Codex P1) reativar com revogação pendente resolve a revogação antes; sem rede, não ativa", async () => {
    const stopDeviceStatus = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValue({ changed: true });
    const api = makeApi({ stopDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    await controller.stop({ notifyBackend: true });
    expect(controller.hasPendingRevocation()).toBe(true);
    expect(controller.canAutoResume()).toBe(false);

    // Ainda sem rede: não ativa (a revogação não foi confirmada).
    expect(await controller.start()).toBe(false);
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(controller.hasPendingRevocation()).toBe(true);

    // Com rede: revoga o antigo PRIMEIRO e só então ativa de novo.
    expect(await controller.start()).toBe(true);
    const stopOrder = stopDeviceStatus.mock.invocationCallOrder.at(-1)!;
    const startOrder = api.startDeviceStatus.mock.invocationCallOrder.at(-1)!;
    expect(stopOrder).toBeLessThan(startOrder);
    expect(controller.hasPendingRevocation()).toBe(false);
  });

  it("retomada automática só para controller intocado neste processo", async () => {
    const api = makeApi();
    const h = harness();
    const fresh = new DeviceStatusController("alert", "alert-1", api, h.deps);
    expect(fresh.canAutoResume()).toBe(true);
    await fresh.start();
    await fresh.stop({ notifyBackend: true });
    expect(fresh.canAutoResume()).toBe(false);
  });

  it("(Codex P2) resposta da ativação atrasada não deixa as amostras velhas para sempre", async () => {
    // Servidor com o MESMO relógio do aparelho; recusa capturedAt com mais de 60 s.
    const sendDeviceStatus = jest.fn(
      async (_kind: string, _id: string, input: { capturedAt: string }) => ({
        result:
          Date.now() - Date.parse(input.capturedAt) > 60_000
            ? ("TOO_OLD" as const)
            : ("ACCEPTED" as const),
        receivedAt: null,
        serverNow: new Date().toISOString(),
      }),
    );
    // A ativação é respondida 150 s depois de o servidor gerar serverNow.
    const startDeviceStatus = jest.fn(async () => {
      const serverNow = new Date().toISOString();
      jest.setSystemTime(Date.now() + 150_000);
      return { ...START, serverNow };
    });
    const api = makeApi({ sendDeviceStatus, startDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    await flush();
    const results = await Promise.all(
      sendDeviceStatus.mock.results.map((r) => r.value as Promise<{ result: string }>),
    );
    expect(results.map((r) => r.result)).toEqual(["TOO_OLD", "ACCEPTED"]);
    expect(controller.getSnapshot()).toMatchObject({ state: "ACTIVE", degraded: false });
    // Próximos ciclos seguem aceitos (estimativa corrigida).
    await advance(30_000);
    const next = await (sendDeviceStatus.mock.results.at(-1)!.value as Promise<{ result: string }>);
    expect(next.result).toBe("ACCEPTED");
  });

  it("(Codex P1) desligar no aparelho revoga no servidor tudo desta sessão; sem rede, repete no resync", async () => {
    const stopDeviceStatusForThisDevice = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValue({ stopped: 1 });
    const api = { ...makeApi(), stopDeviceStatusForThisDevice };
    const h = harness();
    const local = getDeviceStatusController("journey", "j-1", api, h.deps);
    await local.start();
    await flush();

    await revokeAllDeviceStatusForThisDevice(api);
    expect(local.getSnapshot().state).toBe("STOPPED");
    expect(stopDeviceStatusForThisDevice).toHaveBeenCalledTimes(1);
    expect(hasPendingDeviceRevocation()).toBe(true);

    await resyncAllDeviceStatus();
    expect(stopDeviceStatusForThisDevice).toHaveBeenCalledTimes(2);
    expect(hasPendingDeviceRevocation()).toBe(false);
  });

  it("(Codex P2) em segundo plano, mudança de carregamento não envia (só o tick da localização ao vivo)", async () => {
    const api = makeApi();
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    h.setForeground(false);
    h.appState("background");
    jest.setSystemTime(Date.now() + 20_000);
    h.battery.current = { batteryLevel: 78, chargingState: "CHARGING" };
    h.charging("CHARGING");
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1);
    expect(h.readBattery).toHaveBeenCalledTimes(1);

    // O tick da localização ao vivo (quando ligada) é o único caminho.
    jest.setSystemTime(Date.now() + 15_000);
    h.tick();
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(2);
    expect(api.sendDeviceStatus.mock.calls[1]?.[2]).toMatchObject({ chargingState: "CHARGING" });
  });

  it("(Codex P2) reativar com a revogação ainda em voo espera a resposta antes de ativar", async () => {
    let resolveStop: (value: { changed: boolean }) => void = () => undefined;
    const stopDeviceStatus = jest
      .fn()
      .mockImplementationOnce(() => new Promise((r) => (resolveStop = r)))
      .mockResolvedValue({ changed: true });
    const startDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(START)
      .mockResolvedValueOnce({ ...START, shareId: "share-2" });
    const api = makeApi({ stopDeviceStatus, startDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();

    const stopping = controller.stop({ notifyBackend: true });
    expect(controller.canAutoResume()).toBe(false);
    const restarting = controller.start();
    await flush();
    // Nada de ativar enquanto o servidor não respondeu à revogação.
    expect(startDeviceStatus).toHaveBeenCalledTimes(1);

    resolveStop({ changed: true });
    await stopping;
    expect(await restarting).toBe(true);
    expect(startDeviceStatus).toHaveBeenCalledTimes(2);
    expect(stopDeviceStatus.mock.invocationCallOrder[0]).toBeLessThan(
      startDeviceStatus.mock.invocationCallOrder[1]!,
    );
    await flush();
    expect(api.sendDeviceStatus.mock.calls.at(-1)?.[2]).toMatchObject({ shareId: "share-2" });
  });

  it("(Codex P2) resposta atrasada de uma ativação superada não muda a ativação atual", async () => {
    let rejectFirst: (error: unknown) => void = () => undefined;
    const startDeviceStatus = jest
      .fn()
      .mockImplementationOnce(() => new Promise((_, reject) => (rejectFirst = reject)))
      .mockResolvedValueOnce({ ...START, shareId: "share-2" });
    const api = makeApi({ startDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    const first = controller.start(); // fica em voo
    await flush();
    await controller.stop({ notifyBackend: true }); // ex.: desligou a preferência
    expect(await controller.start({ replaceOtherSource: true })).toBe(true);
    await flush();
    expect(controller.getSnapshot().state).toBe("ACTIVE");

    rejectFirst(new ApiError("DEVICE_STATUS_OTHER_SOURCE", "x", 409));
    expect(await first).toBe(false);
    await flush();
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    await advance(30_000);
    expect(api.sendDeviceStatus.mock.calls.at(-1)?.[2]).toMatchObject({ shareId: "share-2" });
  });

  it("ativação superada que chega com sucesso depois de parar é revogada no servidor", async () => {
    let resolveFirst: (value: DeviceStatusStart) => void = () => undefined;
    const api = makeApi({
      startDeviceStatus: jest.fn(() => new Promise<DeviceStatusStart>((r) => (resolveFirst = r))),
    });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    const first = controller.start();
    await controller.stop({ notifyBackend: true });
    resolveFirst({ ...START, shareId: "share-late" });
    expect(await first).toBe(false);
    await flush();
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", "share-late");
    expect(controller.getSnapshot().state).toBe("STOPPED");
    expect(api.sendDeviceStatus).not.toHaveBeenCalled();
  });

  it("(Codex P2) ativar com a revogação do aparelho pendente: revoga antes; sem rede, não ativa", async () => {
    const stopDeviceStatusForThisDevice = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValue({ stopped: 0 });
    const api = { ...makeApi(), stopDeviceStatusForThisDevice };
    const h = harness();
    await revokeAllDeviceStatusForThisDevice(api);
    expect(hasPendingDeviceRevocation()).toBe(true);

    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    expect(await controller.start()).toBe(false);
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({ state: "IDLE", degraded: true });

    expect(await controller.start()).toBe(true);
    expect(stopDeviceStatusForThisDevice.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      api.startDeviceStatus.mock.invocationCallOrder[0]!,
    );
    expect(hasPendingDeviceRevocation()).toBe(false);
  });

  it("ativar com a revogação do aparelho EM VOO espera a resposta", async () => {
    let resolveAll: (value: { stopped: number }) => void = () => undefined;
    const stopDeviceStatusForThisDevice = jest.fn(
      () => new Promise<{ stopped: number }>((r) => (resolveAll = r)),
    );
    const api = { ...makeApi(), stopDeviceStatusForThisDevice };
    const h = harness();
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    const controller = new DeviceStatusController("journey", "j-1", api, h.deps);
    const starting = controller.start();
    await flush();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
    resolveAll({ stopped: 1 });
    await revoking;
    expect(await starting).toBe(true);
    expect(stopDeviceStatusForThisDevice).toHaveBeenCalledTimes(1);
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("(Codex P2) recuperação por DUPLICATE que termina depois de parar revoga o compartilhamento criado", async () => {
    let resolveResume: (value: DeviceStatusStart) => void = () => undefined;
    const startDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(START)
      .mockImplementationOnce(() => new Promise<DeviceStatusStart>((r) => (resolveResume = r)));
    const sendDeviceStatus = jest
      .fn()
      .mockResolvedValue({ result: "DUPLICATE", receivedAt: null, serverNow: START.serverNow });
    const api = makeApi({ startDeviceStatus, sendDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush(); // envio → DUPLICATE → resume() em voo
    expect(startDeviceStatus).toHaveBeenCalledTimes(2);

    await controller.stop({ notifyBackend: true }); // revoga share-1
    resolveResume({ ...START, shareId: "share-new" }); // servidor criou outro
    await flush();
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", "share-new");
    expect(controller.getSnapshot().state).toBe("STOPPED");
  });

  it("recuperação que devolve OUTRO compartilhamento (o nosso acabou) não o adota", async () => {
    const startDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(START)
      .mockResolvedValueOnce({ ...START, shareId: "share-other" });
    const sendDeviceStatus = jest
      .fn()
      .mockResolvedValue({ result: "DUPLICATE", receivedAt: null, serverNow: START.serverNow });
    const api = makeApi({ startDeviceStatus, sendDeviceStatus });
    const h = harness();
    const controller = new DeviceStatusController("alert", "alert-1", api, h.deps);
    await controller.start();
    await flush();
    await flush();
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", "share-other");
    expect(controller.getSnapshot().state).toBe("STOPPED");
    expect(controller.attachedCount()).toBe(0);
  });
});
