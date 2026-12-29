import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { BackHandler } from "react-native";
import { parseDiscreetSosLink } from "../discreet-sos-link";
import { DISCREET_COUNTDOWN_MS } from "../../components/DiscreetSosTrigger";
import { DEFAULT_HOLD_DURATION_MS } from "../../components/useHoldGesture";
import type { GroupSummary } from "../../lib/api";
import { openDiscreetSosFromShortcut, resetPendingAlert } from "../../notifications/pending-alert";
import { AuthenticatedApp } from "../../screens/AuthenticatedApp";
import { DiscreetSosSettingsScreen } from "../../screens/discreet-sos/DiscreetSosSettingsScreen";
import {
  createMockApi,
  createMockNav,
  renderWithAuth,
  testUser,
} from "../../test-utils/renderWithAuth";
import * as shortcuts from "../../../modules/sos-shortcuts";

jest.mock("../../lib/location", () => ({
  captureInitialLocation: jest.fn(async () => null),
}));

jest.mock("../../../modules/sos-shortcuts", () => {
  const status = {
    available: true,
    enabled: false,
    sdkInt: 35,
    manufacturer: "samsung",
    tileSupported: true,
    tileAdded: false as boolean | null,
    canRequestAddTile: true,
    pinShortcutSupported: true,
    sideKeyEntryEnabled: false,
  };
  return {
    __status: status,
    getShortcutStatus: jest.fn(() => ({ ...status })),
    setShortcutsEnabled: jest.fn((on: boolean) => {
      status.enabled = on;
      if (!on) status.sideKeyEntryEnabled = false;
    }),
    requestAddTile: jest.fn(async () => {
      status.tileAdded = true;
      return "added";
    }),
    requestPinShortcut: jest.fn(() => true),
    setSideKeyEntryEnabled: jest.fn((on: boolean) => {
      status.sideKeyEntryEnabled = on && status.enabled;
      return status.sideKeyEntryEnabled;
    }),
  };
});

const nativeStatus = (shortcuts as unknown as { __status: Record<string, unknown> }).__status;
const mockedShortcuts = jest.mocked(shortcuts);

const familia: GroupSummary = {
  id: "group-1",
  name: "Família",
  role: "OWNER",
  memberCount: 3,
  createdAt: "2026-09-01T00:00:00.000Z",
};
const trabalho: GroupSummary = {
  id: "group-2",
  name: "Trabalho",
  role: "MEMBER",
  memberCount: 4,
  createdAt: "2026-09-02T00:00:00.000Z",
};

// SecureStore em memória (preferências locais por usuário).
const store = new Map<string, string>();
const base = `safecircle.discreetSos.${testUser.id}`;
function prefs(values: { discreet?: boolean; training?: boolean; group?: string }) {
  store.clear();
  if (values.discreet) store.set(base, "1");
  if (values.training) store.set(`${base}.training`, "1");
  if (values.group) store.set(`${base}.emergencyGroup`, values.group);
}

type BackListener = Parameters<typeof BackHandler.addEventListener>[1];
let backListeners: BackListener[] = [];

beforeEach(() => {
  resetPendingAlert();
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => store.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
    store.set(key, value);
  });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => {
    store.delete(key);
  });
  Object.assign(nativeStatus, {
    enabled: false,
    tileAdded: false,
    sideKeyEntryEnabled: false,
  });
  backListeners = [];
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, handler) => {
    backListeners.push(handler);
    return {
      remove: () => {
        backListeners = backListeners.filter((item) => item !== handler);
      },
    };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

describe("link interno do atalho", () => {
  it("aceita só safecircle://sos-discreto e normaliza a origem", () => {
    expect(parseDiscreetSosLink("safecircle://sos-discreto?origem=configuracoes-rapidas")).toBe(
      "configuracoes-rapidas",
    );
    expect(parseDiscreetSosLink("safecircle://sos-discreto")).toBe("desconhecida");
    expect(parseDiscreetSosLink("safecircle://sos-discreto?origem=outro-app")).toBe("desconhecida");
    expect(parseDiscreetSosLink("safecircle://alerta/1")).toBeNull();
    expect(parseDiscreetSosLink("https://sos-discreto")).toBeNull();
    expect(parseDiscreetSosLink(null)).toBeNull();
  });
});

describe("atalho abre o fluxo, nunca envia", () => {
  it("atalho com o app aberto vai para a Central de SOS sem criar alerta", async () => {
    prefs({ discreet: true });
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    expect(await screen.findByText("Olá, Felipe.")).toBeOnTheScreen();

    await act(async () => {
      openDiscreetSosFromShortcut("configuracoes-rapidas");
    });
    expect(await screen.findByText("Central de SOS")).toBeOnTheScreen();
    expect(await screen.findByTestId("discreet-sos")).toBeOnTheScreen();
    expect(api.createAlert).not.toHaveBeenCalled();
  });

  it("cold start/sessão nova: a intenção espera o login e abre a Central; Voltar → Início", async () => {
    prefs({ discreet: true });
    openDiscreetSosFromShortcut("botao-lateral");
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    expect(await screen.findByText("Central de SOS")).toBeOnTheScreen();
    expect(api.createAlert).not.toHaveBeenCalled();

    let handled = false;
    await act(async () => {
      handled = backListeners.some((listener) => listener(undefined as never) === true);
    });
    expect(handled).toBe(true);
    expect(await screen.findByText("Olá, Felipe.")).toBeOnTheScreen();
  });

  it("SOS discreto desativado: só orienta a ativar; o SOS normal continua", async () => {
    prefs({ discreet: false });
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    await act(async () => {
      openDiscreetSosFromShortcut("atalho-icone");
    });
    expect(await screen.findByTestId("shortcut-discreet-disabled")).toBeOnTheScreen();
    expect(screen.queryByTestId("discreet-sos")).not.toBeOnTheScreen();
    expect(screen.getByTestId("sos-button")).toBeOnTheScreen();
  });

  it("pré-seleciona o grupo de emergência", async () => {
    prefs({ discreet: true, group: "group-2" });
    const api = createMockApi({ listGroups: jest.fn(async () => [familia, trabalho]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    await act(async () => {
      openDiscreetSosFromShortcut("configuracoes-rapidas");
    });
    await screen.findByText("Central de SOS");
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: "Trabalho" }).props.accessibilityState,
      ).toMatchObject({ selected: true }),
    );
  });

  it("regressão (Codex P1): grupo de emergência lido DEPOIS dos grupos ainda vale; gatilho espera", async () => {
    prefs({ discreet: true, group: "group-2" });
    // A leitura do grupo de emergência só termina quando liberarmos.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => {
      if (key.endsWith(".emergencyGroup")) await gate;
      return store.get(key) ?? null;
    });
    const api = createMockApi({ listGroups: jest.fn(async () => [familia, trabalho]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    await act(async () => {
      openDiscreetSosFromShortcut("configuracoes-rapidas");
    });
    await screen.findByText("Central de SOS");
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "Família" }).props.accessibilityState).toMatchObject(
        { selected: true },
      ),
    );
    // Antes da preferência: gatilho real desligado (não dá para enviar ao grupo errado).
    expect(screen.getByTestId("discreet-sos").props.accessibilityState).toMatchObject({
      disabled: true,
    });

    await act(async () => {
      release();
    });
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: "Trabalho" }).props.accessibilityState,
      ).toMatchObject({ selected: true }),
    );
    expect(screen.getByTestId("discreet-sos").props.accessibilityState).toMatchObject({
      disabled: false,
    });
    expect(api.createAlert).not.toHaveBeenCalled();
  });

  it("regressão (Codex P1): falha ao ler o treinamento bloqueia o envio real pelo atalho", async () => {
    prefs({ discreet: true, training: true });
    jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => {
      if (key.endsWith(".training")) throw new Error("SecureStore indisponível");
      return store.get(key) ?? null;
    });
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    await act(async () => {
      openDiscreetSosFromShortcut("configuracoes-rapidas");
    });
    expect(await screen.findByTestId("shortcut-prefs-error")).toBeOnTheScreen();
    expect(screen.queryByTestId("discreet-sos")).not.toBeOnTheScreen();
    expect(screen.getByTestId("sos-button")).toBeOnTheScreen();
    expect(api.createAlert).not.toHaveBeenCalled();
  });

  it("regressão (Codex P2): com o primeiro grupo configurado, cada abertura por atalho volta a ele", async () => {
    prefs({ discreet: true });
    const api = createMockApi({ listGroups: jest.fn(async () => [familia, trabalho]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    await fireEvent.press(await screen.findByTestId("tab-sos"));
    await fireEvent.press(await screen.findByRole("radio", { name: "Trabalho" }));
    expect(screen.getByRole("radio", { name: "Trabalho" }).props.accessibilityState).toMatchObject({
      selected: true,
    });

    await act(async () => {
      openDiscreetSosFromShortcut("atalho-icone");
    });
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "Família" }).props.accessibilityState).toMatchObject(
        {
          selected: true,
        },
      ),
    );
    expect(api.createAlert).not.toHaveBeenCalled();
  });

  it("modo de treinamento: gesto e contagem completos, nenhuma chamada de envio", async () => {
    jest.useFakeTimers();
    try {
      prefs({ discreet: true, training: true });
      const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
      await renderWithAuth(<AuthenticatedApp />, { api });
      await act(async () => {
        openDiscreetSosFromShortcut("configuracoes-rapidas");
      });
      expect(await screen.findByTestId("shortcut-training")).toBeOnTheScreen();
      expect(screen.getByText("Modo de treinamento: nada será enviado.")).toBeOnTheScreen();
      expect(screen.queryByTestId("discreet-sos")).not.toBeOnTheScreen();

      await fireEvent(screen.getByTestId("discreet-sos-practice"), "pressIn");
      await advance(DEFAULT_HOLD_DURATION_MS);
      await advance(DISCREET_COUNTDOWN_MS);
      expect(screen.getByText("Teste concluído. Nada foi enviado.")).toBeOnTheScreen();
      expect(api.createAlert).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("abrir a aba SOS normalmente não aplica treino nem atalho", async () => {
    prefs({ discreet: true, training: true });
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    await fireEvent.press(await screen.findByTestId("tab-sos"));
    expect(await screen.findByTestId("discreet-sos")).toBeOnTheScreen();
    expect(screen.queryByTestId("shortcut-training")).not.toBeOnTheScreen();
  });
});

describe("Perfil › SOS discreto › atalhos", () => {
  it("atalhos exigem o SOS discreto ligado e são ativados só por toque explícito", async () => {
    prefs({ discreet: false });
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi({ listGroups: jest.fn(async () => [familia]) }),
    });
    expect(
      await screen.findByText("Ative o SOS discreto acima para usar os atalhos."),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId("shortcuts-toggle")).not.toBeOnTheScreen();
    expect(mockedShortcuts.setShortcutsEnabled).not.toHaveBeenCalledWith(true);
  });

  it("ativar, adicionar o bloco, fixar o atalho e criar a entrada do botão lateral", async () => {
    prefs({ discreet: true });
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi({ listGroups: jest.fn(async () => [familia]) }),
    });
    await fireEvent.press(await screen.findByTestId("shortcuts-toggle"));
    expect(mockedShortcuts.setShortcutsEnabled).toHaveBeenCalledWith(true);
    expect(screen.getByTestId("method-tile-status")).toHaveTextContent("Não adicionado");

    await fireEvent.press(screen.getByTestId("tile-add"));
    expect(await screen.findByText("Bloco adicionado.")).toBeOnTheScreen();
    expect(screen.getByTestId("method-tile-status")).toHaveTextContent("Adicionado");

    await fireEvent.press(screen.getByTestId("icon-pin"));
    expect(mockedShortcuts.requestPinShortcut).toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("side-key-toggle"));
    expect(mockedShortcuts.setSideKeyEntryEnabled).toHaveBeenCalledWith(true);
    expect(screen.getByTestId("method-side-key-status")).toHaveTextContent("Ativado");
  });

  it("desativar o SOS discreto desliga todos os atalhos nativos", async () => {
    prefs({ discreet: true });
    Object.assign(nativeStatus, { enabled: true, sideKeyEntryEnabled: true });
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi({ listGroups: jest.fn(async () => [familia]) }),
    });
    await fireEvent.press(await screen.findByTestId("discreet-sos-toggle"));
    await waitFor(() => expect(mockedShortcuts.setShortcutsEnabled).toHaveBeenCalledWith(false));
    expect(nativeStatus.sideKeyEntryEnabled).toBe(false);
  });

  it("regressão (Codex P1): reabrir as configurações não desliga os atalhos enquanto carrega", async () => {
    prefs({ discreet: true });
    Object.assign(nativeStatus, { enabled: true, sideKeyEntryEnabled: true });
    mockedShortcuts.setShortcutsEnabled.mockClear();
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi({ listGroups: jest.fn(async () => [familia]) }),
    });
    expect(await screen.findByTestId("shortcuts-toggle")).toBeOnTheScreen();
    expect(mockedShortcuts.setShortcutsEnabled).not.toHaveBeenCalled();
    expect(nativeStatus.enabled).toBe(true);
    expect(nativeStatus.sideKeyEntryEnabled).toBe(true);
  });

  it("regressão (Codex P1): treino só aparece ligado se ficou salvo", async () => {
    prefs({ discreet: true });
    jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
      if (key.endsWith(".training") || key.endsWith(".emergencyGroup")) {
        throw new Error("SecureStore indisponível");
      }
      store.set(key, value);
    });
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi({ listGroups: jest.fn(async () => [familia, trabalho]) }),
    });
    await fireEvent.press(await screen.findByTestId("training-toggle"));
    expect(
      await screen.findByText("Não foi possível salvar. A configuração anterior continua valendo."),
    ).toBeOnTheScreen();
    expect(screen.getByTestId("training-status")).toHaveTextContent("Desativado");
    expect(store.has(`${base}.training`)).toBe(false);

    await fireEvent.press(screen.getByTestId("emergency-group-group-2"));
    await waitFor(() =>
      expect(screen.getByTestId("emergency-group-group-2").props.accessibilityState).toMatchObject({
        selected: false,
      }),
    );
  });

  it("grupo de emergência e treinamento ficam salvos por usuário", async () => {
    prefs({ discreet: true });
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi({ listGroups: jest.fn(async () => [familia, trabalho]) }),
    });
    await fireEvent.press(await screen.findByTestId("emergency-group-group-2"));
    await waitFor(() => expect(store.get(`${base}.emergencyGroup`)).toBe("group-2"));
    await fireEvent.press(screen.getByTestId("training-toggle"));
    await waitFor(() => expect(store.get(`${base}.training`)).toBe("1"));
    expect(screen.getByTestId("training-status")).toHaveTextContent("Ativado");
  });

  it("sem o módulo nativo (iOS, web, build antigo): avisa e mantém o acionamento no app", async () => {
    prefs({ discreet: true });
    mockedShortcuts.getShortcutStatus.mockReturnValue({
      ...(nativeStatus as unknown as shortcuts.SosShortcutStatus),
      available: false,
    });
    await renderWithAuth(<DiscreetSosSettingsScreen nav={createMockNav()} />, {
      api: createMockApi({ listGroups: jest.fn(async () => [familia]) }),
    });
    expect(await screen.findByTestId("shortcuts-unavailable")).toBeOnTheScreen();
    expect(screen.getByText("Dentro do app")).toBeOnTheScreen();
    expect(screen.queryByTestId("tile-add")).not.toBeOnTheScreen();
  });
});
