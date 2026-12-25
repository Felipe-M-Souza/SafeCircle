import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import * as Battery from "expo-battery";
import * as SecureStore from "expo-secure-store";
import { AppState } from "react-native";
import { AuthContext } from "../../auth/AuthContext";
import { DeviceStatusSettingsScreen } from "../../screens/device-status/DeviceStatusSettingsScreen";
import { ApiError } from "../../lib/api";
import { parseRealtimeEvent, isAlertEvent } from "../../realtime/events";
import { RealtimeContext } from "../../realtime/RealtimeProvider";
import {
  createAuthValue,
  createMockApi,
  createMockNav,
  createMockRealtime,
  renderWithAuth,
  testUser,
} from "../../test-utils/renderWithAuth";
import { autoStartDeviceStatus } from "../auto-start";
import { readBatterySnapshot, toBatteryPercent, toChargingState } from "../battery";
import { batteryBandOf, resolveParams } from "../device-status-params";
import {
  getDeviceStatusController,
  markDeviceStatusUnsupported,
  resetDeviceStatusRegistry,
} from "../DeviceStatusController";
import { DeviceStatusLifecycle } from "../DeviceStatusLifecycle";
import { revocationLedger } from "../revocation-ledger";

const mockedGetItem = jest.mocked(SecureStore.getItemAsync);
const PREF_KEY = `safecircle.deviceStatus.${testUser.id}`;

function consent(enabled: boolean) {
  mockedGetItem.mockImplementation(async (key: string) =>
    enabled && key === PREF_KEY ? "1" : null,
  );
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

beforeEach(async () => {
  resetDeviceStatusRegistry();
  revocationLedger.reset({
    getItem: async () => null,
    setItem: async () => undefined,
    deleteItem: async () => undefined,
  });
  await revocationLedger.bind(testUser.id, null);
  consent(false);
});
afterEach(() => {
  mockedGetItem.mockReset();
  mockedGetItem.mockResolvedValue(null);
});

describe("Leitura de bateria e parâmetros", () => {
  it("(7) converte o nível do sistema para 0–100 e 'não informado'", () => {
    expect(toBatteryPercent(0)).toBe(0);
    expect(toBatteryPercent(0.1)).toBe(10);
    expect(toBatteryPercent(0.2)).toBe(20);
    expect(toBatteryPercent(1)).toBe(100);
    expect(toBatteryPercent(-1)).toBeNull();
    expect(toBatteryPercent(Number.NaN)).toBeNull();
    expect(toBatteryPercent(null)).toBeNull();
    expect(toBatteryPercent(1.3)).toBe(100);
  });

  it("(9) estados de carregamento do expo-battery", () => {
    expect(toChargingState(Battery.BatteryState.CHARGING)).toBe("CHARGING");
    expect(toChargingState(Battery.BatteryState.FULL)).toBe("FULL");
    expect(toChargingState(Battery.BatteryState.UNPLUGGED)).toBe("NOT_CHARGING");
    expect(toChargingState(Battery.BatteryState.NOT_CHARGING)).toBe("NOT_CHARGING");
    expect(toChargingState(Battery.BatteryState.UNKNOWN)).toBe("UNKNOWN");
    expect(toChargingState(undefined)).toBe("UNKNOWN");
  });

  it("(8) leitura que falha vira 'não informado' e nunca lança", async () => {
    jest.mocked(Battery.getBatteryLevelAsync).mockRejectedValueOnce(new Error("falhou"));
    jest.mocked(Battery.getBatteryStateAsync).mockRejectedValueOnce(new Error("falhou"));
    await expect(readBatterySnapshot()).resolves.toEqual({
      batteryLevel: null,
      chargingState: "UNKNOWN",
    });
  });

  it("(7) faixas: 0 e 10 crítica, 20 baixa, 100 normal", () => {
    expect(batteryBandOf(0)).toBe("CRITICAL");
    expect(batteryBandOf(10)).toBe("CRITICAL");
    expect(batteryBandOf(20)).toBe("LOW");
    expect(batteryBandOf(21)).toBe("NORMAL");
    expect(batteryBandOf(100)).toBe("NORMAL");
  });

  it("(26) parâmetros do servidor fora da faixa nunca aumentam a frequência", () => {
    expect(
      resolveParams({
        updateIntervalSeconds: 1,
        minIntervalSeconds: 0,
        staleAfterSeconds: 1,
        maxSampleAgeSeconds: 1,
      }),
    ).toEqual({
      updateIntervalSeconds: 10,
      minIntervalSeconds: 5,
      staleAfterSeconds: 30,
      maxSampleAgeSeconds: 10,
    });
    expect(resolveParams(undefined).updateIntervalSeconds).toBe(30);
  });
});

describe("Início automático (consentimento prévio)", () => {
  it("(5) sem consentimento: nada é coletado nem enviado", async () => {
    const api = createMockApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "alert-1");
    await flush();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("com consentimento: ativa depois da criação, sem nada que alguém aguarde", async () => {
    consent(true);
    const api = createMockApi({
      startDeviceStatus: jest.fn(async () => ({
        shareId: "s-1",
        lastSequence: 0,
        serverNow: new Date().toISOString(),
        params: {
          updateIntervalSeconds: 30,
          minIntervalSeconds: 10,
          staleAfterSeconds: 120,
          maxSampleAgeSeconds: 60,
        },
      })),
      sendDeviceStatus: jest.fn(async () => ({
        result: "ACCEPTED" as const,
        receivedAt: null,
        serverNow: new Date().toISOString(),
      })),
    });
    expect(autoStartDeviceStatus(api, testUser.id, "journey", "j-1")).toBeUndefined();
    await waitFor(() =>
      expect(api.startDeviceStatus).toHaveBeenCalledWith("journey", "j-1", false),
    );
    await waitFor(() => expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1));
    await getDeviceStatusController("journey", "j-1", api).stop();
  });

  it("(22) falha na ativação nunca vaza como erro", async () => {
    consent(true);
    const api = createMockApi({
      startDeviceStatus: jest.fn(async () => {
        throw new Error("qualquer falha");
      }),
    });
    expect(() => autoStartDeviceStatus(api, testUser.id, "alert", "a-1")).not.toThrow();
    await flush();
  });

  it("(21) API marcada sem suporte: nem lê o consentimento", async () => {
    consent(true);
    markDeviceStatusUnsupported();
    const api = createMockApi();
    autoStartDeviceStatus(api, testUser.id, "alert", "a-1");
    await flush();
    expect(mockedGetItem).not.toHaveBeenCalled();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });
});

describe("Configuração", () => {
  it("começa desativada, explica o que vai e quem vê, e só liga com ATIVAR", async () => {
    const api = createMockApi();
    await renderWithAuth(<DeviceStatusSettingsScreen nav={createMockNav()} />, { api });
    expect(await screen.findByTestId("device-status-setting")).toHaveTextContent(
      "Compartilhamento automático: desativado",
    );
    expect(screen.getByText(/Nível de bateria \(0 a 100%\)/)).toBeOnTheScreen();
    expect(screen.getByText(/Somente os membros atuais do grupo/)).toBeOnTheScreen();
    expect(screen.getByText(/Não enviamos nome da rede Wi-Fi, operadora/)).toBeOnTheScreen();
    expect(screen.getByText(/nunca envia bateria nem conexão/)).toBeOnTheScreen();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("device-status-toggle"));
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(PREF_KEY, "1");
    await waitFor(() =>
      expect(screen.getByTestId("device-status-setting")).toHaveTextContent(
        "Compartilhamento automático: ativado",
      ),
    );
  });

  it("desativar interrompe os compartilhamentos deste aparelho", async () => {
    consent(true);
    const api = createMockApi({
      startDeviceStatus: jest.fn(async () => ({
        shareId: "s-1",
        lastSequence: 0,
        serverNow: new Date().toISOString(),
        params: {
          updateIntervalSeconds: 30,
          minIntervalSeconds: 10,
          staleAfterSeconds: 120,
          maxSampleAgeSeconds: 60,
        },
      })),
      sendDeviceStatus: jest.fn(async () => ({
        result: "ACCEPTED" as const,
        receivedAt: null,
        serverNow: new Date().toISOString(),
      })),
    });
    const controller = getDeviceStatusController("alert", "a-1", api);
    await controller.start();
    await renderWithAuth(<DeviceStatusSettingsScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByTestId("device-status-toggle"));
    await waitFor(() => expect(controller.getSnapshot().state).toBe("STOPPED"));
    expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "a-1", "s-1");
    // E tudo que este aparelho compartilhava no servidor, mesmo não restaurado.
    await waitFor(() => expect(api.stopDeviceStatusForThisDevice).toHaveBeenCalledTimes(1));
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(PREF_KEY);
  });
});

describe("Ciclo de vida", () => {
  it("(17) sessão encerrada para tudo localmente; voltar ao app ressincroniza", async () => {
    const api = createMockApi({
      startDeviceStatus: jest.fn(async () => ({
        shareId: "s-1",
        lastSequence: 0,
        serverNow: new Date().toISOString(),
        params: {
          updateIntervalSeconds: 30,
          minIntervalSeconds: 10,
          staleAfterSeconds: 120,
          maxSampleAgeSeconds: 60,
        },
      })),
      sendDeviceStatus: jest.fn(async () => ({
        result: "ACCEPTED" as const,
        receivedAt: null,
        serverNow: new Date().toISOString(),
      })),
    });
    const controller = getDeviceStatusController("alert", "a-1", api);
    await controller.start();

    const realtime = createMockRealtime();
    const value = createAuthValue(api);
    const view = await render(
      <AuthContext.Provider value={value}>
        <RealtimeContext.Provider value={realtime}>
          <DeviceStatusLifecycle />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    // Alerta encerrado (evento): para localmente, sem esperar o próximo envio.
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "ALERT_RESOLVED",
        eventId: "e-1",
        occurredAt: new Date().toISOString(),
        data: { alertId: "a-1", groupId: "g-1" },
      });
    });
    expect(controller.getSnapshot().state).toBe("STOPPED");

    await controller.start();
    await view.rerender(
      <AuthContext.Provider value={createAuthValue(api, { status: "unauthenticated", user: null })}>
        <RealtimeContext.Provider value={realtime}>
          <DeviceStatusLifecycle />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    await flush();
    expect(controller.getSnapshot().state).toBe("STOPPED");
    expect(controller.attachedCount()).toBe(0);
  });

  it("voltar ao primeiro plano reconcilia revogação pendente", async () => {
    const stopDeviceStatus = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValue({ changed: true });
    const api = createMockApi({
      startDeviceStatus: jest.fn(async () => ({
        shareId: "s-9",
        lastSequence: 0,
        serverNow: new Date().toISOString(),
        params: {
          updateIntervalSeconds: 30,
          minIntervalSeconds: 10,
          staleAfterSeconds: 120,
          maxSampleAgeSeconds: 60,
        },
      })),
      sendDeviceStatus: jest.fn(async () => ({
        result: "ACCEPTED" as const,
        receivedAt: null,
        serverNow: new Date().toISOString(),
      })),
      stopDeviceStatus,
    });
    const controller = getDeviceStatusController("journey", "j-9", api);
    await controller.start();
    await controller.stop({ notifyBackend: true });
    expect(controller.hasPendingRevocation()).toBe(true);

    const listeners: Array<(state: string) => void> = [];
    const spy = jest.spyOn(AppState, "addEventListener").mockImplementation((_, listener) => {
      listeners.push(listener as (state: string) => void);
      return { remove: jest.fn() } as never;
    });
    await renderWithAuth(<DeviceStatusLifecycle />, { api, realtime: createMockRealtime() });
    await act(async () => {
      listeners.forEach((listener) => listener("active"));
    });
    await flush();
    // Reenvio pelo lote autoritativo, com a conta que registrou.
    expect(stopDeviceStatus).toHaveBeenCalledTimes(1);
    expect(api.revokeDeviceStatusShares).toHaveBeenCalledWith({
      shareIds: ["s-9"],
      ownerUserId: testUser.id,
    });
    expect(controller.hasPendingRevocation()).toBe(false);
    spy.mockRestore();
  });
});

describe("Realtime", () => {
  it("(20) evento novo é aceito pelo app novo e não é tratado como evento de alerta", () => {
    const event = parseRealtimeEvent({
      version: 1,
      type: "ACTIVITY_DEVICE_STATUS_UPDATED",
      eventId: "e-1",
      occurredAt: "2026-12-24T12:00:00.000Z",
      data: { journeyId: "j-1", groupId: "g-1", batteryLevel: 12 },
    });
    expect(event).not.toBeNull();
    expect(event?.data).toEqual({ journeyId: "j-1", groupId: "g-1" });
    expect(isAlertEvent(event!)).toBe(false);
  });
});
