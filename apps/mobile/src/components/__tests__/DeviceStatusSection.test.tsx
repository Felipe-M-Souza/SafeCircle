import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { ApiError, type DeviceStatusView } from "../../lib/api";
import { formatTime } from "../../lib/time";
import { AuthContext } from "../../auth/AuthContext";
import { RealtimeContext } from "../../realtime/RealtimeProvider";
import {
  createAuthValue,
  createMockApi,
  createMockRealtime,
  renderWithAuth,
} from "../../test-utils/renderWithAuth";
import { resetDeviceStatusRegistry } from "../../device-status/DeviceStatusController";
import { revocationLedger } from "../../device-status/revocation-ledger";
import { DeviceStatusSection } from "../DeviceStatusSection";

/**
 * Seção "Bateria e conexão" (ADR 0020). Relógio simulado: a passagem para
 * "Sem atualização recente" acontece sem nenhum evento nem nova consulta.
 */

const NOW = "2026-12-24T12:00:00.000Z";

function view(overrides: Partial<DeviceStatusView> = {}): DeviceStatusView {
  return {
    status: "RECENT",
    battery: { level: 78, band: "NORMAL", chargingState: "NOT_CHARGING" },
    lastCommunicationAt: "2026-12-24T11:59:42.000Z", // 18 s antes
    lastLocationAt: "2026-12-24T11:58:00.000Z",
    serverNow: NOW,
    params: { staleAfterSeconds: 120, lowBatteryPercent: 20, criticalBatteryPercent: 10 },
    viewer: { isOwner: false, shareId: null, lastSequence: null, otherSourceActive: false },
    ...overrides,
  };
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

function renderSection(
  api: ReturnType<typeof createMockApi>,
  props: Partial<React.ComponentProps<typeof DeviceStatusSection>> = {},
  realtime = createMockRealtime(),
) {
  return renderWithAuth(
    <DeviceStatusSection
      kind="alert"
      activityId="alert-1"
      isOwner={false}
      activityOpen
      {...props}
    />,
    { api, realtime },
  );
}

describe("DeviceStatusSection", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW));
    resetDeviceStatusRegistry();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("(1) recente: percentual, barra acessível, ícone e há quantos segundos", async () => {
    const api = createMockApi({ getDeviceStatus: jest.fn(async () => view()) });
    await renderSection(api);
    expect(await screen.findByTestId("device-status-battery")).toHaveTextContent("Bateria: 78%");
    expect(screen.getByTestId("device-status-bar")).toHaveProp("accessibilityValue", {
      min: 0,
      max: 100,
      now: 78,
    });
    expect(
      screen.getByTestId("device-status-icon", { includeHiddenElements: true }),
    ).toHaveTextContent("🔋");
    expect(screen.getByTestId("device-status-last")).toHaveTextContent(
      "Última comunicação há 18 segundos.",
    );
    expect(screen.getByTestId("device-status-location")).toHaveTextContent(
      `Última localização registrada às ${formatTime("2026-12-24T11:58:00.000Z")}.`,
    );
    expect(screen.getByTestId("device-status-charging")).toHaveTextContent("Não está carregando");
  });

  it("(7) baixa e crítica aparecem em texto e ícone, não só na cor", async () => {
    const api = createMockApi({
      getDeviceStatus: jest
        .fn()
        .mockResolvedValueOnce(
          view({ battery: { level: 15, band: "LOW", chargingState: "UNKNOWN" } }),
        )
        .mockResolvedValue(
          view({ battery: { level: 8, band: "CRITICAL", chargingState: "CHARGING" } }),
        ),
    });
    const realtime = createMockRealtime();
    await renderSection(api, {}, realtime);
    expect(await screen.findByTestId("device-status-battery")).toHaveTextContent(
      "Bateria baixa: 15%",
    );
    expect(
      screen.getByTestId("device-status-icon", { includeHiddenElements: true }),
    ).toHaveTextContent("🪫");

    // (23) evento realtime (só IDs) faz a tela buscar o estado atualizado.
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "ACTIVITY_DEVICE_STATUS_UPDATED",
        eventId: "e-1",
        occurredAt: NOW,
        data: { alertId: "alert-1", groupId: "g-1" },
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId("device-status-battery")).toHaveTextContent("Bateria crítica: 8%"),
    );
    expect(screen.getByTestId("device-status-charging")).toHaveTextContent("⚡ Carregando");
    expect(api.getDeviceStatus).toHaveBeenCalledTimes(2);
  });

  it("evento de outra atividade não recarrega", async () => {
    const api = createMockApi({ getDeviceStatus: jest.fn(async () => view()) });
    const realtime = createMockRealtime();
    await renderSection(api, {}, realtime);
    await screen.findByTestId("device-status-battery");
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "ACTIVITY_DEVICE_STATUS_UPDATED",
        eventId: "e-2",
        occurredAt: NOW,
        data: { journeyId: "alert-1", groupId: "g-1" },
      });
    });
    expect(api.getDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("(24) fica desatualizado sozinho, sem evento: último valor INFORMADO e sem afirmar desligamento", async () => {
    const api = createMockApi({
      getDeviceStatus: jest.fn(async () =>
        view({ battery: { level: 12, band: "LOW", chargingState: "NOT_CHARGING" } }),
      ),
    });
    await renderSection(api);
    expect(await screen.findByTestId("device-status-battery")).toHaveTextContent(
      "Bateria baixa: 12%",
    );
    await advance(103_000); // 18 + 103 = 121 s
    expect(screen.getByTestId("device-status-state")).toHaveTextContent("Sem atualização recente.");
    expect(screen.getByTestId("device-status-battery")).toHaveTextContent(
      "Última bateria informada: 12%",
    );
    expect(screen.getByTestId("device-status-last")).toHaveTextContent(
      `Última comunicação às ${formatTime("2026-12-24T11:59:42.000Z")}.`,
    );
    expect(
      screen.getByText(
        /Não significa necessariamente que o celular está sem internet, que desligou/,
      ),
    ).toBeOnTheScreen();
    expect(screen.getByTestId("device-status-not-safety")).toHaveTextContent(
      "Bateria e comunicação recentes não confirmam que a pessoa está em segurança.",
    );
    expect(
      screen.queryByText(/OFFLINE|desligado\.|bateria acabou|em perigo/i),
    ).not.toBeOnTheScreen();
    expect(screen.queryByTestId("device-status-charging")).not.toBeOnTheScreen();
    expect(api.getDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("STALE vindo do servidor e relógio do aparelho adiantado: usa o relógio do servidor", async () => {
    jest.setSystemTime(new Date("2026-12-24T15:00:00.000Z")); // aparelho 3 h à frente
    const api = createMockApi({ getDeviceStatus: jest.fn(async () => view()) });
    await renderSection(api);
    // O servidor disse "agora = 12:00"; 18 s de idade, não 3 h.
    expect(await screen.findByTestId("device-status-last")).toHaveTextContent(
      "Última comunicação há 18 segundos.",
    );
  });

  it("indisponível, encerrado e nível não informado", async () => {
    const getDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(
        view({ status: "UNAVAILABLE", battery: null, lastCommunicationAt: null }),
      )
      .mockResolvedValueOnce(view({ status: "STOPPED", battery: null }))
      .mockResolvedValueOnce(
        view({ battery: { level: null, band: null, chargingState: "UNKNOWN" } }),
      );
    const api = createMockApi({ getDeviceStatus });
    const first = await renderSection(api);
    expect(await screen.findByTestId("device-status-state")).toHaveTextContent(
      "Informações indisponíveis.",
    );
    await first.unmount();
    const second = await renderSection(api);
    expect(await screen.findByTestId("device-status-state")).toHaveTextContent(
      "Compartilhamento de bateria encerrado.",
    );
    await second.unmount();
    await renderSection(api);
    expect(await screen.findByTestId("device-status-battery")).toHaveTextContent(
      "Nível de bateria não informado pelo aparelho.",
    );
    expect(screen.queryByTestId("device-status-bar")).not.toBeOnTheScreen();
  });

  it("(20/21) API antiga ou recurso desligado: a seção não aparece", async () => {
    const api = createMockApi(); // padrão: 404 NOT_FOUND
    await renderSection(api);
    await act(async () => undefined);
    expect(screen.queryByTestId("device-status")).not.toBeOnTheScreen();
  });

  it("(14) perda de acesso: dados em cache somem", async () => {
    const getDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(view())
      .mockRejectedValue(new ApiError("ALERT_NOT_FOUND", "x", 404));
    const realtime = createMockRealtime();
    const api = createMockApi({ getDeviceStatus });
    await renderSection(api, {}, realtime);
    expect(await screen.findByTestId("device-status-battery")).toBeOnTheScreen();
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "GROUP_MEMBERSHIP_CHANGED",
        eventId: "e-3",
        occurredAt: NOW,
        data: { groupId: "g-1", userId: "user-1" },
      });
    });
    // Membership não é desta atividade: recarga vem do resync/evento da atividade.
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "ALERT_CANCELLED",
        eventId: "e-4",
        occurredAt: NOW,
        data: { alertId: "alert-1", groupId: "g-1" },
      });
    });
    await waitFor(() => expect(screen.queryByTestId("device-status")).not.toBeOnTheScreen());
  });

  it("conexão do PRÓPRIO aparelho com a API aparece separada do estado de quem compartilha", async () => {
    const getDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(view())
      .mockRejectedValue(new ApiError("NETWORK", "offline", 0));
    const realtime = createMockRealtime();
    const api = createMockApi({ getDeviceStatus });
    await renderSection(api, {}, realtime);
    await screen.findByTestId("device-status-battery");
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "ACTIVITY_DEVICE_STATUS_UPDATED",
        eventId: "e-5",
        occurredAt: NOW,
        data: { alertId: "alert-1", groupId: "g-1" },
      });
    });
    expect(await screen.findByTestId("device-status-viewer-offline")).toHaveTextContent(
      /^Este aparelho está sem conexão com o SafeCircle./,
    );
    // A última informação válida continua, como estava.
    expect(screen.getByTestId("device-status-battery")).toHaveTextContent("Bateria: 78%");
  });

  it("dono: oferece compartilhar, ativa por toque explícito e permite parar", async () => {
    const getDeviceStatus = jest.fn(async () =>
      view({
        status: "UNAVAILABLE",
        battery: null,
        lastCommunicationAt: null,
        viewer: { isOwner: true, shareId: null, lastSequence: null, otherSourceActive: false },
      }),
    );
    const api = createMockApi({
      getDeviceStatus,
      startDeviceStatus: jest.fn(async () => ({
        shareId: "s-1",
        lastSequence: 0,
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
    await renderSection(api, { isOwner: true });
    expect(await screen.findByText(/Compartilhe a bateria e o horário/)).toBeOnTheScreen();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("device-status-start"));
    await waitFor(() =>
      expect(screen.getByTestId("device-status-owner-sharing")).toBeOnTheScreen(),
    );
    expect(api.startDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", false);
    await waitFor(() => expect(api.sendDeviceStatus).toHaveBeenCalledTimes(1));

    await fireEvent.press(screen.getByTestId("device-status-stop"));
    await waitFor(() =>
      expect(api.stopDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", "s-1"),
    );
    expect(await screen.findByTestId("device-status-start")).toBeOnTheScreen();
  });

  it("(13) dono com outro aparelho compartilhando: troca só por toque em USAR ESTE CELULAR", async () => {
    const api = createMockApi({
      getDeviceStatus: jest.fn(async () =>
        view({
          viewer: { isOwner: true, shareId: null, lastSequence: null, otherSourceActive: true },
        }),
      ),
      startDeviceStatus: jest.fn(async () => ({
        shareId: "s-2",
        lastSequence: 0,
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
    await renderSection(api, { isOwner: true });
    expect(await screen.findByText(/Outro celular seu está compartilhando/)).toBeOnTheScreen();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("device-status-use-this-device"));
    await waitFor(() =>
      expect(api.startDeviceStatus).toHaveBeenCalledWith("alert", "alert-1", true),
    );
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
  });

  it("atividade encerrada: dono não vê controles", async () => {
    const api = createMockApi({
      getDeviceStatus: jest.fn(async () => view({ status: "STOPPED" })),
    });
    await renderSection(api, { isOwner: true, activityOpen: false });
    await screen.findByTestId("device-status-state");
    expect(screen.queryByTestId("device-status-start")).not.toBeOnTheScreen();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("(27) desmontar a tela limpa o relógio de exibição", async () => {
    const api = createMockApi({ getDeviceStatus: jest.fn(async () => view()) });
    const rendered = await renderSection(api);
    await screen.findByTestId("device-status-battery");
    const clearSpy = jest.spyOn(globalThis, "clearInterval");
    await rendered.unmount();
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
    await advance(10 * 60_000);
    expect(api.getDeviceStatus).toHaveBeenCalledTimes(1);
  });

  it("consentimento prévio desligado: o app nunca retoma sozinho um compartilhamento do servidor", async () => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
    const api = createMockApi({
      getDeviceStatus: jest.fn(async () =>
        view({
          viewer: { isOwner: true, shareId: "s-1", lastSequence: 1, otherSourceActive: false },
        }),
      ),
    });
    await renderSection(api, { isOwner: true });
    await screen.findByTestId("device-status-start");
    await act(async () => undefined);
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
  });

  it("(Codex P1) parar com revogação pendente: remontar a tela não retoma sozinho", async () => {
    jest
      .mocked(SecureStore.getItemAsync)
      .mockImplementation(async (key: string) =>
        key === "safecircle.deviceStatus.user-1" ? "1" : null,
      );
    const ownerView = view({
      viewer: { isOwner: true, shareId: "s-1", lastSequence: 1, otherSourceActive: false },
    });
    const api = createMockApi({
      getDeviceStatus: jest.fn(async () => ownerView),
      startDeviceStatus: jest.fn(async () => ({
        shareId: "s-1",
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
      stopDeviceStatus: jest.fn(async () => {
        throw new ApiError("NETWORK", "offline", 0);
      }),
    });
    // Registro de revogações carregado para a conta (como faz o ciclo de vida).
    await revocationLedger.bind("user-1", null);
    const first = await renderSection(api, { isOwner: true });
    // App "reiniciado" (controller intocado) com share ativo desta sessão: retoma uma vez.
    await waitFor(() => expect(api.startDeviceStatus).toHaveBeenCalledTimes(1));
    await fireEvent.press(await screen.findByTestId("device-status-stop"));
    await waitFor(() => expect(api.stopDeviceStatus).toHaveBeenCalled());
    await first.unmount();

    // O servidor ainda diz shareId (a revogação não chegou), mas nada retoma.
    await renderSection(api, { isOwner: true });
    await screen.findByTestId("device-status");
    await act(async () => undefined);
    expect(api.startDeviceStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("device-status-start")).toBeOnTheScreen();
  });

  it("(Codex P2) trocar de atividade na mesma tela não mostra a bateria da anterior", async () => {
    const getDeviceStatus = jest.fn(async (_kind: string, id: string) => {
      if (id === "alert-1")
        return view({ battery: { level: 91, band: "NORMAL", chargingState: "FULL" } });
      throw new ApiError("NETWORK", "offline", 0);
    });
    const api = createMockApi({ getDeviceStatus });
    const realtime = createMockRealtime();
    const rendered = await renderSection(api, {}, realtime);
    expect(await screen.findByTestId("device-status-battery")).toHaveTextContent("Bateria: 91%");

    await rendered.rerender(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <DeviceStatusSection kind="alert" activityId="alert-2" isOwner={false} activityOpen />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    await waitFor(() => expect(getDeviceStatus).toHaveBeenCalledWith("alert", "alert-2"));
    await act(async () => undefined);
    expect(screen.queryByTestId("device-status-battery")).not.toBeOnTheScreen();
    expect(screen.queryByText(/91%/)).not.toBeOnTheScreen();
    expect(screen.getByTestId("device-status-viewer-offline")).toBeOnTheScreen();
  });

  it("(Codex P2) resposta atrasada de uma consulta antiga não sobrescreve o estado novo", async () => {
    let resolveOld: (value: DeviceStatusView) => void = () => undefined;
    const getDeviceStatus = jest
      .fn()
      .mockImplementationOnce(() => new Promise<DeviceStatusView>((r) => (resolveOld = r)))
      .mockResolvedValue(view({ status: "STOPPED", battery: null, lastCommunicationAt: null }));
    const realtime = createMockRealtime();
    const api = createMockApi({ getDeviceStatus });
    await renderSection(api, {}, realtime);
    // Revogação chega por realtime: a 2ª consulta responde STOPPED primeiro.
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "ACTIVITY_DEVICE_STATUS_UPDATED",
        eventId: "e-9",
        occurredAt: NOW,
        data: { alertId: "alert-1", groupId: "g-1" },
      });
    });
    expect(await screen.findByTestId("device-status-state")).toHaveTextContent(
      "Compartilhamento de bateria encerrado.",
    );
    // A 1ª consulta (lida antes da revogação) termina depois: é ignorada.
    await act(async () => {
      resolveOld(view());
    });
    expect(screen.getByTestId("device-status-state")).toHaveTextContent(
      "Compartilhamento de bateria encerrado.",
    );
    expect(screen.queryByTestId("device-status-battery")).not.toBeOnTheScreen();
  });

  it("(Codex P2) visualizador removido do grupo: revalida e o cache some", async () => {
    const getDeviceStatus = jest
      .fn()
      .mockResolvedValueOnce(view())
      .mockRejectedValue(new ApiError("ALERT_NOT_FOUND", "x", 404));
    const realtime = createMockRealtime();
    const api = createMockApi({ getDeviceStatus });
    await renderSection(api, {}, realtime);
    expect(await screen.findByTestId("device-status-battery")).toBeOnTheScreen();
    await act(async () => {
      realtime.emit({
        version: 1,
        type: "GROUP_MEMBERSHIP_CHANGED",
        eventId: "e-m",
        occurredAt: NOW,
        data: { groupId: "g-1", userId: "user-1" },
      });
    });
    await waitFor(() => expect(screen.queryByTestId("device-status")).not.toBeOnTheScreen());
    expect(getDeviceStatus).toHaveBeenCalledTimes(2);
  });

  it("dono com revogação pendente: avisa que depende da conexão (e quando não pôde ser gravada)", async () => {
    revocationLedger.reset({
      getItem: async () => null,
      setItem: async () => {
        throw new Error("escrita falhou");
      },
      deleteItem: async () => {
        throw new Error("escrita falhou");
      },
    });
    await revocationLedger.bind("user-1", null);
    await revocationLedger.add({
      type: "share",
      shareId: "0f0f0f0f-0000-4000-8000-000000000001",
      kind: "alert",
      activityId: "alert-1",
      sessionId: null,
      createdAt: NOW,
    });
    const api = createMockApi({
      getDeviceStatus: jest.fn(async () =>
        view({
          viewer: { isOwner: true, shareId: null, lastSequence: null, otherSourceActive: false },
        }),
      ),
    });
    await renderSection(api, { isOwner: true });
    expect(await screen.findByTestId("device-status-revocation-pending")).toHaveTextContent(
      /Não foi possível guardar a interrupção neste celular/,
    );
    revocationLedger.reset();
  });

  afterAll(() => {
    jest.mocked(SecureStore.getItemAsync).mockReset();
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
  });
});

describe("DeviceStatusSection — trajeto com vários grupos (ADR 0021)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW));
    resetDeviceStatusRegistry();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("o dono vê exatamente quais grupos verão a bateria, antes e depois de ativar", async () => {
    const api = createMockApi({
      getDeviceStatus: jest.fn(async () =>
        view({
          status: "UNAVAILABLE",
          battery: null,
          lastCommunicationAt: null,
          viewer: { isOwner: true, shareId: null, lastSequence: null, otherSourceActive: false },
        }),
      ),
      startDeviceStatus: jest.fn(async () => ({
        shareId: "s-1",
        lastSequence: 0,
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
    await renderSection(api, {
      kind: "journey",
      activityId: "journey-1",
      isOwner: true,
      audienceGroupNames: ["Família", "Amigos"],
    });
    expect(
      await screen.findByText(
        "Compartilhe a bateria e o horário da última comunicação deste celular com os grupos Família, Amigos enquanto este trajeto estiver aberto.",
      ),
    ).toBeOnTheScreen();
    expect(api.startDeviceStatus).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("device-status-start"));
    expect(await screen.findByTestId("device-status-owner-sharing")).toHaveTextContent(
      "Os grupos Família, Amigos estão vendo a bateria e a última comunicação deste celular.",
    );
  });
});
