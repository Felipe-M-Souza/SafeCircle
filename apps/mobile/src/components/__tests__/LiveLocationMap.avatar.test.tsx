import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { LiveLocationMap } from "../LiveLocationMap.native";
import { EXPLICIT_REDRAW_DELAYS_MS, MAX_REDRAW_MS, RENDERED_GRACE_MS } from "../AvatarMarker";
import { profilePhotoStore } from "../../profile-photo/ProfilePhotoStore";
import type { DownloadResult } from "../../profile-photo/photo-transport";
import { layoutLiveLocationMap } from "../../test-utils/liveLocationMap";
import type { LiveLocationPoint } from "../../lib/api";

jest.mock("../../lib/maps", () => ({
  isNativeMapAvailable: jest.fn(() => true),
  externalMapUrl: () => "geo:0,0",
}));

// Coordenadas SINTÉTICAS (oceano); URI SINTÉTICO.
const PHOTO = "data:image/jpeg;base64,/9j/sintetica";
const at = (i: number): LiveLocationPoint =>
  ({
    latitude: -30.5 + i * 0.0001,
    longitude: -40.5,
    accuracy: 12,
    capturedAt: `2026-12-26T12:00:0${i}.000Z`,
  }) as LiveLocationPoint;
const bia = { userId: "bia", name: "Bia Lima" };

function enable(download: () => Promise<DownloadResult>) {
  const api = { downloadProfilePhoto: jest.fn(download) };
  profilePhotoStore.configure("eu", api);
  profilePhotoStore.setEnabled("eu", true);
  return api;
}

/**
 * Avatar no mapa (ADR 0022) — SOS normal/discreto e trajetos usam este mesmo
 * mapa. A foto nunca atrasa o mapa, pontos novos não baixam nada de novo e o
 * marcador não é recriado.
 */
describe("LiveLocationMap — marcador com avatar", () => {
  afterEach(async () => {
    await act(async () => profilePhotoStore.configure(null, null));
  });

  it("sem pessoa: mantém o alfinete padrão (sem avatar)", async () => {
    await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} />);
    await layoutLiveLocationMap();
    expect(screen.getByTestId("live-location-marker")).toHaveProp("pinColor", "red");
    expect(screen.queryByTestId("live-location-marker-avatar")).not.toBeOnTheScreen();
  });

  it("foto ainda baixando: o mapa e o marcador (iniciais) aparecem sem esperar", async () => {
    enable(() => new Promise(() => undefined)); // nunca responde
    await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
    await layoutLiveLocationMap();
    expect(screen.getByTestId("live-location-map")).toBeOnTheScreen();
    expect(screen.getByTestId("live-location-marker-avatar-initials")).toHaveTextContent("BL");
    expect(screen.getByTestId("live-location-marker")).toHaveProp("title", "Bia Lima");
  });

  it("com foto: mostra a imagem; pontos novos não baixam de novo nem recriam o marcador", async () => {
    const api = enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
    const view = await render(
      <LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />,
    );
    await layoutLiveLocationMap();
    await act(async () => undefined);
    expect(screen.getByTestId("live-location-marker-avatar-image")).toHaveProp("source", {
      uri: PHOTO,
    });
    const marker = screen.getByTestId("live-location-marker");

    for (let i = 1; i <= 5; i += 1) {
      await view.rerender(
        <LiveLocationMap latest={at(i)} trail={[at(0), at(i)]} stale={false} person={{ ...bia }} />,
      );
    }
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(1);
    // Mesmo elemento do marcador; só a coordenada mudou.
    expect(screen.getByTestId("live-location-marker")).toBe(marker);
    expect(screen.getByTestId("live-location-marker")).toHaveProp("coordinate", {
      latitude: at(5).latitude,
      longitude: at(5).longitude,
    });
  });

  it("depois de desenhar, o marcador para de redesenhar o bitmap (tracksViewChanges=false)", async () => {
    jest.useFakeTimers();
    try {
      enable(async () => ({ status: 404 }));
      await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
      await layoutLiveLocationMap();
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", true);
      await act(async () => {
        jest.advanceTimersByTime(RENDERED_GRACE_MS + 100);
      });
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("mudar só o estado (desatualizado) redesenha por tempo limitado e para (Codex P2)", async () => {
    jest.useFakeTimers();
    try {
      enable(async () => ({ status: 404 })); // iniciais: sem onLoad de imagem
      const view = await render(
        <LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />,
      );
      await layoutLiveLocationMap();
      await act(async () => {
        jest.advanceTimersByTime(MAX_REDRAW_MS + 100);
      });
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", false);

      await view.rerender(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale person={bia} />);
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", true);
      await act(async () => {
        jest.advanceTimersByTime(MAX_REDRAW_MS + 100);
      });
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("foto no marcador: sem transição e redesenho até a imagem aparecer (Android)", async () => {
    jest.useFakeTimers();
    try {
      enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
      await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
      await layoutLiveLocationMap();
      await act(async () => undefined);
      const image = screen.getByTestId("live-location-marker-avatar-image");
      // Com o fade padrão (300 ms) o bitmap capturava a foto ainda transparente.
      expect(image).toHaveProp("fadeDuration", 0);
      await act(async () => {
        jest.advanceTimersByTime(MAX_REDRAW_MS + 100);
      });
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", false);

      // A imagem avisa que carregou: o marcador continua redesenhando por um
      // tempo (onLoad chega antes de a foto aparecer) e depois para.
      await fireEvent(screen.getByTestId("live-location-marker-avatar-image"), "load");
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", true);
      await act(async () => {
        jest.advanceTimersByTime(RENDERED_GRACE_MS - 100);
      });
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", true);
      await act(async () => {
        jest.advanceTimersByTime(200);
      });
      expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", false);
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * Regressão do aparelho (0.1.0 (7)): anel sem foto. No react-native-maps
   * (Android/Fabric) religar `tracksViewChanges` depois que o contador nativo
   * zerou NÃO redesenha nada; só `redraw()` captura a foto que decodificou
   * tarde. Estes testes travam esse contrato.
   */
  describe("captura explícita do bitmap (redraw)", () => {
    const redraws = (): Array<string | undefined> =>
      (jest.requireMock("react-native-maps") as { __markerRedraws: Array<string | undefined> })
        .__markerRedraws;

    beforeEach(() => {
      redraws().length = 0;
    });

    it("foto que carrega DEPOIS do rastreamento parar ainda é capturada", async () => {
      jest.useFakeTimers();
      try {
        enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
        await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
        await layoutLiveLocationMap();
        await act(async () => undefined);
        await act(async () => {
          jest.advanceTimersByTime(MAX_REDRAW_MS + 100);
        });
        expect(screen.getByTestId("live-location-marker")).toHaveProp("tracksViewChanges", false);
        redraws().length = 0;

        // Decodificação tardia (Fresco): o onLoad chega bem depois.
        await fireEvent(screen.getByTestId("live-location-marker-avatar-image"), "load");
        await act(async () => {
          jest.advanceTimersByTime(EXPLICIT_REDRAW_DELAYS_MS.at(-1)! + 10);
        });
        expect(redraws()).toHaveLength(EXPLICIT_REDRAW_DELAYS_MS.length);
        expect(redraws().every((id) => id === "live-location-marker")).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it("mudança só da borda (desatualizado) também é capturada", async () => {
      jest.useFakeTimers();
      try {
        enable(async () => ({ status: 404 }));
        const view = await render(
          <LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />,
        );
        await layoutLiveLocationMap();
        await act(async () => {
          jest.advanceTimersByTime(MAX_REDRAW_MS + 100);
        });
        redraws().length = 0;
        await view.rerender(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale person={bia} />);
        await act(async () => {
          jest.advanceTimersByTime(EXPLICIT_REDRAW_DELAYS_MS.at(-1)! + 10);
        });
        expect(redraws().length).toBeGreaterThanOrEqual(EXPLICIT_REDRAW_DELAYS_MS.length);
      } finally {
        jest.useRealTimers();
      }
    });

    it("foto removida (404): as iniciais também são capturadas", async () => {
      jest.useFakeTimers();
      try {
        const results: DownloadResult[] = [
          { status: 200, dataUri: PHOTO, version: "a".repeat(22) },
          { status: 404 },
        ];
        enable(async () => results.shift() ?? { status: 404 });
        await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
        await layoutLiveLocationMap();
        await act(async () => undefined);
        await act(async () => {
          jest.advanceTimersByTime(MAX_REDRAW_MS + 100);
        });
        redraws().length = 0;
        await act(async () => {
          profilePhotoStore.invalidateAll();
        });
        await act(async () => {
          jest.advanceTimersByTime(EXPLICIT_REDRAW_DELAYS_MS.at(-1)! + 10);
        });
        expect(screen.getByTestId("live-location-marker-avatar-initials")).toBeOnTheScreen();
        expect(redraws().length).toBeGreaterThanOrEqual(EXPLICIT_REDRAW_DELAYS_MS.length);
      } finally {
        jest.useRealTimers();
      }
    });

    it("pontos novos de GPS não disparam capturas nem downloads", async () => {
      jest.useFakeTimers();
      try {
        const api = enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
        const view = await render(
          <LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />,
        );
        await layoutLiveLocationMap();
        await act(async () => undefined);
        await fireEvent(screen.getByTestId("live-location-marker-avatar-image"), "load");
        await act(async () => {
          jest.advanceTimersByTime(MAX_REDRAW_MS + 100);
        });
        redraws().length = 0;
        for (let i = 1; i <= 5; i += 1) {
          await view.rerender(
            <LiveLocationMap
              latest={at(i)}
              trail={[at(0), at(i)]}
              stale={false}
              person={{ ...bia }}
            />,
          );
        }
        await act(async () => {
          jest.advanceTimersByTime(2_000);
        });
        expect(redraws()).toHaveLength(0);
        expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it("sair da tela cancela as capturas pendentes", async () => {
      jest.useFakeTimers();
      try {
        enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
        const view = await render(
          <LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />,
        );
        await layoutLiveLocationMap();
        await act(async () => undefined);
        await fireEvent(screen.getByTestId("live-location-marker-avatar-image"), "load");
        await view.unmount();
        redraws().length = 0;
        await act(async () => {
          jest.advanceTimersByTime(2_000);
        });
        expect(redraws()).toHaveLength(0);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it("perda de acesso (404 na revalidação): volta às iniciais", async () => {
    const results: DownloadResult[] = [
      { status: 200, dataUri: PHOTO, version: "a".repeat(22) },
      { status: 404 },
    ];
    enable(async () => results.shift() ?? { status: 404 });
    await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
    await layoutLiveLocationMap();
    await act(async () => undefined);
    expect(screen.getByTestId("live-location-marker-avatar-image")).toBeOnTheScreen();
    await act(async () => {
      // ex.: GROUP_MEMBERSHIP_CHANGED — sem ensure() manual (Codex P2).
      profilePhotoStore.invalidateAll();
    });
    expect(screen.getByTestId("live-location-marker-avatar-initials")).toBeOnTheScreen();
  });
});
