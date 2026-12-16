import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as Location from "expo-location";
import { ApiError, type SafePlace } from "../../../lib/api";
import { createMockApi, createMockNav, renderWithAuth } from "../../../test-utils/renderWithAuth";
import { SafePlaceFormScreen, normalizeSafePlaceName } from "../SafePlaceFormScreen";

const mockedLocation = Location as jest.Mocked<typeof Location>;

const PICKED = { latitude: -23.55052, longitude: -46.633308 };

function saved(overrides: Partial<SafePlace> = {}): SafePlace {
  return {
    id: "place-1",
    name: "Casa",
    latitude: PICKED.latitude,
    longitude: PICKED.longitude,
    radiusMeters: 150,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

/** Toca no mapa (mock): o MapView repassa `onPress` com a coordenada. */
async function tapMap(coordinate: { latitude: number; longitude: number }) {
  const map = await screen.findByTestId("safe-place-map");
  await act(async () => {
    fireEvent.press(map, { nativeEvent: { coordinate } });
  });
}

/** Dispara o layout do contêiner (o MapView só nasce com tamanho real). */
async function layoutMap() {
  const container = screen.getByTestId("safe-place-map-container");
  await act(async () => {
    fireEvent(container, "layout", { nativeEvent: { layout: { width: 320, height: 260 } } });
  });
}

describe("SafePlaceFormScreen", () => {
  afterEach(() => {
    mockedLocation.getForegroundPermissionsAsync.mockReset();
    mockedLocation.getForegroundPermissionsAsync.mockResolvedValue({ status: "denied" } as never);
    mockedLocation.requestForegroundPermissionsAsync.mockReset();
    mockedLocation.requestForegroundPermissionsAsync.mockResolvedValue({
      status: "denied",
    } as never);
    mockedLocation.getCurrentPositionAsync.mockReset();
  });

  it("cria com nome, ponto escolhido no mapa e raio padrão de 150 m", async () => {
    const api = createMockApi({ createSafePlace: jest.fn(async () => saved()) });
    const nav = createMockNav();
    await renderWithAuth(<SafePlaceFormScreen nav={nav} />, { api });

    expect(screen.getByText("Novo Local Seguro")).toBeOnTheScreen();
    expect(screen.getByText("Nenhum ponto escolhido ainda.")).toBeOnTheScreen();
    expect(screen.getByRole("radio", { name: "150 m" })).toBeSelected();
    // Sem ponto: não salva.
    await fireEvent.changeText(screen.getByLabelText("Nome"), "  Casa   da   Vó ");
    expect(screen.getByRole("button", { name: "SALVAR" })).toBeDisabled();

    await layoutMap();
    await tapMap(PICKED);
    expect(screen.getByText("Ponto escolhido no mapa.")).toBeOnTheScreen();
    // O círculo do raio aparece no mapa e a coordenada nunca vira texto.
    expect(await screen.findByTestId("safe-place-radius-circle")).toBeOnTheScreen();
    expect(screen.queryByText(/-23\.55/)).not.toBeOnTheScreen();

    await fireEvent.press(screen.getByText("SALVAR"));
    await waitFor(() =>
      expect(api.createSafePlace).toHaveBeenCalledWith({
        name: "Casa da Vó",
        latitude: PICKED.latitude,
        longitude: PICKED.longitude,
        radiusMeters: 150,
      }),
    );
    expect(nav.goBack).toHaveBeenCalled();
  });

  it("raio: opções 50/100/150/250/500 e personalizado validado até 1000 m", async () => {
    const api = createMockApi({ createSafePlace: jest.fn(async () => saved()) });
    await renderWithAuth(<SafePlaceFormScreen nav={createMockNav()} />, { api });
    for (const option of ["50 m", "100 m", "150 m", "250 m", "500 m", "Personalizado"]) {
      expect(screen.getByRole("radio", { name: option })).toBeOnTheScreen();
    }
    await fireEvent.changeText(screen.getByLabelText("Nome"), "Escola");
    await layoutMap();
    await tapMap(PICKED);

    await fireEvent.press(screen.getByRole("radio", { name: "Personalizado" }));
    const custom = screen.getByLabelText("Raio em metros (entre 50 e 1000)");
    await fireEvent.changeText(custom, "1001");
    expect(screen.getByText("Informe um raio entre 50 e 1000 metros.")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "SALVAR" })).toBeDisabled();
    await fireEvent.changeText(custom, "49");
    expect(screen.getByText("Informe um raio entre 50 e 1000 metros.")).toBeOnTheScreen();
    await fireEvent.changeText(custom, "12.5");
    expect(screen.getByText("Informe um raio entre 50 e 1000 metros.")).toBeOnTheScreen();
    await fireEvent.changeText(custom, "1000");
    expect(screen.queryByText("Informe um raio entre 50 e 1000 metros.")).not.toBeOnTheScreen();

    await fireEvent.press(screen.getByText("SALVAR"));
    await waitFor(() =>
      expect(api.createSafePlace).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Escola", radiusMeters: 1000 }),
      ),
    );
  });

  it("usar localização atual: permissão só em primeiro plano, preenche o ponto", async () => {
    mockedLocation.getForegroundPermissionsAsync.mockResolvedValue({ status: "granted" } as never);
    mockedLocation.getCurrentPositionAsync.mockResolvedValue({
      coords: { latitude: -22.9, longitude: -43.2, accuracy: 12 },
      timestamp: Date.now(),
    } as never);
    const api = createMockApi({ createSafePlace: jest.fn(async () => saved()) });
    await renderWithAuth(<SafePlaceFormScreen nav={createMockNav()} />, { api });

    await fireEvent.press(screen.getByText("USAR LOCALIZAÇÃO ATUAL"));
    expect(await screen.findByText("Ponto escolhido no mapa.")).toBeOnTheScreen();
    expect(mockedLocation.getCurrentPositionAsync).toHaveBeenCalledTimes(1);
    // ADR 0015/0017: nenhuma atualização contínua nem em segundo plano.
    expect(mockedLocation.watchPositionAsync).not.toHaveBeenCalled();
    expect(mockedLocation.startLocationUpdatesAsync).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByLabelText("Nome"), "Trabalho");
    await fireEvent.press(screen.getByText("SALVAR"));
    await waitFor(() =>
      expect(api.createSafePlace).toHaveBeenCalledWith({
        name: "Trabalho",
        latitude: -22.9,
        longitude: -43.2,
        radiusMeters: 150,
      }),
    );
  });

  it("localização negada: mensagem honesta e o mapa continua disponível", async () => {
    await renderWithAuth(<SafePlaceFormScreen nav={createMockNav()} />, {
      api: createMockApi(),
    });
    await fireEvent.press(screen.getByText("USAR LOCALIZAÇÃO ATUAL"));
    expect(
      await screen.findByText(
        "Não foi possível obter sua localização. Toque no mapa para escolher o ponto.",
      ),
    ).toBeOnTheScreen();
    expect(screen.getByText("Nenhum ponto escolhido ainda.")).toBeOnTheScreen();
  });

  it("editar carrega o local, mantém raio personalizado e salva com PATCH", async () => {
    const api = createMockApi({
      getSafePlace: jest.fn(async () => saved({ name: "Casa", radiusMeters: 320 })),
      updateSafePlace: jest.fn(async () => saved({ name: "Casa nova", radiusMeters: 320 })),
    });
    const nav = createMockNav();
    await renderWithAuth(<SafePlaceFormScreen nav={nav} safePlaceId="place-1" />, { api });

    expect(await screen.findByText("Editar Local Seguro")).toBeOnTheScreen();
    expect(screen.getByDisplayValue("Casa")).toBeOnTheScreen();
    expect(screen.getByRole("radio", { name: "Personalizado" })).toBeSelected();
    expect(screen.getByDisplayValue("320")).toBeOnTheScreen();
    expect(screen.getByText("Ponto escolhido no mapa.")).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText("Nome"), "Casa nova");
    await fireEvent.press(screen.getByText("SALVAR"));
    await waitFor(() =>
      expect(api.updateSafePlace).toHaveBeenCalledWith("place-1", {
        name: "Casa nova",
        latitude: PICKED.latitude,
        longitude: PICKED.longitude,
        radiusMeters: 320,
      }),
    );
    expect(api.createSafePlace).not.toHaveBeenCalled();
    expect(nav.goBack).toHaveBeenCalled();
  });

  it("nome vazio ou longo demais é recusado; erro da API em pt-BR", async () => {
    const api = createMockApi({
      createSafePlace: jest.fn(async () => {
        throw new ApiError("SAFE_PLACE_LIMIT_REACHED", "x", 409);
      }),
    });
    const nav = createMockNav();
    await renderWithAuth(<SafePlaceFormScreen nav={nav} />, { api });
    await layoutMap();
    await tapMap(PICKED);

    await fireEvent.changeText(screen.getByLabelText("Nome"), "   ");
    expect(screen.getByText("Informe um nome para o local.")).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText("Nome"), "x".repeat(61));
    expect(screen.getByText("Nome muito longo (máximo de 60 caracteres).")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "SALVAR" })).toBeDisabled();

    await fireEvent.changeText(screen.getByLabelText("Nome"), "Casa");
    await fireEvent.press(screen.getByText("SALVAR"));
    expect(
      await screen.findByText("Você já tem 20 Locais Seguros. Exclua um para cadastrar outro."),
    ).toBeOnTheScreen();
    expect(nav.goBack).not.toHaveBeenCalled();
  });

  it("normaliza o nome como o servidor", () => {
    expect(normalizeSafePlaceName("  Casa   da\tVó  ")).toBe("Casa da Vó");
  });
});
