import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import type { SafePlaceSummary } from "../../../lib/api";
import { createMockApi, createMockNav, renderWithAuth } from "../../../test-utils/renderWithAuth";
import { SafePlacesScreen } from "../SafePlacesScreen";

function place(overrides: Partial<SafePlaceSummary> = {}): SafePlaceSummary {
  return {
    id: "place-1",
    name: "Casa",
    radiusMeters: 150,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("SafePlacesScreen", () => {
  it("lista nome e raio (sem coordenadas) com editar e excluir", async () => {
    const api = createMockApi({
      listSafePlaces: jest.fn(async () => [
        place(),
        place({ id: "place-2", name: "Trabalho", radiusMeters: 500 }),
      ]),
    });
    const nav = createMockNav();
    await renderWithAuth(<SafePlacesScreen nav={nav} />, { api });

    expect(await screen.findByText("Casa")).toBeOnTheScreen();
    expect(screen.getByText("Raio: 150 m")).toBeOnTheScreen();
    expect(screen.getByText("Trabalho")).toBeOnTheScreen();
    expect(screen.getByText("Raio: 500 m")).toBeOnTheScreen();
    // Nunca exibe coordenadas cruas.
    expect(screen.queryByText(/-?\d+\.\d{3,}/)).not.toBeOnTheScreen();
    expect(
      screen.getByText(/O SafeCircle não acompanha sua localização fora de um trajeto/),
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText("Editar Trabalho"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "safePlaceForm", safePlaceId: "place-2" });

    await fireEvent.press(screen.getByText("ADICIONAR LOCAL SEGURO"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "safePlaceForm" });
  });

  it("estado vazio explica o recurso e permite adicionar", async () => {
    const nav = createMockNav();
    await renderWithAuth(<SafePlacesScreen nav={nav} />, { api: createMockApi() });

    expect(await screen.findByText("Nenhum Local Seguro cadastrado.")).toBeOnTheScreen();
    expect(screen.getByText(/Cadastre lugares como Casa ou Trabalho/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("ADICIONAR LOCAL SEGURO"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "safePlaceForm" });
  });

  it("excluir pede confirmação, chama a API e some da lista; Manter não exclui", async () => {
    const api = createMockApi({ listSafePlaces: jest.fn(async () => [place()]) });
    await renderWithAuth(<SafePlacesScreen nav={createMockNav()} />, { api });
    expect(await screen.findByText("Casa")).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText("Excluir Casa"));
    expect(
      screen.getByText(/Trajetos já iniciados com este destino não são afetados/),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("Manter"));
    expect(api.deleteSafePlace).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText("Excluir Casa"));
    await fireEvent.press(screen.getByText("Sim, excluir"));
    await waitFor(() => expect(api.deleteSafePlace).toHaveBeenCalledWith("place-1"));
    expect(await screen.findByText("Local Seguro excluído.")).toBeOnTheScreen();
    expect(screen.queryByText("Casa")).not.toBeOnTheScreen();
    expect(screen.getByText("Nenhum Local Seguro cadastrado.")).toBeOnTheScreen();
  });

  it("no limite de 20 o botão de adicionar fica desabilitado com explicação", async () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      place({ id: `place-${index}`, name: `Local ${index}` }),
    );
    const nav = createMockNav();
    await renderWithAuth(<SafePlacesScreen nav={nav} />, {
      api: createMockApi({ listSafePlaces: jest.fn(async () => many) }),
    });
    expect(await screen.findByText("Local 19")).toBeOnTheScreen();
    expect(
      screen.getByText("Você já tem 20 Locais Seguros. Exclua um para cadastrar outro."),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("ADICIONAR LOCAL SEGURO"));
    expect(nav.navigate).not.toHaveBeenCalled();
  });
});
