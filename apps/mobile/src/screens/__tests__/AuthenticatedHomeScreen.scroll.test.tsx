import { screen } from "@testing-library/react-native";
import { AuthenticatedHomeScreen } from "../AuthenticatedHomeScreen";
import { ProfileScreen } from "../profile/ProfileScreen";
import { createMockApi, createMockNav, renderWithAuth } from "../../test-utils/renderWithAuth";

jest.mock("../../lib/location", () => ({
  captureInitialLocation: jest.fn(async () => null),
}));

function contentStyle(node: { props: Record<string, unknown> }) {
  const style = node.props.contentContainerStyle;
  return Array.isArray(style) ? Object.assign({}, ...style) : (style as Record<string, unknown>);
}

/**
 * Achado em aparelho (2026-09-16): a home não rolava e cortava o conteúdo
 * abaixo da dobra (grupos, convites, sair, excluir conta, rodapé). As telas
 * das abas precisam ser um ScrollView cujo conteúdo cresce (flexGrow) em vez
 * de um View com flex fixo. Sair, excluir conta e a versão agora ficam no
 * Perfil (design system v2) — e continuam alcançáveis.
 */
describe("AuthenticatedHomeScreen — rolagem", () => {
  it("a raiz da Início é um ScrollView com conteúdo que cresce", async () => {
    const api = createMockApi({ listGroups: jest.fn(async () => []) });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    const scroll = await screen.findByTestId("home-scroll");
    expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
    const content = contentStyle(scroll);
    expect(content.flexGrow).toBe(1);
    expect(content.flex).toBeUndefined();
    // O aviso sobre serviços oficiais de emergência continua na Início.
    expect(screen.getByText(/não substitui Polícia/)).toBeOnTheScreen();
  });

  it("Perfil rola e mantém sair, excluir conta e a versão na árvore", async () => {
    await renderWithAuth(<ProfileScreen nav={createMockNav()} />, { api: createMockApi() });
    const scroll = await screen.findByTestId("profile-screen");
    expect(contentStyle(scroll).flexGrow).toBe(1);
    expect(screen.getByTestId("home-logout")).toBeOnTheScreen();
    expect(screen.getByTestId("home-delete-account")).toBeOnTheScreen();
    expect(screen.getByLabelText("Versão do aplicativo")).toBeOnTheScreen();
  });
});
