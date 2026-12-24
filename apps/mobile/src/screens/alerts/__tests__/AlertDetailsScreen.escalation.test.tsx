import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import type { AlertAcknowledgement, AlertEscalation } from "../../../lib/api";
import { formatTime } from "../../../lib/time";
import {
  createMockApi,
  createMockNav,
  makeAlert,
  renderWithAuth,
  testUser,
} from "../../../test-utils/renderWithAuth";
import { AlertDetailsScreen } from "../AlertDetailsScreen";

/**
 * Acompanhamento do escalonamento de SOS (ADR 0019) na tela de detalhes.
 * Tudo vem do servidor: nenhum estado é deduzido de temporizador local.
 */
const creator = { id: "user-creator", name: "Felipe" };

function escalation(overrides: Partial<AlertEscalation> = {}): AlertEscalation {
  return {
    status: "WAITING_CONFIRMATION",
    reinforcementsQueued: 0,
    reinforcementsDispatched: 0,
    lastDispatchedAt: null,
    confirmation: null,
    ...overrides,
  };
}

async function renderFor(
  alertOverrides: Parameters<typeof makeAlert>[0],
  acks: AlertAcknowledgement[] = [],
) {
  const api = createMockApi({
    getAlert: jest.fn(async () => makeAlert(alertOverrides)),
    listAcknowledgements: jest.fn(async () => acks),
  });
  await renderWithAuth(<AlertDetailsScreen nav={createMockNav()} alertId="alert-1" />, { api });
  return api;
}

describe("AlertDetailsScreen — acompanhamento do escalonamento", () => {
  it("sem escalonamento (recurso desligado / API antiga): nenhuma seção nova", async () => {
    await renderFor({ createdBy: creator, escalation: null });
    expect(await screen.findByText("🚨 Alerta ativo")).toBeOnTheScreen();
    expect(screen.queryByTestId("alert-escalation")).not.toBeOnTheScreen();
  });

  it("aguardando confirmação", async () => {
    await renderFor({ createdBy: creator, escalation: escalation() });
    expect(await screen.findByTestId("alert-escalation-status")).toHaveTextContent(
      "Aguardando confirmação de um membro do grupo.",
    );
    expect(screen.queryByTestId("alert-escalation-last")).not.toBeOnTheScreen();
  });

  it("na fila: diz que está na fila, sem falar em envio nem entrega", async () => {
    await renderFor({
      createdBy: creator,
      escalation: escalation({ status: "REINFORCEMENT_QUEUED", reinforcementsQueued: 1 }),
    });
    expect(await screen.findByTestId("alert-escalation-status")).toHaveTextContent(
      "Aguardando confirmação. Um reforço de notificação está na fila de envio.",
    );
    // A linha de status não fala em repasse, entrega ou visualização.
    expect(screen.getByTestId("alert-escalation-status")).not.toHaveTextContent(
      /repassad|entregue|vist|recebeu/i,
    );
    expect(screen.queryByTestId("alert-escalation-last")).not.toBeOnTheScreen();
  });

  it("repassado ao serviço: quantidade, horário e aviso de que não é entrega comprovada", async () => {
    const at = "2026-09-11T20:31:00.000Z";
    await renderFor({
      createdBy: creator,
      escalation: escalation({
        status: "REINFORCEMENT_DISPATCHED",
        reinforcementsDispatched: 2,
        reinforcementsQueued: 1,
        lastDispatchedAt: at,
      }),
    });
    expect(await screen.findByTestId("alert-escalation-status")).toHaveTextContent(
      "Aguardando confirmação. 2 reforços repassados ao serviço de notificações.",
    );
    expect(screen.getByText("Outro reforço está na fila de envio.")).toBeOnTheScreen();
    expect(screen.getByTestId("alert-escalation-last")).toHaveTextContent(
      `Último repasse às ${formatTime(at)}.`,
    );
    expect(
      screen.getByText(/não garante que a notificação foi entregue, vista ou atendida/),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/foi entregue\.|foi lida|recebeu o alerta/i)).not.toBeOnTheScreen();
  });

  it("confirmação recebida identifica quem confirmou e quando", async () => {
    const at = "2026-09-11T20:32:00.000Z";
    await renderFor({
      createdBy: creator,
      escalation: escalation({
        status: "CONFIRMED",
        reinforcementsDispatched: 1,
        lastDispatchedAt: "2026-09-11T20:31:00.000Z",
        confirmation: { user: { id: "user-2", name: "Ana" }, confirmedAt: at },
      }),
    });
    expect(await screen.findByTestId("alert-escalation-status")).toHaveTextContent(
      `Confirmação recebida de Ana às ${formatTime(at)}.`,
    );
  });

  it("alerta encerrado", async () => {
    await renderFor({
      createdBy: creator,
      status: "RESOLVED",
      resolvedAt: "2026-09-11T20:40:00.000Z",
      escalation: escalation({ status: "CLOSED" }),
    });
    expect(await screen.findByTestId("alert-escalation-status")).toHaveTextContent(
      "Alerta encerrado. Reforços automáticos interrompidos.",
    );
  });

  it("criador de SOS discreto vê o acompanhamento sem tela chamativa nova", async () => {
    await renderFor({
      createdBy: { id: testUser.id, name: testUser.name },
      activationMode: "DISCREET",
      escalation: escalation(),
    });
    expect(await screen.findByTestId("alert-escalation")).toBeOnTheScreen();
    expect(screen.queryByText(/discreto/i, { exact: false })).toHaveTextContent(
      "Acionado em modo discreto",
    );
  });
});

describe("AlertDetailsScreen — visto automático x confirmação", () => {
  const opened = {
    user: { id: testUser.id, name: testUser.name },
    type: "SEEN" as const,
    updatedAt: "2026-09-11T20:31:00.000Z",
    confirmedAt: null,
  };

  it("abrir não marca VI como escolhido e a lista diz 'Abriu o alerta'", async () => {
    await renderFor({ createdBy: creator }, [opened]);
    expect(await screen.findByText("Abriu o alerta")).toBeOnTheScreen();
    const seenButton = screen.getByRole("button", { name: "VI O ALERTA" });
    expect(seenButton).not.toBeSelected();
  });

  it("tocar em VI envia confirmação explícita", async () => {
    const api = await renderFor({ createdBy: creator }, [opened]);
    await waitFor(() => expect(api.setAcknowledgement).toHaveBeenCalledWith("alert-1", "SEEN"));
    await fireEvent.press(screen.getByRole("button", { name: "VI O ALERTA" }));
    await waitFor(() =>
      expect(api.setAcknowledgement).toHaveBeenCalledWith("alert-1", "SEEN", true),
    );
  });

  it("SEEN confirmado aparece como 'Viu o alerta' e VI fica escolhido", async () => {
    await renderFor({ createdBy: creator }, [
      { ...opened, confirmedAt: "2026-09-11T20:32:00.000Z" },
    ]);
    expect(await screen.findByText("Viu o alerta")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "VI O ALERTA" })).toBeSelected();
  });

  it("API antiga (sem confirmedAt) mantém o comportamento anterior", async () => {
    const legacy = { ...opened } as Partial<typeof opened>;
    delete legacy.confirmedAt;
    await renderFor({ createdBy: creator }, [legacy as AlertAcknowledgement]);
    expect(await screen.findByText("Viu o alerta")).toBeOnTheScreen();
  });
});
