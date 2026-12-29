import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AuthContext } from "../../../auth/AuthContext";
import { ApiError, type SafeJourney } from "../../../lib/api";
import {
  getDeviceStatusController,
  resetDeviceStatusRegistry,
} from "../../../device-status/DeviceStatusController";
import { revocationLedger } from "../../../device-status/revocation-ledger";
import { DEADLINE_RESYNC_DELAYS_MS } from "../../../lib/deadline-resync";
import { resetLiveLocationRegistry } from "../../../live-location/LiveLocationController";
import { RealtimeContext } from "../../../realtime/RealtimeProvider";
import {
  createAuthValue,
  createMockApi,
  createMockNav,
  createMockRealtime,
  renderWithAuth,
  testUser,
} from "../../../test-utils/renderWithAuth";
import { JourneyDetailsScreen } from "../JourneyDetailsScreen";

const NOW = new Date("2026-09-12T21:00:00.000Z");

function journey(overrides: Partial<SafeJourney> = {}): SafeJourney {
  return {
    id: "journey-1",
    groupId: "group-1",
    groupName: "Família",
    user: { id: testUser.id, name: testUser.name },
    status: "ACTIVE",
    destinationLabel: "Casa",
    expectedArrivalAt: new Date(NOW.getTime() + 10 * 60_000).toISOString(),
    liveLocationEnabled: false,
    startedAt: NOW.toISOString(),
    arrivedAt: null,
    cancelledAt: null,
    overdueAt: null,
    createdAt: NOW.toISOString(),
    ...overrides,
  };
}
const other = { id: "user-2", name: "Maria" };

/** Avança o relógio em passos, re-renderizando entre um tique e outro. */
async function advance(ms: number, stepMs = 1000): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += stepMs) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(Math.min(stepMs, ms - elapsed));
    });
  }
}

describe("JourneyDetailsScreen", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    resetLiveLocationRegistry();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("dono com trajeto ativo: status, contador, destino, CHEGUEI EM SEGURANÇA e cancelar com confirmação", async () => {
    const api = createMockApi({
      getJourney: jest.fn(async () => journey()),
      arriveJourney: jest.fn(async () =>
        journey({ status: "ARRIVED", arrivedAt: new Date(NOW.getTime() + 60_000).toISOString() }),
      ),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });

    expect(await screen.findByText("A caminho")).toBeOnTheScreen();
    expect(screen.getByText("Faltam 10 min")).toBeOnTheScreen();
    expect(screen.getByText("Casa")).toBeOnTheScreen();
    expect(screen.getByText("Localização não compartilhada neste trajeto.")).toBeOnTheScreen();

    await fireEvent.press(screen.getByText("CANCELAR TRAJETO"));
    expect(screen.getByText("Sim, cancelar")).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("Manter trajeto"));

    await fireEvent.press(screen.getByText("CHEGUEI EM SEGURANÇA"));
    expect(await screen.findByText("Chegada confirmada com segurança.")).toBeOnTheScreen();
    expect(
      screen.getByText("Chegada confirmada com segurança. Seu grupo foi atualizado."),
    ).toBeOnTheScreen();
    expect(api.arriveJourney).toHaveBeenCalledWith("journey-1");
  });

  it("contador zerado consulta o backend e não muda status sem o servidor", async () => {
    const soon = journey({ expectedArrivalAt: new Date(NOW.getTime() + 3000).toISOString() });
    const api = createMockApi({
      getJourney: jest.fn().mockResolvedValueOnce(soon).mockResolvedValue(soon),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(await screen.findByText("Faltam 3 s")).toBeOnTheScreen();

    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    await waitFor(() => expect(api.getJourney).toHaveBeenCalledTimes(2));
    // Nem "A caminho" nem "chegou": estado intermediário até o servidor decidir.
    expect(screen.getByText("Horário de chegada atingido")).toBeOnTheScreen();
    expect(screen.queryByText("A caminho")).not.toBeOnTheScreen();
    expect(screen.queryByText("Chegada confirmada com segurança.")).not.toBeOnTheScreen();
    expect(
      screen.getByText("Prazo encerrado. Aguardando confirmação do servidor..."),
    ).toBeOnTheScreen();
  });

  it("contador zerado com scheduler atrasado: resync com backoff converge para OVERDUE e para", async () => {
    const soon = journey({ expectedArrivalAt: new Date(NOW.getTime() + 3000).toISOString() });
    const server = { overdue: false };
    const api = createMockApi({
      getJourney: jest.fn(async () =>
        server.overdue
          ? { ...soon, status: "OVERDUE" as const, overdueAt: soon.expectedArrivalAt }
          : soon,
      ),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(await screen.findByText("Faltam 3 s")).toBeOnTheScreen();

    await advance(4000);
    expect(api.getJourney).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Horário de chegada atingido")).toBeOnTheScreen();

    server.overdue = true;
    await advance(DEADLINE_RESYNC_DELAYS_MS[1]!);
    expect(api.getJourney).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Chegada não confirmada")).toBeOnTheScreen();
    expect(screen.getByText("Confirme quando estiver em segurança.")).toBeOnTheScreen();
    expect(screen.getByText("CHEGUEI EM SEGURANÇA")).toBeOnTheScreen();

    await advance(5 * 60_000, 10_000);
    expect(api.getJourney).toHaveBeenCalledTimes(3);
  });

  it("dono em OVERDUE confirma chegada (OVERDUE -> ARRIVED)", async () => {
    const api = createMockApi({
      getJourney: jest.fn(async () => journey({ status: "OVERDUE", overdueAt: NOW.toISOString() })),
      arriveJourney: jest.fn(async () =>
        journey({ status: "ARRIVED", overdueAt: NOW.toISOString(), arrivedAt: NOW.toISOString() }),
      ),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(await screen.findByText("Chegada não confirmada")).toBeOnTheScreen();
    expect(screen.getByText("O prazo esperado passou sem confirmação.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("CHEGUEI EM SEGURANÇA"));
    expect(await screen.findByText("Chegada confirmada com segurança.")).toBeOnTheScreen();
  });

  it("membro vê o vencimento com linguagem honesta e sem botões do dono", async () => {
    const api = createMockApi({
      getJourney: jest.fn(async () =>
        journey({ user: other, status: "OVERDUE", overdueAt: NOW.toISOString() }),
      ),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(await screen.findByText("Chegada não confirmada")).toBeOnTheScreen();
    expect(
      screen.getByText("O prazo de chegada de Maria passou sem confirmação."),
    ).toBeOnTheScreen();
    expect(
      screen.getByText(
        "Isso não confirma uma emergência. Tente entrar em contato de forma segura.",
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText("CHEGUEI EM SEGURANÇA")).not.toBeOnTheScreen();
    expect(screen.queryByText(/perigo/i)).not.toBeOnTheScreen();
  });

  it("evento realtime do trajeto e ressincronização recarregam via REST; erro em pt-BR", async () => {
    const api = createMockApi({
      getJourney: jest
        .fn()
        .mockResolvedValueOnce(journey({ user: other }))
        .mockResolvedValue(
          journey({ user: other, status: "ARRIVED", arrivedAt: NOW.toISOString() }),
        ),
    });
    const realtime = createMockRealtime({ resyncVersion: 1 });
    const tree = (value: typeof realtime) => (
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={value}>
          <JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />
        </RealtimeContext.Provider>
      </AuthContext.Provider>
    );
    const view = await render(tree(realtime));
    expect(await screen.findByText("A caminho")).toBeOnTheScreen();

    // Evento de localização NÃO recarrega o trajeto (tratado pela seção).
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "JOURNEY_LOCATION_UPDATED",
        eventId: "e0",
        occurredAt: NOW.toISOString(),
        data: { journeyId: "journey-1", groupId: "group-1", userId: "user-2" },
      }),
    );
    expect(api.getJourney).toHaveBeenCalledTimes(1);

    await act(async () =>
      realtime.emit({
        version: 1,
        type: "JOURNEY_ARRIVED",
        eventId: "e1",
        occurredAt: NOW.toISOString(),
        data: { journeyId: "journey-1", groupId: "group-1", userId: "user-2" },
      }),
    );
    expect(await screen.findByText("Chegada confirmada com segurança.")).toBeOnTheScreen();

    await view.rerender(tree({ ...realtime, resyncVersion: 2 }));
    await waitFor(() => expect(api.getJourney).toHaveBeenCalledTimes(3));
  });

  it("trajeto inacessível mostra erro em pt-BR", async () => {
    const api = createMockApi({
      getJourney: jest.fn(async () => {
        throw new ApiError("JOURNEY_NOT_FOUND", "x", 404);
      }),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="x" />, { api });
    // ADR 0021: inexistente ou não mais compartilhado com o grupo da pessoa.
    expect(
      await screen.findByText(
        "Este trajeto não está disponível para você. Ele pode ter deixado de ser compartilhado com o seu grupo.",
      ),
    ).toBeOnTheScreen();
  });

  describe("Locais Seguros (v1)", () => {
    const withPlace = {
      destinationLabel: "Casa",
      destinationKind: "SAFE_PLACE" as const,
      destinationRadiusMeters: 150,
    };

    it("mostra Destino e Área de chegada, sem coordenadas", async () => {
      const api = createMockApi({ getJourney: jest.fn(async () => journey(withPlace)) });
      await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
        api,
      });
      expect(await screen.findByText("Destino")).toBeOnTheScreen();
      expect(screen.getByText("Casa")).toBeOnTheScreen();
      // Complementares ficam em "Mais detalhes" (design system v2).
      expect(screen.queryByText("Área de chegada")).not.toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId("journey-more-details"));
      expect(screen.getByText("Área de chegada")).toBeOnTheScreen();
      expect(screen.getByText("Início")).toBeOnTheScreen();
      expect(screen.getByText("150 m")).toBeOnTheScreen();
      expect(screen.queryByTestId("journey-area-entered")).not.toBeOnTheScreen();
    });

    it("dono que entrou na área: pede confirmação; nunca diz que chegou em segurança", async () => {
      const api = createMockApi({
        getJourney: jest.fn(async () =>
          journey({ ...withPlace, destinationAreaEnteredAt: NOW.toISOString() }),
        ),
      });
      await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
        api,
      });
      expect(
        await screen.findByText(
          "Você entrou na área do destino. Confirme quando estiver em segurança.",
        ),
      ).toBeOnTheScreen();
      expect(screen.getByText("A caminho")).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId("journey-more-details"));
      expect(screen.getByText("Entrou na área às")).toBeOnTheScreen();
      expect(screen.queryByText(/chegou em segurança|chegada confirmada/i)).not.toBeOnTheScreen();
      // A confirmação continua manual.
      expect(screen.getByText("CHEGUEI EM SEGURANÇA")).toBeOnTheScreen();
    });

    it("membro vê a entrada na área com a confirmação ainda pendente", async () => {
      const api = createMockApi({
        getJourney: jest.fn(async () =>
          journey({ ...withPlace, user: other, destinationAreaEnteredAt: NOW.toISOString() }),
        ),
      });
      await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
        api,
      });
      expect(
        await screen.findByText(
          "Maria entrou na área do destino. A confirmação de segurança ainda está pendente.",
        ),
      ).toBeOnTheScreen();
      expect(screen.queryByText("CHEGUEI EM SEGURANÇA")).not.toBeOnTheScreen();
      expect(screen.queryByText(/chegou em segurança/i)).not.toBeOnTheScreen();
    });

    it("trajeto já encerrado não mostra o aviso de entrada", async () => {
      const api = createMockApi({
        getJourney: jest.fn(async () =>
          journey({
            ...withPlace,
            status: "ARRIVED",
            arrivedAt: NOW.toISOString(),
            destinationAreaEnteredAt: NOW.toISOString(),
          }),
        ),
      });
      await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
        api,
      });
      expect(await screen.findByText("Chegada confirmada com segurança.")).toBeOnTheScreen();
      expect(screen.queryByTestId("journey-area-entered")).not.toBeOnTheScreen();
    });

    it("evento realtime JOURNEY_DESTINATION_AREA_ENTERED recarrega via REST", async () => {
      const api = createMockApi({
        getJourney: jest
          .fn()
          .mockResolvedValueOnce(journey({ ...withPlace, user: other }))
          .mockResolvedValue(
            journey({ ...withPlace, user: other, destinationAreaEnteredAt: NOW.toISOString() }),
          ),
      });
      const realtime = createMockRealtime({ resyncVersion: 1 });
      await render(
        <AuthContext.Provider value={createAuthValue(api)}>
          <RealtimeContext.Provider value={realtime}>
            <JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />
          </RealtimeContext.Provider>
        </AuthContext.Provider>,
      );
      expect(await screen.findByText("A caminho")).toBeOnTheScreen();
      await act(async () =>
        realtime.emit({
          version: 1,
          type: "JOURNEY_DESTINATION_AREA_ENTERED",
          eventId: "e-area",
          occurredAt: NOW.toISOString(),
          data: { journeyId: "journey-1", groupId: "group-1", userId: "user-2" },
        }),
      );
      expect(
        await screen.findByText(
          "Maria entrou na área do destino. A confirmação de segurança ainda está pendente.",
        ),
      ).toBeOnTheScreen();
      expect(api.getJourney).toHaveBeenCalledTimes(2);
    });
  });
});

describe("JourneyDetailsScreen — bateria e conexão ao encerrar o trajeto (ADR 0020)", () => {
  beforeEach(async () => {
    resetDeviceStatusRegistry();
    await revocationLedger.bind(testUser.id, null);
  });
  afterEach(() => {
    resetDeviceStatusRegistry();
  });

  it("CHEGUEI EM SEGURANÇA para a bateria na hora, sem esperar o evento do realtime", async () => {
    const api = createMockApi({
      getJourney: jest.fn(async () => journey()),
      arriveJourney: jest.fn(async () =>
        journey({ status: "ARRIVED", arrivedAt: NOW.toISOString() }),
      ),
      startDeviceStatus: jest.fn(async () => ({
        shareId: "0f0f0f0f-0000-4000-8000-000000000001",
        lastSequence: 0,
        serverNow: NOW.toISOString(),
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
    const controller = getDeviceStatusController("journey", "journey-1", api, {
      addTick: () => () => undefined,
      watchCharging: () => ({ remove: () => undefined }),
      addAppStateListener: () => ({ remove: () => undefined }),
      isForeground: () => false,
    });
    await controller.start();
    expect(controller.isActive()).toBe(true);

    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(controller.isActive()).toBe(true);
    await fireEvent.press(await screen.findByText("CHEGUEI EM SEGURANÇA"));
    await waitFor(() => expect(controller.getSnapshot().state).toBe("STOPPED"));
    expect(api.stopDeviceStatus).not.toHaveBeenCalled();
  });
});
