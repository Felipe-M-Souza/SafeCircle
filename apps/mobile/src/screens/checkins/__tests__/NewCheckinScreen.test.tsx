import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, type GroupSummary } from "../../../lib/api";
import { createMockApi, createMockNav, renderWithAuth } from "../../../test-utils/renderWithAuth";
import { NewCheckinScreen } from "../NewCheckinScreen";

const NOW = new Date("2026-09-12T21:00:00.000Z");
const familia: GroupSummary = {
  id: "group-1",
  name: "Família",
  role: "OWNER",
  memberCount: 3,
  createdAt: "2026-09-01T00:00:00.000Z",
};
const amigos: GroupSummary = { ...familia, id: "group-2", name: "Amigos", role: "MEMBER" };

describe("NewCheckinScreen", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("seleciona grupo e duração, mostra a confirmação honesta e cria com durationMinutes e Idempotency-Key", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos]),
      createCheckin: jest.fn(async () => ({
        id: "checkin-9",
        groupId: "group-2",
        groupName: "Amigos",
        user: { id: "user-1", name: "Felipe" },
        status: "ACTIVE" as const,
        dueAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
        confirmedAt: null,
        cancelledAt: null,
        overdueAt: null,
        createdAt: NOW.toISOString(),
      })),
    });
    const nav = createMockNav();
    await renderWithAuth(<NewCheckinScreen nav={nav} />, { api });

    expect(await screen.findByText("Novo check-in")).toBeOnTheScreen();
    expect(screen.getByRole("radio", { name: "Família" })).toBeSelected();
    await fireEvent.press(screen.getByRole("radio", { name: "Amigos" }));
    expect(screen.getByRole("radio", { name: "Amigos" })).toBeSelected();

    // Duração padrão 30 min; escolhe 15 min.
    await fireEvent.press(screen.getByText("15 minutos"));
    expect(
      screen.getByText(
        /^Se você não confirmar até cerca de \d{2}:\d{2}, os membros do grupo Amigos serão avisados\.$/,
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/emergência/i)).not.toBeOnTheScreen();

    await fireEvent.press(screen.getByText("INICIAR CHECK-IN"));

    await waitFor(() => expect(api.createCheckin).toHaveBeenCalledTimes(1));
    const [input, key] = api.createCheckin.mock.calls[0]!;
    expect(input.groupId).toBe("group-2");
    // Só a duração vai para o servidor; quem calcula o `dueAt` é ele.
    expect(input).toEqual({ groupId: "group-2", durationMinutes: 15 });
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(nav.replace).toHaveBeenCalledWith({ name: "checkinDetails", checkinId: "checkin-9" });
  });

  it("duração personalizada valida entre 5 e 1440 minutos", async () => {
    const api = createMockApi({ listGroups: jest.fn(async () => [familia]) });
    await renderWithAuth(<NewCheckinScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByText("Personalizado"));

    const field = screen.getByLabelText("Minutos (entre 5 e 1440)");
    await fireEvent.changeText(field, "3");
    expect(screen.getByText("Informe um prazo entre 5 minutos e 24 horas.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("INICIAR CHECK-IN"));
    expect(api.createCheckin).not.toHaveBeenCalled();

    await fireEvent.changeText(field, "90");
    expect(
      screen.queryByText("Informe um prazo entre 5 minutos e 24 horas."),
    ).not.toBeOnTheScreen();
    await fireEvent.press(screen.getByText("INICIAR CHECK-IN"));
    await waitFor(() => expect(api.createCheckin).toHaveBeenCalledTimes(1));
    const [input] = api.createCheckin.mock.calls[0]!;
    expect(input.durationMinutes).toBe(90);
  });

  it("erro da API é exibido em pt-BR", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createCheckin: jest.fn(async () => {
        throw new ApiError("CHECKIN_ALREADY_ACTIVE", "conflict", 409);
      }),
    });
    await renderWithAuth(<NewCheckinScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByText("INICIAR CHECK-IN"));
    expect(
      await screen.findByText("Você já possui um check-in ativo neste grupo."),
    ).toBeOnTheScreen();
  });

  it("sem grupos: orienta a participar de um grupo", async () => {
    const api = createMockApi({ listGroups: jest.fn(async () => []) });
    await renderWithAuth(<NewCheckinScreen nav={createMockNav()} />, { api });
    expect(
      await screen.findByText(
        "Você precisa participar de um grupo de confiança antes de iniciar um check-in.",
      ),
    ).toBeOnTheScreen();
  });
});

describe("NewCheckinScreen — prazo por duração (servidor calcula)", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function api() {
    return createMockApi({
      listGroups: jest.fn(async () => [familia]),
      createCheckin: jest.fn(async () => ({
        id: "checkin-9",
        groupId: "group-1",
        groupName: "Família",
        user: { id: "user-1", name: "Felipe" },
        status: "ACTIVE" as const,
        dueAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
        confirmedAt: null,
        cancelledAt: null,
        overdueAt: null,
        createdAt: NOW.toISOString(),
      })),
    });
  }

  it.each([
    [4, false],
    [5, true],
    [6, true],
    [1440, true],
    [1441, false],
  ])("%i minutos → válido=%s; envia exatamente durationMinutes", async (value, valid) => {
    const mock = api();
    await renderWithAuth(<NewCheckinScreen nav={createMockNav()} />, { api: mock });
    await fireEvent.press(await screen.findByText("Personalizado"));
    await fireEvent.changeText(screen.getByLabelText("Minutos (entre 5 e 1440)"), String(value));
    if (!valid) {
      expect(screen.getByText("Informe um prazo entre 5 minutos e 24 horas.")).toBeOnTheScreen();
      expect(screen.getByText("INICIAR CHECK-IN")).toBeDisabled();
      return;
    }
    expect(
      screen.getByText("Horário estimado: o prazo começa a contar quando o check-in é criado."),
    ).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(45_000));
    await fireEvent.press(screen.getByText("INICIAR CHECK-IN"));
    await waitFor(() => expect(mock.createCheckin).toHaveBeenCalledTimes(1));
    expect(mock.createCheckin.mock.calls[0]![0]).toEqual({
      groupId: "group-1",
      durationMinutes: value,
    });
  });

  it("retry após erro de rede: mesma chave e mesmo payload; mudar a duração gera nova chave", async () => {
    const mock = api();
    mock.createCheckin
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0))
      .mockRejectedValueOnce(new ApiError("NETWORK", "offline", 0));
    await renderWithAuth(<NewCheckinScreen nav={createMockNav()} />, { api: mock });
    await fireEvent.press(await screen.findByText("Personalizado"));
    const field = screen.getByLabelText("Minutos (entre 5 e 1440)");
    await fireEvent.changeText(field, "5");
    await fireEvent.press(screen.getByText("INICIAR CHECK-IN"));
    await waitFor(() => expect(mock.createCheckin).toHaveBeenCalledTimes(1));
    await act(async () => jest.advanceTimersByTime(2 * 60_000));
    await fireEvent.press(screen.getByText("INICIAR CHECK-IN"));
    await waitFor(() => expect(mock.createCheckin).toHaveBeenCalledTimes(2));
    expect(mock.createCheckin.mock.calls[1]).toEqual(mock.createCheckin.mock.calls[0]);

    await fireEvent.changeText(field, "6");
    await fireEvent.press(screen.getByText("INICIAR CHECK-IN"));
    await waitFor(() => expect(mock.createCheckin).toHaveBeenCalledTimes(3));
    expect(mock.createCheckin.mock.calls[2]![1]).not.toBe(mock.createCheckin.mock.calls[0]![1]);
    expect(mock.createCheckin.mock.calls[2]![0].durationMinutes).toBe(6);
  });
});
