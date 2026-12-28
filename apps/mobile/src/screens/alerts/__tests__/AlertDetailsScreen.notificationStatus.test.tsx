import { Linking } from "react-native";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import type { AlertNotificationStatus, EmergencyAlert } from "../../../lib/api";
import {
  createMockApi,
  createMockNav,
  createMockRealtime,
  makeAlert,
  renderWithAuth,
  testUser,
} from "../../../test-utils/renderWithAuth";
import { AlertDetailsScreen } from "../AlertDetailsScreen";
import { EMERGENCY_PHONE_URL } from "../../../components/AlertNotificationStatusSection";

/**
 * Issue #82: quem pediu ajuda vê se o grupo pôde ser avisado. "Encaminhada"
 * nunca vira "entregue"; sem ninguém para avisar, o app oferece a ligação.
 */
const me = { id: testUser.id, name: testUser.name };
const other = { id: "user-2", name: "Ana" };

async function renderFor(overrides: Partial<EmergencyAlert>) {
  const api = createMockApi({
    getAlert: jest.fn(async () => makeAlert(overrides)),
    listAcknowledgements: jest.fn(async () => []),
  });
  await renderWithAuth(<AlertDetailsScreen nav={createMockNav()} alertId="alert-1" />, { api });
  await screen.findByText(/^(🚨 Alerta ativo|Alerta resolvido|Alerta cancelado)$/);
  return api;
}

const TEXTS: Record<AlertNotificationStatus, string> = {
  PENDING: "Alerta criado. Avisando o grupo...",
  NO_ELIGIBLE_RECIPIENTS:
    "Alerta criado, mas ninguém do grupo pode receber notificações agora. Ligue para alguém ou para o serviço de emergência.",
  FORWARDED: "Notificação encaminhada. Isso não confirma que alguém viu.",
  FAILED:
    "Alerta criado, mas não foi possível avisar o grupo. Ligue para alguém ou para o serviço de emergência.",
  UNCONFIRMED:
    "Alerta criado, mas não foi possível confirmar se o grupo foi avisado. Ligue para alguém ou para o serviço de emergência.",
};

describe("AlertDetailsScreen — encaminhamento das notificações", () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(Object.entries(TEXTS))("%s: texto neutro, sem falar em entrega", async (status, text) => {
    await renderFor({ createdBy: me, notificationStatus: status as AlertNotificationStatus });
    expect(await screen.findByTestId("alert-notification-status-text")).toHaveTextContent(text);
    expect(screen.getByTestId("alert-notification-status")).not.toHaveTextContent(
      /entregue|recebid|grupo avisado|foi lida/i,
    );
  });

  it.each(["NO_ELIGIBLE_RECIPIENTS", "FAILED", "UNCONFIRMED"] as const)(
    "%s: atalho de ligação abre o discador",
    async (status) => {
      const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
      await renderFor({ createdBy: me, notificationStatus: status });
      await fireEvent.press(await screen.findByTestId("alert-notification-call"));
      expect(open).toHaveBeenCalledWith(EMERGENCY_PHONE_URL);
    },
  );

  it.each(["PENDING", "FORWARDED"] as const)("%s: sem atalho de ligação", async (status) => {
    await renderFor({ createdBy: me, notificationStatus: status });
    expect(await screen.findByTestId("alert-notification-status")).toBeOnTheScreen();
    expect(screen.queryByTestId("alert-notification-call")).not.toBeOnTheScreen();
  });

  it("membro que não criou o alerta não vê nada (API manda null)", async () => {
    await renderFor({ createdBy: other, notificationStatus: null });
    expect(screen.queryByTestId("alert-notification-status")).not.toBeOnTheScreen();
  });

  it("API antiga (campo ausente) ou alerta antigo: nenhuma seção nova", async () => {
    await renderFor({ createdBy: me });
    expect(screen.queryByTestId("alert-notification-status")).not.toBeOnTheScreen();
  });

  it("alerta encerrado: a seção some", async () => {
    await renderFor({
      createdBy: me,
      status: "RESOLVED",
      resolvedAt: "2026-09-11T20:40:00.000Z",
      notificationStatus: "NO_ELIGIBLE_RECIPIENTS",
    });
    expect(screen.queryByTestId("alert-notification-status")).not.toBeOnTheScreen();
  });

  it('UNCONFIRMED: incerteza, nunca "ninguém" nem "encaminhada"', async () => {
    await renderFor({ createdBy: me, notificationStatus: "UNCONFIRMED" });
    const text = await screen.findByTestId("alert-notification-status-text");
    expect(text).toHaveTextContent(/não foi possível confirmar/);
    expect(text).not.toHaveTextContent(/ninguém|encaminhada/i);
  });

  it.each(["NO_ELIGIBLE_RECIPIENTS", "FAILED", "UNCONFIRMED", "PENDING", "FORWARDED"] as const)(
    "SOS discreto (%s): sem anúncio automático do leitor de tela, texto ainda acessível",
    async (status) => {
      await renderFor({ createdBy: me, activationMode: "DISCREET", notificationStatus: status });
      const text = await screen.findByTestId("alert-notification-status-text");
      expect(text.props.accessibilityLiveRegion).toBe("none");
      expect(text).toHaveTextContent(TEXTS[status]);
    },
  );

  it("SOS comum: aviso que pede ligação é anunciado com prioridade; os demais, sem interromper", async () => {
    await renderFor({ createdBy: me, notificationStatus: "FAILED" });
    expect(
      (await screen.findByTestId("alert-notification-status-text")).props.accessibilityLiveRegion,
    ).toBe("assertive");
  });

  it("SOS comum encaminhado: anúncio educado (polite)", async () => {
    await renderFor({ createdBy: me, notificationStatus: "FORWARDED" });
    expect(
      (await screen.findByTestId("alert-notification-status-text")).props.accessibilityLiveRegion,
    ).toBe("polite");
  });

  it("SOS discreto: mesmo texto e atalho, sem cor de emergência", async () => {
    await renderFor({
      createdBy: me,
      activationMode: "DISCREET",
      notificationStatus: "NO_ELIGIBLE_RECIPIENTS",
    });
    const card = await screen.findByTestId("alert-notification-status");
    expect(card).not.toHaveStyle({ borderColor: "#F87171" });
    expect(screen.getByTestId("alert-notification-call")).not.toHaveStyle({
      backgroundColor: "#F87171",
    });
    expect(screen.getByTestId("alert-notification-status-text")).toHaveTextContent(
      TEXTS.NO_ELIGIBLE_RECIPIENTS,
    );
  });

  it("evento realtime de mudança recarrega o alerta pela API", async () => {
    const api = createMockApi({
      getAlert: jest
        .fn()
        .mockResolvedValueOnce(makeAlert({ createdBy: me, notificationStatus: "PENDING" }))
        .mockResolvedValue(makeAlert({ createdBy: me, notificationStatus: "FORWARDED" })),
      listAcknowledgements: jest.fn(async () => []),
    });
    const realtime = createMockRealtime();
    await renderWithAuth(<AlertDetailsScreen nav={createMockNav()} alertId="alert-1" />, {
      api,
      realtime,
    });
    expect(await screen.findByTestId("alert-notification-status-text")).toHaveTextContent(
      TEXTS.PENDING,
    );
    realtime.emit({
      version: 1,
      type: "ALERT_NOTIFICATION_STATUS_CHANGED",
      eventId: "evt-1",
      occurredAt: "2026-09-11T20:30:00.000Z",
      data: { alertId: "alert-1" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("alert-notification-status-text")).toHaveTextContent(
        TEXTS.FORWARDED,
      ),
    );
  });
});
