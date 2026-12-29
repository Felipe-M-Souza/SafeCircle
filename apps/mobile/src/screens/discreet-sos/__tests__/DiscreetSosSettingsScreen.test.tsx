import { act, fireEvent, screen } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { DiscreetSosSettingsScreen } from "../DiscreetSosSettingsScreen";
import { AlertDetailsScreen } from "../../alerts/AlertDetailsScreen";
import { ActiveAlertsScreen } from "../../alerts/ActiveAlertsScreen";
import { DISCREET_COUNTDOWN_MS } from "../../../components/DiscreetSosTrigger";
import { DEFAULT_HOLD_DURATION_MS } from "../../../components/useHoldGesture";
import {
  createMockApi,
  createMockNav,
  makeAlert,
  renderWithAuth,
  testUser,
} from "../../../test-utils/renderWithAuth";

const KEY = `safecircle.discreetSos.${testUser.id}`;

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

describe("DiscreetSosSettingsScreen (ADR 0018)", () => {
  afterEach(() => {
    jest.mocked(SecureStore.getItemAsync).mockReset();
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
    jest.mocked(SecureStore.setItemAsync).mockClear();
    jest.mocked(SecureStore.deleteItemAsync).mockClear();
  });

  it("explica o recurso antes de ativar, sem prometer invisibilidade", async () => {
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi(),
    });

    expect(
      await screen.findByText("Permite pedir ajuda com menos elementos visuais na tela."),
    ).toBeOnTheScreen();
    expect(screen.getByText("• seu grupo receberá o alerta normalmente;")).toBeOnTheScreen();
    expect(
      screen.getByText("• sua localização poderá ser compartilhada conforme as regras atuais;"),
    ).toBeOnTheScreen();
    expect(
      screen.getByText("• o aplicativo evitará exibir uma tela chamativa de emergência."),
    ).toBeOnTheScreen();
    expect(screen.getByText(/notificação fixa do sistema/)).toBeOnTheScreen();
    expect(screen.queryByText(/invisível|silencioso/i)).not.toBeOnTheScreen();
  });

  it("desativado por padrão; ATIVAR grava a preferência por usuário; DESATIVAR apaga", async () => {
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi(),
    });

    expect(await screen.findByText("Status: Desativado")).toBeOnTheScreen();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("discreet-sos-toggle"));
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(KEY, "1");
    expect(await screen.findByText("Status: Ativado")).toBeOnTheScreen();
    expect(screen.getByText("SOS discreto ativado neste aparelho.")).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("discreet-sos-toggle"));
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(KEY);
    expect(await screen.findByText("Status: Desativado")).toBeOnTheScreen();
  });

  it("falha ao salvar não muda o status e avisa", async () => {
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("keystore"));
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi(),
    });
    await fireEvent.press(await screen.findByTestId("discreet-sos-toggle"));
    expect(
      await screen.findByText("Não foi possível salvar a configuração. Tente novamente."),
    ).toBeOnTheScreen();
    expect(screen.getByText("Status: Desativado")).toBeOnTheScreen();
  });

  it("teste do gesto não toca na API: sem alerta, sem push, sem realtime", async () => {
    jest.useFakeTimers();
    try {
      const api = createMockApi();
      await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, { api });

      await fireEvent(await screen.findByTestId("discreet-sos-practice"), "pressIn");
      await advance(DEFAULT_HOLD_DURATION_MS);
      await advance(DISCREET_COUNTDOWN_MS);

      expect(screen.getByText("Teste concluído. Nada foi enviado.")).toBeOnTheScreen();
      // A única chamada permitida é a LEITURA da lista de grupos (escolha do grupo
      // de emergência, missão 05.02). Nada de alerta, push, realtime ou escrita.
      for (const [name, fn] of Object.entries(api)) {
        if (jest.isMockFunction(fn) && name !== "listGroups") {
          expect(fn).not.toHaveBeenCalled();
        }
      }
      expect(api.createAlert).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Indicadores do modo discreto (só para o criador)", () => {
  it("detalhes: criador vê 'Acionado em modo discreto'", async () => {
    const api = createMockApi({
      getAlert: jest.fn(async () => makeAlert({ activationMode: "DISCREET" })),
    });
    await renderWithAuth(<AlertDetailsScreen nav={createMockNav()} alertId="alert-1" />, { api });
    expect(await screen.findByTestId("alert-discreet-badge")).toHaveTextContent(
      "Acionado em modo discreto",
    );
    // Ações do criador continuam todas lá.
    expect(screen.getByText("ESTOU EM SEGURANÇA")).toBeOnTheScreen();
    expect(screen.getByText("CANCELAR ALERTA")).toBeOnTheScreen();
  });

  it("detalhes: outro membro vê a emergência normal, sem o indicador", async () => {
    const api = createMockApi({
      getAlert: jest.fn(async () =>
        makeAlert({ createdBy: { id: "user-2", name: "Ana" }, activationMode: null }),
      ),
    });
    await renderWithAuth(<AlertDetailsScreen nav={createMockNav()} alertId="alert-1" />, { api });
    expect(await screen.findByText("🚨 Alerta ativo")).toBeOnTheScreen();
    expect(screen.queryByTestId("alert-discreet-badge")).not.toBeOnTheScreen();
    expect(screen.queryByText(/discreto/i)).not.toBeOnTheScreen();
    // Respostas do receptor seguem disponíveis.
    expect(await screen.findByText("ESTOU INDO AJUDAR")).toBeOnTheScreen();
  });

  it("lista: o criador vê 'Modo discreto' no próprio alerta", async () => {
    const api = createMockApi({
      listAlerts: jest.fn(async () => [
        makeAlert({ id: "a1", activationMode: "DISCREET" }),
        makeAlert({ id: "a2", groupId: "group-2", activationMode: "STANDARD" }),
      ]),
    });
    await renderWithAuth(<ActiveAlertsScreen nav={createMockNav()} />, { api });
    expect(await screen.findByTestId("alert-discreet-tag-a1")).toHaveTextContent("Modo discreto");
    expect(screen.queryByTestId("alert-discreet-tag-a2")).not.toBeOnTheScreen();
  });
});
