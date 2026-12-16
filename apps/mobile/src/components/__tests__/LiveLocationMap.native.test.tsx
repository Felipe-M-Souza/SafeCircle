import { Linking, Platform } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as Maps from "react-native-maps";
import { LiveLocationMap, MAP_LOAD_TIMEOUT_MS, MAX_AUTO_REMOUNTS } from "../LiveLocationMap.native";
import { setMapDiagnosticsSink } from "../../lib/map-diagnostics";
import { isNativeMapAvailable } from "../../lib/maps";
import { layoutLiveLocationMap } from "../../test-utils/liveLocationMap";
import type { LiveLocationPoint } from "../../lib/api";

jest.mock("../../lib/maps", () => ({
  isNativeMapAvailable: jest.fn(() => true),
  externalMapUrl: (lat: number, lng: number) => `geo:${lat},${lng}?q=${lat},${lng}(SafeCircle)`,
}));

const mockedAvailable = jest.mocked(isNativeMapAvailable);

// Coordenadas SINTÉTICAS (oceano).
const point: LiveLocationPoint = {
  latitude: -30.5,
  longitude: -40.5,
  accuracy: 12,
  capturedAt: "2026-09-16T19:23:00.000Z",
} as LiveLocationPoint;

/**
 * Achado em aparelho (2026-09-16): sem chave do Google Maps o MapView derruba o
 * app Android. Quando o mapa não está disponível, nada do react-native-maps é
 * montado e a pessoa ainda consegue abrir a posição no app de mapas do sistema.
 */
describe("LiveLocationMap (nativo)", () => {
  afterEach(() => {
    mockedAvailable.mockReturnValue(true);
    jest.restoreAllMocks();
  });

  it("sem mapa disponível: mostra o cartão de fallback, não monta o MapView e abre o app de mapas", async () => {
    mockedAvailable.mockReturnValue(false);
    const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(true);

    await render(<LiveLocationMap latest={point} trail={[point]} stale={false} />);

    expect(screen.getByTestId("live-location-map-unavailable")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-map")).not.toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-marker")).not.toBeOnTheScreen();
    expect(
      screen.getByText(
        "O mapa não está disponível nesta versão do app. A posição continua sendo compartilhada com o grupo.",
      ),
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("live-location-open-maps"));
    expect(openUrl).toHaveBeenCalledWith("geo:-30.5,-40.5?q=-30.5,-40.5(SafeCircle)");
  });

  it("com mapa disponível: monta o MapView com marcador", async () => {
    mockedAvailable.mockReturnValue(true);
    await render(<LiveLocationMap latest={point} trail={[point]} stale={false} />);
    await layoutLiveLocationMap();
    expect(screen.getByTestId("live-location-map")).toBeOnTheScreen();
    expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-map-unavailable")).not.toBeOnTheScreen();
  });

  it("sem primeiro ponto: placeholder de espera em qualquer caso", async () => {
    mockedAvailable.mockReturnValue(false);
    await render(<LiveLocationMap latest={null} trail={[]} stale={false} />);
    expect(screen.getByTestId("live-location-map-empty")).toBeOnTheScreen();
  });
});

// Controle do mock de react-native-maps (ver jest.setup.ts).
interface MockCameraCall {
  region: { latitude: number; longitude: number };
  duration: number | undefined;
  applied: boolean;
}
interface MockMap {
  ready: boolean;
  mounted: boolean;
  cameraCalls: MockCameraCall[];
  camera: { latitude: number; longitude: number } | undefined;
  fireMapReady: () => void;
}
const mapsControl = Maps as unknown as {
  __maps: MockMap[];
  __setAutoReady: (value: boolean) => void;
};

function at(latitude: number, longitude: number, capturedAt: string): LiveLocationPoint {
  return { ...point, latitude, longitude, capturedAt };
}

/**
 * Bugfix RC (aparelho, 2026-12-15): a posição já estava na tela ("Última
 * atualização agora", "Precisão"), mas o mapa nativo não aparecia até sair e
 * voltar. O MapView é montado na transição null → 1º ponto e o mapa do Google
 * ainda não está pronto; no Android, comando de câmera antes do `onMapReady` é
 * descartado. Estes testes controlam o `onMapReady` e falham se a câmera só for
 * pedida antes de o mapa estar pronto.
 */
describe("LiveLocationMap (nativo) — ciclo de vida do MapView no 1º ponto", () => {
  beforeEach(() => {
    mockedAvailable.mockReturnValue(true);
    mapsControl.__maps.length = 0;
    mapsControl.__setAutoReady(false);
  });
  afterEach(() => {
    mapsControl.__setAutoReady(true);
  });

  it("null → 1º ponto: monta o MapView uma vez e só aplica a câmera DEPOIS do onMapReady", async () => {
    const first = at(-30.5, -40.5, "2026-12-15T10:00:00.000Z");
    const { rerender } = await render(<LiveLocationMap latest={null} trail={[]} stale={false} />);
    expect(screen.getByTestId("live-location-map-empty")).toBeOnTheScreen();
    expect(mapsControl.__maps).toHaveLength(0);

    // 1º ponto chega na MESMA tela (sem remount do pai).
    await rerender(<LiveLocationMap latest={first} trail={[first]} stale={false} />);
    await layoutLiveLocationMap();
    expect(screen.getByTestId("live-location-map")).toBeOnTheScreen();
    expect(mapsControl.__maps).toHaveLength(1);
    const map = mapsControl.__maps[0]!;
    // Ainda não pronto: nenhum comando de câmera (seria descartado no Android)
    // e o marcador ainda não foi desenhado.
    expect(map.ready).toBe(false);
    expect(map.cameraCalls).toHaveLength(0);
    expect(screen.queryByTestId("live-location-marker")).not.toBeOnTheScreen();

    await act(async () => map.fireMapReady());

    expect(map.cameraCalls.length).toBeGreaterThan(0);
    expect(map.cameraCalls.every((call) => call.applied)).toBe(true);
    expect(map.cameraCalls[0]).toMatchObject({
      region: { latitude: -30.5, longitude: -40.5 },
      duration: 0,
    });
    expect(map.camera).toMatchObject({ latitude: -30.5, longitude: -40.5 });
    expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen();
    expect(mapsControl.__maps).toHaveLength(1);
  });

  it("ponto novo antes do onMapReady: a região pendente é a mais recente quando o mapa fica pronto", async () => {
    const first = at(-30.5, -40.5, "2026-12-15T10:00:00.000Z");
    const second = at(-30.6, -40.6, "2026-12-15T10:00:05.000Z");
    const { rerender } = await render(
      <LiveLocationMap latest={first} trail={[first]} stale={false} />,
    );
    await layoutLiveLocationMap();
    await rerender(<LiveLocationMap latest={second} trail={[first, second]} stale={false} />);
    const map = mapsControl.__maps[0]!;
    expect(map.cameraCalls).toHaveLength(0);

    await act(async () => map.fireMapReady());
    expect(map.camera).toMatchObject({ latitude: -30.6, longitude: -40.6 });
    expect(mapsControl.__maps).toHaveLength(1);
  });

  it("depois de pronto: novos pontos movem a câmera sem remontar o MapView", async () => {
    const first = at(-30.5, -40.5, "2026-12-15T10:00:00.000Z");
    const second = at(-30.7, -40.7, "2026-12-15T10:00:10.000Z");
    const { rerender } = await render(
      <LiveLocationMap latest={first} trail={[first]} stale={false} />,
    );
    await layoutLiveLocationMap();
    const map = mapsControl.__maps[0]!;
    await act(async () => map.fireMapReady());

    await rerender(<LiveLocationMap latest={second} trail={[first, second]} stale={false} />);
    expect(mapsControl.__maps).toHaveLength(1);
    expect(map.mounted).toBe(true);
    expect(map.camera).toMatchObject({ latitude: -30.7, longitude: -40.7 });
    expect(map.cameraCalls.at(-1)).toMatchObject({ duration: 300, applied: true });
    expect(screen.getByTestId("live-location-trail")).toBeOnTheScreen();
  });

  it("arrastar o mapa para de seguir; CENTRALIZAR volta para a posição atual", async () => {
    const first = at(-30.5, -40.5, "2026-12-15T10:00:00.000Z");
    const second = at(-30.8, -40.8, "2026-12-15T10:00:10.000Z");
    const { rerender } = await render(
      <LiveLocationMap latest={first} trail={[first]} stale={false} />,
    );
    await layoutLiveLocationMap();
    const map = mapsControl.__maps[0]!;
    await act(async () => map.fireMapReady());

    await fireEvent(screen.getByTestId("live-location-map"), "panDrag");
    await rerender(<LiveLocationMap latest={second} trail={[first, second]} stale={false} />);
    expect(map.camera).toMatchObject({ latitude: -30.5, longitude: -40.5 });

    await fireEvent.press(screen.getByTestId("live-location-center"));
    expect(map.camera).toMatchObject({ latitude: -30.8, longitude: -40.8 });
  });

  it("parar (sem ponto) e ativar de novo: novo MapView espera o onMapReady outra vez", async () => {
    const first = at(-30.5, -40.5, "2026-12-15T10:00:00.000Z");
    const again = at(-30.9, -40.9, "2026-12-15T10:05:00.000Z");
    const { rerender } = await render(
      <LiveLocationMap latest={first} trail={[first]} stale={false} />,
    );
    await layoutLiveLocationMap();
    await act(async () => mapsControl.__maps[0]!.fireMapReady());

    await rerender(<LiveLocationMap latest={null} trail={[]} stale={false} />);
    expect(screen.getByTestId("live-location-map-empty")).toBeOnTheScreen();
    expect(mapsControl.__maps[0]!.mounted).toBe(false);

    await rerender(<LiveLocationMap latest={again} trail={[again]} stale={false} />);
    await layoutLiveLocationMap();
    expect(mapsControl.__maps).toHaveLength(2);
    const second = mapsControl.__maps[1]!;
    expect(second.cameraCalls).toHaveLength(0);
    await act(async () => second.fireMapReady());
    expect(second.cameraCalls[0]).toMatchObject({
      region: { latitude: -30.9, longitude: -40.9 },
      duration: 0,
      applied: true,
    });
  });
});

interface MockMapLifecycle extends MockMap {
  loaded: boolean;
  fireMapLoaded: () => void;
}
const lifecycle = Maps as unknown as {
  __maps: MockMapLifecycle[];
  __setAutoReady: (value: boolean) => void;
  __setAutoLoaded: (value: boolean) => void;
};

/**
 * RC final (aparelho, 2026-12-16): com o 1º ponto já na tela ("Última
 * atualização", "Precisão"), o Google Map ficava em branco até sair e voltar.
 * `onMapReady` só diz que o objeto GoogleMap existe — não que os tiles foram
 * desenhados (`onMapLoaded`). Estes testes modelam o ciclo do aparelho e não
 * passam só porque existe um Marker na árvore: exigem layout válido, mapa
 * pronto E carregado, sem cartão de falha.
 */
describe("LiveLocationMap (nativo) — layout, onMapLoaded, remontagem única e fallback", () => {
  let events: { event: string; data: Record<string, unknown> }[];
  const originalOS = Platform.OS;
  function setPlatform(os: string) {
    Object.defineProperty(Platform, "OS", { value: os, configurable: true });
  }

  beforeEach(() => {
    // O aparelho do relato é Android (provedor Google, onde existe onMapLoaded).
    setPlatform("android");
    jest.useFakeTimers();
    mockedAvailable.mockReturnValue(true);
    lifecycle.__maps.length = 0;
    lifecycle.__setAutoReady(false);
    lifecycle.__setAutoLoaded(false);
    events = [];
    setMapDiagnosticsSink((event, data) => {
      events.push({ event, data: data as Record<string, unknown> });
    });
  });
  afterEach(() => {
    lifecycle.__setAutoReady(true);
    lifecycle.__setAutoLoaded(true);
    jest.useRealTimers();
    setPlatform(originalOS);
  });

  function mapDrawn() {
    const current = lifecycle.__maps.at(-1);
    return Boolean(current?.mounted && current.ready && current.loaded);
  }

  it("ciclo do aparelho: layout zero → sem MapView; layout válido → monta; pronto sem tiles → 1 remontagem → carregado → marcador visível", async () => {
    const first = at(-30.5, -40.5, "2026-12-16T10:00:00.000Z");
    await render(<LiveLocationMap latest={first} trail={[first]} stale={false} />);

    // Contêiner ainda com tamanho zero (criação nativa antes do layout): nada
    // de MapView — no aparelho, um GoogleMap criado com 0×0 não se recupera.
    await layoutLiveLocationMap({ width: 0, height: 0 });
    expect(lifecycle.__maps).toHaveLength(0);
    expect(screen.queryByTestId("live-location-map")).not.toBeOnTheScreen();

    // Layout válido: o MapView é montado UMA vez.
    await layoutLiveLocationMap({ width: 320, height: 260 });
    expect(lifecycle.__maps).toHaveLength(1);
    const blank = lifecycle.__maps[0]!;

    // onMapReady chega, mas os tiles nunca são desenhados (o caso do aparelho).
    await act(async () => blank.fireMapReady());
    expect(blank.ready).toBe(true);
    expect(blank.loaded).toBe(false);
    expect(mapDrawn()).toBe(false);

    // Antes do prazo nada acontece.
    await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS - 1));
    expect(lifecycle.__maps).toHaveLength(1);

    // Prazo vencido: exatamente UMA remontagem controlada (equivale a sair e voltar).
    await act(async () => jest.advanceTimersByTime(1));
    expect(blank.mounted).toBe(false);
    expect(lifecycle.__maps).toHaveLength(2);
    const retried = lifecycle.__maps[1]!;
    expect(retried.cameraCalls).toHaveLength(0);

    await act(async () => retried.fireMapReady());
    await act(async () => retried.fireMapLoaded());

    expect(mapDrawn()).toBe(true);
    expect(retried.camera).toMatchObject({ latitude: -30.5, longitude: -40.5 });
    expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-map-failed")).not.toBeOnTheScreen();

    // Carregado: o watchdog para — nenhuma remontagem extra, nunca.
    await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS * 5));
    expect(lifecycle.__maps).toHaveLength(2);
    expect(events.map((entry) => entry.event)).toEqual([
      "map_layout",
      "map_mounted",
      "map_ready",
      "map_remount",
      "map_mounted",
      "map_ready",
      "map_loaded",
    ]);
  });

  it("mapa carregado de primeira: nenhuma remontagem e pontos novos não remontam", async () => {
    const first = at(-30.5, -40.5, "2026-12-16T10:00:00.000Z");
    const second = at(-30.6, -40.6, "2026-12-16T10:00:05.000Z");
    const { rerender } = await render(
      <LiveLocationMap latest={first} trail={[first]} stale={false} />,
    );
    await layoutLiveLocationMap();
    const map = lifecycle.__maps[0]!;
    await act(async () => map.fireMapReady());
    await act(async () => map.fireMapLoaded());
    expect(mapDrawn()).toBe(true);

    for (let i = 0; i < 5; i += 1) {
      const next = at(-30.6 - i / 100, -40.6, `2026-12-16T10:00:${10 + i}.000Z`);
      await rerender(<LiveLocationMap latest={next} trail={[first, second, next]} stale={false} />);
      await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS));
    }
    expect(lifecycle.__maps).toHaveLength(1);
    expect(map.mounted).toBe(true);
    expect(events.some((entry) => entry.event === "map_remount")).toBe(false);
  });

  it("tiles nunca carregam: depois da única remontagem mostra o fallback (sem loop) e 'Tentar novamente' recupera", async () => {
    const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const first = at(-30.5, -40.5, "2026-12-16T10:00:00.000Z");
    await render(<LiveLocationMap latest={first} trail={[first]} stale={false} />);
    await layoutLiveLocationMap();
    await act(async () => lifecycle.__maps[0]!.fireMapReady());

    await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS)); // remontagem 1
    await act(async () => lifecycle.__maps[1]!.fireMapReady());
    await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS)); // desiste
    expect(lifecycle.__maps).toHaveLength(1 + MAX_AUTO_REMOUNTS);

    expect(screen.getByTestId("live-location-map-failed")).toBeOnTheScreen();
    expect(screen.getByText("Não foi possível carregar o mapa.")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-map")).not.toBeOnTheScreen();
    expect(lifecycle.__maps.every((map) => !map.mounted)).toBe(true);

    // Sem loop: o tempo passa e nada é remontado sozinho.
    await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS * 10));
    expect(lifecycle.__maps).toHaveLength(2);

    await fireEvent.press(screen.getByTestId("live-location-open-maps"));
    expect(openUrl).toHaveBeenCalledWith("geo:-30.5,-40.5?q=-30.5,-40.5(SafeCircle)");

    // Tentar novamente: nova montagem (por toque), que desta vez carrega.
    await fireEvent.press(screen.getByTestId("live-location-map-retry"));
    await layoutLiveLocationMap();
    expect(lifecycle.__maps).toHaveLength(3);
    const third = lifecycle.__maps[2]!;
    await act(async () => third.fireMapReady());
    await act(async () => third.fireMapLoaded());
    expect(mapDrawn()).toBe(true);
    expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-map-failed")).not.toBeOnTheScreen();
    openUrl.mockRestore();
  });

  it("sem layout válido nunca monta nem dispara o watchdog", async () => {
    const first = at(-30.5, -40.5, "2026-12-16T10:00:00.000Z");
    await render(<LiveLocationMap latest={first} trail={[first]} stale={false} />);
    await layoutLiveLocationMap({ width: 320, height: 0 });
    await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS * 3));
    expect(lifecycle.__maps).toHaveLength(0);
    expect(screen.queryByTestId("live-location-map-failed")).not.toBeOnTheScreen();
    expect(events).toEqual([]);
  });

  it("a instrumentação nunca carrega coordenadas", async () => {
    const first = at(-30.5, -40.5, "2026-12-16T10:00:00.000Z");
    await render(<LiveLocationMap latest={first} trail={[first]} stale={false} />);
    await layoutLiveLocationMap();
    await act(async () => lifecycle.__maps[0]!.fireMapReady());
    await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS));
    await act(async () => lifecycle.__maps[1]!.fireMapReady());
    await act(async () => lifecycle.__maps[1]!.fireMapLoaded());

    expect(events.length).toBeGreaterThan(0);
    const allowed = new Set(["generation", "width", "height", "elapsedMs", "reason"]);
    for (const entry of events) {
      for (const key of Object.keys(entry.data)) expect(allowed.has(key)).toBe(true);
      const text = JSON.stringify(entry.data);
      expect(text).not.toMatch(/30\.5|40\.5|latitude|longitude/);
    }
  });

  it("iOS (Apple Maps não emite onMapLoaded): sem watchdog — mapa pronto nunca vira falha nem remonta", async () => {
    setPlatform("ios");
    const first = at(-30.5, -40.5, "2026-12-16T10:00:00.000Z");
    await render(<LiveLocationMap latest={first} trail={[first]} stale={false} />);
    await layoutLiveLocationMap();
    const map = lifecycle.__maps[0]!;
    await act(async () => map.fireMapReady());

    await act(async () => jest.advanceTimersByTime(MAP_LOAD_TIMEOUT_MS * 10));
    expect(lifecycle.__maps).toHaveLength(1);
    expect(map.mounted).toBe(true);
    expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen();
    expect(screen.queryByTestId("live-location-map-failed")).not.toBeOnTheScreen();
    expect(events.some((entry) => entry.event === "map_remount")).toBe(false);
  });
});
