import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import { AuthContext } from "../../auth/AuthContext";
import { ApiError, type SafeJourney } from "../../lib/api";
import { DEADLINE_RESYNC_DELAYS_MS } from "../../lib/deadline-resync";
import { noteServerDate, resetServerClock } from "../../lib/server-clock";
import { RealtimeContext } from "../../realtime/RealtimeProvider";
import {
  createAuthValue,
  createMockApi,
  createMockNav,
  createMockRealtime,
  renderWithAuth,
  testUser,
} from "../../test-utils/renderWithAuth";
import { JourneysHomeSection } from "../JourneysHomeSection";

const NOW = new Date("2026-09-12T21:00:00.000Z");

function journey(overrides: Partial<SafeJourney> = {}): SafeJourney {
  return {
    id: "journey-1",
    groupId: "group-1",
    groupName: "Família",
    user: { id: testUser.id, name: testUser.name },
    status: "ACTIVE",
    destinationLabel: "Casa",
    expectedArrivalAt: new Date(NOW.getTime() + 35 * 60 * 1000).toISOString(),
    liveLocationEnabled: false,
    startedAt: NOW.toISOString(),
    arrivedAt: null,
    cancelledAt: null,
    overdueAt: null,
    createdAt: NOW.toISOString(),
    ...overrides,
  };
}

/**
 * Avança o relógio em passos de 1 s, cada um no seu `act`: assim a tela
 * re-renderiza (e os efeitos rodam) entre um tique e outro, como no aparelho.
 */
async function advance(ms: number, stepMs = 1000): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += stepMs) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(Math.min(stepMs, ms - elapsed));
    });
  }
}

function listByStatus(active: SafeJourney[], overdue: SafeJourney[] = []) {
  return jest.fn(async (status?: string) => (status === "OVERDUE" ? overdue : active));
}

describe("JourneysHomeSection", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
    resetServerClock();
  });

  it("sem trajeto ativo: explica e oferece INICIAR TRAJETO", async () => {
    const api = createMockApi({ listMyJourneys: listByStatus([]) });
    const nav = createMockNav();
    await renderWithAuth(<JourneysHomeSection nav={nav} />, { api });

    expect(await screen.findByText("Trajeto seguro")).toBeOnTheScreen();
    expect(
      screen.getByText(
        "Compartilhe com seu grupo que você está a caminho e confirme quando chegar.",
      ),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "newJourney" });
  });

  it("com trajeto ativo: destino, chegada prevista, contador; CHEGUEI EM SEGURANÇA confirma via API", async () => {
    const api = createMockApi({
      listMyJourneys: listByStatus([journey()]),
      arriveJourney: jest.fn(async () => journey({ status: "ARRIVED" })),
    });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });

    expect(await screen.findByText("Trajeto em andamento")).toBeOnTheScreen();
    expect(screen.getByText("Destino: Casa")).toBeOnTheScreen();
    expect(screen.getByText(/^Chegada prevista: \d{2}:\d{2}$/)).toBeOnTheScreen();
    expect(screen.getByText("Faltam 35 min")).toBeOnTheScreen();

    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("Faltam 34 min")).toBeOnTheScreen();

    await fireEvent.press(screen.getByText("CHEGUEI EM SEGURANÇA"));
    await waitFor(() => expect(api.arriveJourney).toHaveBeenCalledWith("journey-1"));
  });

  it("contador zerado: deixa de dizer 'em andamento' e consulta o backend; NÃO marca vencido localmente", async () => {
    const soon = journey({ expectedArrivalAt: new Date(NOW.getTime() + 5000).toISOString() });
    const api = createMockApi({ listMyJourneys: listByStatus([soon]) });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Faltam 5 s")).toBeOnTheScreen();
    expect(api.listMyJourneys).toHaveBeenCalledTimes(2);

    await advance(6000);
    expect(
      screen.getByText("Prazo encerrado. Aguardando confirmação do servidor..."),
    ).toBeOnTheScreen();
    expect(screen.getByText("Horário de chegada atingido")).toBeOnTheScreen();
    expect(screen.queryByText("Trajeto em andamento")).not.toBeOnTheScreen();
    expect(screen.queryByText("Trajeto não confirmado")).not.toBeOnTheScreen();
    expect(screen.queryByText(/^Faltam/)).not.toBeOnTheScreen();
    await waitFor(() => expect(api.listMyJourneys).toHaveBeenCalledTimes(4));
  });

  it("scheduler atrasado + realtime perdido: resync REST com backoff converge para OVERDUE e para", async () => {
    const soon = journey({ expectedArrivalAt: new Date(NOW.getTime() + 5000).toISOString() });
    const server = { status: "ACTIVE" as "ACTIVE" | "OVERDUE" };
    const api = createMockApi({
      listMyJourneys: jest.fn(async (status?: string) => {
        const current =
          server.status === "OVERDUE"
            ? { ...soon, status: "OVERDUE" as const, overdueAt: soon.expectedArrivalAt }
            : soon;
        return status === current.status ? [current] : [];
      }),
    });
    // Sem RealtimeContext: nenhum evento JOURNEY_OVERDUE vai chegar.
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Trajeto em andamento")).toBeOnTheScreen();

    // Zera: primeira consulta imediata, servidor ainda ACTIVE.
    await advance(6000);
    expect(api.listMyJourneys).toHaveBeenCalledTimes(4);
    expect(screen.getByText("Horário de chegada atingido")).toBeOnTheScreen();

    // Segunda tentativa (backoff curto), ainda ACTIVE.
    await advance(DEADLINE_RESYNC_DELAYS_MS[1]!);
    expect(api.listMyJourneys).toHaveBeenCalledTimes(6);

    // O scheduler do servidor roda; a próxima tentativa enxerga OVERDUE.
    server.status = "OVERDUE";
    await advance(DEADLINE_RESYNC_DELAYS_MS[2]!);
    expect(api.listMyJourneys).toHaveBeenCalledTimes(8);
    expect(screen.getByText("Trajeto não confirmado")).toBeOnTheScreen();
    expect(screen.getByText("O prazo esperado passou sem confirmação.")).toBeOnTheScreen();
    expect(screen.getByText("Confirme quando estiver em segurança.")).toBeOnTheScreen();
    expect(screen.getByText("CHEGUEI EM SEGURANÇA")).toBeOnTheScreen();
    expect(screen.queryByText(/Chegada confirmada/)).not.toBeOnTheScreen();

    // Confirmado pelo servidor: nada de polling depois disso.
    await advance(10 * 60_000);
    expect(api.listMyJourneys).toHaveBeenCalledTimes(8);
  });

  it("servidor nunca confirma: tentativas são limitadas e a tela nunca simula ARRIVED", async () => {
    const soon = journey({ expectedArrivalAt: new Date(NOW.getTime() + 5000).toISOString() });
    const api = createMockApi({ listMyJourneys: listByStatus([soon]) });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    await screen.findByText("Trajeto em andamento");

    await advance(30 * 60_000);
    // 1 carga inicial + tentativas do backoff, 2 chamadas (ACTIVE/OVERDUE) cada.
    expect(api.listMyJourneys).toHaveBeenCalledTimes(2 + 2 * DEADLINE_RESYNC_DELAYS_MS.length);
    expect(screen.getByText("Horário de chegada atingido")).toBeOnTheScreen();
    expect(screen.queryByText(/Chegada confirmada/)).not.toBeOnTheScreen();
    expect(screen.queryByText("INICIAR TRAJETO")).not.toBeOnTheScreen();
  });

  it("app aberto depois do vencimento (cold start) com scheduler ainda pendente converge para OVERDUE", async () => {
    const past = journey({ expectedArrivalAt: new Date(NOW.getTime() - 3000).toISOString() });
    let calls = 0;
    const api = createMockApi({
      listMyJourneys: jest.fn(async (status?: string) => {
        calls += 1;
        // As duas primeiras chamadas (carga inicial) ainda veem ACTIVE.
        const current =
          calls > 2 ? { ...past, status: "OVERDUE" as const, overdueAt: NOW.toISOString() } : past;
        return status === current.status ? [current] : [];
      }),
    });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Horário de chegada atingido")).toBeOnTheScreen();

    await advance(1000);
    expect(screen.getByText("Trajeto não confirmado")).toBeOnTheScreen();
  });

  it("volta ao primeiro plano após o vencimento recarrega e mostra OVERDUE", async () => {
    const handlers: Array<(state: AppStateStatus) => void> = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, handler) => {
      handlers.push(handler as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
    const server = { overdue: false };
    const active = journey();
    const api = createMockApi({
      listMyJourneys: jest.fn(async (status?: string) => {
        if (status === "OVERDUE") {
          return server.overdue ? [{ ...active, status: "OVERDUE" as const }] : [];
        }
        return server.overdue ? [] : [active];
      }),
    });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Trajeto em andamento")).toBeOnTheScreen();

    // App em segundo plano; o servidor vence o trajeto nesse meio-tempo.
    await act(async () => handlers.forEach((handler) => handler("background")));
    server.overdue = true;
    await act(async () => handlers.forEach((handler) => handler("active")));

    expect(await screen.findByText("Trajeto não confirmado")).toBeOnTheScreen();
    jest.restoreAllMocks();
  });

  it("relógio do aparelho atrasado: o contador segue o relógio do servidor (cabeçalho Date)", async () => {
    // Servidor 5 min à frente do aparelho.
    noteServerDate(new Date(NOW.getTime() + 5 * 60_000).toUTCString(), NOW.getTime());
    const api = createMockApi({ listMyJourneys: listByStatus([journey()]) });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    // Chegada prevista em 35 min no relógio local = 30 min no do servidor.
    expect(await screen.findByText("Faltam 30 min")).toBeOnTheScreen();
  });

  it("relógio do aparelho adiantado: não zera antes do servidor", async () => {
    // Aparelho 2 min à frente: servidor está 2 min atrás.
    noteServerDate(new Date(NOW.getTime() - 2 * 60_000).toUTCString(), NOW.getTime());
    const nearly = journey({ expectedArrivalAt: new Date(NOW.getTime() + 60_000).toISOString() });
    const api = createMockApi({ listMyJourneys: listByStatus([nearly]) });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Faltam 3 min")).toBeOnTheScreen();
    await advance(90_000);
    expect(screen.getByText("Trajeto em andamento")).toBeOnTheScreen();
    expect(api.listMyJourneys).toHaveBeenCalledTimes(2);
  });

  it("fuso horário: o contador usa o instante absoluto, não o fuso do texto ISO", async () => {
    // 21:35Z escrito como 18:35-03:00.
    const api = createMockApi({
      listMyJourneys: listByStatus([
        journey({ expectedArrivalAt: "2026-09-12T18:35:00.000-03:00" }),
      ]),
    });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Faltam 35 min")).toBeOnTheScreen();
  });

  it("cancelar exige confirmação", async () => {
    const api = createMockApi({
      listMyJourneys: listByStatus([journey()]),
      cancelJourney: jest.fn(async () => journey({ status: "CANCELLED" })),
    });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByText("CANCELAR TRAJETO"));
    expect(api.cancelJourney).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Manter trajeto"));
    await fireEvent.press(screen.getByText("CANCELAR TRAJETO"));
    await fireEvent.press(screen.getByText("Sim, cancelar"));
    await waitFor(() => expect(api.cancelJourney).toHaveBeenCalledWith("journey-1"));
  });

  it("trajeto vencido do dono: aviso e CHEGUEI EM SEGURANÇA; erro da API em pt-BR", async () => {
    const api = createMockApi({
      listMyJourneys: listByStatus(
        [],
        [journey({ status: "OVERDUE", overdueAt: NOW.toISOString() })],
      ),
      arriveJourney: jest.fn(async () => {
        throw new ApiError("INVALID_JOURNEY_TRANSITION", "x", 409);
      }),
    });
    await renderWithAuth(<JourneysHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Trajeto não confirmado")).toBeOnTheScreen();
    expect(screen.getByText("O prazo esperado passou sem confirmação.")).toBeOnTheScreen();

    await fireEvent.press(screen.getByText("CHEGUEI EM SEGURANÇA"));
    expect(await screen.findByText("Este trajeto já foi encerrado.")).toBeOnTheScreen();
  });

  it("eventos realtime de trajeto recarregam via REST; eventos de alerta não", async () => {
    const api = createMockApi({ listMyJourneys: listByStatus([]) });
    const realtime = createMockRealtime();
    await render(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <JourneysHomeSection nav={createMockNav()} />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    await screen.findByText("INICIAR TRAJETO");
    expect(api.listMyJourneys).toHaveBeenCalledTimes(2);

    await act(async () =>
      realtime.emit({
        version: 1,
        type: "ALERT_CREATED",
        eventId: "e0",
        occurredAt: NOW.toISOString(),
        data: { alertId: "a", groupId: "g" },
      }),
    );
    expect(api.listMyJourneys).toHaveBeenCalledTimes(2);

    await act(async () =>
      realtime.emit({
        version: 1,
        type: "JOURNEY_OVERDUE",
        eventId: "e1",
        occurredAt: NOW.toISOString(),
        data: { journeyId: "c", groupId: "g", userId: "u" },
      }),
    );
    await waitFor(() => expect(api.listMyJourneys).toHaveBeenCalledTimes(4));
  });
});
