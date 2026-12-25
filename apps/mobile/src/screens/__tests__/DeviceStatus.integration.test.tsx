import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { AuthenticatedHomeScreen } from "../AuthenticatedHomeScreen";
import { DiscreetSosSettingsScreen } from "../discreet-sos/DiscreetSosSettingsScreen";
import { NewJourneyScreen } from "../journeys/NewJourneyScreen";
import { JourneyDetailsScreen } from "../journeys/JourneyDetailsScreen";
import { AlertDetailsScreen } from "../alerts/AlertDetailsScreen";
import { DISCREET_COUNTDOWN_MS } from "../../components/DiscreetSosTrigger";
import { DEFAULT_HOLD_DURATION_MS } from "../../components/useHoldGesture";
import { resetDeviceStatusRegistry } from "../../device-status/DeviceStatusController";
import { revocationLedger } from "../../device-status/revocation-ledger";
import {
  ApiError,
  type DeviceStatusStart,
  type DeviceStatusView,
  type GroupSummary,
  type SafeJourney,
} from "../../lib/api";
import { captureInitialLocation } from "../../lib/location";
import {
  createMockApi,
  createMockNav,
  makeAlert,
  renderWithAuth,
  testUser,
} from "../../test-utils/renderWithAuth";

/**
 * Status de bateria (ADR 0020) no fluxo real das telas: o SOS nunca espera,
 * nunca falha por causa da telemetria, e o treino nunca envia nada.
 */

jest.mock("../../lib/location", () => ({
  captureInitialLocation: jest.fn(async () => null),
}));

const mockedGetItem = jest.mocked(SecureStore.getItemAsync);
const familia: GroupSummary = {
  id: "group-1",
  name: "Família",
  role: "OWNER",
  memberCount: 3,
  createdAt: "2026-09-01T00:00:00.000Z",
};

function preferences({ discreet, deviceStatus }: { discreet: boolean; deviceStatus: boolean }) {
  mockedGetItem.mockImplementation(async (key: string) => {
    if (discreet && key === `safecircle.discreetSos.${testUser.id}`) return "1";
    if (deviceStatus && key === `safecircle.deviceStatus.${testUser.id}`) return "1";
    return null;
  });
}

const START: DeviceStatusStart = {
  shareId: "share-1",
  lastSequence: 0,
  serverNow: new Date().toISOString(),
  params: {
    updateIntervalSeconds: 30,
    minIntervalSeconds: 10,
    staleAfterSeconds: 120,
    maxSampleAgeSeconds: 60,
  },
};

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

describe("Status de bateria nos fluxos de SOS e trajeto", () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    resetDeviceStatusRegistry();
    jest.mocked(captureInitialLocation).mockResolvedValue(null);
    // Como no app: o ciclo de vida vincula o registro à conta logada no login.
    revocationLedger.reset({
      getItem: async () => null,
      setItem: async () => undefined,
      deleteItem: async () => undefined,
    });
    await revocationLedger.bind(testUser.id, null);
  });
  afterEach(() => {
    resetDeviceStatusRegistry();
    jest.useRealTimers();
    mockedGetItem.mockReset();
    mockedGetItem.mockResolvedValue(null);
  });

  it("(1/22) SOS convencional: navega na hora mesmo com a ativação de bateria travada", async () => {
    preferences({ discreet: false, deviceStatus: true });
    const created = makeAlert({ id: "alert-n" });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createAlert: jest.fn(async () => created),
      // Nunca responde: o SOS não pode depender disto.
      startDeviceStatus: jest.fn(() => new Promise<DeviceStatusStart>(() => undefined)),
    });
    const nav = createMockNav();
    await renderWithAuth(<AuthenticatedHomeScreen nav={nav} />, { api });

    await fireEvent(await screen.findByTestId("sos-button"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await waitFor(() =>
      expect(nav.navigate).toHaveBeenCalledWith({
        name: "alertDetails",
        alertId: "alert-n",
        justActivated: true,
      }),
    );
    await waitFor(() =>
      expect(api.startDeviceStatus).toHaveBeenCalledWith("alert", "alert-n", false),
    );
    // A criação do alerta foi feita antes e sem nada de bateria no corpo.
    expect(api.createAlert.mock.calls[0]?.[0]).toEqual({ groupId: "group-1", location: null });
  });

  it("(2) SOS discreto com consentimento prévio: mesmo gesto, nada novo na tela, bateria começa", async () => {
    preferences({ discreet: true, deviceStatus: true });
    const created = makeAlert({ id: "alert-d", activationMode: "DISCREET" });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createAlert: jest.fn(async () => created),
      startDeviceStatus: jest.fn(async () => START),
      sendDeviceStatus: jest.fn(async () => ({
        result: "ACCEPTED" as const,
        receivedAt: null,
        serverNow: START.serverNow,
      })),
    });
    const nav = createMockNav();
    await renderWithAuth(<AuthenticatedHomeScreen nav={nav} />, { api });
    const area = await screen.findByTestId("discreet-sos");
    jest.mocked(api.listAlerts).mockResolvedValue([created]);

    await fireEvent(area, "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await advance(DISCREET_COUNTDOWN_MS);

    expect(await screen.findByText("Solicitação enviada.")).toBeOnTheScreen();
    await waitFor(() =>
      expect(api.startDeviceStatus).toHaveBeenCalledWith("alert", "alert-d", false),
    );
    await waitFor(() => expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1));
    expect(nav.navigate).not.toHaveBeenCalled();
    // O cartão neutro continua neutro: nada de bateria, compartilhamento ou modo.
    const card = screen.getByTestId("discreet-active-card");
    expect(within(card).queryByText(/bateria|compartilh|discreto|conexão/i)).not.toBeOnTheScreen();
    // Os únicos textos assim na Home são as entradas de menu que já existiam.
    expect(screen.getAllByText(/bateria/i).map((node) => node.props.children)).toEqual([
      "Bateria e conexão",
    ]);
  });

  it("(22) falha da telemetria não muda o resultado do SOS discreto", async () => {
    preferences({ discreet: true, deviceStatus: true });
    const created = makeAlert({ id: "alert-d", activationMode: "DISCREET" });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createAlert: jest.fn(async () => created),
      startDeviceStatus: jest.fn(async () => {
        throw new ApiError("INTERNAL_ERROR", "falhou", 500);
      }),
    });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });
    const area = await screen.findByTestId("discreet-sos");
    jest.mocked(api.listAlerts).mockResolvedValue([created]);
    await fireEvent(area, "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await advance(DISCREET_COUNTDOWN_MS);
    expect(await screen.findByText("Solicitação enviada.")).toBeOnTheScreen();
    expect(screen.queryByRole("alert")).not.toBeOnTheScreen();
  });

  it("(5) sem consentimento: SOS sai normalmente e nada de bateria é chamado", async () => {
    preferences({ discreet: false, deviceStatus: false });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createAlert: jest.fn(async () => makeAlert({ id: "alert-x" })),
    });
    const nav = createMockNav();
    await renderWithAuth(<AuthenticatedHomeScreen nav={nav} />, { api });
    await fireEvent(await screen.findByTestId("sos-button"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await waitFor(() => expect(nav.navigate).toHaveBeenCalled());
    await advance(60_000);
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
    expect(api.sendDeviceStatus).not.toHaveBeenCalled();
  });

  it("(3) treino do gesto com consentimento ligado: nada é enviado", async () => {
    preferences({ discreet: true, deviceStatus: true });
    const api = createMockApi();
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, { api });
    await fireEvent(await screen.findByTestId("discreet-sos-practice"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await advance(DISCREET_COUNTDOWN_MS);
    await advance(60_000);
    expect(screen.getByText("Teste concluído. Nada foi enviado.")).toBeOnTheScreen();
    expect(api.createAlert).not.toHaveBeenCalled();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
    expect(api.sendDeviceStatus).not.toHaveBeenCalled();
  });

  it("(4) Trajeto Seguro com consentimento: começa depois que o servidor criou o trajeto", async () => {
    preferences({ discreet: false, deviceStatus: true });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest.fn(async () => ({
        id: "journey-1",
        groupId: "group-1",
        groupName: "Família",
        user: { id: testUser.id, name: testUser.name },
        status: "ACTIVE" as const,
        destinationLabel: null,
        expectedArrivalAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        liveLocationEnabled: false,
        startedAt: new Date().toISOString(),
        arrivedAt: null,
        cancelledAt: null,
        overdueAt: null,
        createdAt: new Date().toISOString(),
      })),
      startDeviceStatus: jest.fn(async () => START),
      sendDeviceStatus: jest.fn(async () => ({
        result: "ACCEPTED" as const,
        receivedAt: null,
        serverNow: START.serverNow,
      })),
    });
    const nav = createMockNav();
    await renderWithAuth(<NewJourneyScreen nav={nav} />, { api });
    await fireEvent.press(await screen.findByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() =>
      expect(nav.replace).toHaveBeenCalledWith({ name: "journeyDetails", journeyId: "journey-1" }),
    );
    await waitFor(() =>
      expect(api.startDeviceStatus).toHaveBeenCalledWith("journey", "journey-1", false),
    );
  });

  it("seção integrada aos detalhes do SOS e do trajeto, para membros do grupo", async () => {
    jest.useRealTimers();
    const statusView: DeviceStatusView = {
      status: "RECENT",
      battery: { level: 64, band: "NORMAL", chargingState: "CHARGING" },
      lastCommunicationAt: new Date().toISOString(),
      lastLocationAt: null,
      serverNow: new Date().toISOString(),
      params: { staleAfterSeconds: 120, lowBatteryPercent: 20, criticalBatteryPercent: 10 },
      viewer: { isOwner: false, shareId: null, lastSequence: null, otherSourceActive: false },
    };
    const otherCreator = { id: "user-2", name: "Ana" };
    const journey: SafeJourney = {
      id: "journey-2",
      groupId: "group-1",
      groupName: "Família",
      user: otherCreator,
      status: "ACTIVE",
      destinationLabel: null,
      expectedArrivalAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      liveLocationEnabled: false,
      startedAt: new Date().toISOString(),
      arrivedAt: null,
      cancelledAt: null,
      overdueAt: null,
      createdAt: new Date().toISOString(),
    };
    const api = createMockApi({
      getAlert: jest.fn(async () => makeAlert({ createdBy: otherCreator })),
      getJourney: jest.fn(async () => journey),
      getDeviceStatus: jest.fn(async () => statusView),
    });
    const alertView = await renderWithAuth(
      <AlertDetailsScreen nav={createMockNav()} alertId="alert-1" />,
      { api },
    );
    expect(await screen.findByTestId("device-status-battery")).toHaveTextContent("Bateria: 64%");
    expect(api.getDeviceStatus).toHaveBeenCalledWith("alert", "alert-1");
    // Membro que não é o dono não vê controle de compartilhamento.
    expect(screen.queryByTestId("device-status-start")).not.toBeOnTheScreen();
    await alertView.unmount();

    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-2" />, {
      api,
    });
    expect(await screen.findByTestId("device-status-battery")).toHaveTextContent("Bateria: 64%");
    expect(api.getDeviceStatus).toHaveBeenCalledWith("journey", "journey-2");
  });

  it("(15) revogação pendente sem rede e armazenamento falhando: SOS normal e discreto seguem iguais", async () => {
    preferences({ discreet: true, deviceStatus: true });
    const failing = {
      getItem: async () => {
        throw new Error("leitura falhou");
      },
      setItem: async () => {
        throw new Error("escrita falhou");
      },
      deleteItem: async () => {
        throw new Error("escrita falhou");
      },
    };
    revocationLedger.reset(failing);
    await revocationLedger.bind(testUser.id, null);
    await revocationLedger.add({
      type: "device",
      sessionId: null,
      startedBefore: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    });
    const normal = makeAlert({ id: "alert-n2" });
    const discreet = makeAlert({ id: "alert-d2", activationMode: "DISCREET" });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createAlert: jest.fn().mockResolvedValueOnce(normal).mockResolvedValueOnce(discreet),
      stopDeviceStatusForThisDevice: jest.fn(async () => {
        throw new ApiError("NETWORK", "offline", 0);
      }),
    });
    const nav = createMockNav();
    const view = await renderWithAuth(<AuthenticatedHomeScreen nav={nav} />, { api });

    await fireEvent(await screen.findByTestId("sos-button"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await waitFor(() =>
      expect(nav.navigate).toHaveBeenCalledWith({
        name: "alertDetails",
        alertId: "alert-n2",
        justActivated: true,
      }),
    );
    await view.unmount();

    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });
    const area = await screen.findByTestId("discreet-sos");
    jest.mocked(api.listAlerts).mockResolvedValue([discreet]);
    await fireEvent(area, "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await advance(DISCREET_COUNTDOWN_MS);
    expect(await screen.findByText("Solicitação enviada.")).toBeOnTheScreen();
    expect(api.createAlert).toHaveBeenCalledTimes(2);
    // A bateria não começa enquanto a revogação do aparelho não for confirmada.
    await advance(60_000);
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });
});
