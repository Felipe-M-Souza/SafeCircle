import { Text } from "react-native";
import { act, render, screen } from "@testing-library/react-native";
import { AuthContext } from "../../auth/AuthContext";
import type { JourneyRoute } from "../../lib/api";
import { createAuthValue, createMockApi } from "../../test-utils/renderWithAuth";
import { useJourneyRoute } from "../useJourneyRoute";

/** Rota SINTÉTICA mínima: só o que a sonda mostra (o id do trajeto). */
function routeOf(journeyId: string): JourneyRoute {
  return { journeyId } as unknown as JourneyRoute;
}

function Probe({ journeyId, receivedAt }: { journeyId: string; receivedAt: string | null }) {
  const state = useJourneyRoute(journeyId, true, receivedAt, 30_000);
  const label =
    state.status === "ready"
      ? `ready:${(state.route as unknown as { journeyId: string }).journeyId}`
      : state.status;
  return <Text testID="route-state">{label}</Text>;
}

describe("useJourneyRoute — Codex P2: troca de trajeto na mesma tela", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("B nunca mostra a rota de A; resposta atrasada de A é descartada; agendado de A é cancelado", async () => {
    let resolveA: (route: JourneyRoute) => void = () => {};
    const getJourneyRoute = jest.fn((id: string) =>
      id === "journey-a"
        ? new Promise<JourneyRoute>((resolve) => {
            resolveA = resolve;
          })
        : Promise.resolve(routeOf(id)),
    );
    const api = createMockApi({ getJourneyRoute: getJourneyRoute as never });
    const value = createAuthValue(api);
    const ui = (journeyId: string, receivedAt: string) => (
      <AuthContext.Provider value={value}>
        <Probe journeyId={journeyId} receivedAt={receivedAt} />
      </AuthContext.Provider>
    );
    const view = await render(ui("journey-a", "t1"));
    expect(screen.getByTestId("route-state")).toHaveTextContent("loading");

    // Ponto novo em A dentro de 30 s → agenda consulta de A.
    await view.rerender(ui("journey-a", "t2"));
    // A tela passa a mostrar B (notificação): busca B na hora, sem limite.
    await view.rerender(ui("journey-b", "t3"));
    await act(async () => {});
    expect(screen.getByTestId("route-state")).toHaveTextContent("ready:journey-b");

    // Resposta atrasada de A chega depois: ignorada.
    await act(async () => resolveA(routeOf("journey-a")));
    expect(screen.getByTestId("route-state")).toHaveTextContent("ready:journey-b");

    // O agendado de A não dispara consulta de A.
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(getJourneyRoute.mock.calls.filter(([id]) => id === "journey-a")).toHaveLength(1);
  });
});
