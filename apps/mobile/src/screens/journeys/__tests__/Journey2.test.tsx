import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import {
  ApiError,
  type GroupSummary,
  type JourneyRoute,
  type LiveLocationPoint,
  type LiveLocationState,
  type SafeJourney,
} from "../../../lib/api";
import { noteServerDate, resetServerClock } from "../../../lib/server-clock";
import { createMockApi, createMockNav, renderWithAuth } from "../../../test-utils/renderWithAuth";
import { layoutLiveLocationMap } from "../../../test-utils/liveLocationMap";
import { JourneyLiveLocationSection } from "../../../components/JourneyLiveLocationSection";
import { NewJourneyScreen } from "../NewJourneyScreen";

jest.mock("../../../lib/maps", () => ({
  isNativeMapAvailable: jest.fn(() => true),
  externalMapUrl: () => "geo:0,0",
}));

/**
 * Trajeto Seguro 2.0 (missão 05.03): meio de transporte opcional, rota
 * percorrida no mapa e indicadores compactos. Coordenadas SINTÉTICAS.
 */
const familia: GroupSummary = {
  id: "group-1",
  name: "Família",
  role: "OWNER",
  memberCount: 3,
  createdAt: "2026-09-01T00:00:00.000Z",
};

function journey(overrides: Partial<SafeJourney> = {}): SafeJourney {
  const now = Date.now();
  return {
    id: "journey-1",
    groupId: "group-1",
    groupName: "Família",
    user: { id: "user-2", name: "Bia Lima" },
    status: "ACTIVE",
    destinationLabel: "Casa",
    expectedArrivalAt: new Date(now + 30 * 60_000).toISOString(),
    liveLocationEnabled: true,
    startedAt: new Date(now - 12 * 60_000).toISOString(),
    arrivedAt: null,
    cancelledAt: null,
    overdueAt: null,
    createdAt: new Date(now - 12 * 60_000).toISOString(),
    transportMode: "BICYCLE",
    ...overrides,
  };
}

function point(secondsAgo: number, extra: Partial<LiveLocationPoint> = {}): LiveLocationPoint {
  const at = new Date(Date.now() - secondsAgo * 1000).toISOString();
  return {
    latitude: -30.5,
    longitude: -40.5,
    accuracy: 9,
    altitude: null,
    heading: 90,
    speed: 5,
    capturedAt: at,
    receivedAt: at,
    ...extra,
  } as LiveLocationPoint;
}

const state = (latest: LiveLocationPoint | null): LiveLocationState =>
  ({ status: "ACTIVE", session: null, latest }) as unknown as LiveLocationState;

const route: JourneyRoute = {
  segments: [
    [
      { latitude: -30.51, longitude: -40.5, capturedAt: "2026-12-29T12:00:00.000Z" },
      { latitude: -30.505, longitude: -40.5, capturedAt: "2026-12-29T12:01:00.000Z" },
    ],
    [
      { latitude: -30.502, longitude: -40.5, capturedAt: "2026-12-29T12:05:00.000Z" },
      { latitude: -30.5, longitude: -40.5, capturedAt: "2026-12-29T12:06:00.000Z" },
    ],
  ],
  start: { latitude: -30.51, longitude: -40.5, capturedAt: "2026-12-29T12:00:00.000Z" },
  distanceMeters: 3240,
  gaps: 1,
  pointCount: 40,
  truncated: false,
};

describe("Trajeto Seguro 2.0 — acompanhamento", () => {
  it("mapa com a rota em trechos (sem ligar a interrupção) e início em destaque", async () => {
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => state(point(3))),
      getJourneyLiveLocationHistory: jest.fn(async () => ({
        sessionId: "s",
        points: [point(13, { speed: 5 }), point(8, { speed: 5 }), point(3, { speed: 5 })],
      })),
      getJourneyRoute: jest.fn(async () => route),
    });
    await renderWithAuth(<JourneyLiveLocationSection journey={journey()} isOwner={false} />, {
      api,
    });
    await layoutLiveLocationMap();
    await waitFor(() => expect(screen.getByTestId("live-location-route-1")).toBeOnTheScreen());
    expect(screen.getByTestId("live-location-route-0")).toBeOnTheScreen();
    expect(screen.getByTestId("live-location-route-start")).toBeOnTheScreen();
    // Com rota, a trilha crua (sem filtro) não é desenhada por baixo (Codex P2).
    expect(screen.queryByTestId("live-location-trail")).not.toBeOnTheScreen();

    // Indicadores compactos.
    expect(screen.getByTestId("journey-metric-speed-value")).toHaveTextContent("18 km/h");
    expect(screen.getByTestId("journey-metric-distance-value")).toHaveTextContent("3,2 km");
    expect(screen.getByTestId("journey-metric-distance")).toHaveTextContent(/aproximado/);
    expect(screen.getByTestId("journey-metric-elapsed-value")).toHaveTextContent("12 min");
    expect(screen.getByTestId("journey-metric-last-update-value")).toHaveTextContent("há 3 s");
    await fireEvent.press(screen.getByTestId("journey-metrics-more"));
    expect(screen.getByTestId("journey-metric-heading-value")).toHaveTextContent("Leste");
    expect(screen.getByTestId("journey-metrics-disclaimer")).toBeOnTheScreen();
    // Quem acompanha não recebe o aviso de direção (é para quem compartilha).
    expect(screen.queryByTestId("journey-driver-note")).not.toBeOnTheScreen();
  });

  it("posição desatualizada: velocidade e direção desconhecidas, nunca a última medida", async () => {
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => state(point(180, { speed: 20 }))),
      getJourneyLiveLocationHistory: jest.fn(async () => ({
        sessionId: "s",
        points: [point(180, { speed: 20 })],
      })),
      getJourneyRoute: jest.fn(async () => route),
    });
    await renderWithAuth(<JourneyLiveLocationSection journey={journey()} isOwner={false} />, {
      api,
    });
    await layoutLiveLocationMap();
    await waitFor(() =>
      expect(screen.getByTestId("journey-metric-speed-value")).toHaveTextContent("—"),
    );
    expect(screen.getByText("Sem atualização recente")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("journey-metrics-more"));
    expect(screen.getByTestId("journey-metric-heading-value")).toHaveTextContent("—");
  });

  it("Codex P2: relógio do aparelho 15 min atrasado não muda o tempo de trajeto", async () => {
    // Servidor 15 min à frente do aparelho (cabeçalho Date de uma resposta).
    // (+1 s: o cabeçalho Date tem resolução de segundos e trunca para baixo.)
    noteServerDate(new Date(Date.now() + 15 * 60_000 + 1000).toUTCString());
    try {
      const skewedPoint = point(3);
      const shifted = {
        ...skewedPoint,
        capturedAt: new Date(Date.parse(skewedPoint.capturedAt) + 15 * 60_000).toISOString(),
        receivedAt: new Date(Date.parse(skewedPoint.receivedAt) + 15 * 60_000).toISOString(),
      };
      const started = journey();
      const serverJourney = {
        ...started,
        startedAt: new Date(Date.parse(started.startedAt) + 15 * 60_000).toISOString(),
      };
      const api = createMockApi({
        getJourneyLiveLocation: jest.fn(async () => state(shifted)),
        getJourneyLiveLocationHistory: jest.fn(async () => ({ sessionId: "s", points: [shifted] })),
        getJourneyRoute: jest.fn(async () => route),
      });
      await renderWithAuth(<JourneyLiveLocationSection journey={serverJourney} isOwner={false} />, {
        api,
      });
      await layoutLiveLocationMap();
      await waitFor(() =>
        expect(screen.getByTestId("journey-metric-elapsed-value")).toHaveTextContent("12 min"),
      );
      expect(screen.getByTestId("journey-metric-last-update-value")).toHaveTextContent(/há [34] s/);
    } finally {
      resetServerClock();
    }
  });

  it("Codex P2: rota parcial (trajeto longuíssimo) é avisada e não marca início falso", async () => {
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => state(point(3))),
      getJourneyLiveLocationHistory: jest.fn(async () => ({ sessionId: "s", points: [point(3)] })),
      getJourneyRoute: jest.fn(async () => ({ ...route, start: null, gaps: 0, truncated: true })),
    });
    await renderWithAuth(<JourneyLiveLocationSection journey={journey()} isOwner={false} />, {
      api,
    });
    await layoutLiveLocationMap();
    await waitFor(() =>
      expect(screen.getByTestId("journey-metric-distance")).toHaveTextContent(/parcial/),
    );
    expect(screen.queryByTestId("live-location-route-start")).not.toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("journey-metrics-more"));
    expect(screen.getByTestId("journey-metrics-partial")).toHaveTextContent(/parte mais recente/);
  });

  it("API anterior (rota 404): mapa com a trilha recente de sempre e distância '—'", async () => {
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => state(point(3))),
      getJourneyLiveLocationHistory: jest.fn(async () => ({
        sessionId: "s",
        points: [point(8), point(3)],
      })),
      getJourneyRoute: jest.fn(async () => {
        throw new ApiError("NOT_FOUND", "não encontrado", 404);
      }),
    });
    await renderWithAuth(<JourneyLiveLocationSection journey={journey()} isOwner={false} />, {
      api,
    });
    await layoutLiveLocationMap();
    await waitFor(() => expect(api.getJourneyRoute).toHaveBeenCalled());
    expect(screen.queryByTestId("live-location-route-0")).not.toBeOnTheScreen();
    expect(screen.getByTestId("live-location-trail")).toBeOnTheScreen();
    expect(screen.getByTestId("journey-metric-distance-value")).toHaveTextContent("—");
  });

  it("dono vê o aviso para não usar o celular dirigindo", async () => {
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => state(point(3))),
      getJourneyLiveLocationHistory: jest.fn(async () => ({ sessionId: "s", points: [] })),
    });
    await renderWithAuth(<JourneyLiveLocationSection journey={journey()} isOwner />, { api });
    expect(await screen.findByTestId("journey-driver-note")).toBeOnTheScreen();
  });
});

describe("Trajeto Seguro 2.0 — meio de transporte (opcional)", () => {
  function created(overrides: Partial<SafeJourney> = {}): SafeJourney {
    return journey({ id: "journey-9", ...overrides });
  }

  it("sem escolher nada: cria normalmente, sem enviar meio de transporte", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest.fn(async () => created({ transportMode: null })),
    });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    expect(api.createJourney.mock.calls[0]![0]).not.toHaveProperty("transportMode");
  });

  it("escolhe a bicicleta (com ícone), pode desmarcar e escolher outro", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest.fn(async () => created()),
    });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    const bike = await screen.findByTestId("journey-transport-BICYCLE");
    expect(bike).toHaveTextContent(/🚲/);
    await fireEvent.press(bike);
    expect(screen.getByRole("radio", { name: "Bicicleta" })).toBeSelected();
    await fireEvent.press(bike); // desmarca
    expect(screen.getByRole("radio", { name: "Bicicleta" })).not.toBeSelected();
    await fireEvent.press(screen.getByTestId("journey-transport-WALK"));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    expect(api.createJourney.mock.calls[0]![0]).toMatchObject({ transportMode: "WALK" });
  });
});
