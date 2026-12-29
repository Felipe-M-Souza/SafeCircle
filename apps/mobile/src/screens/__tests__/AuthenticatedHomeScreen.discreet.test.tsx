import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { AuthenticatedHomeScreen } from "../AuthenticatedHomeScreen";
import { ProfileScreen } from "../profile/ProfileScreen";
import { DISCREET_COUNTDOWN_MS } from "../../components/DiscreetSosTrigger";
import { DEFAULT_HOLD_DURATION_MS } from "../../components/useHoldGesture";
import { ApiError, type GroupSummary } from "../../lib/api";
import { captureInitialLocation } from "../../lib/location";
import {
  createMockApi,
  createMockNav,
  makeAlert,
  renderWithAuth,
  testUser,
} from "../../test-utils/renderWithAuth";

jest.mock("../../lib/location", () => ({
  captureInitialLocation: jest.fn(async () => null),
}));

const mockedCapture = jest.mocked(captureInitialLocation);
const mockedGetItem = jest.mocked(SecureStore.getItemAsync);

const familia: GroupSummary = {
  id: "group-1",
  name: "Família",
  role: "OWNER",
  memberCount: 3,
  createdAt: "2026-09-01T00:00:00.000Z",
};

const syntheticSnapshot = {
  latitude: -23,
  longitude: -46,
  accuracy: 15,
  capturedAt: "2026-09-11T20:30:00.000Z",
};

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

/** Gesto completo do SOS discreto: segurar 2 s + deixar a contagem terminar. */
async function triggerDiscreet() {
  const area = await screen.findByTestId("discreet-sos");
  await fireEvent(area, "pressIn");
  await advance(DEFAULT_HOLD_DURATION_MS);
  await advance(DISCREET_COUNTDOWN_MS);
}

function enableDiscreet(enabled: boolean) {
  mockedGetItem.mockImplementation(async (key: string) =>
    enabled && key === `safecircle.discreetSos.${testUser.id}` ? "1" : null,
  );
}

describe("AuthenticatedHomeScreen — SOS discreto (ADR 0018)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockedCapture.mockReset();
    mockedCapture.mockResolvedValue(syntheticSnapshot);
    enableDiscreet(true);
  });
  afterEach(() => {
    jest.useRealTimers();
    mockedGetItem.mockReset();
    mockedGetItem.mockResolvedValue(null);
  });

  it("sem consentimento (desativado) a área discreta não aparece", async () => {
    enableDiscreet(false);
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    expect(await screen.findByTestId("sos-button")).toBeOnTheScreen();
    expect(screen.queryByTestId("discreet-sos")).not.toBeOnTheScreen();
  });

  it("a entrada para configurar fica no Perfil → Preferências de segurança", async () => {
    const nav = createMockNav();
    await renderWithAuth(<ProfileScreen nav={nav} />, { api: createMockApi() });
    await fireEvent.press(await screen.findByTestId("home-discreet-sos-settings"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "discreetSosSettings" });
  });

  it("ativado: gesto + contagem cria o alerta DISCREET sem trocar de tela", async () => {
    const created = makeAlert({ id: "alert-d", activationMode: "DISCREET" });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createAlert: jest.fn(async () => created),
    });
    const nav = createMockNav();
    await renderWithAuth(<AuthenticatedHomeScreen nav={nav} />, { api });

    // O SOS normal continua lá: o discreto não substitui o tradicional.
    expect(await screen.findByTestId("sos-button")).toBeOnTheScreen();
    jest.mocked(api.listAlerts).mockResolvedValue([created]);
    await triggerDiscreet();

    await waitFor(() => expect(api.createAlert).toHaveBeenCalledTimes(1));
    expect(api.createAlert).toHaveBeenCalledWith(
      { groupId: "group-1", location: syntheticSnapshot, activationMode: "DISCREET" },
      expect.stringMatching(/^[A-Za-z0-9_-]{8,128}$/),
    );
    // Nada de tela de emergência aberta automaticamente.
    expect(nav.navigate).not.toHaveBeenCalled();
    // Confirmação neutra, no cartão discreto que substitui a área.
    expect(await screen.findByTestId("discreet-active-card")).toBeOnTheScreen();
    expect(screen.getByText("Solicitação enviada.")).toBeOnTheScreen();
    expect(screen.queryByText("Você tem um alerta ativo neste grupo.")).not.toBeOnTheScreen();
    expect(screen.queryByText("Ativando alerta...")).not.toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("discreet-view-details"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "alertDetails", alertId: "alert-d" });
  });

  it("cancelar na contagem não cria alerta", async () => {
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    await fireEvent(await screen.findByTestId("discreet-sos"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await fireEvent.press(screen.getByTestId("discreet-sos-cancel"));
    await advance(DISCREET_COUNTDOWN_MS * 2);

    expect(api.createAlert).not.toHaveBeenCalled();
    expect(mockedCapture).not.toHaveBeenCalled();
  });

  it("falha de rede: sem sucesso falso; retry reaproveita a MESMA chave e cria um só", async () => {
    const created = makeAlert({ id: "alert-d", activationMode: "DISCREET" });
    const createAlert = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValueOnce(created);
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]), createAlert });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    await triggerDiscreet();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível enviar. Verifique a conexão e tente novamente.",
    );
    expect(screen.queryByText("Solicitação enviada.")).not.toBeOnTheScreen();

    jest.mocked(api.listAlerts).mockResolvedValue([created]);
    await fireEvent.press(screen.getByTestId("discreet-sos-retry"));
    await waitFor(() => expect(createAlert).toHaveBeenCalledTimes(2));
    const [firstKey, secondKey] = createAlert.mock.calls.map((call) => call[1]);
    expect(secondKey).toBe(firstKey);
    expect(await screen.findByText("Solicitação enviada.")).toBeOnTheScreen();
  });

  it("já existe alerta ativo: mensagem neutra e recarrega o estado", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createAlert: jest.fn(async () => {
        throw new ApiError("ALERT_ALREADY_ACTIVE", "ativo", 409);
      }),
    });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });
    const loadsBefore = () => jest.mocked(api.listAlerts).mock.calls.length;
    await screen.findByTestId("discreet-sos");
    const before = loadsBefore();

    await triggerDiscreet();
    expect(
      await screen.findByText("Já existe uma solicitação ativa neste grupo."),
    ).toBeOnTheScreen();
    expect(loadsBefore()).toBeGreaterThan(before);
  });

  it("alerta discreto já ativo aparece num cartão neutro; o normal mantém o cartão atual", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      listAlerts: jest.fn(async () => [makeAlert({ activationMode: "DISCREET" })]),
    });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });
    expect(await screen.findByText("Solicitação em andamento.")).toBeOnTheScreen();
    expect(screen.queryByText("Você tem um alerta ativo neste grupo.")).not.toBeOnTheScreen();
    expect(screen.queryByTestId("discreet-sos")).not.toBeOnTheScreen();
  });

  it("SOS normal continua sem o campo (compatível) e abre os detalhes", async () => {
    const created = makeAlert({ id: "alert-n" });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createAlert: jest.fn(async () => created),
    });
    const nav = createMockNav();
    await renderWithAuth(<AuthenticatedHomeScreen nav={nav} />, { api });

    await fireEvent(await screen.findByTestId("sos-button"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);

    await waitFor(() => expect(api.createAlert).toHaveBeenCalledTimes(1));
    expect(api.createAlert).toHaveBeenCalledWith(
      { groupId: "group-1", location: syntheticSnapshot },
      expect.any(String),
    );
    await waitFor(() =>
      expect(nav.navigate).toHaveBeenCalledWith({
        name: "alertDetails",
        alertId: "alert-n",
        justActivated: true,
      }),
    );
  });

  it("retry após falha de rede repete o MESMO corpo (localização original), sem nova leitura do GPS", async () => {
    // Regressão (revisão do PR #56): o servidor compara o hash do payload, que
    // inclui `capturedAt`; uma leitura nova no retry virava IDEMPOTENCY_KEY_REUSED.
    const later = { ...syntheticSnapshot, latitude: -22, capturedAt: "2026-09-11T20:31:00.000Z" };
    mockedCapture.mockResolvedValueOnce(syntheticSnapshot).mockResolvedValueOnce(later);
    const createAlert = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValueOnce(makeAlert({ activationMode: "DISCREET" }));
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]), createAlert });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    await triggerDiscreet();
    await screen.findByTestId("discreet-sos-retry");
    await fireEvent.press(screen.getByTestId("discreet-sos-retry"));
    await waitFor(() => expect(createAlert).toHaveBeenCalledTimes(2));

    expect(createAlert.mock.calls[1]).toEqual(createAlert.mock.calls[0]);
    expect(createAlert.mock.calls[1]?.[0]).toEqual({
      groupId: "group-1",
      location: syntheticSnapshot,
      activationMode: "DISCREET",
    });
    expect(mockedCapture).toHaveBeenCalledTimes(1);
  });

  it("SOS normal: retry após falha de rede também repete o corpo original", async () => {
    const later = { ...syntheticSnapshot, capturedAt: "2026-09-11T20:31:00.000Z" };
    mockedCapture.mockResolvedValueOnce(syntheticSnapshot).mockResolvedValueOnce(later);
    const createAlert = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValueOnce(makeAlert({ id: "alert-n" }));
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]), createAlert });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const button = await screen.findByTestId("sos-button");
      await fireEvent(button, "pressIn");
      await advance(DEFAULT_HOLD_DURATION_MS);
      await waitFor(() => expect(createAlert).toHaveBeenCalledTimes(attempt + 1));
      await fireEvent(button, "pressOut");
    }
    expect(createAlert.mock.calls[1]).toEqual(createAlert.mock.calls[0]);
  });

  it("durante a contagem o grupo fica travado e o envio vai para o grupo do gesto", async () => {
    // Regressão (revisão do PR #56): trocar de grupo na contagem enviava ao grupo antigo.
    const amigos: GroupSummary = { ...familia, id: "group-2", name: "Amigos" };
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos]),
      createAlert: jest.fn(async () => makeAlert({ activationMode: "DISCREET" })),
    });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    await fireEvent(await screen.findByTestId("discreet-sos"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    expect(screen.getByRole("radio", { name: "Amigos" })).toBeDisabled();
    expect(screen.getByTestId("sos-button")).toBeDisabled();
    await fireEvent.press(screen.getByRole("radio", { name: "Amigos" }));
    expect(screen.getByRole("radio", { name: "Família" })).toBeSelected();

    await advance(DISCREET_COUNTDOWN_MS);
    await waitFor(() => expect(api.createAlert).toHaveBeenCalledTimes(1));
    expect(jest.mocked(api.createAlert).mock.calls[0]?.[0]).toMatchObject({ groupId: "group-1" });
  });

  it("alerta criado mas recarga falhou: cartão aparece com o alerta devolvido pelo servidor", async () => {
    // Regressão (revisão do PR #56): sem a recarga, a área ficava presa em "enviada".
    const created = makeAlert({ id: "alert-d", activationMode: "DISCREET" });
    const listAlerts = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockRejectedValue(new ApiError("NETWORK", "offline", 0));
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      listAlerts,
      createAlert: jest.fn(async () => created),
    });
    const nav = createMockNav();
    await renderWithAuth(<AuthenticatedHomeScreen nav={nav} />, { api });

    await triggerDiscreet();
    expect(await screen.findByTestId("discreet-active-card")).toBeOnTheScreen();
    expect(screen.getByText("Solicitação enviada.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("discreet-view-details"));
    expect(nav.navigate).toHaveBeenCalledWith({ name: "alertDetails", alertId: "alert-d" });
  });

  it("confirmação fica no grupo do envio; outro grupo mostra a área limpa", async () => {
    const amigos: GroupSummary = { ...familia, id: "group-2", name: "Amigos" };
    const created = makeAlert({ id: "alert-d", groupId: "group-1", activationMode: "DISCREET" });
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos]),
      createAlert: jest.fn(async () => created),
    });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });
    jest.mocked(api.listAlerts).mockResolvedValue([created]);

    await triggerDiscreet();
    expect(await screen.findByText("Solicitação enviada.")).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole("radio", { name: "Amigos" }));
    expect(screen.queryByText("Solicitação enviada.")).not.toBeOnTheScreen();
    expect(screen.getByTestId("discreet-sos")).toBeEnabled();
    expect(screen.queryByTestId("discreet-sos-status")).not.toBeOnTheScreen();
  });

  it("cancelar a contagem destrava a troca de grupo", async () => {
    const amigos: GroupSummary = { ...familia, id: "group-2", name: "Amigos" };
    const api = createMockApi({ listGroups: jest.fn(async () => [familia, amigos]) });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    await fireEvent(await screen.findByTestId("discreet-sos"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await fireEvent.press(screen.getByTestId("discreet-sos-cancel"));
    expect(screen.getByRole("radio", { name: "Amigos" })).toBeEnabled();
    await fireEvent.press(screen.getByRole("radio", { name: "Amigos" }));
    expect(screen.getByRole("radio", { name: "Amigos" })).toBeSelected();
  });

  it("chave do SOS normal que falhou por rede não é reaproveitada no discreto", async () => {
    const createAlert = jest
      .fn()
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockResolvedValueOnce(makeAlert({ activationMode: "DISCREET" }));
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]), createAlert });
    await renderWithAuth(<AuthenticatedHomeScreen nav={createMockNav()} />, { api });

    await fireEvent(await screen.findByTestId("sos-button"), "pressIn");
    await advance(DEFAULT_HOLD_DURATION_MS);
    await waitFor(() => expect(createAlert).toHaveBeenCalledTimes(1));

    await triggerDiscreet();
    await waitFor(() => expect(createAlert).toHaveBeenCalledTimes(2));
    expect(createAlert.mock.calls[1]?.[1]).not.toBe(createAlert.mock.calls[0]?.[1]);
  });
});
