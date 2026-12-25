import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { ApiError, type DeviceStatusStart, type DeviceStatusView } from "../../lib/api";
import { createMockApi, createMockRealtime, renderWithAuth } from "../../test-utils/renderWithAuth";
import {
  getDeviceStatusController,
  reconcileRevocations,
  resetDeviceStatusRegistry,
  revokeAllDeviceStatusForThisDevice,
} from "../../device-status/DeviceStatusController";
import {
  ledgerSlotKeyFor,
  revocationLedger,
  type LedgerStorage,
} from "../../device-status/revocation-ledger";
import { DeviceStatusSection } from "../DeviceStatusSection";

/**
 * Consentimento × revogação na retomada automática (Codex P1). A retomada só
 * RESTAURA um compartilhamento ainda ativo e autorizado; nunca reaproveita
 * uma leitura anterior à revogação nem cria um compartilhamento novo. Criar
 * de novo exige toque explícito.
 */

const NOW = "2026-12-24T12:00:00.000Z";
const USER = "user-1";
const SHARE = "0f0f0f0f-0000-4000-8000-000000000001";
const NEW_SHARE = "0f0f0f0f-0000-4000-8000-000000000002";

function view(shareId: string | null): DeviceStatusView {
  return {
    status: "RECENT",
    battery: { level: 78, band: "NORMAL", chargingState: "NOT_CHARGING" },
    lastCommunicationAt: "2026-12-24T11:59:42.000Z",
    lastLocationAt: null,
    serverNow: NOW,
    params: { staleAfterSeconds: 120, lowBatteryPercent: 20, criticalBatteryPercent: 10 },
    viewer: { isOwner: true, shareId, lastSequence: shareId ? 1 : null, otherSourceActive: false },
  };
}

function startFor(shareId: string): DeviceStatusStart {
  return {
    shareId,
    lastSequence: 1,
    serverNow: NOW,
    params: {
      updateIntervalSeconds: 30,
      minIntervalSeconds: 10,
      staleAfterSeconds: 120,
      maxSampleAgeSeconds: 60,
    },
  };
}

/**
 * Servidor simulado: `restoreShareId` só devolve o compartilhamento se ele
 * ainda estiver ativo; sem ele, cria (ou devolve o ativo da sessão).
 */
function serverApi(initialActive: string | null) {
  const server = { active: initialActive };
  const api = createMockApi({
    getDeviceStatus: jest.fn(async () => view(server.active)),
    startDeviceStatus: jest.fn(
      async (_kind: string, _id: string, _replace?: boolean, restoreShareId?: string) => {
        if (restoreShareId !== undefined) {
          if (server.active !== restoreShareId) {
            throw new ApiError("DEVICE_STATUS_NOT_RESTORABLE", "x", 409);
          }
          return startFor(restoreShareId);
        }
        server.active = server.active ?? NEW_SHARE;
        return startFor(server.active);
      },
    ),
    sendDeviceStatus: jest.fn(async () => ({
      result: "ACCEPTED" as const,
      receivedAt: NOW,
      serverNow: NOW,
    })),
    stopDeviceStatus: jest.fn(async () => {
      server.active = null;
      return { changed: true };
    }),
    stopDeviceStatusForThisDevice: jest.fn(async () => {
      server.active = null;
      return { stopped: 1 };
    }),
    revokeDeviceStatusShares: jest.fn(async (input: { shareIds: string[] }) => {
      server.active = null;
      return {
        stopped: input.shareIds.length,
        results: input.shareIds.map((shareId) => ({ shareId, outcome: "STOPPED" as const })),
      };
    }),
  });
  return { api, server };
}

function memoryStorage(data = new Map<string, string>()): LedgerStorage {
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

function pendingRevocationStorage(): LedgerStorage {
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
  return memoryStorage(data);
}

function consentOn() {
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation(async (key: string) =>
      key === `safecircle.deviceStatus.${USER}` ? "1" : null,
    );
}

function renderSection(api: ReturnType<typeof createMockApi>, realtime = createMockRealtime()) {
  return renderWithAuth(
    <DeviceStatusSection kind="alert" activityId="alert-1" isOwner activityOpen />,
    { api, realtime },
  );
}

async function settle() {
  for (let i = 0; i < 30; i += 1) await act(async () => undefined);
}

/** Chamadas que CRIARIAM um compartilhamento (sem `restoreShareId`). */
function creatingStarts(api: ReturnType<typeof createMockApi>): number {
  return (api.startDeviceStatus as jest.Mock).mock.calls.filter((call) => call[3] === undefined)
    .length;
}

describe("Retomada automática × revogação (Codex P1)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW));
    resetDeviceStatusRegistry();
    consentOn();
  });
  afterEach(() => {
    resetDeviceStatusRegistry();
    jest.useRealTimers();
  });
  afterAll(() => {
    jest.mocked(SecureStore.getItemAsync).mockReset();
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
  });

  it("(Codex P1) GET antigo antes da confirmação: confirmar a revogação não reativa nem cria", async () => {
    revocationLedger.reset(pendingRevocationStorage());
    await revocationLedger.bind(USER, null);
    const { api } = serverApi(SHARE); // servidor ainda não sabe da revogação
    await renderSection(api);
    await screen.findByTestId("device-status-battery");
    await settle();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();

    // Conexão volta: a revogação é confirmada e sai do registro.
    await act(async () => {
      await reconcileRevocations(api);
    });
    expect(revocationLedger.list()).toEqual([]);
    await settle();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
    expect(getDeviceStatusController("alert", "alert-1", api).getSnapshot().state).not.toBe(
      "ACTIVE",
    );
  });

  it("GET atrasado (lido antes) chegando depois de desligar o aparelho inteiro: não retoma", async () => {
    revocationLedger.reset(memoryStorage());
    await revocationLedger.bind(USER, null);
    const { api, server } = serverApi(SHARE);
    let deliver: (value: DeviceStatusView) => void = () => undefined;
    (api.getDeviceStatus as jest.Mock).mockImplementationOnce(
      () => new Promise<DeviceStatusView>((resolve) => (deliver = resolve)),
    );
    await renderSection(api);
    await settle();

    // A pessoa desliga "Bateria e conexão": revogação gravada e confirmada.
    await act(async () => {
      await revokeAllDeviceStatusForThisDevice(api);
    });
    expect(server.active).toBeNull();
    expect(revocationLedger.list()).toEqual([]);

    await act(async () => deliver(view(SHARE))); // leitura de antes da revogação
    await settle();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("revogação nesta tela seguida de reconexão: nada volta sozinho", async () => {
    revocationLedger.reset(memoryStorage());
    await revocationLedger.bind(USER, null);
    const { api } = serverApi(SHARE);
    const realtime = createMockRealtime();
    await renderSection(api, realtime);
    await waitFor(() => expect(api.startDeviceStatus).toHaveBeenCalledTimes(1)); // restaura
    expect((api.startDeviceStatus as jest.Mock).mock.calls[0]?.[3]).toBe(SHARE);

    (api.stopDeviceStatus as jest.Mock).mockRejectedValueOnce(
      new ApiError("NETWORK", "offline", 0),
    );
    await fireEvent.press(await screen.findByTestId("device-status-stop"));
    await settle();
    expect(revocationLedger.hasShareRevocation(SHARE)).toBe(true);
    await act(async () => {
      await reconcileRevocations(api);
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
    expect(creatingStarts(api)).toBe(0);
  });

  it("reinício depois da revogação: leitura ainda diz ativo, mas a restauração recusa — nada é criado", async () => {
    revocationLedger.reset(memoryStorage());
    await revocationLedger.bind(USER, null);
    const { api, server } = serverApi(SHARE);
    (api.getDeviceStatus as jest.Mock).mockImplementationOnce(async () => {
      const stale = view(SHARE);
      server.active = null; // revogado entre a leitura e a restauração
      return stale;
    });
    await renderSection(api);
    await waitFor(() => expect(api.startDeviceStatus).toHaveBeenCalledTimes(1));
    await settle();
    expect(creatingStarts(api)).toBe(0);
    expect(server.active).toBeNull();
    const controller = getDeviceStatusController("alert", "alert-1", api);
    expect(controller.getSnapshot().state).toBe("IDLE");

    // Criar de novo só com toque explícito.
    await fireEvent.press(await screen.findByTestId("device-status-start"));
    await waitFor(() => expect(controller.getSnapshot().state).toBe("ACTIVE"));
    expect(creatingStarts(api)).toBe(1);
    expect(server.active).toBe(NEW_SHARE);
  });

  it("troca de conta com a leitura pendente: não retoma", async () => {
    revocationLedger.reset(memoryStorage());
    await revocationLedger.bind(USER, null);
    const { api } = serverApi(SHARE);
    let deliver: (value: DeviceStatusView) => void = () => undefined;
    (api.getDeviceStatus as jest.Mock).mockImplementationOnce(
      () => new Promise<DeviceStatusView>((resolve) => (deliver = resolve)),
    );
    await renderSection(api);
    await act(async () => {
      await revocationLedger.bind("user-2", null);
    });
    await act(async () => deliver(view(SHARE)));
    await settle();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });
});
