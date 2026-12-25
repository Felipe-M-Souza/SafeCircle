import { act, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { ApiError, type DeviceStatusView } from "../../lib/api";
import { formatTime } from "../../lib/time";
import type { RealtimeEvent } from "../../realtime/events";
import { createMockApi, createMockRealtime, renderWithAuth } from "../../test-utils/renderWithAuth";
import { resetDeviceStatusRegistry } from "../../device-status/DeviceStatusController";
import {
  ledgerSlotKeyFor,
  revocationLedger,
  type LedgerStorage,
} from "../../device-status/revocation-ledger";
import { DeviceStatusSection } from "../DeviceStatusSection";

/**
 * Ciclo de vida da seção "Bateria e conexão": retomada automática quando o
 * registro de revogações termina de carregar DEPOIS do GET, e horário da
 * última localização acompanhando a localização ao vivo (Codex P2).
 */

const NOW = "2026-12-24T12:00:00.000Z";
const USER = "user-1";
const SHARE = "0f0f0f0f-0000-4000-8000-000000000001";

function view(overrides: Partial<DeviceStatusView> = {}): DeviceStatusView {
  return {
    status: "RECENT",
    battery: { level: 78, band: "NORMAL", chargingState: "NOT_CHARGING" },
    lastCommunicationAt: "2026-12-24T11:59:42.000Z",
    lastLocationAt: "2026-12-24T11:58:00.000Z",
    serverNow: NOW,
    params: { staleAfterSeconds: 120, lowBatteryPercent: 20, criticalBatteryPercent: 10 },
    viewer: { isOwner: false, shareId: null, lastSequence: null, otherSourceActive: false },
    ...overrides,
  };
}

const ownerView = () =>
  view({ viewer: { isOwner: true, shareId: SHARE, lastSequence: 1, otherSourceActive: false } });

function ownerApi() {
  return createMockApi({
    getDeviceStatus: jest.fn(async () => ownerView()),
    startDeviceStatus: jest.fn(async () => ({
      shareId: SHARE,
      lastSequence: 1,
      serverNow: NOW,
      params: {
        updateIntervalSeconds: 30,
        minIntervalSeconds: 10,
        staleAfterSeconds: 120,
        maxSampleAgeSeconds: 60,
      },
    })),
    sendDeviceStatus: jest.fn(async () => ({
      result: "ACCEPTED" as const,
      receivedAt: NOW,
      serverNow: NOW,
    })),
  });
}

/** Armazenamento do registro com leituras seguradas (SecureStore lento). */
function slowStorage(data = new Map<string, string>()) {
  const held: Array<() => void> = [];
  const store: LedgerStorage & { failRead: boolean; release: () => Promise<void> } = {
    failRead: false,
    getItem: async (key) => {
      await new Promise<void>((resolve) => held.push(resolve));
      if (store.failRead) throw new Error("leitura falhou");
      return data.get(key) ?? null;
    },
    setItem: async (key, value) => {
      data.set(key, value);
    },
    deleteItem: async (key) => {
      data.delete(key);
    },
    release: async () => {
      for (let round = 0; round < 50; round += 1) {
        await act(async () => {
          for (const resolve of held.splice(0)) resolve();
        });
      }
    },
  };
  return store;
}

function consent(enabled: boolean) {
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation(async (key: string) =>
      key === `safecircle.deviceStatus.${USER}` && enabled ? "1" : null,
    );
}

function renderSection(
  api: ReturnType<typeof createMockApi>,
  props: Partial<React.ComponentProps<typeof DeviceStatusSection>> = {},
  realtime = createMockRealtime(),
) {
  return renderWithAuth(
    <DeviceStatusSection kind="alert" activityId="alert-1" isOwner activityOpen {...props} />,
    { api, realtime },
  );
}

async function settle() {
  for (let i = 0; i < 20; i += 1) await act(async () => undefined);
}

function locationEvent(kind: "alert" | "journey", id: string, eventId: string): RealtimeEvent {
  return kind === "alert"
    ? {
        version: 1,
        type: "ALERT_LIVE_LOCATION_UPDATED",
        eventId,
        occurredAt: NOW,
        data: { alertId: id, groupId: "g-1" },
      }
    : {
        version: 1,
        type: "JOURNEY_LOCATION_UPDATED",
        eventId,
        occurredAt: NOW,
        data: { journeyId: id, groupId: "g-1" },
      };
}

describe("DeviceStatusSection — retomada quando o registro termina de carregar", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW));
    resetDeviceStatusRegistry();
  });
  afterEach(() => {
    resetDeviceStatusRegistry();
    jest.useRealTimers();
  });
  afterAll(() => {
    jest.mocked(SecureStore.getItemAsync).mockReset();
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
  });

  it("(Codex P2) GET conclui antes da leitura do SecureStore: retoma uma vez quando o registro fica pronto", async () => {
    consent(true);
    const store = slowStorage();
    revocationLedger.reset(store);
    void revocationLedger.bind(USER, null);
    const api = ownerApi();
    const realtime = createMockRealtime();
    await renderSection(api, {}, realtime);
    await screen.findByTestId("device-status-battery");
    await settle();
    expect(api.startDeviceStatus).not.toHaveBeenCalled(); // registro ainda lendo

    await store.release();
    await waitFor(() => expect(api.startDeviceStatus).toHaveBeenCalledTimes(1));

    // Mais notificações do registro e novos GETs não reativam de novo.
    await act(async () => {
      await revocationLedger.add({
        type: "share",
        shareId: "0f0f0f0f-0000-4000-8000-000000000009",
        kind: "journey",
        activityId: "outra",
        sessionId: null,
        createdAt: NOW,
      });
      realtime.emit({
        version: 1,
        type: "ACTIVITY_DEVICE_STATUS_UPDATED",
        eventId: "e-1",
        occurredAt: NOW,
        data: { alertId: "alert-1", groupId: "g-1" },
      });
    });
    await settle();
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("revogação pendente desta atividade lida do armazenamento: não retoma", async () => {
    consent(true);
    const data = new Map<string, string>();
    data.set(
      ledgerSlotKeyFor(USER, 0),
      JSON.stringify([
        {
          type: "share",
          shareId: SHARE,
          kind: "alert",
          activityId: "alert-1",
          sessionId: null,
          createdAt: NOW,
        },
      ]),
    );
    const store = slowStorage(data);
    revocationLedger.reset(store);
    void revocationLedger.bind(USER, null);
    const api = ownerApi();
    await renderSection(api);
    await screen.findByTestId("device-status-battery");
    await store.release();
    await settle();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("consentimento desligado: o registro ficar pronto não retoma", async () => {
    consent(false);
    const store = slowStorage();
    revocationLedger.reset(store);
    void revocationLedger.bind(USER, null);
    const api = ownerApi();
    await renderSection(api);
    await screen.findByTestId("device-status-battery");
    await store.release();
    await settle();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("falha de leitura do armazenamento durante o carregamento: não retoma", async () => {
    consent(true);
    const store = slowStorage();
    store.failRead = true;
    revocationLedger.reset(store);
    void revocationLedger.bind(USER, null);
    const api = ownerApi();
    await renderSection(api);
    await screen.findByTestId("device-status-battery");
    await store.release();
    await settle();
    expect(revocationLedger.readFailed).toBe(true);
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("registro carregado para OUTRA conta: não retoma", async () => {
    consent(true);
    const store = slowStorage();
    revocationLedger.reset(store);
    void revocationLedger.bind(USER, null);
    const api = ownerApi();
    await renderSection(api);
    await screen.findByTestId("device-status-battery");
    void revocationLedger.bind("user-2", null); // troca de conta no meio da leitura
    await store.release();
    await settle();
    expect(revocationLedger.isReady()).toBe(true);
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("tela desmontada antes de o registro ficar pronto: não retoma", async () => {
    consent(true);
    const store = slowStorage();
    revocationLedger.reset(store);
    void revocationLedger.bind(USER, null);
    const api = ownerApi();
    const rendered = await renderSection(api);
    await screen.findByTestId("device-status-battery");
    await rendered.unmount();
    await store.release();
    await settle();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });
});

describe("DeviceStatusSection — última localização acompanha a localização ao vivo", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW));
    resetDeviceStatusRegistry();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  // Bateria desligada: só a localização ao vivo produz eventos.
  const noBattery = (lastLocationAt: string) =>
    view({ status: "UNAVAILABLE", battery: null, lastCommunicationAt: null, lastLocationAt });

  for (const kind of ["alert", "journey"] as const) {
    it(`(Codex P2) ${kind === "alert" ? "SOS" : "Trajeto Seguro"}: horário da localização atualiza sem telemetria de bateria`, async () => {
      const id = kind === "alert" ? "alert-1" : "journey-1";
      const getDeviceStatus = jest
        .fn()
        .mockResolvedValueOnce(noBattery("2026-12-24T11:58:00.000Z"))
        .mockResolvedValue(noBattery("2026-12-24T12:00:25.000Z"));
      const api = createMockApi({ getDeviceStatus });
      const realtime = createMockRealtime();
      await renderSection(api, { kind, activityId: id, isOwner: false }, realtime);
      expect(await screen.findByTestId("device-status-location")).toHaveTextContent(
        new RegExp(formatTime("2026-12-24T11:58:00.000Z")),
      );

      await act(async () => {
        jest.advanceTimersByTime(30_000);
        realtime.emit(locationEvent(kind, id, "loc-1"));
      });
      await waitFor(() =>
        expect(screen.getByTestId("device-status-location")).toHaveTextContent(
          new RegExp(formatTime("2026-12-24T12:00:25.000Z")),
        ),
      );
      expect(getDeviceStatus).toHaveBeenCalledTimes(2);
    });
  }

  it("eventos de localização em sequência são agrupados; outra consulta já cobre a pendente", async () => {
    const getDeviceStatus = jest.fn(async () => noBattery("2026-12-24T11:58:00.000Z"));
    const api = createMockApi({ getDeviceStatus });
    const realtime = createMockRealtime();
    await renderSection(api, { isOwner: false }, realtime);
    await screen.findByTestId("device-status-location");
    expect(getDeviceStatus).toHaveBeenCalledTimes(1);

    // Logo depois da abertura: agrupa e consulta uma vez só, mais tarde.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        jest.advanceTimersByTime(1_000);
        realtime.emit(locationEvent("alert", "alert-1", `loc-${i}`));
      });
    }
    expect(getDeviceStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(15_000);
    });
    expect(getDeviceStatus).toHaveBeenCalledTimes(2);

    // Pendente coberta por uma consulta de outro motivo: não repete.
    await act(async () => {
      jest.advanceTimersByTime(2_000);
      realtime.emit(locationEvent("alert", "alert-1", "loc-9"));
    });
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "ACTIVITY_DEVICE_STATUS_UPDATED",
        eventId: "e-1",
        occurredAt: NOW,
        data: { alertId: "alert-1", groupId: "g-1" },
      });
    });
    expect(getDeviceStatus).toHaveBeenCalledTimes(3);
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(getDeviceStatus).toHaveBeenCalledTimes(3);

    // Localização de outra atividade: ignorada.
    await act(async () => {
      realtime.emit(locationEvent("alert", "alert-2", "loc-x"));
      realtime.emit(locationEvent("journey", "alert-1", "loc-y"));
      jest.advanceTimersByTime(60_000);
    });
    expect(getDeviceStatus).toHaveBeenCalledTimes(3);
  });

  it("desmontar com consulta de localização agendada: nada é consultado depois", async () => {
    const getDeviceStatus = jest.fn(async () => noBattery("2026-12-24T11:58:00.000Z"));
    const api = createMockApi({ getDeviceStatus });
    const realtime = createMockRealtime();
    const rendered = await renderSection(api, { isOwner: false }, realtime);
    await screen.findByTestId("device-status-location");
    await act(async () => {
      realtime.emit(locationEvent("alert", "alert-1", "loc-1"));
    });
    await rendered.unmount();
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(getDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("seção oculta (sem acesso ou recurso indisponível): localização não gera consultas", async () => {
    const getDeviceStatus = jest.fn(async () => {
      throw new ApiError("ALERT_NOT_FOUND", "x", 404);
    });
    const api = createMockApi({ getDeviceStatus });
    const realtime = createMockRealtime();
    await renderSection(api, { isOwner: false }, realtime);
    await settle();
    expect(screen.queryByTestId("device-status")).toBeNull();
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        jest.advanceTimersByTime(20_000);
        realtime.emit(locationEvent("alert", "alert-1", `loc-${i}`));
      });
    }
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(getDeviceStatus).toHaveBeenCalledTimes(1);
  });
});
