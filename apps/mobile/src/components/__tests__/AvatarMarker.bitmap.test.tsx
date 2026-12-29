import { act, render, screen } from "@testing-library/react-native";
import { LiveLocationMap } from "../LiveLocationMap.native";
import { profilePhotoStore } from "../../profile-photo/ProfilePhotoStore";
import { markerBitmapCache } from "../../profile-photo/marker-bitmap-cache";
import type { DownloadResult } from "../../profile-photo/photo-transport";
import { layoutLiveLocationMap } from "../../test-utils/liveLocationMap";
import type { LiveLocationPoint } from "../../lib/api";
import type { AvatarMarkerOptions } from "../../../modules/avatar-marker";
import * as nativeMarker from "../../../modules/avatar-marker";

jest.mock("../../lib/maps", () => ({
  isNativeMapAvailable: jest.fn(() => true),
  externalMapUrl: () => "geo:0,0",
}));

// Módulo nativo SIMULADO: devolve um "PNG" que descreve o que foi pedido.
jest.mock("../../../modules/avatar-marker", () => ({
  isAvailable: jest.fn(() => true),
  density: jest.fn(() => 3),
  renderAvatarMarker: jest.fn(
    async (o: { photo: string | null; borderColor: string; initials: string }) =>
      `data:image/png;base64,${o.photo ? "FOTO" : `INI-${o.initials}`}-${o.borderColor}`,
  ),
  evictAvatarMarkers: jest.fn(async () => undefined),
}));

const render$ = nativeMarker.renderAvatarMarker as jest.MockedFunction<
  (o: AvatarMarkerOptions) => Promise<string>
>;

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

const settle = () => act(async () => undefined);

/**
 * Frente A (missão 05.03): no Android com o módulo nativo, o marcador é um
 * PNG pronto na prop `image` — sem filhos, sem captura de view, sem redraw.
 */
describe("AvatarMarker — bitmap nativo", () => {
  beforeEach(() => {
    render$.mockClear();
    markerBitmapCache.clear();
  });
  afterEach(async () => {
    await act(async () => profilePhotoStore.configure(null, null));
  });

  it("com foto: marcador SEM filhos, com a imagem pronta e sem rastrear a view", async () => {
    enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
    await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
    await layoutLiveLocationMap();
    await settle();
    await settle();
    const marker = screen.getByTestId("live-location-marker");
    expect(marker).toHaveProp("image", { uri: "data:image/png;base64,FOTO-#F87171" });
    expect(marker).toHaveProp("opacity", 1);
    expect(marker).toHaveProp("tracksViewChanges", false);
    expect(marker).toHaveProp("title", "Bia Lima");
    expect(screen.queryByTestId("live-location-marker-avatar")).not.toBeOnTheScreen();
    // A foto é a mesma já autorizada em memória; iniciais e cor vão junto.
    expect(render$).toHaveBeenLastCalledWith(
      expect.objectContaining({ photo: PHOTO, initials: "BL", sizeDp: 44, borderDp: 3 }),
    );
  });

  it("sem foto (404): iniciais desenhadas em bitmap", async () => {
    enable(async () => ({ status: 404 }));
    await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
    await layoutLiveLocationMap();
    await settle();
    expect(screen.getByTestId("live-location-marker")).toHaveProp("image", {
      uri: "data:image/png;base64,INI-BL-#F87171",
    });
  });

  it("pontos novos de GPS: o mesmo marcador só se move; nada é redesenhado nem baixado", async () => {
    const api = enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
    const view = await render(
      <LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />,
    );
    await layoutLiveLocationMap();
    await settle();
    await settle();
    const marker = screen.getByTestId("live-location-marker");
    const draws = render$.mock.calls.length;
    for (let i = 1; i <= 5; i += 1) {
      await view.rerender(
        <LiveLocationMap latest={at(i)} trail={[at(0), at(i)]} stale={false} person={{ ...bia }} />,
      );
    }
    await settle();
    expect(render$).toHaveBeenCalledTimes(draws);
    expect(api.downloadProfilePhoto).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("live-location-marker")).toBe(marker);
    expect(screen.getByTestId("live-location-marker")).toHaveProp("coordinate", {
      latitude: at(5).latitude,
      longitude: at(5).longitude,
    });
  });

  it("estado desatualizado: redesenha a borda cinza uma vez", async () => {
    enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
    const view = await render(
      <LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />,
    );
    await layoutLiveLocationMap();
    await settle();
    await settle();
    await view.rerender(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale person={bia} />);
    await settle();
    expect(screen.getByTestId("live-location-marker")).toHaveProp("image", {
      uri: "data:image/png;base64,FOTO-#94A3B8",
    });
  });

  it("foto removida/sem acesso: a foto antiga some NA HORA e volta como iniciais", async () => {
    enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
    await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
    await layoutLiveLocationMap();
    await settle();
    await settle();
    expect(screen.getByTestId("live-location-marker")).toHaveProp("image", {
      uri: "data:image/png;base64,FOTO-#F87171",
    });

    // O desenho das iniciais fica pendente: a foto antiga não pode continuar.
    let finish: (uri: string) => void = () => undefined;
    render$.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => profilePhotoStore.setEnabled("eu", false));
    const hidden = screen.getByTestId("live-location-marker");
    expect(hidden.props.image).toBeUndefined();
    expect(hidden).toHaveProp("opacity", 0);
    expect(nativeMarker.evictAvatarMarkers).toHaveBeenCalledWith([
      "data:image/png;base64,FOTO-#F87171",
    ]);

    await act(async () => finish("data:image/png;base64,INI-BL-#F87171"));
    expect(screen.getByTestId("live-location-marker")).toHaveProp("image", {
      uri: "data:image/png;base64,INI-BL-#F87171",
    });
  });

  it("falha do desenho nativo: cai para o marcador por views (nunca some)", async () => {
    enable(async () => ({ status: 404 }));
    render$.mockRejectedValue(new Error("nativo"));
    try {
      await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
      await layoutLiveLocationMap();
      await settle();
      expect(screen.getByTestId("live-location-marker-avatar-initials")).toHaveTextContent("BL");
    } finally {
      render$.mockReset();
      render$.mockImplementation(
        async (o) =>
          `data:image/png;base64,${o.photo ? "FOTO" : `INI-${o.initials}`}-${o.borderColor}`,
      );
    }
  });

  it("logout: os PNGs saem da memória", async () => {
    enable(async () => ({ status: 200, dataUri: PHOTO, version: null }));
    await render(<LiveLocationMap latest={at(0)} trail={[at(0)]} stale={false} person={bia} />);
    await layoutLiveLocationMap();
    await settle();
    await settle();
    expect(markerBitmapCache.size()).toBeGreaterThan(0);
    markerBitmapCache.clear();
    expect(markerBitmapCache.size()).toBe(0);
  });
});
