import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { beforeSignOut } from "../../auth/before-sign-out";
import { ApiError, type DeviceStatusStart } from "../../lib/api";
import * as LiveLocation from "../../live-location/LiveLocationController";
import { DeviceStatusSettingsScreen } from "../../screens/device-status/DeviceStatusSettingsScreen";
import {
  createMockApi,
  createMockNav,
  renderWithAuth,
  testUser,
} from "../../test-utils/renderWithAuth";
import { autoStartDeviceStatus } from "../auto-start";
import type { BatterySnapshot } from "../battery";
import {
  getDeviceStatusController,
  resetDeviceStatusRegistry,
  stopAllDeviceStatus,
  type DeviceStatusDeps,
} from "../DeviceStatusController";
import {
  isDeviceStatusSharingEnabled,
  setDeviceStatusSharingEnabled,
} from "../device-status-settings";
import { revocationLedger } from "../revocation-ledger";

/**
 * Desligar "Bateria e conexão" (Codex P1): a coleta para NA HORA — antes de
 * qualquer espera do armazenamento seguro ou da rede —, a revogação é
 * registrada mesmo se a preferência não puder ser salva, e uma indicação
 * durável de desativação prevalece sobre a preferência antiga no reinício.
 */

const OTHER = "22222222-2222-4222-8222-222222222222";
const prefKey = (userId: string) => `safecircle.deviceStatus.${userId}`;
const S1 = "0f0f0f0f-0000-4000-8000-000000000001";
const S2 = "0f0f0f0f-0000-4000-8000-000000000002";

// ------------------------------------------------------------------
// Armazenamento seguro simulado: valores em memória, operações que o teste
// segura (lento) ou faz falhar.
// ------------------------------------------------------------------
type Mode = "now" | "hold" | "fail";
const store = new Map<string, string>();
const held: Array<() => void> = [];
let writeMode: Mode = "now";
let readMode: Mode = "now";

function op<T>(mode: Mode, run: () => T): Promise<T> {
  if (mode === "fail") return Promise.reject(new Error("armazenamento indisponível"));
  if (mode === "now") return Promise.resolve(run());
  return new Promise<T>((resolve) => held.push(() => resolve(run())));
}

async function releaseHeld() {
  await act(async () => {
    while (held.length) {
      held.shift()!();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    }
  });
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

/** Reinício do app: módulo da preferência novo, mesmo armazenamento. */
function freshSettings(): typeof import("../device-status-settings") {
  let mod!: typeof import("../device-status-settings");
  jest.isolateModules(() => {
    mod = jest.requireActual("../device-status-settings");
  });
  return mod;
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

let sendGate: ((value: unknown) => void) | null = null;
function makeApi() {
  const shares = [S1, S2, "0f0f0f0f-0000-4000-8000-000000000003"];
  let next = 0;
  return createMockApi({
    startDeviceStatus: jest.fn(async () => startFor(shares[next++]!)),
    sendDeviceStatus: jest.fn(
      () =>
        new Promise((resolve) => {
          const reply = () =>
            resolve({
              result: "ACCEPTED" as const,
              receivedAt: null,
              serverNow: new Date().toISOString(),
            });
          if (sendGate === null) reply();
          else sendGate = reply as (value: unknown) => void;
        }),
    ) as never,
    stopDeviceStatus: jest.fn(async () => ({ changed: true })),
    stopDeviceStatusForThisDevice: jest.fn(async () => ({ stopped: 2 })),
  });
}

const ticks: Array<() => void> = [];
function deps(): DeviceStatusDeps {
  return {
    readBattery: async (): Promise<BatterySnapshot> => ({
      batteryLevel: 50,
      chargingState: "NOT_CHARGING",
    }),
    addTick: (listener) => {
      ticks.push(listener);
      return () => undefined;
    },
    watchCharging: () => ({ remove: () => undefined }),
    addAppStateListener: () => ({ remove: () => undefined }),
    isForeground: () => false,
  };
}

/** Duas atividades compartilhando ao mesmo tempo (SOS e trajeto). */
async function twoActive(api: ReturnType<typeof makeApi>) {
  const alert = getDeviceStatusController("alert", "a-1", api, deps());
  const journey = getDeviceStatusController("journey", "j-1", api, deps());
  await alert.start();
  await journey.start();
  await flush();
  expect(alert.isActive() && journey.isActive()).toBe(true);
  return { alert, journey };
}

async function renderEnabledSettings(api: ReturnType<typeof makeApi>) {
  await renderWithAuth(<DeviceStatusSettingsScreen nav={createMockNav()} />, { api });
  expect(await screen.findByTestId("device-status-setting")).toHaveTextContent(/ativado/);
}

beforeEach(async () => {
  resetDeviceStatusRegistry();
  revocationLedger.reset({
    getItem: async () => null,
    setItem: async () => undefined,
    deleteItem: async () => undefined,
  });
  await revocationLedger.bind(testUser.id, null);
  store.clear();
  held.length = 0;
  ticks.length = 0;
  sendGate = null;
  writeMode = "now";
  readMode = "now";
  store.set(prefKey(testUser.id), "1");
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation((key: string) => op(readMode, () => store.get(key) ?? null));
  jest.mocked(SecureStore.setItemAsync).mockImplementation((key: string, value: string) =>
    op(writeMode, () => {
      store.set(key, value);
    }),
  );
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation((key: string) =>
    op(writeMode, () => {
      store.delete(key);
    }),
  );
});
afterEach(async () => {
  await releaseHeld();
  await stopAllDeviceStatus();
  jest.mocked(SecureStore.getItemAsync).mockReset().mockResolvedValue(null);
  jest.mocked(SecureStore.setItemAsync).mockReset().mockResolvedValue(undefined);
  jest.mocked(SecureStore.deleteItemAsync).mockReset().mockResolvedValue(undefined);
  jest.restoreAllMocks();
});

describe("Desligar nas configurações: a coleta para antes de qualquer espera", () => {
  it("SecureStore lento: todas as atividades param na hora; nenhum envio novo depois", async () => {
    const api = makeApi();
    const { alert, journey } = await twoActive(api);
    await renderEnabledSettings(api);
    const sentBefore = jest.mocked(api.sendDeviceStatus).mock.calls.length;

    writeMode = "hold";
    await fireEvent.press(screen.getByTestId("device-status-toggle"));
    // A gravação da preferência ainda não terminou…
    expect(held.length).toBeGreaterThan(0);
    // …e a coleta já parou nas duas atividades.
    expect(alert.isActive()).toBe(false);
    expect(journey.isActive()).toBe(false);
    expect(alert.attachedCount() + journey.attachedCount()).toBe(0);
    // Um tick da localização ao vivo depois da parada não inicia envio.
    for (const tick of ticks) tick();
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(sentBefore);

    await releaseHeld();
    await waitFor(() => expect(api.stopDeviceStatusForThisDevice).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("device-status-setting")).toHaveTextContent(/desativado/);
    expect(await freshSettings().isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
  });

  it("envio já em andamento termina, mas nada novo começa depois da parada", async () => {
    const api = makeApi();
    const { alert } = await twoActive(api);
    await renderEnabledSettings(api);
    // Uma amostra sai e fica sem resposta (requisição EM ANDAMENTO).
    sendGate = () => undefined;
    void alert.sendNow("resync");
    await flush();
    const inFlightCalls = jest.mocked(api.sendDeviceStatus).mock.calls.length;
    const answer = sendGate as unknown as () => void;

    writeMode = "hold";
    await fireEvent.press(screen.getByTestId("device-status-toggle"));
    expect(alert.isActive()).toBe(false);
    // A resposta da requisição antiga chega: não reativa nem dispara outra.
    sendGate = null;
    answer();
    for (const tick of ticks) tick();
    await flush();
    expect(api.sendDeviceStatus).toHaveBeenCalledTimes(inFlightCalls);
    expect(alert.getSnapshot().state).toBe("STOPPED");
  });

  it("SecureStore falhando: revoga mesmo assim, avisa e não volta a coletar", async () => {
    const api = makeApi();
    const { alert, journey } = await twoActive(api);
    await renderEnabledSettings(api);

    writeMode = "fail";
    await fireEvent.press(screen.getByTestId("device-status-toggle"));
    expect(alert.isActive() || journey.isActive()).toBe(false);
    await waitFor(() => expect(api.stopDeviceStatusForThisDevice).toHaveBeenCalledTimes(1));
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "a-1", S1);
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("journey", "j-1", S2);
    // A tela mostra desligado e avisa que a escolha não pôde ser salva.
    expect(screen.getByTestId("device-status-setting")).toHaveTextContent(/desativado/);
    expect(await screen.findByText(/não foi possível salvar/i)).toBeOnTheScreen();
    // Neste processo, o consentimento desligado vale: novo SOS não compartilha.
    expect(await isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
    autoStartDeviceStatus(api, testUser.id, "alert", "a-2");
    await flush();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(2);
  });

  it("API indisponível: para na hora, salva a preferência e deixa a revogação pendente", async () => {
    const api = makeApi();
    const { alert, journey } = await twoActive(api);
    await renderEnabledSettings(api);
    const offline = new ApiError("NETWORK", "sem rede", 0);
    jest.mocked(api.stopDeviceStatus).mockRejectedValue(offline);
    jest.mocked(api.stopDeviceStatusForThisDevice).mockRejectedValue(offline);
    jest.mocked(api.revokeDeviceStatusShares).mockRejectedValue(offline);

    await fireEvent.press(screen.getByTestId("device-status-toggle"));
    expect(alert.isActive() || journey.isActive()).toBe(false);
    await waitFor(() => expect(revocationLedger.hasDeviceRevocation()).toBe(true));
    expect(store.has(prefKey(testUser.id))).toBe(false);
    expect(await screen.findByText(/Sem conexão agora/)).toBeOnTheScreen();
  });

  it("desligar durante um início automático pendente: nada é ativado", async () => {
    const api = makeApi();
    await renderEnabledSettings(api);
    readMode = "hold";
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    readMode = "now";
    await fireEvent.press(screen.getByTestId("device-status-toggle"));
    // A leitura antiga ("1") termina depois.
    await releaseHeld();
    await flush();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });
});

describe("Preferência: decisão mais recente e indicação durável", () => {
  it("desligar e reiniciar: continua desligado", async () => {
    await setDeviceStatusSharingEnabled(testUser.id, false);
    expect(await freshSettings().isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
  });

  it("exclusão falha mas a marca de desligado é gravada: o reinício respeita a marca", async () => {
    jest.mocked(SecureStore.deleteItemAsync).mockRejectedValue(new Error("falhou"));
    await setDeviceStatusSharingEnabled(testUser.id, false);
    // A preferência antiga ("1") continua lá, mas a desativação durável prevalece.
    expect(store.get(prefKey(testUser.id))).toBe("1");
    expect(await freshSettings().isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
  });

  it("instalação anterior (só a preferência '1', sem marca): continua ativado", async () => {
    expect(await freshSettings().isDeviceStatusSharingEnabled(testUser.id)).toBe(true);
  });

  it("alterações rápidas e sucessivas: vale a última, inclusive no armazenamento", async () => {
    writeMode = "hold";
    const writes = [
      setDeviceStatusSharingEnabled(testUser.id, false),
      setDeviceStatusSharingEnabled(testUser.id, true),
      setDeviceStatusSharingEnabled(testUser.id, false),
    ];
    // Antes de qualquer gravação terminar, desligado já vale neste processo.
    expect(await isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
    writeMode = "now";
    await releaseHeld();
    await Promise.allSettled(writes);
    expect(await freshSettings().isDeviceStatusSharingEnabled(testUser.id)).toBe(false);

    writeMode = "hold";
    const again = [
      setDeviceStatusSharingEnabled(testUser.id, true),
      setDeviceStatusSharingEnabled(testUser.id, false),
      setDeviceStatusSharingEnabled(testUser.id, true),
    ];
    // Ligar pendente ainda não vale.
    expect(await isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
    writeMode = "now";
    await releaseHeld();
    await Promise.allSettled(again);
    expect(await isDeviceStatusSharingEnabled(testUser.id)).toBe(true);
    expect(await freshSettings().isDeviceStatusSharingEnabled(testUser.id)).toBe(true);
  });

  it("ligar com gravação pendente não vale antes de salvar; se falhar, fica desligado", async () => {
    store.delete(prefKey(testUser.id));
    writeMode = "hold";
    const enabling = setDeviceStatusSharingEnabled(testUser.id, true);
    expect(await isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
    // A primeira gravação termina; a seguinte falha.
    writeMode = "fail";
    await releaseHeld();
    await expect(enabling).rejects.toThrow();
    expect(await isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
  });

  it("troca de conta durante a gravação: a decisão vale só para a conta que desligou", async () => {
    store.set(prefKey(OTHER), "1");
    const api = makeApi();
    await renderEnabledSettings(api);
    writeMode = "hold";
    await fireEvent.press(screen.getByTestId("device-status-toggle"));
    // Outra conta entra antes de a gravação terminar.
    await act(async () => {
      await revocationLedger.bind(OTHER, null);
    });
    await releaseHeld();
    await flush();
    const restarted = freshSettings();
    expect(await restarted.isDeviceStatusSharingEnabled(testUser.id)).toBe(false);
    expect(await restarted.isDeviceStatusSharingEnabled(OTHER)).toBe(true);
    expect(await isDeviceStatusSharingEnabled(OTHER)).toBe(true);
    // Nenhuma revogação da conta anterior foi parar no registro da nova.
    expect(revocationLedger.hasDeviceRevocation()).toBe(false);
  });
});

describe("Outros caminhos de interrupção", () => {
  it("logout: a bateria para na hora, sem esperar a revogação da localização ao vivo", async () => {
    const api = makeApi();
    const { alert, journey } = await twoActive(api);
    jest.spyOn(LiveLocation, "stopAllLiveLocation").mockImplementation(() => new Promise(() => {}));
    void beforeSignOut(api);
    expect(alert.isActive() || journey.isActive()).toBe(false);
  });
});
