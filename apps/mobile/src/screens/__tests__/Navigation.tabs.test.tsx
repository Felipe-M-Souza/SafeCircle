import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";
import { AuthenticatedApp } from "../AuthenticatedApp";
import { AuthenticatedHomeScreen } from "../AuthenticatedHomeScreen";
import { ActivitiesScreen } from "../activities/ActivitiesScreen";
import { SosCenterScreen } from "../sos/SosCenterScreen";
import { ProfileScreen } from "../profile/ProfileScreen";
import { BottomTabBar } from "../../components/BottomTabBar";
import { DEFAULT_HOLD_DURATION_MS } from "../../components/HoldToActivateButton";
import type { GroupSummary, MyInvitation } from "../../lib/api";
import { PRIVACY_POLICY_URL } from "../../config";
import {
  createMockApi,
  createMockNav,
  makeAlert,
  renderWithAuth,
} from "../../test-utils/renderWithAuth";

jest.mock("../../lib/location", () => ({
  captureInitialLocation: jest.fn(async () => null),
}));

const familia: GroupSummary = {
  id: "group-1",
  name: "Família",
  role: "OWNER",
  memberCount: 3,
  createdAt: "2026-09-01T00:00:00.000Z",
};
const convite = { id: "inv-1" } as MyInvitation;

/**
 * Navegação inferior (design system v2). O ponto crítico: a aba SOS é só
 * navegação — selecionar a aba NUNCA cria alerta; o pedido de ajuda continua
 * exigindo pressionar e segurar.
 */
describe("Navegação inferior", () => {
  it("cinco destinos com papel de aba, na ordem; a ativa é anunciada", async () => {
    const onSelect = jest.fn();
    await renderWithAuth(<BottomTabBar active="home" onSelect={onSelect} />, {
      api: createMockApi(),
    });
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.props.accessibilityLabel)).toEqual([
      "Início",
      "Grupos",
      "SOS",
      "Atividades",
      "Perfil",
    ]);
    expect(screen.getByTestId("tab-home").props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(screen.getByTestId("tab-sos").props.accessibilityHint).toMatch(
      /Não envia nenhum alerta/,
    );
    await fireEvent.press(screen.getByTestId("tab-sos"));
    expect(onSelect).toHaveBeenCalledWith("sos");
  });

  it("contador de convites pendentes na aba Grupos", async () => {
    await renderWithAuth(
      <BottomTabBar active="home" onSelect={jest.fn()} pendingInvitations={2} />,
      { api: createMockApi() },
    );
    expect(screen.getByTestId("tab-groups-badge")).toHaveTextContent("2");
    expect(screen.getByTestId("tab-groups").props.accessibilityLabel).toBe("Grupos, 2");
  });

  it("tocar na aba SOS abre a Central e não cria alerta", async () => {
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    await fireEvent.press(await screen.findByTestId("tab-sos"));
    expect(await screen.findByText("Central de SOS")).toBeOnTheScreen();
    expect(await screen.findByTestId("sos-button")).toBeOnTheScreen();
    // Vários toques seguidos na aba também não acionam nada.
    await fireEvent.press(screen.getByTestId("tab-sos"));
    await fireEvent.press(screen.getByTestId("tab-sos"));
    expect(api.createAlert).not.toHaveBeenCalled();
  });

  it("aba Grupos mostra o contador vindo da API; detalhes não mostram a barra", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      listMyInvitations: jest.fn(async () => [convite]),
    });
    await renderWithAuth(<AuthenticatedApp />, { api });
    expect(await screen.findByTestId("tab-groups-badge")).toHaveTextContent("1");
    await fireEvent.press(screen.getByTestId("tab-groups"));
    await fireEvent.press(await screen.findByText("Família"));
    await waitFor(() => expect(screen.queryByTestId("tab-groups")).not.toBeOnTheScreen());
  });

  it("enquanto o alerta é enviado, as abas ficam travadas", async () => {
    jest.useFakeTimers();
    try {
      const api = createMockApi({
        listGroups: jest.fn(async () => [familia]),
        createAlert: jest.fn(() => new Promise(() => undefined)), // nunca responde
      });
      await renderWithAuth(<AuthenticatedApp />, { api });
      const button = await screen.findByTestId("sos-button");
      await fireEvent(button, "pressIn");
      await act(async () => {
        jest.advanceTimersByTime(DEFAULT_HOLD_DURATION_MS);
      });
      await waitFor(() => expect(api.createAlert).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId("tab-groups").props.accessibilityState).toMatchObject({
        disabled: true,
      });
      await fireEvent.press(screen.getByTestId("tab-groups"));
      expect(screen.getByTestId("sos-button")).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Atividades", () => {
  it("histórico por grupo abre trajetos e check-ins do grupo", async () => {
    const nav = createMockNav();
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<ActivitiesScreen nav={nav} />, { api });
    await fireEvent.press(await screen.findByTestId("activities-journeys-group-1"));
    expect(nav.navigate).toHaveBeenCalledWith({
      name: "groupJourneys",
      groupId: "group-1",
      groupName: "Família",
    });
    await fireEvent.press(screen.getByTestId("activities-checkins-group-1"));
    expect(nav.navigate).toHaveBeenCalledWith({
      name: "groupCheckins",
      groupId: "group-1",
      groupName: "Família",
    });
  });
});

describe("Perfil", () => {
  it("três seções e as entradas de preferências", async () => {
    const nav = createMockNav();
    await renderWithAuth(<ProfileScreen nav={nav} />, { api: createMockApi() });
    expect(await screen.findByText("MINHA CONTA")).toBeOnTheScreen();
    expect(screen.getByText("PREFERÊNCIAS DE SEGURANÇA")).toBeOnTheScreen();
    expect(screen.getByText("PRIVACIDADE E CONTA")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("home-device-status-settings"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "deviceStatusSettings" });
    await fireEvent.press(screen.getByTestId("home-delete-account"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "deleteAccount" });
  });

  it("política abre o site; pedido de cópia vai por e-mail sem dados pessoais na URL", async () => {
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    try {
      await renderWithAuth(<ProfileScreen nav={createMockNav()} />, { api: createMockApi() });
      await fireEvent.press(await screen.findByTestId("profile-privacy-policy"));
      expect(openURL).toHaveBeenCalledWith(PRIVACY_POLICY_URL);
      await fireEvent.press(screen.getByTestId("profile-data-copy"));
      const mailto = openURL.mock.calls[1]?.[0] ?? "";
      expect(mailto).toMatch(/^mailto:privacidade@softechconsulting\.com\.br\?subject=/);
      // Nada do usuário (nome, e-mail) na URL.
      expect(mailto).not.toMatch(/Felipe|example\.com/i);
    } finally {
      openURL.mockRestore();
    }
  });
});

describe("Revisão do PR #91", () => {
  it("Central de SOS não mostra o próprio SOS discreto com visual de emergência", async () => {
    const own = makeAlert({ id: "alert-own", activationMode: "DISCREET" });
    const other = makeAlert({
      id: "alert-other",
      createdBy: { id: "user-2", name: "Bruno" },
      activationMode: null,
    });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      listAlerts: jest.fn(async () => [own, other]),
    });
    await renderWithAuth(<SosCenterScreen nav={createMockNav()} />, { api });
    expect(await screen.findByText(/Bruno/)).toBeOnTheScreen();
    expect(screen.queryByTestId("alert-discreet-tag-alert-own")).not.toBeOnTheScreen();
    expect(screen.queryByText(/🚨 Felipe/)).not.toBeOnTheScreen();
  });

  it("falha ao carregar 'Em andamento' mostra o erro, nunca 'nada em andamento'", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      listMyJourneys: jest.fn(async () => {
        throw new Error("offline");
      }),
    });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });
    expect(await screen.findByTestId("journeys-ongoing-error")).toBeOnTheScreen();
    expect(screen.queryByTestId("home-nothing-ongoing")).not.toBeOnTheScreen();
  });

  it("durante o envio do SOS, avatar e atalhos da Início não navegam", async () => {
    jest.useFakeTimers();
    try {
      const api = createMockApi({
        listGroups: jest.fn(async () => [familia]),
        createAlert: jest.fn(() => new Promise(() => undefined)),
      });
      await renderWithAuth(<AuthenticatedApp />, { api });
      await fireEvent(await screen.findByTestId("sos-button"), "pressIn");
      await act(async () => {
        jest.advanceTimersByTime(DEFAULT_HOLD_DURATION_MS);
      });
      await waitFor(() => expect(api.createAlert).toHaveBeenCalledTimes(1));
      for (const id of ["home-profile-avatar", "home-quick-journey", "home-see-activities"]) {
        expect(screen.getByTestId(id).props.accessibilityState).toMatchObject({ disabled: true });
        await fireEvent.press(screen.getByTestId(id));
      }
      expect(screen.getByTestId("sos-button")).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Revisão do PR #91 (2ª rodada)", () => {
  it("durante o envio do SOS, o link de outro alerta ativo na Central fica travado", async () => {
    jest.useFakeTimers();
    try {
      const other = makeAlert({
        id: "alert-other",
        createdBy: { id: "user-2", name: "Bruno" },
        activationMode: null,
      });
      const api = createMockApi({
        listGroups: jest.fn(async () => [familia]),
        listAlerts: jest.fn(async () => [other]),
        createAlert: jest.fn(() => new Promise(() => undefined)),
      });
      await renderWithAuth(<AuthenticatedApp />, { api });
      await fireEvent.press(await screen.findByTestId("tab-sos"));
      const link = await screen.findByTestId("active-alert-open-alert-other");
      expect(link.props.accessibilityState).toMatchObject({ disabled: false });

      await fireEvent(screen.getByTestId("sos-button"), "pressIn");
      await act(async () => {
        jest.advanceTimersByTime(DEFAULT_HOLD_DURATION_MS);
      });
      await waitFor(() => expect(api.createAlert).toHaveBeenCalledTimes(1));
      const locked = screen.getByTestId("active-alert-open-alert-other");
      expect(locked.props.accessibilityState).toMatchObject({ disabled: true });
      await fireEvent.press(locked);
      expect(screen.getByTestId("sos-button")).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });
});
