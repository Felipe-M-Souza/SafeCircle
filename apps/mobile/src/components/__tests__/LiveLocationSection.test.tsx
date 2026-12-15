import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AuthContext } from "../../auth/AuthContext";
import * as Maps from "react-native-maps";
import { ApiError, type LiveLocationPoint, type LiveLocationState } from "../../lib/api";
import { LIVE_LOCATION_TASK } from "../../live-location/background-location";
import {
  resetLiveLocationRegistry,
  stopAllLiveLocation,
} from "../../live-location/LiveLocationController";
import { RealtimeContext } from "../../realtime/RealtimeProvider";
import {
  createAuthValue,
  createMockApi,
  createMockRealtime,
  makeAlert,
  renderWithAuth,
  testUser,
} from "../../test-utils/renderWithAuth";
import { LiveLocationSection } from "../LiveLocationSection";

const NOW = new Date("2026-09-11T20:10:00.000Z");
const getPermissions = jest.mocked(Location.getForegroundPermissionsAsync);
const requestPermissions = jest.mocked(Location.requestForegroundPermissionsAsync);
const servicesEnabled = jest.mocked(Location.hasServicesEnabledAsync);
// Phase 13: o compartilhamento usa o stream do SO (serviço em primeiro plano),
// não mais o watcher de primeiro plano.
const startUpdates = jest.mocked(Location.startLocationUpdatesAsync);

type PermissionResponse = Awaited<ReturnType<typeof Location.getForegroundPermissionsAsync>>;
const granted = { status: "granted", canAskAgain: true } as PermissionResponse;
const denied = { status: "denied", canAskAgain: true } as PermissionResponse;

// Coordenadas SINTÉTICAS.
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

function liveState(
  status: LiveLocationState["status"],
  latest: LiveLocationPoint | null,
): LiveLocationState {
  return {
    status,
    sessionId: status === "INACTIVE" ? null : "session-1",
    startedAt: status === "INACTIVE" ? null : "2026-09-11T20:00:00.000Z",
    stoppedAt: status === "STOPPED" ? "2026-09-11T20:09:00.000Z" : null,
    latest,
  };
}

const inactive = liveState("INACTIVE", null);
const creatorAlert = () => makeAlert(); // criado pelo testUser
const memberAlert = () => makeAlert({ createdBy: { id: "user-creator", name: "Felipe" } });

describe("LiveLocationSection", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.clearAllMocks();
    resetLiveLocationRegistry();
    getPermissions.mockResolvedValue(granted);
    requestPermissions.mockResolvedValue(granted);
    servicesEnabled.mockResolvedValue(true);
    startUpdates.mockResolvedValue(undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  describe("criador — opt-in", () => {
    it("mostra a CTA, exige consentimento explícito e inicia a sessão ao confirmar", async () => {
      const api = createMockApi({
        getLiveLocation: jest.fn(async () => inactive),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: null, points: [] })),
        startLiveLocation: jest.fn(async () => ({
          sessionId: "session-1",
          status: "ACTIVE" as const,
          startedAt: NOW.toISOString(),
          stoppedAt: null,
        })),
      });
      await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });

      expect(await screen.findByText("Localização ao vivo")).toBeOnTheScreen();
      expect(
        screen.getByText("Compartilhe sua posição enquanto este alerta estiver ativo."),
      ).toBeOnTheScreen();
      await fireEvent.press(screen.getByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
      expect(api.startLiveLocation).not.toHaveBeenCalled();
      expect(
        screen.getByText(/Sua localização será compartilhada apenas com os membros/),
      ).toBeOnTheScreen();
      expect(
        screen.getByText(/interromper o compartilhamento a qualquer momento/),
      ).toBeOnTheScreen();

      // "Agora não" volta sem pedir permissão.
      await fireEvent.press(screen.getByText("Agora não"));
      expect(requestPermissions).not.toHaveBeenCalled();
      expect(screen.getByText("ATIVAR LOCALIZAÇÃO AO VIVO")).toBeOnTheScreen();

      await fireEvent.press(screen.getByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
      await fireEvent.press(screen.getByText("Compartilhar"));

      await waitFor(() => expect(api.startLiveLocation).toHaveBeenCalledWith("alert-1"));
      expect(await screen.findByText("Ativa")).toBeOnTheScreen();
      expect(
        screen.getByText(
          "Seu grupo pode ver sua localização enquanto o compartilhamento estiver ativo.",
        ),
      ).toBeOnTheScreen();
      expect(screen.getByText("PARAR LOCALIZAÇÃO AO VIVO")).toBeOnTheScreen();
      expect(startUpdates).toHaveBeenCalledTimes(1);
    });

    it("permissão negada: mensagem clara, nada inicia e a CTA continua disponível", async () => {
      getPermissions.mockResolvedValue(denied);
      requestPermissions.mockResolvedValue(denied);
      const api = createMockApi({
        getLiveLocation: jest.fn(async () => inactive),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: null, points: [] })),
      });
      await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });

      await fireEvent.press(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
      await fireEvent.press(screen.getByText("Compartilhar"));

      expect(
        await screen.findByText(/Não foi possível ativar a localização ao vivo/),
      ).toBeOnTheScreen();
      expect(screen.getByText(/continuar usando o alerta normalmente/)).toBeOnTheScreen();
      expect(api.startLiveLocation).not.toHaveBeenCalled();
      expect(startUpdates).not.toHaveBeenCalled();
      expect(screen.getByText("ATIVAR LOCALIZAÇÃO AO VIVO")).toBeOnTheScreen();
    });

    it("parar exige confirmação e avisa o backend", async () => {
      const api = createMockApi({
        getLiveLocation: jest.fn(async () => inactive),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: null, points: [] })),
        startLiveLocation: jest.fn(async () => ({
          sessionId: "session-1",
          status: "ACTIVE" as const,
          startedAt: NOW.toISOString(),
          stoppedAt: null,
        })),
        stopLiveLocation: jest.fn(async () => liveState("STOPPED", null)),
      });
      await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
      await fireEvent.press(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
      await fireEvent.press(screen.getByText("Compartilhar"));
      await screen.findByText("PARAR LOCALIZAÇÃO AO VIVO");

      await fireEvent.press(screen.getByText("PARAR LOCALIZAÇÃO AO VIVO"));
      expect(api.stopLiveLocation).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByText("Continuar compartilhando"));
      expect(screen.queryByText("Sim, parar")).not.toBeOnTheScreen();

      await fireEvent.press(screen.getByText("PARAR LOCALIZAÇÃO AO VIVO"));
      await fireEvent.press(screen.getByText("Sim, parar"));
      await waitFor(() => expect(api.stopLiveLocation).toHaveBeenCalledWith("alert-1"));
      expect(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO")).toBeOnTheScreen();
    });

    it("alerta encerrado: sem CTA de ativação", async () => {
      const api = createMockApi({
        getLiveLocation: jest.fn(async () => inactive),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: null, points: [] })),
      });
      await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator={false} />, {
        api,
      });
      expect(await screen.findByText("Localização ao vivo")).toBeOnTheScreen();
      expect(screen.queryByText("ATIVAR LOCALIZAÇÃO AO VIVO")).not.toBeOnTheScreen();
    });
  });

  describe("membro — visualização", () => {
    it("sem compartilhamento: não há CTA e informa que o usuário não está compartilhando", async () => {
      const api = createMockApi({
        getLiveLocation: jest.fn(async () => inactive),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: null, points: [] })),
      });
      await renderWithAuth(<LiveLocationSection alert={memberAlert()} isCreator={false} />, {
        api,
      });
      expect(
        await screen.findByText("O usuário não está compartilhando localização ao vivo."),
      ).toBeOnTheScreen();
      expect(screen.queryByText("ATIVAR LOCALIZAÇÃO AO VIVO")).not.toBeOnTheScreen();
      expect(screen.queryByTestId("live-location-map")).not.toBeOnTheScreen();
    });

    it("ativa com posição: mapa, marcador, precisão honesta e última atualização", async () => {
      const latest = point(10);
      const api = createMockApi({
        getLiveLocation: jest.fn(async () => liveState("ACTIVE", latest)),
        getLiveLocationHistory: jest.fn(async () => ({
          sessionId: "session-1",
          points: [point(40), point(25), latest],
        })),
      });
      await renderWithAuth(<LiveLocationSection alert={memberAlert()} isCreator={false} />, {
        api,
      });

      expect(await screen.findByText("Ativa")).toBeOnTheScreen();
      expect(screen.getByTestId("live-location-map")).toBeOnTheScreen();
      expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen();
      expect(screen.getByTestId("live-location-trail")).toBeOnTheScreen();
      expect(screen.getByText("Última atualização há 10 s")).toBeOnTheScreen();
      expect(screen.getByText("Precisão aproximada: 12 m")).toBeOnTheScreen();
      // Coordenadas cruas não aparecem como texto.
      expect(screen.queryByText(/-23/)).not.toBeOnTheScreen();
    });

    it("sem update há mais de 30 s: marca como desatualizada", async () => {
      const api = createMockApi({
        getLiveLocation: jest.fn(async () => liveState("ACTIVE", point(42))),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: "session-1", points: [] })),
      });
      await renderWithAuth(<LiveLocationSection alert={memberAlert()} isCreator={false} />, {
        api,
      });
      expect(await screen.findByText("Sem atualização recente")).toBeOnTheScreen();
      expect(screen.getByText("Última atualização há 42 s")).toBeOnTheScreen();
    });

    it("interrompida e ainda sem primeiro ponto", async () => {
      const api = createMockApi({
        getLiveLocation: jest.fn(async () => liveState("STOPPED", point(300))),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: "session-1", points: [] })),
      });
      const view = await renderWithAuth(
        <LiveLocationSection alert={memberAlert()} isCreator={false} />,
        { api },
      );
      expect(await screen.findByText("Interrompida")).toBeOnTheScreen();
      await view.unmount();

      const waiting = createMockApi({
        getLiveLocation: jest.fn(async () => liveState("ACTIVE", null)),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: "session-1", points: [] })),
      });
      await renderWithAuth(<LiveLocationSection alert={memberAlert()} isCreator={false} />, {
        api: waiting,
      });
      expect(await screen.findByText("Localização ainda não disponível.")).toBeOnTheScreen();
    });

    it("ALERT_LIVE_LOCATION_UPDATED (sem coordenadas) recarrega via REST; ressincronização também", async () => {
      const api = createMockApi({
        getLiveLocation: jest
          .fn()
          .mockResolvedValueOnce(liveState("ACTIVE", null))
          .mockResolvedValue(liveState("ACTIVE", point(3))),
        getLiveLocationHistory: jest.fn(async () => ({ sessionId: "session-1", points: [] })),
      });
      const realtime = createMockRealtime({ resyncVersion: 1 });
      const tree = (value: typeof realtime) => (
        <AuthContext.Provider value={createAuthValue(api, { user: testUser })}>
          <RealtimeContext.Provider value={value}>
            <LiveLocationSection alert={memberAlert()} isCreator={false} />
          </RealtimeContext.Provider>
        </AuthContext.Provider>
      );
      const view = await render(tree(realtime));
      expect(await screen.findByText("Localização ainda não disponível.")).toBeOnTheScreen();

      const event = {
        version: 1 as const,
        type: "ALERT_LIVE_LOCATION_UPDATED" as const,
        eventId: "e1",
        occurredAt: NOW.toISOString(),
        data: { alertId: "alert-1", groupId: "group-1" },
      };
      expect(Object.keys(event.data)).toEqual(["alertId", "groupId"]);
      await act(async () => realtime.emit(event));
      expect(await screen.findByText("Última atualização agora")).toBeOnTheScreen();
      expect(api.getLiveLocation).toHaveBeenCalledTimes(2);

      await view.rerender(tree({ ...realtime, resyncVersion: 2 }));
      await waitFor(() => expect(api.getLiveLocation).toHaveBeenCalledTimes(3));
    });
  });
});

/**
 * Regressão RC (LIVE-LOCATION-FIRST-RENDER-ANDROID-01): no aparelho, ativar o
 * compartilhamento não mostrava o mapa; só saindo e voltando à tela. A tela
 * consultava o servidor uma vez, logo após ativar (antes de existir ponto), e
 * dependia só do evento realtime para descobrir a primeira posição.
 */
describe("LiveLocationSection — primeira posição na mesma tela", () => {
  type TaskHandler = (body: { data?: { locations?: Location.LocationObject[] } }) => Promise<void>;
  function deliverGps(latitude = -23.55, longitude = -46.63): Promise<void> {
    const mock = TaskManager as unknown as { __getTask: (name: string) => TaskHandler };
    return mock.__getTask(LIVE_LOCATION_TASK)({
      data: {
        locations: [
          {
            coords: {
              latitude,
              longitude,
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
    });
  }

  /** Servidor em memória: o ponto só existe depois que o POST é aceito. */
  function serverApi() {
    const stored: LiveLocationPoint[] = [];
    let status: LiveLocationState["status"] = "INACTIVE";
    const api = createMockApi({
      getLiveLocation: jest.fn(async () => liveState(status, stored.at(-1) ?? null)),
      getLiveLocationHistory: jest.fn(async () => ({
        sessionId: status === "INACTIVE" ? null : "session-1",
        points: [...stored],
      })),
      startLiveLocation: jest.fn(async () => {
        // Sessão nova: o `latest` do servidor é sempre o da sessão atual.
        stored.length = 0;
        status = "ACTIVE";
        return {
          sessionId: "session-1",
          status: "ACTIVE" as const,
          startedAt: new Date().toISOString(),
          stoppedAt: null,
        };
      }),
      sendLiveLocation: jest.fn(async (_alertId: string, input) => {
        const p: LiveLocationPoint = {
          latitude: input.latitude,
          longitude: input.longitude,
          accuracy: input.accuracy ?? null,
          altitude: null,
          heading: null,
          speed: null,
          capturedAt: input.capturedAt,
          receivedAt: new Date().toISOString(),
        };
        stored.push(p);
        return { sessionId: "session-1", point: p };
      }),
      stopLiveLocation: jest.fn(async () => {
        status = "STOPPED";
        return liveState("STOPPED", stored.at(-1) ?? null);
      }),
    });
    return { api, stored };
  }

  async function activate(): Promise<void> {
    await fireEvent.press(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
    await fireEvent.press(screen.getByText("Compartilhar"));
    await screen.findByText("PARAR LOCALIZAÇÃO AO VIVO");
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.clearAllMocks();
    resetLiveLocationRegistry();
    getPermissions.mockResolvedValue(granted);
    requestPermissions.mockResolvedValue(granted);
    servicesEnabled.mockResolvedValue(true);
    startUpdates.mockResolvedValue(undefined);
  });
  afterEach(async () => {
    await act(async () => stopAllLiveLocation({ notifyBackend: false }));
    jest.useRealTimers();
  });

  it("ativar → 1ª coordenada válida → mapa aparece SEM remount e SEM realtime", async () => {
    const { api } = serverApi();
    // Sem RealtimeContext: nenhum ALERT_LIVE_LOCATION_UPDATED vai chegar.
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    await activate();

    // Antes do 1º ponto: estado honesto, sem mapa com coordenada inventada.
    expect(screen.getByText("Obtendo localização…")).toBeOnTheScreen();
    expect(screen.getByTestId("live-location-map-empty")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-marker")).not.toBeOnTheScreen();
    const readsBeforeFix = jest.mocked(api.getLiveLocation).mock.calls.length;

    await act(async () => deliverGps());

    await waitFor(() => expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen());
    expect(api.sendLiveLocation).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Obtendo localização…")).not.toBeOnTheScreen();
    expect(screen.getByText("Precisão aproximada: 9 m")).toBeOnTheScreen();
    // Reconciliação REST disparada pelo próprio envio, não pelo WebSocket.
    await waitFor(() =>
      expect(jest.mocked(api.getLiveLocation).mock.calls.length).toBe(readsBeforeFix + 1),
    );
    // Nunca exibe coordenadas cruas.
    expect(screen.queryByText(/-23|-46/)).not.toBeOnTheScreen();
  });

  it("modo avião → reconexão: não finge envio; ao voltar envia SÓ o ponto mais recente", async () => {
    const { api, stored } = serverApi();
    const maps = (Maps as unknown as { __maps: { camera: unknown }[] }).__maps;
    maps.length = 0;
    const online = jest.mocked(api.sendLiveLocation).getMockImplementation()!;
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    await activate();

    // Online: 1º ponto confirmado.
    await act(async () => deliverGps(-23.55, -46.63));
    await waitFor(() => expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen());
    await waitFor(() => expect(maps.at(-1)?.camera).toMatchObject({ latitude: -23.55 }));
    expect(stored).toHaveLength(1);

    // Modo avião: todo envio falha por rede.
    jest
      .mocked(api.sendLiveLocation)
      .mockRejectedValue(new ApiError("NETWORK", "Não foi possível conectar ao servidor.", 0));
    await act(async () => jest.advanceTimersByTime(5_000));
    await act(async () => deliverGps(-23.56, -46.64));
    expect(
      await screen.findByText("Sem conexão. A última posição será enviada quando a rede voltar."),
    ).toBeOnTheScreen();

    // O GPS continua produzindo; só o mais recente fica pendente.
    await act(async () => jest.advanceTimersByTime(5_000));
    await act(async () => deliverGps(-23.57, -46.65));
    await act(async () => jest.advanceTimersByTime(10_000));

    // Honesto: nada novo foi aceito; o mapa continua no último ponto CONFIRMADO.
    expect(stored).toHaveLength(1);
    expect(maps.at(-1)?.camera).toMatchObject({ latitude: -23.55, longitude: -46.63 });
    expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen();
    const failedCalls = jest.mocked(api.sendLiveLocation).mock.calls.slice(1);
    expect(failedCalls.length).toBeGreaterThanOrEqual(2);
    const pendingId = failedCalls.at(-1)![1].clientUpdateId;
    expect(failedCalls.at(-1)![1].latitude).toBe(-23.57);
    const readsBeforeReconnect = jest.mocked(api.getLiveLocation).mock.calls.length;

    // Rede volta: o retry usa o MESMO clientUpdateId do ponto pendente.
    jest.mocked(api.sendLiveLocation).mockImplementation(online);
    await act(async () => jest.advanceTimersByTime(5_000));

    await waitFor(() => expect(stored).toHaveLength(2));
    const lastCall = jest.mocked(api.sendLiveLocation).mock.calls.at(-1)!;
    expect(lastCall[1].clientUpdateId).toBe(pendingId);
    // Só o ponto mais recente foi entregue; o intermediário nunca chega.
    expect(stored.map((p) => p.latitude)).toEqual([-23.55, -23.57]);
    expect(
      screen.queryByText("Sem conexão. A última posição será enviada quando a rede voltar."),
    ).not.toBeOnTheScreen();
    expect(screen.getByText("Ativa")).toBeOnTheScreen();
    await waitFor(() =>
      expect(maps.at(-1)?.camera).toMatchObject({ latitude: -23.57, longitude: -46.65 }),
    );
    // Reconciliação REST após o envio aceito.
    await waitFor(() =>
      expect(jest.mocked(api.getLiveLocation).mock.calls.length).toBeGreaterThan(
        readsBeforeReconnect,
      ),
    );
    expect(maps).toHaveLength(1);
  });

  it("a leitura REST falha: a posição já gravada continua visível (estado local válido)", async () => {
    const { api } = serverApi();
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    await activate();
    jest.mocked(api.getLiveLocation).mockRejectedValue(new Error("offline"));

    await act(async () => deliverGps());
    await waitFor(() => expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen());
  });

  it("envio recusado pelo servidor: nenhum ponto local é exibido", async () => {
    const { api } = serverApi();
    jest.mocked(api.sendLiveLocation).mockRejectedValue(new Error("network"));
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    await activate();

    await act(async () => deliverGps());
    expect(screen.queryByTestId("live-location-marker")).not.toBeOnTheScreen();
    expect(screen.getByText("Obtendo localização…")).toBeOnTheScreen();
  });

  it("GPS lento: após 30 s sem posição avisa e permite parar/ativar de novo", async () => {
    const { api } = serverApi();
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    await activate();
    expect(screen.queryByText(/Ainda sem posição do GPS/)).not.toBeOnTheScreen();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(35_000);
    });
    expect(screen.getByText(/Ainda sem posição do GPS/)).toBeOnTheScreen();
    expect(screen.getByText("PARAR LOCALIZAÇÃO AO VIVO")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-marker")).not.toBeOnTheScreen();

    await act(async () => deliverGps());
    await waitFor(() => expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen());
    expect(screen.queryByText(/Ainda sem posição do GPS/)).not.toBeOnTheScreen();
  });

  it("erro ao ligar o GPS: mensagem, nada fica 'ativo' e a CTA volta", async () => {
    const { api } = serverApi();
    startUpdates.mockRejectedValueOnce(new Error("gps"));
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    await fireEvent.press(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO"));
    await fireEvent.press(screen.getByText("Compartilhar"));

    expect(await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO")).toBeOnTheScreen();
    expect(screen.queryByText("PARAR LOCALIZAÇÃO AO VIVO")).not.toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-marker")).not.toBeOnTheScreen();
  });

  it("sair e voltar à tela: a posição aparece de imediato (controller fora da tela)", async () => {
    const { api } = serverApi();
    const first = await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, {
      api,
    });
    await activate();
    await act(async () => deliverGps());
    await waitFor(() => expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen());
    await first.unmount();

    jest.mocked(api.getLiveLocation).mockImplementation(() => new Promise(() => undefined));
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    // Mesmo com o REST ainda pendente, o ponto já gravado é exibido.
    expect(await screen.findByTestId("live-location-marker")).toBeOnTheScreen();
    expect(screen.getByText("PARAR LOCALIZAÇÃO AO VIVO")).toBeOnTheScreen();
  });

  it("parar e ativar de novo: volta a 'Obtendo localização…' até a nova 1ª posição", async () => {
    const { api } = serverApi();
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    await activate();
    await act(async () => deliverGps());
    await waitFor(() => expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen());

    await fireEvent.press(screen.getByText("PARAR LOCALIZAÇÃO AO VIVO"));
    await fireEvent.press(screen.getByText("Sim, parar"));
    await screen.findByText("ATIVAR LOCALIZAÇÃO AO VIVO");

    await activate();
    expect(screen.getByText("Obtendo localização…")).toBeOnTheScreen();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5_000);
      await deliverGps(-23.56, -46.64);
    });
    await waitFor(() => expect(api.sendLiveLocation).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Obtendo localização…")).not.toBeOnTheScreen();
  });

  it("updates seguintes: reconciliação REST limitada (no máximo a cada 15 s)", async () => {
    const { api } = serverApi();
    await renderWithAuth(<LiveLocationSection alert={creatorAlert()} isCreator />, { api });
    await activate();
    await act(async () => deliverGps());
    await waitFor(() => expect(api.sendLiveLocation).toHaveBeenCalledTimes(1));
    const afterFirst = jest.mocked(api.getLiveLocation).mock.calls.length;

    // Novo ponto 5 s depois: enviado, mas sem nova leitura REST.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5_000);
      await deliverGps(-23.551, -46.631);
    });
    await waitFor(() => expect(api.sendLiveLocation).toHaveBeenCalledTimes(2));
    expect(jest.mocked(api.getLiveLocation).mock.calls.length).toBe(afterFirst);

    // 15 s depois do último reload: reconcilia.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(11_000);
      await deliverGps(-23.552, -46.632);
    });
    await waitFor(() => expect(api.sendLiveLocation).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(jest.mocked(api.getLiveLocation).mock.calls.length).toBe(afterFirst + 1),
    );
  });
});
