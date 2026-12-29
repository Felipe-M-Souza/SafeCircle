import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Avatar } from "../Avatar";
import { profilePhotoStore } from "../../profile-photo/ProfilePhotoStore";
import type { DownloadResult } from "../../profile-photo/photo-transport";

/** URI SINTÉTICO — não é uma foto real. */
const PHOTO = "data:image/jpeg;base64,/9j/sintetica";

function enableWith(download: (userId: string) => Promise<DownloadResult>) {
  const api = { downloadProfilePhoto: jest.fn((userId: string) => download(userId)) };
  profilePhotoStore.configure("eu", api);
  profilePhotoStore.setEnabled("eu", true);
  return api;
}

describe("Avatar (ADR 0022)", () => {
  afterEach(async () => {
    await act(async () => profilePhotoStore.configure(null, null));
  });

  it("sem foto: iniciais com rótulo acessível", async () => {
    enableWith(async () => ({ status: 404 }));
    await render(<Avatar userId="bia" name="Bia Lima" testID="av" />);
    expect(screen.getByTestId("av-initials")).toHaveTextContent("BL");
    expect(screen.getByLabelText("Iniciais de Bia Lima")).toBeOnTheScreen();
  });

  it("recurso desligado: só iniciais e nenhum pedido", async () => {
    const api = { downloadProfilePhoto: jest.fn() };
    profilePhotoStore.configure("eu", api);
    profilePhotoStore.setEnabled("eu", false);
    await render(<Avatar userId="bia" name="Bia" testID="av" />);
    expect(screen.getByTestId("av-initials")).toBeOnTheScreen();
    expect(api.downloadProfilePhoto).not.toHaveBeenCalled();
  });

  it("mostra as iniciais na hora e troca pela foto quando ela chega", async () => {
    let resolve!: (r: DownloadResult) => void;
    enableWith(() => new Promise((r) => (resolve = r)));
    await render(<Avatar userId="bia" name="Bia" testID="av" />);
    expect(screen.getByTestId("av-initials")).toBeOnTheScreen();
    await act(async () => {
      resolve({ status: 200, dataUri: PHOTO, version: null });
    });
    expect(screen.getByTestId("av-image")).toHaveProp("source", { uri: PHOTO });
  });

  it("fora do mapa mantém a transição padrão; 'instant' a desliga", async () => {
    enableWith(async () => ({ status: 200, dataUri: PHOTO, version: null }));
    const view = await render(<Avatar userId="bia" name="Bia" testID="av" />);
    await act(async () => undefined);
    expect(screen.getByTestId("av-image").props.fadeDuration).toBeUndefined();
    await view.rerender(<Avatar userId="bia" name="Bia" testID="av" instant />);
    expect(screen.getByTestId("av-image")).toHaveProp("fadeDuration", 0);
  });

  it("erro ao decodificar a imagem: volta às iniciais", async () => {
    enableWith(async () => ({ status: 200, dataUri: PHOTO, version: null }));
    await render(<Avatar userId="bia" name="Bia" testID="av" />);
    await act(async () => undefined);
    await fireEvent(screen.getByTestId("av-image"), "error");
    expect(screen.getByTestId("av-initials")).toBeOnTheScreen();
  });

  it("dica 'sem foto' (lista de membros) não gera pedido", async () => {
    const api = enableWith(async () => ({ status: 404 }));
    await render(<Avatar userId="caio" name="Caio" versionHint={null} testID="av" />);
    expect(api.downloadProfilePhoto).not.toHaveBeenCalled();
  });

  it("sem id (pessoa desconhecida): iniciais, sem pedido", async () => {
    const api = enableWith(async () => ({ status: 404 }));
    await render(<Avatar name="Fulano" testID="av" />);
    expect(screen.getByTestId("av-initials")).toHaveTextContent("F");
    expect(api.downloadProfilePhoto).not.toHaveBeenCalled();
  });
});
