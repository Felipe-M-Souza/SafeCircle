import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, type GroupSummary, type SafeJourney } from "../../../lib/api";
import { createMockApi, createMockNav, renderWithAuth } from "../../../test-utils/renderWithAuth";
import { noteServerDate, resetServerClock } from "../../../lib/server-clock";
import { formatTime } from "../../../lib/time";
import { MIN_DURATION_MARGIN_MS, NewJourneyScreen } from "../NewJourneyScreen";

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
        /^Seu grupo será avisado se você não confirmar a chegada até \d{2}:\d{2}\.$/,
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
    expect(new Date(input.expectedArrivalAt).getTime() - NOW.getTime()).toBe(60 * 60_000);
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
    expect(new Date(input.expectedArrivalAt).getTime() - NOW.getTime()).toBe(90 * 60_000);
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

const MINUTE = 60_000;
const MIN_MS = 10 * MINUTE;
const MAX_MS = 24 * 60 * MINUTE;

/**
 * Servidor de mentira que valida como o backend (`validateExpectedArrival`):
 * mede o prazo contra o PRÓPRIO relógio no instante em que recebe o pedido
 * (relógio do aparelho + `skewMs` + `latencyMs`).
 */
function strictServerApi(options: { skewMs?: number; latencyMs?: number } = {}) {
  const { skewMs = 0, latencyMs = 1_500 } = options;
  return createMockApi({
    listGroups: jest.fn(async () => [familia]),
    createJourney: jest.fn(async (input: { expectedArrivalAt: string }) => {
      const serverReceivedAt = Date.now() + skewMs + latencyMs;
      const delta = Date.parse(input.expectedArrivalAt) - serverReceivedAt;
      if (delta < MIN_MS || delta > MAX_MS) {
        throw new ApiError("INVALID_JOURNEY_EXPECTED_ARRIVAL", "prazo", 422);
      }
      return createdJourney({ expectedArrivalAt: input.expectedArrivalAt });
    }),
  });
}

async function openCustom(api: ReturnType<typeof createMockApi>) {
  await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
  await fireEvent.press(await screen.findByText("Personalizado"));
  return screen.getByLabelText("Minutos (entre 10 e 1440)");
}

describe("NewJourneyScreen — prazo personalizado (bugfix RC 10 min)", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    resetServerClock();
  });
  afterEach(() => {
    jest.useRealTimers();
    resetServerClock();
  });

  it.each([
    [9, false],
    [10, true],
    [30, true],
    [60, true],
    [120, true],
    [1439, true],
    [1440, true],
    [1441, false],
  ])(
    "%i minutos → válido=%s (e aceito pelo servidor estrito quando válido)",
    async (value, valid) => {
      const api = strictServerApi();
      const field = await openCustom(api);
      await fireEvent.changeText(field, String(value));

      if (!valid) {
        expect(screen.getByText("Informe um prazo entre 10 minutos e 24 horas.")).toBeOnTheScreen();
        expect(screen.getByText("INICIAR TRAJETO")).toBeDisabled();
        return;
      }
      expect(screen.queryByText("Informe um prazo entre 10 minutos e 24 horas.")).toBeNull();
      await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
      await fireEvent.press(await screen.findByText("Iniciar"));
      await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
      await expect(api.createJourney.mock.results[0]!.value).resolves.toMatchObject({
        id: "journey-9",
      });
      const sent =
        Date.parse(api.createJourney.mock.calls[0]![0].expectedArrivalAt) - NOW.getTime();
      // Em MINUTOS (não segundos); margem só no mínimo, e 1440 nunca passa de 24 h.
      const expected = value === 10 ? 10 * MINUTE + MIN_DURATION_MARGIN_MS : value * MINUTE;
      expect(sent).toBe(expected);
      expect(sent).toBeLessThanOrEqual(MAX_MS);
    },
  );

  it("10 é ~10 MINUTOS, não segundos; margem pequena", () => {
    expect(MIN_DURATION_MARGIN_MS).toBeGreaterThan(0);
    expect(MIN_DURATION_MARGIN_MS).toBeLessThanOrEqual(30_000);
  });

  it("tempo entre selecionar 10, abrir a confirmação e confirmar não faz o servidor recusar", async () => {
    const api = strictServerApi({ latencyMs: 3_000 });
    const field = await openCustom(api);
    await fireEvent.changeText(field, "10");
    // A pessoa demora antes de tocar em INICIAR TRAJETO…
    await act(async () => jest.advanceTimersByTime(25_000));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    expect(await screen.findByText("Iniciar trajeto seguro?")).toBeOnTheScreen();
    // …e lê a confirmação antes de confirmar.
    await act(async () => jest.advanceTimersByTime(40_000));
    await fireEvent.press(screen.getByText("Iniciar"));

    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    await expect(api.createJourney.mock.results[0]!.value).resolves.toMatchObject({
      id: "journey-9",
    });
    const sentAt = NOW.getTime() + 65_000;
    const delta = Date.parse(api.createJourney.mock.calls[0]![0].expectedArrivalAt) - sentAt;
    expect(delta).toBe(10 * MINUTE + MIN_DURATION_MARGIN_MS);
  });

  it("relógio do aparelho atrasado 5 min: o prazo usa o relógio do servidor e é aceito", async () => {
    const skewMs = 5 * MINUTE;
    noteServerDate(new Date(NOW.getTime() + skewMs).toUTCString(), NOW.getTime());
    const api = strictServerApi({ skewMs });
    const field = await openCustom(api);
    await fireEvent.changeText(field, "10");
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));

    // O horário mostrado é o mesmo que será enviado.
    const shown = new Date(NOW.getTime() + skewMs + 10 * MINUTE + MIN_DURATION_MARGIN_MS);
    expect(
      await screen.findByText(
        `Seu grupo será avisado se você não confirmar a chegada até ${formatTime(shown.toISOString())}.`,
      ),
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    await expect(api.createJourney.mock.results[0]!.value).resolves.toMatchObject({
      id: "journey-9",
    });
    expect(api.createJourney.mock.calls[0]![0].expectedArrivalAt).toBe(shown.toISOString());
  });

  it("retry após erro de rede: mesma Idempotency-Key e MESMO expectedArrivalAt", async () => {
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
    expect(await screen.findByText("Não foi possível conectar ao servidor.")).toBeOnTheScreen();

    await act(async () => jest.advanceTimersByTime(20_000));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    const [firstInput, firstKey] = api.createJourney.mock.calls[0]!;
    // A confirmação mostra o horário congelado da tentativa.
    expect(
      await screen.findByText(
        `Seu grupo será avisado se você não confirmar a chegada até ${formatTime(firstInput.expectedArrivalAt)}.`,
      ),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(2));
    const [secondInput, secondKey] = api.createJourney.mock.calls[1]!;
    expect(secondKey).toBe(firstKey);
    expect(secondInput).toEqual(firstInput);
  });

  it("resposta do servidor (não-rede) encerra a tentativa: nova chave e prazo recalculado", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createJourney: jest
        .fn()
        .mockRejectedValueOnce(new ApiError("INVALID_JOURNEY_EXPECTED_ARRIVAL", "prazo", 422))
        .mockResolvedValueOnce(createdJourney()),
    });
    const field = await openCustom(api);
    await fireEvent.changeText(field, "60");
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));

    await act(async () => jest.advanceTimersByTime(20_000));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(2));
    const [firstInput, firstKey] = api.createJourney.mock.calls[0]!;
    const [secondInput, secondKey] = api.createJourney.mock.calls[1]!;
    expect(secondKey).not.toBe(firstKey);
    expect(
      Date.parse(secondInput.expectedArrivalAt) - Date.parse(firstInput.expectedArrivalAt),
    ).toBe(20_000);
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
    expect(Date.parse(api.createJourney.mock.calls[1]![0].expectedArrivalAt) - NOW.getTime()).toBe(
      90 * MINUTE,
    );
  });

  it("tentativa de 10 min com erro de rede, retry tarde demais: começa outra (o servidor recusaria o prazo velho)", async () => {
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
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));

    await act(async () => jest.advanceTimersByTime(MIN_DURATION_MARGIN_MS + 5_000));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(2));
    const [secondInput, secondKey] = api.createJourney.mock.calls[1]!;
    expect(secondKey).not.toBe(api.createJourney.mock.calls[0]![1]);
    const sentAt = NOW.getTime() + MIN_DURATION_MARGIN_MS + 5_000;
    expect(Date.parse(secondInput.expectedArrivalAt) - sentAt).toBe(
      10 * MINUTE + MIN_DURATION_MARGIN_MS,
    );
  });
});
