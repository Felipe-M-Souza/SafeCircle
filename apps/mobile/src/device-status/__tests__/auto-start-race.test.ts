import * as SecureStore from "expo-secure-store";
import { ApiError, type DeviceStatusStart } from "../../lib/api";
import { createMockApi, testUser } from "../../test-utils/renderWithAuth";
import { autoStartDeviceStatus } from "../auto-start";
import { setDeviceStatusSharingEnabled } from "../device-status-settings";
import {
  findDeviceStatusController,
  getDeviceStatusController,
  resetDeviceStatusRegistry,
  revokeAllDeviceStatusForThisDevice,
  stopAllDeviceStatus,
} from "../DeviceStatusController";
import { revocationLedger } from "../revocation-ledger";

/**
 * Início automático × ações que acontecem enquanto a preferência é lida
 * (Codex P1). A intenção automática é registrada ANTES da leitura; parada,
 * revogação, ativação manual, troca de conta, fim da atividade ou desligar o
 * consentimento a invalidam. Uma leitura atrasada nunca cria compartilhamento.
 */

const PREF_KEY = `safecircle.deviceStatus.${testUser.id}`;
const S1 = "0f0f0f0f-0000-4000-8000-000000000001";
const S2 = "0f0f0f0f-0000-4000-8000-000000000002";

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

/** Leituras da preferência que só terminam quando o teste manda. */
const reads: Array<(value: string | null) => void> = [];
const mockedGetItem = jest.mocked(SecureStore.getItemAsync);

function makeApi(shares: string[] = [S1, S2]) {
  let next = 0;
  return createMockApi({
    startDeviceStatus: jest.fn(async () => startFor(shares[next++] ?? `extra-${next}`)),
    sendDeviceStatus: jest.fn(async () => ({
      result: "ACCEPTED" as const,
      receivedAt: null,
      serverNow: new Date().toISOString(),
    })),
    stopDeviceStatus: jest.fn(async () => ({ changed: true })),
    stopDeviceStatusForThisDevice: jest.fn(async () => ({ stopped: 1 })),
  });
}

async function flush() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** Termina a leitura pendente mais antiga com o consentimento LIGADO. */
async function finishRead(value: string | null = "1") {
  const resolve = reads.shift();
  if (!resolve) throw new Error("nenhuma leitura pendente");
  resolve(value);
  await flush();
}

beforeEach(async () => {
  resetDeviceStatusRegistry();
  revocationLedger.reset({
    getItem: async () => null,
    setItem: async () => undefined,
    deleteItem: async () => undefined,
  });
  await revocationLedger.bind(testUser.id, null);
  reads.length = 0;
  mockedGetItem.mockImplementation(
    (key: string) =>
      new Promise<string | null>((resolve) => {
        if (key === PREF_KEY) reads.push(resolve);
        else resolve(null);
      }),
  );
});
afterEach(async () => {
  await stopAllDeviceStatus();
  mockedGetItem.mockReset();
  mockedGetItem.mockResolvedValue(null);
});

describe("Início automático: intenção registrada antes da leitura da preferência", () => {
  it("leitura atrasada depois de ativar e parar (confirmado) não cria compartilhamento", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    const controller = getDeviceStatusController("alert", "a-1", api);
    // A pessoa ativa e para manualmente enquanto a leitura não terminou.
    await controller.start();
    await controller.stop({ notifyBackend: true });
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "a-1", S1);
    expect(revocationLedger.list()).toEqual([]);

    await finishRead();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().state).toBe("STOPPED");
  });

  it("ativação manual durante a leitura: a automática não ativa de novo depois da parada", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "journey", "j-1");
    await flush();
    const controller = getDeviceStatusController("journey", "j-1", api);
    await controller.start();
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    await finishRead();
    // Nada muda na ativação manual: a intenção automática foi superada.
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
  });

  it("revogação offline: nem agora nem ao reconectar a intenção automática ativa", async () => {
    const api = makeApi();
    jest.mocked(api.stopDeviceStatus).mockRejectedValueOnce(new ApiError("NETWORK", "sem rede", 0));
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    const controller = getDeviceStatusController("alert", "a-1", api);
    await controller.start();
    await controller.stop({ notifyBackend: true });
    expect(revocationLedger.hasActivityRevocation("alert", "a-1")).toBe(true);

    await finishRead();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    // Conexão volta: a revogação é confirmada e nada é ativado.
    await controller.resync();
    await flush();
    expect(revocationLedger.hasActivityRevocation("alert", "a-1")).toBe(false);
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(controller.isActive()).toBe(false);
  });

  it("troca de conta durante a leitura: nada é ativado pela conta anterior nem pela nova", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    // Logout (o ciclo de vida para tudo) e login de outra conta.
    await stopAllDeviceStatus({ notifyBackend: false });
    await revocationLedger.bind("22222222-2222-4222-8222-222222222222", null);

    await finishRead();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("outra conta vinculada ao registro (sem parada): a intenção também é descartada", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    await revocationLedger.bind("22222222-2222-4222-8222-222222222222", null);
    await finishRead();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("consentimento desligado durante a leitura (resposta antiga '1') não ativa", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    // Mesma sequência da tela de configuração: grava e revoga tudo.
    jest.mocked(SecureStore.deleteItemAsync).mockResolvedValueOnce(undefined);
    await setDeviceStatusSharingEnabled(testUser.id, false);
    await revokeAllDeviceStatusForThisDevice(api);
    expect(revocationLedger.hasDeviceRevocation()).toBe(false);

    await finishRead("1");
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("consentimento desligado durante a leitura, antes de a revogação rodar: não ativa", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    jest.mocked(SecureStore.deleteItemAsync).mockResolvedValueOnce(undefined);
    await setDeviceStatusSharingEnabled(testUser.id, false);
    await finishRead("1");
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("atividade encerrada durante a leitura: nada é ativado", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "journey", "j-1");
    await flush();
    // Mesmo tratamento do ciclo de vida para JOURNEY_ARRIVED/CANCELLED.
    await findDeviceStatusController("journey", "j-1")?.stop({ notifyBackend: false });
    await finishRead();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("duas intenções concorrentes: no máximo uma ativação, e nenhuma depois da parada", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    expect(reads).toHaveLength(2);
    await finishRead();
    const controller = getDeviceStatusController("alert", "a-1", api);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
    await controller.stop({ notifyBackend: true });

    await finishRead();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().state).toBe("STOPPED");
  });

  it("sem nenhuma ação no meio: o início automático legítimo ativa uma vez", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "journey", "j-1");
    await flush();
    await finishRead();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(api.startDeviceStatus).toHaveBeenCalledWith("journey", "j-1", false);
    expect(getDeviceStatusController("journey", "j-1", api).getSnapshot().state).toBe("ACTIVE");
  });

  it("consentimento desligado (leitura sem '1'): nada é ativado", async () => {
    const api = makeApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    await finishRead(null);
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });
});

describe("Reconexão depois de um início automático que falhou por rede", () => {
  function offlineOnce(api: ReturnType<typeof makeApi>) {
    jest
      .mocked(api.startDeviceStatus)
      .mockRejectedValueOnce(new ApiError("NETWORK", "sem rede", 0));
  }

  it("sem nenhuma ação no meio: tenta de novo ao reconectar (intenção autorizada)", async () => {
    const api = makeApi();
    offlineOnce(api);
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    await finishRead();
    const controller = getDeviceStatusController("alert", "a-1", api);
    expect(controller.getSnapshot()).toMatchObject({ state: "IDLE", degraded: true });
    await controller.resync();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().state).toBe("ACTIVE");
  });

  it("consentimento desligado offline antes de reconectar: nada é ativado", async () => {
    const api = makeApi();
    offlineOnce(api);
    jest
      .mocked(api.stopDeviceStatusForThisDevice)
      .mockRejectedValueOnce(new ApiError("NETWORK", "sem rede", 0));
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    await finishRead();
    jest.mocked(SecureStore.deleteItemAsync).mockResolvedValueOnce(undefined);
    await setDeviceStatusSharingEnabled(testUser.id, false);
    await revokeAllDeviceStatusForThisDevice(api);
    expect(revocationLedger.hasDeviceRevocation()).toBe(true);

    const controller = getDeviceStatusController("alert", "a-1", api);
    await controller.resync();
    expect(revocationLedger.hasDeviceRevocation()).toBe(false);
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(controller.isActive()).toBe(false);
  });

  it("registro trocou de conta antes de reconectar: a intenção da conta anterior é descartada", async () => {
    const api = makeApi();
    offlineOnce(api);
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    await finishRead();
    await revocationLedger.bind("22222222-2222-4222-8222-222222222222", null);
    const controller = getDeviceStatusController("alert", "a-1", api);
    await controller.resync();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(controller.isActive()).toBe(false);
  });
});
