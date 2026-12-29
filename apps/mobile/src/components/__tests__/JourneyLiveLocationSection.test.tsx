import * as Location from "expo-location";
import { noteServerDate, resetServerClock } from "../../lib/server-clock";
import * as TaskManager from "expo-task-manager";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as Maps from "react-native-maps";
import type { LiveLocationPoint, LiveLocationState, SafeJourney } from "../../lib/api";
import { LIVE_LOCATION_TASK } from "../../live-location/background-location";
import {
  resetLiveLocationRegistry,
  stopAllLiveLocation,
} from "../../live-location/LiveLocationController";
import { createMockApi, renderWithAuth, testUser } from "../../test-utils/renderWithAuth";
import { JourneyLiveLocationSection } from "../JourneyLiveLocationSection";
import {
  expectLiveLocationMarkerVisible,
  layoutLiveLocationMap,
} from "../../test-utils/liveLocationMap";

const NOW = new Date("2026-09-12T21:00:00.000Z");
const requestPermissions = jest.mocked(Location.requestForegroundPermissionsAsync);
const servicesEnabled = jest.mocked(Location.hasServicesEnabledAsync);
// Phase 13: o compartilhamento usa o stream do SO (serviço em primeiro plano),
// não mais o watcher de primeiro plano.
const startUpdates = jest.mocked(Location.startLocationUpdatesAsync);
type PermissionResponse = Awaited<ReturnType<typeof Location.getForegroundPermissionsAsync>>;
const granted = { status: "granted", canAskAgain: true } as PermissionResponse;

function point(secondsAgo: number): LiveLocationPoint {
  const at = new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
  return {
    latitude: -23,
    longitude: -46,
    accuracy: 12,
    altitude: null,
    heading: null,
    speed: null,
    capturedAt: at,
    receivedAt: at,
  };
}

function liveState(status: LiveLocationState["status"], latest: LiveLocationPoint | null) {
  return {
    status,
    sessionId: status === "INACTIVE" ? null : "session-1",
    startedAt: status === "INACTIVE" ? null : "2026-09-12T20:50:00.000Z",
    stoppedAt: null,
    latest,
  };
}

function journey(overrides: Partial<SafeJourney> = {}): SafeJourney {
  return {
    id: "journey-1",
    groupId: "group-1",
    groupName: "Família",
    user: { id: "user-2", name: "Maria" },
    status: "ACTIVE",
    destinationLabel: "Casa",
    expectedArrivalAt: new Date(NOW.getTime() + 20 * 60_000).toISOString(),
    liveLocationEnabled: true,
    startedAt: NOW.toISOString(),
    arrivedAt: null,
    cancelledAt: null,
    overdueAt: null,
    createdAt: NOW.toISOString(),
    ...overrides,
  };
}

describe("JourneyLiveLocationSection", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.clearAllMocks();
    resetLiveLocationRegistry();
    requestPermissions.mockResolvedValue(granted);
    servicesEnabled.mockResolvedValue(true);
    startUpdates.mockResolvedValue(undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("opt-in desligado: mostra que a localização não é compartilhada", async () => {
    const api = createMockApi();
    await renderWithAuth(
      <JourneyLiveLocationSection journey={journey({ liveLocationEnabled: false })} isOwner />,
      { api },
    );
    expect(
      await screen.findByText("Localização não compartilhada neste trajeto."),
    ).toBeOnTheScreen();
    expect(api.getJourneyLiveLocation).not.toHaveBeenCalled();
  });

  it("membro vê o mapa com a posição mais recente e a precisão", async () => {
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => liveState("ACTIVE", point(5))),
      getJourneyLiveLocationHistory: jest.fn(async () => ({
        sessionId: "session-1",
        points: [point(5)],
      })),
    });
    await renderWithAuth(<JourneyLiveLocationSection journey={journey()} isOwner={false} />, {
      api,
    });
    await layoutLiveLocationMap();
    expect(await screen.findByTestId("live-location-map")).toBeOnTheScreen();
    expect(screen.getByText("Ativa")).toBeOnTheScreen();
    // Trajeto Seguro 2.0: a precisão fica nos indicadores ("Mais indicadores").
    await fireEvent.press(screen.getByTestId("journey-metrics-more"));
    expect(screen.getByTestId("journey-metric-accuracy-value")).toHaveTextContent("± 12 m");
  });

  it("posição antiga é sinalizada como desatualizada", async () => {
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => liveState("ACTIVE", point(120))),
      getJourneyLiveLocationHistory: jest.fn(async () => ({
        sessionId: "session-1",
        points: [point(120)],
      })),
    });
    await renderWithAuth(<JourneyLiveLocationSection journey={journey()} isOwner={false} />, {
      api,
    });
    expect(await screen.findByText("Sem atualização recente")).toBeOnTheScreen();
  });

  it("dono ativa o compartilhamento (permissão + watcher + backend)", async () => {
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => liveState("INACTIVE", null)),
      getJourneyLiveLocationHistory: jest.fn(async () => ({ sessionId: null, points: [] })),
    });
    await renderWithAuth(
      <JourneyLiveLocationSection
        journey={journey({ user: { id: testUser.id, name: testUser.name } })}
        isOwner
      />,
      { api },
    );
    await fireEvent.press(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
    await waitFor(() => expect(api.startJourneyLiveLocation).toHaveBeenCalledWith("journey-1"));
    expect(startUpdates).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Ativa")).toBeOnTheScreen();
  });

  it("regressão RC: 1ª posição do dono aparece na mesma tela, sem remount e sem realtime", async () => {
    const stored: LiveLocationPoint[] = [];
    let status: LiveLocationState["status"] = "INACTIVE";
    const api = createMockApi({
      getJourneyLiveLocation: jest.fn(async () => liveState(status, stored.at(-1) ?? null)),
      getJourneyLiveLocationHistory: jest.fn(async () => ({
        sessionId: status === "INACTIVE" ? null : "session-1",
        points: [...stored],
      })),
      startJourneyLiveLocation: jest.fn(async () => {
        status = "ACTIVE";
        return {
          sessionId: "session-1",
          status: "ACTIVE" as const,
          startedAt: NOW.toISOString(),
          stoppedAt: null,
        };
      }),
      sendJourneyLiveLocation: jest.fn(async (_id: string, input) => {
        const p = { ...point(0), latitude: input.latitude, longitude: input.longitude };
        stored.push(p);
        return { sessionId: "session-1", point: p };
      }),
    });
    await renderWithAuth(
      <JourneyLiveLocationSection
        journey={journey({ user: { id: testUser.id, name: testUser.name } })}
        isOwner
      />,
      { api },
    );
    await fireEvent.press(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
    expect(await screen.findByText("Obtendo localização…")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-marker")).not.toBeOnTheScreen();

    const handler = (
      TaskManager as unknown as {
        __getTask: (
          name: string,
        ) => (body: { data?: { locations?: Location.LocationObject[] } }) => Promise<void>;
      }
    ).__getTask(LIVE_LOCATION_TASK);
    await act(async () =>
      handler({
        data: {
          locations: [
            {
              coords: {
                latitude: -23.55,
                longitude: -46.63,
                accuracy: 9,
                altitude: null,
                heading: null,
                speed: null,
                altitudeAccuracy: null,
              },
              timestamp: Date.now(),
            } as Location.LocationObject,
          ],
        },
      }),
    );

    await expectLiveLocationMarkerVisible();
    expect(screen.queryByText("Obtendo localização…")).not.toBeOnTheScreen();
    // Não basta o Marker na árvore: o mapa nativo ficou pronto e a câmera foi
    // aplicada DEPOIS do onMapReady, no ponto real (bugfix RC 2026-12-15).
    const map = (
      Maps as unknown as {
        __maps: {
          ready: boolean;
          camera: unknown;
          cameraCalls: { applied: boolean }[];
        }[];
      }
    ).__maps.at(-1)!;
    expect(map.ready).toBe(true);
    expect(map.cameraCalls.length).toBeGreaterThan(0);
    expect(map.cameraCalls.every((call) => call.applied)).toBe(true);
    expect(map.camera).toMatchObject({ latitude: -23.55, longitude: -46.63 });
    await act(async () => stopAllLiveLocation({ notifyBackend: false }));
  });

  it("Codex P2: ponto do próprio aparelho usa o relógio local (servidor 5 min à frente não o deixa 'desatualizado')", async () => {
    noteServerDate(new Date(Date.now() + 5 * 60_000).toUTCString());
    try {
      let status: LiveLocationState["status"] = "INACTIVE";
      const api = createMockApi({
        // A API ainda não devolveu o ponto novo: o que aparece é o do aparelho.
        getJourneyLiveLocation: jest.fn(async () => liveState(status, null)),
        getJourneyLiveLocationHistory: jest.fn(async () => ({
          sessionId: status === "INACTIVE" ? null : "session-1",
          points: [],
        })),
        startJourneyLiveLocation: jest.fn(async () => {
          status = "ACTIVE";
          return {
            sessionId: "session-1",
            status: "ACTIVE" as const,
            startedAt: NOW.toISOString(),
            stoppedAt: null,
          };
        }),
        sendJourneyLiveLocation: jest.fn(async (_id: string, input) => ({
          sessionId: "session-1",
          point: { ...point(0), latitude: input.latitude, longitude: input.longitude },
        })),
      });
      await renderWithAuth(
        <JourneyLiveLocationSection
          journey={journey({ user: { id: testUser.id, name: testUser.name } })}
          isOwner
        />,
        { api },
      );
      await fireEvent.press(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
      await screen.findByText("Obtendo localização…");
      const handler = (
        TaskManager as unknown as {
          __getTask: (
            name: string,
          ) => (body: { data?: { locations?: Location.LocationObject[] } }) => Promise<void>;
        }
      ).__getTask(LIVE_LOCATION_TASK);
      await act(async () =>
        handler({
          data: {
            locations: [
              {
                coords: {
                  latitude: -23.55,
                  longitude: -46.63,
                  accuracy: 9,
                  altitude: null,
                  heading: null,
                  speed: null,
                  altitudeAccuracy: null,
                },
                timestamp: Date.now(),
              } as Location.LocationObject,
            ],
          },
        }),
      );
      await expectLiveLocationMarkerVisible();
      expect(screen.getByTestId("journey-metric-last-update-value")).toHaveTextContent(
        /há [0-5] s/,
      );
      expect(screen.queryByText("Sem atualização recente")).not.toBeOnTheScreen();
      await act(async () => stopAllLiveLocation({ notifyBackend: false }));
    } finally {
      resetServerClock();
    }
  });
});
