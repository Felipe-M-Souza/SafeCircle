import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, type GroupSummary, type SafeJourney } from "../../../lib/api";
import { createMockApi, createMockNav, renderWithAuth } from "../../../test-utils/renderWithAuth";
import { noteServerDate, resetServerClock } from "../../../lib/server-clock";
import { formatTime } from "../../../lib/time";
import { NewJourneyScreen } from "../NewJourneyScreen";

const NOW = new Date("2026-09-12T21:00:00.000Z");
const familia: GroupSummary = {
  id: "group-1",
  name: "Família",
  role: "OWNER",
  memberCount: 3,
  createdAt: "2026-09-01T00:00:00.000Z",
};
const amigos: GroupSummary = { ...familia, id: "group-2", name: "Amigos", role: "MEMBER" };

function createdJourney(overrides: Partial<SafeJourney> = {}): SafeJourney {
  return {
    id: "journey-9",
    groupId: "group-2",
    groupName: "Amigos",
    user: { id: "user-1", name: "Felipe" },
    status: "ACTIVE",
    destinationLabel: "Casa",
    expectedArrivalAt: new Date(NOW.getTime() + 60 * 60_000).toISOString(),
    liveLocationEnabled: true,
    startedAt: NOW.toISOString(),
    arrivedAt: null,
    cancelledAt: null,
    overdueAt: null,
    createdAt: NOW.toISOString(),
    ...overrides,
  };
}

describe("NewJourneyScreen", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("seleciona grupo, destino, duração e opt-in; confirma e cria com Idempotency-Key", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos]),
      createJourney: jest.fn(async () => createdJourney()),
    });
    const nav = createMockNav();
    await renderWithAuth(<NewJourneyScreen nav={nav} />, { api });

    expect(await screen.findByText("Novo trajeto seguro")).toBeOnTheScreen();
    expect(screen.getByRole("radio", { name: "Família" })).toBeSelected();
    await fireEvent.press(screen.getByRole("radio", { name: "Amigos" }));

    await fireEvent.changeText(screen.getByLabelText("Destino (opcional)"), "  Casa  ");
    await fireEvent.press(screen.getByText("1 hora"));
    await fireEvent.press(screen.getByLabelText("Compartilhar localização durante o trajeto"));

    // Passo 1: abre a confirmação honesta (sem afirmar emergência).
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    expect(await screen.findByText("Iniciar trajeto seguro?")).toBeOnTheScreen();
    expect(
      screen.getByText(
        /^Seu grupo será avisado se você não confirmar a chegada até cerca de \d{2}:\d{2}\.$/,
      ),
    ).toBeOnTheScreen();
    expect(screen.getByText("Compartilhamento de localização: Ativado")).toBeOnTheScreen();
    expect(screen.queryByText(/emergência/i)).not.toBeOnTheScreen();
    expect(api.createJourney).not.toHaveBeenCalled();

    // Passo 2: confirma.
    await fireEvent.press(screen.getByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    const [input, key] = api.createJourney.mock.calls[0]!;
    expect(input.groupId).toBe("group-2");
    expect(input.destinationLabel).toBe("Casa");
    expect(input.liveLocationEnabled).toBe(true);
    // Só a duração vai para o servidor; quem calcula o horário é ele.
    expect(input.durationMinutes).toBe(60);
    expect(input).not.toHaveProperty("expectedArrivalAt");
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(nav.replace).toHaveBeenCalledWith({ name: "journeyDetails", journeyId: "journey-9" });
  });

  it("destino é opcional e duração personalizada valida entre 10 e 1440 minutos", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest.fn(async () => createdJourney({ destinationLabel: null })),
    });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByText("Personalizado"));

    const field = screen.getByLabelText("Minutos (entre 10 e 1440)");
    await fireEvent.changeText(field, "5");
    expect(screen.getByText("Informe um prazo entre 10 minutos e 24 horas.")).toBeOnTheScreen();

    await fireEvent.changeText(field, "90");
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    const [input] = api.createJourney.mock.calls[0]!;
    expect(input.destinationLabel).toBeUndefined();
    expect(input.durationMinutes).toBe(90);
  });

  it("erro da API é exibido em pt-BR", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest.fn(async () => {
        throw new ApiError("JOURNEY_ALREADY_ACTIVE", "conflict", 409);
      }),
    });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    expect(await screen.findByText("Você já possui um trajeto em andamento.")).toBeOnTheScreen();
  });

  it("sem grupos: orienta a participar de um grupo", async () => {
    const api = createMockApi({ listGroups: jest.fn(async () => []) });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    expect(
      await screen.findByText(
        "Você precisa participar de um grupo de confiança antes de iniciar um trajeto.",
      ),
    ).toBeOnTheScreen();
  });
});

async function openCustom(api: ReturnType<typeof createMockApi>) {
  await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
  await fireEvent.press(await screen.findByText("Personalizado"));
  return screen.getByLabelText("Minutos (entre 10 e 1440)");
}

/**
 * RC (2026-12-16): o app envia `durationMinutes`; o servidor calcula o prazo
 * com o próprio relógio. Não há mais horário absoluto, margem ou relógio do
 * aparelho envolvidos na criação.
 */
describe("NewJourneyScreen — prazo por duração (servidor calcula)", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    resetServerClock();
  });
  afterEach(() => {
    jest.useRealTimers();
    resetServerClock();
  });

  function createdApi() {
    return createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest.fn(async () => createdJourney()),
    });
  }

  it.each([
    [9, false],
    [10, true],
    [30, true],
    [60, true],
    [120, true],
    [1439, true],
    [1440, true],
    [1441, false],
  ])("%i minutos → válido=%s; envia exatamente durationMinutes", async (value, valid) => {
    const api = createdApi();
    const field = await openCustom(api);
    await fireEvent.changeText(field, String(value));

    if (!valid) {
      expect(screen.getByText("Informe um prazo entre 10 minutos e 24 horas.")).toBeOnTheScreen();
      expect(screen.getByText("INICIAR TRAJETO")).toBeDisabled();
      return;
    }
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    const [input] = api.createJourney.mock.calls[0]!;
    expect(input).toEqual({
      groupId: "group-1",
      destinationLabel: undefined,
      durationMinutes: value,
      liveLocationEnabled: false,
    });
  });

  it("tempo passando entre selecionar 10, abrir a confirmação e confirmar não muda o que é enviado", async () => {
    const api = createdApi();
    const field = await openCustom(api);
    await fireEvent.changeText(field, "10");
    await act(async () => jest.advanceTimersByTime(25_000));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    expect(await screen.findByText("Iniciar trajeto seguro?")).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(40_000));
    await fireEvent.press(screen.getByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    expect(api.createJourney.mock.calls[0]![0].durationMinutes).toBe(10);
  });

  it("confirmação mostra horário ESTIMADO (relógio do servidor) e avisa que é estimativa", async () => {
    const skewMs = 5 * 60_000;
    noteServerDate(new Date(NOW.getTime() + skewMs).toUTCString(), NOW.getTime());
    const api = createdApi();
    const field = await openCustom(api);
    await fireEvent.changeText(field, "10");
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    const estimate = new Date(NOW.getTime() + skewMs + 10 * 60_000);
    expect(
      await screen.findByText(
        `Seu grupo será avisado se você não confirmar a chegada até cerca de ${formatTime(estimate.toISOString())}.`,
      ),
    ).toBeOnTheScreen();
    expect(
      screen.getByText("Horário estimado: o prazo começa a contar quando o trajeto é criado."),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    expect(api.createJourney.mock.calls[0]![0].durationMinutes).toBe(10);
  });

  it("retry após erro de rede: mesma Idempotency-Key e MESMO payload, mesmo bem depois", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest
        .fn()
        .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
        .mockResolvedValueOnce(createdJourney()),
    });
    const field = await openCustom(api);
    await fireEvent.changeText(field, "10");
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    expect(await screen.findByText("Não foi possível conectar ao servidor.")).toBeOnTheScreen();

    // O hash idempotente do servidor é a intenção (duração), não um horário:
    // um retry tardio continua sendo o mesmo pedido.
    await act(async () => jest.advanceTimersByTime(2 * 60_000));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(2));
    const [firstInput, firstKey] = api.createJourney.mock.calls[0]!;
    const [secondInput, secondKey] = api.createJourney.mock.calls[1]!;
    expect(secondKey).toBe(firstKey);
    expect(secondInput).toEqual(firstInput);
  });

  it("resposta do servidor (não-rede) encerra a intenção: nova chave", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest
        .fn()
        .mockRejectedValueOnce(new ApiError("JOURNEY_ALREADY_ACTIVE", "conflict", 409))
        .mockResolvedValueOnce(createdJourney()),
    });
    const field = await openCustom(api);
    await fireEvent.changeText(field, "60");
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(2));
    expect(api.createJourney.mock.calls[1]![1]).not.toBe(api.createJourney.mock.calls[0]![1]);
  });

  it("após erro de rede, mudar o formulário gera nova chave (nunca mesma chave com outro payload)", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest
        .fn()
        .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
        .mockResolvedValueOnce(createdJourney()),
    });
    const field = await openCustom(api);
    await fireEvent.changeText(field, "60");
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));

    await fireEvent.changeText(screen.getByLabelText("Minutos (entre 10 e 1440)"), "90");
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(2));
    expect(api.createJourney.mock.calls[1]![1]).not.toBe(api.createJourney.mock.calls[0]![1]);
    expect(api.createJourney.mock.calls[1]![0].durationMinutes).toBe(90);
  });
});
