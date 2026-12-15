import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import { AuthContext } from "../../auth/AuthContext";
import { ApiError, type SafetyCheckin } from "../../lib/api";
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
import { CheckinsHomeSection } from "../CheckinsHomeSection";

const NOW = new Date("2026-09-12T21:00:00.000Z");

function checkin(overrides: Partial<SafetyCheckin> = {}): SafetyCheckin {
  return {
    id: "checkin-1",
    groupId: "group-1",
    groupName: "Família",
    user: { id: testUser.id, name: testUser.name },
    status: "ACTIVE",
    dueAt: new Date(NOW.getTime() + 24 * 60 * 1000).toISOString(),
    confirmedAt: null,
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

/** listMyCheckins responde por status: ACTIVE e OVERDUE. */
function listByStatus(active: SafetyCheckin[], overdue: SafetyCheckin[] = []) {
  return jest.fn(async (status?: string) => (status === "OVERDUE" ? overdue : active));
}

describe("CheckinsHomeSection", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
    resetServerClock();
  });

  it("sem check-in ativo: explica e oferece INICIAR CHECK-IN", async () => {
    const api = createMockApi({ listMyCheckins: listByStatus([]) });
    const nav = createMockNav();
    await renderWithAuth(<CheckinsHomeSection nav={nav} />, { api });

    expect(await screen.findByText("Check-in de segurança")).toBeOnTheScreen();
    expect(
      screen.getByText(
        "Avise seu grupo que você pretende confirmar que está bem até um determinado horário.",
      ),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("INICIAR CHECK-IN"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "newCheckin" });
  });

  it("com check-in ativo: mostra grupo, prazo e contador visual; ESTOU BEM confirma via API", async () => {
    const api = createMockApi({
      listMyCheckins: listByStatus([checkin()]),
      confirmCheckinSafe: jest.fn(async () => checkin({ status: "SAFE" })),
    });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });

    expect(await screen.findByText("Check-in ativo")).toBeOnTheScreen();
    expect(screen.getByText("Família")).toBeOnTheScreen();
    expect(screen.getByText(/^Confirme até \d{2}:\d{2}$/)).toBeOnTheScreen();
    expect(screen.getByText("Faltam 24 min")).toBeOnTheScreen();

    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("Faltam 23 min")).toBeOnTheScreen();

    await fireEvent.press(screen.getByText("ESTOU BEM"));
    await waitFor(() => expect(api.confirmCheckinSafe).toHaveBeenCalledWith("checkin-1"));
    await waitFor(() => expect(api.listMyCheckins).toHaveBeenCalledTimes(4));
  });

  it("contador zerado: deixa de dizer 'ativo' e consulta o backend; NÃO marca vencido nem SAFE localmente", async () => {
    const soon = checkin({ dueAt: new Date(NOW.getTime() + 5000).toISOString() });
    const api = createMockApi({ listMyCheckins: listByStatus([soon]) });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Faltam 5 s")).toBeOnTheScreen();
    expect(api.listMyCheckins).toHaveBeenCalledTimes(2);

    await advance(6000);
    expect(
      screen.getByText("Prazo encerrado. Aguardando confirmação do servidor..."),
    ).toBeOnTheScreen();
    expect(screen.getByText("Prazo atingido")).toBeOnTheScreen();
    expect(screen.queryByText("Check-in ativo")).not.toBeOnTheScreen();
    expect(screen.queryByText("Check-in não confirmado")).not.toBeOnTheScreen();
    expect(screen.queryByText(/Confirmou que está bem|Você confirmou/)).not.toBeOnTheScreen();
    // Sem contador negativo.
    expect(screen.queryByText(/^Faltam/)).not.toBeOnTheScreen();
    expect(screen.queryByText(/-\d/)).not.toBeOnTheScreen();
    await waitFor(() => expect(api.listMyCheckins).toHaveBeenCalledTimes(4));
  });

  it("scheduler atrasado + realtime perdido: resync REST com backoff converge para OVERDUE e para", async () => {
    const soon = checkin({ dueAt: new Date(NOW.getTime() + 5000).toISOString() });
    const server = { status: "ACTIVE" as "ACTIVE" | "OVERDUE" };
    const api = createMockApi({
      listMyCheckins: jest.fn(async (status?: string) => {
        const current =
          server.status === "OVERDUE"
            ? { ...soon, status: "OVERDUE" as const, overdueAt: soon.dueAt }
            : soon;
        return status === current.status ? [current] : [];
      }),
    });
    // Sem RealtimeContext: nenhum evento CHECKIN_OVERDUE vai chegar.
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Check-in ativo")).toBeOnTheScreen();

    // Zera: primeira consulta imediata, servidor ainda ACTIVE.
    await advance(6000);
    expect(api.listMyCheckins).toHaveBeenCalledTimes(4);
    expect(screen.getByText("Prazo atingido")).toBeOnTheScreen();

    // Segunda tentativa (backoff curto), ainda ACTIVE.
    await advance(DEADLINE_RESYNC_DELAYS_MS[1]!);
    expect(api.listMyCheckins).toHaveBeenCalledTimes(6);

    // O scheduler do servidor roda; a próxima tentativa enxerga OVERDUE.
    server.status = "OVERDUE";
    await advance(DEADLINE_RESYNC_DELAYS_MS[2]!);
    expect(api.listMyCheckins).toHaveBeenCalledTimes(8);
    expect(screen.getByText("Check-in não confirmado")).toBeOnTheScreen();
    expect(screen.getByText("Seu check-in venceu sem confirmação.")).toBeOnTheScreen();
    expect(screen.getByText("Confirme quando estiver em segurança.")).toBeOnTheScreen();
    expect(screen.getByText("ESTOU BEM")).toBeOnTheScreen();
    expect(screen.queryByText("CANCELAR CHECK-IN")).not.toBeOnTheScreen();

    // Confirmado pelo servidor: nada de polling depois disso.
    await advance(10 * 60_000);
    expect(api.listMyCheckins).toHaveBeenCalledTimes(8);
  });

  it("servidor nunca confirma: tentativas são limitadas e a tela nunca simula SAFE", async () => {
    const soon = checkin({ dueAt: new Date(NOW.getTime() + 5000).toISOString() });
    const api = createMockApi({ listMyCheckins: listByStatus([soon]) });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    await screen.findByText("Check-in ativo");

    await advance(30 * 60_000);
    // 1 carga inicial + tentativas do backoff, 2 chamadas (ACTIVE/OVERDUE) cada.
    expect(api.listMyCheckins).toHaveBeenCalledTimes(2 + 2 * DEADLINE_RESYNC_DELAYS_MS.length);
    expect(screen.getByText("Prazo atingido")).toBeOnTheScreen();
    expect(screen.queryByText(/Confirmou que está bem|Você confirmou/)).not.toBeOnTheScreen();
    expect(screen.queryByText("INICIAR CHECK-IN")).not.toBeOnTheScreen();
  });

  it("app aberto depois do vencimento (cold start) com scheduler ainda pendente converge para OVERDUE", async () => {
    const past = checkin({ dueAt: new Date(NOW.getTime() - 3000).toISOString() });
    let calls = 0;
    const api = createMockApi({
      listMyCheckins: jest.fn(async (status?: string) => {
        calls += 1;
        // As duas primeiras chamadas (carga inicial) ainda veem ACTIVE.
        const current =
          calls > 2 ? { ...past, status: "OVERDUE" as const, overdueAt: NOW.toISOString() } : past;
        return status === current.status ? [current] : [];
      }),
    });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Prazo atingido")).toBeOnTheScreen();

    await advance(1000);
    expect(screen.getByText("Check-in não confirmado")).toBeOnTheScreen();
  });

  it("volta ao primeiro plano após o vencimento recarrega e mostra OVERDUE", async () => {
    const handlers: Array<(state: AppStateStatus) => void> = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, handler) => {
      handlers.push(handler as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
    const server = { overdue: false };
    const active = checkin();
    const api = createMockApi({
      listMyCheckins: jest.fn(async (status?: string) => {
        if (status === "OVERDUE") {
          return server.overdue ? [{ ...active, status: "OVERDUE" as const }] : [];
        }
        return server.overdue ? [] : [active];
      }),
    });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Check-in ativo")).toBeOnTheScreen();

    // App em segundo plano; o servidor vence o check-in nesse meio-tempo.
    await act(async () => handlers.forEach((handler) => handler("background")));
    server.overdue = true;
    await act(async () => handlers.forEach((handler) => handler("active")));

    expect(await screen.findByText("Check-in não confirmado")).toBeOnTheScreen();
    jest.restoreAllMocks();
  });

  it("offline no vencimento: a falha do resync não inventa estado; a tentativa seguinte converge", async () => {
    const soon = checkin({ dueAt: new Date(NOW.getTime() + 2000).toISOString() });
    const server = { mode: "active" as "active" | "offline" | "overdue" };
    const api = createMockApi({
      listMyCheckins: jest.fn(async (status?: string) => {
        if (server.mode === "offline") throw new ApiError("NETWORK_ERROR", "offline", 0);
        const current =
          server.mode === "overdue"
            ? { ...soon, status: "OVERDUE" as const, overdueAt: soon.dueAt }
            : soon;
        return status === current.status ? [current] : [];
      }),
    });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Check-in ativo")).toBeOnTheScreen();

    server.mode = "offline";
    await advance(3000);
    // Mantém o último estado conhecido + estado intermediário; não inventa SAFE.
    expect(screen.getByText("Prazo atingido")).toBeOnTheScreen();

    server.mode = "overdue";
    await advance(DEADLINE_RESYNC_DELAYS_MS[1]!);
    expect(screen.getByText("Check-in não confirmado")).toBeOnTheScreen();
  });

  it("relógio do aparelho atrasado: o contador segue o relógio do servidor (cabeçalho Date)", async () => {
    // Servidor 5 min à frente do aparelho.
    noteServerDate(new Date(NOW.getTime() + 5 * 60_000).toUTCString(), NOW.getTime());
    const api = createMockApi({ listMyCheckins: listByStatus([checkin()]) });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    // Prazo em 24 min no relógio local = 19 min no do servidor.
    expect(await screen.findByText("Faltam 19 min")).toBeOnTheScreen();
  });

  it("relógio do aparelho adiantado: não zera antes do servidor", async () => {
    // Aparelho 2 min à frente: servidor está 2 min atrás.
    noteServerDate(new Date(NOW.getTime() - 2 * 60_000).toUTCString(), NOW.getTime());
    const nearly = checkin({ dueAt: new Date(NOW.getTime() + 60_000).toISOString() });
    const api = createMockApi({ listMyCheckins: listByStatus([nearly]) });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Faltam 3 min")).toBeOnTheScreen();
    await advance(90_000);
    expect(screen.getByText("Check-in ativo")).toBeOnTheScreen();
    expect(api.listMyCheckins).toHaveBeenCalledTimes(2);
  });

  it("fuso horário: o contador usa o instante absoluto, não o fuso do texto ISO", async () => {
    // 21:24Z escrito como 18:24-03:00.
    const api = createMockApi({
      listMyCheckins: listByStatus([checkin({ dueAt: "2026-09-12T18:24:00.000-03:00" })]),
    });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Faltam 24 min")).toBeOnTheScreen();
  });

  it("cancelar exige confirmação", async () => {
    const api = createMockApi({
      listMyCheckins: listByStatus([checkin()]),
      cancelCheckin: jest.fn(async () => checkin({ status: "CANCELLED" })),
    });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByText("CANCELAR CHECK-IN"));
    expect(api.cancelCheckin).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Manter check-in"));
    await fireEvent.press(screen.getByText("CANCELAR CHECK-IN"));
    await fireEvent.press(screen.getByText("Sim, cancelar"));
    await waitFor(() => expect(api.cancelCheckin).toHaveBeenCalledWith("checkin-1"));
  });

  it("check-in vencido do dono: aviso e ESTOU BEM; erro da API em pt-BR", async () => {
    const api = createMockApi({
      listMyCheckins: listByStatus(
        [],
        [checkin({ status: "OVERDUE", overdueAt: NOW.toISOString() })],
      ),
      confirmCheckinSafe: jest.fn(async () => {
        throw new ApiError("INVALID_CHECKIN_TRANSITION", "x", 409);
      }),
    });
    await renderWithAuth(<CheckinsHomeSection nav={createMockNav()} />, { api });
    expect(await screen.findByText("Check-in não confirmado")).toBeOnTheScreen();
    expect(screen.getByText("Seu check-in venceu sem confirmação.")).toBeOnTheScreen();
    expect(screen.getByText("Confirme quando estiver em segurança.")).toBeOnTheScreen();
    expect(screen.queryByText("CANCELAR CHECK-IN")).not.toBeOnTheScreen();

    await fireEvent.press(screen.getByText("ESTOU BEM"));
    expect(await screen.findByText("Este check-in já foi encerrado.")).toBeOnTheScreen();
  });

  it("eventos realtime de check-in recarregam via REST; eventos de alerta não", async () => {
    const api = createMockApi({ listMyCheckins: listByStatus([]) });
    const realtime = createMockRealtime();
    await render(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <CheckinsHomeSection nav={createMockNav()} />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    await screen.findByText("INICIAR CHECK-IN");
    expect(api.listMyCheckins).toHaveBeenCalledTimes(2);

    await act(async () =>
      realtime.emit({
        version: 1,
        type: "ALERT_CREATED",
        eventId: "e0",
        occurredAt: NOW.toISOString(),
        data: { alertId: "a", groupId: "g" },
      }),
    );
    expect(api.listMyCheckins).toHaveBeenCalledTimes(2);

    await act(async () =>
      realtime.emit({
        version: 1,
        type: "CHECKIN_OVERDUE",
        eventId: "e1",
        occurredAt: NOW.toISOString(),
        data: { checkinId: "c", groupId: "g", userId: "u" },
      }),
    );
    await waitFor(() => expect(api.listMyCheckins).toHaveBeenCalledTimes(4));
  });
});
