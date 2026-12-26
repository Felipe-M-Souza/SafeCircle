import { useState } from "react";
import * as ImagePicker from "expo-image-picker";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { ProfilePhotoEditor } from "../ProfilePhotoEditor";
import { ApiError } from "../../lib/api";
import { profilePhotoStore } from "../../profile-photo/ProfilePhotoStore";
import { createMockApi, renderWithAuth, testUser } from "../../test-utils/renderWithAuth";

const picker = jest.mocked(ImagePicker);

/** A tela (ProfileScreen) recarrega a versão depois de um 412: simulado aqui. */
let setHostVersion: (version: string) => void = () => undefined;
function VersionHost({ initial }: { initial: string }): React.JSX.Element {
  const [version, setVersion] = useState(initial);
  setHostVersion = setVersion;
  return <ProfilePhotoEditor currentVersion={version} uploadsEnabled onStale={jest.fn()} />;
}
const VERSION = "versaoAtual0000000001";

function pickedFromGallery() {
  picker.launchImageLibraryAsync.mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri: "file:///sintetica.jpg", width: 1200, height: 900 }],
  } as never);
}

async function renderEditor(
  props: Partial<React.ComponentProps<typeof ProfilePhotoEditor>> = {},
  api = createMockApi(),
) {
  profilePhotoStore.configure(testUser.id, api);
  profilePhotoStore.setEnabled(testUser.id, true);
  const onChanged = jest.fn();
  const onStale = jest.fn();
  await renderWithAuth(
    <ProfilePhotoEditor
      currentVersion={null}
      uploadsEnabled
      onChanged={onChanged}
      onStale={onStale}
      {...props}
    />,
    { api },
  );
  return { api, onChanged, onStale };
}

describe("ProfilePhotoEditor (ADR 0022)", () => {
  afterEach(async () => {
    await act(async () => profilePhotoStore.configure(null, null));
    jest.clearAllMocks();
  });

  it("não pede permissão de câmera nem abre nada antes da escolha", async () => {
    await renderEditor();
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    expect(picker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(screen.getByTestId("profile-photo-avatar-initials")).toBeOnTheScreen();
  });

  it("galeria: cancelar não muda nada e não mostra erro", async () => {
    const { api } = await renderEditor();
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled(); // galeria não pede
    expect(screen.queryByTestId("profile-photo-error")).not.toBeOnTheScreen();
    expect(screen.queryByTestId("profile-photo-confirm")).not.toBeOnTheScreen();
    expect(api.uploadProfilePhoto).not.toHaveBeenCalled();
  });

  it("escolher → prévia → confirmar envia com If-None-Match (primeira foto) e mostra a nova", async () => {
    pickedFromGallery();
    const server = createMockApi();
    // Revalidação depois do envio: o servidor confirma a versão (304).
    server.downloadProfilePhoto.mockResolvedValue({ status: 304 });
    const { api, onChanged } = await renderEditor({}, server);
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    expect(screen.getByTestId("profile-photo-avatar-image")).toBeOnTheScreen(); // prévia
    expect(api.uploadProfilePhoto).not.toHaveBeenCalled(); // só depois de confirmar
    await fireEvent.press(screen.getByTestId("profile-photo-confirm"));
    expect(api.uploadProfilePhoto).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "create",
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(onChanged).toHaveBeenCalledWith(
      expect.objectContaining({ version: "versaoSintetica000001" }),
    );
    expect(screen.getByTestId("profile-photo-notice")).toHaveTextContent(
      "Foto de perfil atualizada.",
    );
    expect(profilePhotoStore.get(testUser.id)).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("trocar a foto usa If-Match com a versão atual", async () => {
    pickedFromGallery();
    const { api } = await renderEditor({ currentVersion: VERSION });
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    await fireEvent.press(screen.getByTestId("profile-photo-confirm"));
    expect(api.uploadProfilePhoto).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      { replace: VERSION },
      expect.anything(),
    );
  });

  it("câmera negada: mensagem clara e a galeria continua disponível", async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValueOnce({
      granted: false,
      canAskAgain: true,
    } as never);
    await renderEditor();
    await fireEvent.press(screen.getByTestId("profile-photo-camera"));
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
    expect(screen.getByTestId("profile-photo-error")).toHaveTextContent(
      /Sem permissão para usar a câmera/,
    );
    expect(screen.getByTestId("profile-photo-gallery")).toBeEnabled();
  });

  it("câmera bloqueada de vez: oferece abrir as configurações", async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValueOnce({
      granted: false,
      canAskAgain: false,
    } as never);
    await renderEditor();
    await fireEvent.press(screen.getByTestId("profile-photo-camera"));
    expect(screen.getByText("Abrir configurações")).toBeOnTheScreen();
  });

  it("falha no envio: mantém a prévia, explica e permite tentar de novo", async () => {
    pickedFromGallery();
    const api = createMockApi();
    api.uploadProfilePhoto
      .mockRejectedValueOnce(new ApiError("PROFILE_PHOTO_INVALID", "x", 422))
      .mockResolvedValueOnce({
        version: "novaVersao00000000001",
        updatedAt: "2026-12-26T12:00:00Z",
      });
    const { onChanged } = await renderEditor({}, api);
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    await fireEvent.press(screen.getByTestId("profile-photo-confirm"));
    expect(screen.getByTestId("profile-photo-error")).toHaveTextContent(
      "Não foi possível usar esta imagem. Escolha outra foto.",
    );
    expect(screen.getByTestId("profile-photo-confirm")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("profile-photo-retry"));
    expect(api.uploadProfilePhoto).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("sem internet: mensagem de conexão", async () => {
    pickedFromGallery();
    const api = createMockApi();
    api.uploadProfilePhoto.mockRejectedValueOnce(new ApiError("NETWORK", "x", 0));
    await renderEditor({}, api);
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    await fireEvent.press(screen.getByTestId("profile-photo-confirm"));
    expect(screen.getByTestId("profile-photo-error")).toHaveTextContent(/Sem conexão/);
  });

  it("conflito (mudou em outro aparelho): pede para recarregar a versão", async () => {
    pickedFromGallery();
    const api = createMockApi();
    api.uploadProfilePhoto.mockRejectedValueOnce(new ApiError("PROFILE_PHOTO_CONFLICT", "x", 412));
    const { onStale } = await renderEditor({ currentVersion: VERSION }, api);
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    await fireEvent.press(screen.getByTestId("profile-photo-confirm"));
    expect(onStale).toHaveBeenCalled();
  });

  it("conflito → versão recarregada → Tentar novamente usa a versão NOVA (Codex P2)", async () => {
    pickedFromGallery();
    const api = createMockApi();
    api.uploadProfilePhoto
      .mockRejectedValueOnce(new ApiError("PROFILE_PHOTO_CONFLICT", "x", 412))
      .mockResolvedValueOnce({
        version: "depoisDoRetry00000001",
        updatedAt: "2026-12-26T12:00:00Z",
      });
    profilePhotoStore.configure(testUser.id, api);
    profilePhotoStore.setEnabled(testUser.id, true);
    const NEW = "versaoNovaOutroAparelho1";
    await renderWithAuth(<VersionHost initial={VERSION} />, { api });
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    await fireEvent.press(screen.getByTestId("profile-photo-confirm"));
    expect(screen.getByTestId("profile-photo-error")).toBeOnTheScreen();
    // A tela recarregou a versão atual (onStale → /me).
    await act(async () => setHostVersion(NEW));
    await fireEvent.press(screen.getByTestId("profile-photo-retry"));
    expect(api.uploadProfilePhoto).toHaveBeenLastCalledWith(
      expect.any(Uint8Array),
      { replace: NEW },
      expect.anything(),
    );
  });

  it("remover: o retry também usa a versão mais recente", async () => {
    const api = createMockApi();
    api.deleteProfilePhoto.mockRejectedValueOnce(new ApiError("PROFILE_PHOTO_CONFLICT", "x", 412));
    profilePhotoStore.configure(testUser.id, api);
    profilePhotoStore.setEnabled(testUser.id, true);
    const NEW = "versaoNovaOutroAparelho1";
    await renderWithAuth(<VersionHost initial={VERSION} />, { api });
    await fireEvent.press(screen.getByTestId("profile-photo-remove"));
    await fireEvent.press(screen.getByTestId("profile-photo-remove-confirm"));
    await act(async () => setHostVersion(NEW));
    await fireEvent.press(screen.getByTestId("profile-photo-retry"));
    expect(api.deleteProfilePhoto).toHaveBeenLastCalledWith(NEW);
  });

  it("cancelar a prévia descarta a foto escolhida sem enviar", async () => {
    pickedFromGallery();
    const { api } = await renderEditor();
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    await fireEvent.press(screen.getByTestId("profile-photo-cancel"));
    expect(screen.getByTestId("profile-photo-avatar-initials")).toBeOnTheScreen();
    expect(api.uploadProfilePhoto).not.toHaveBeenCalled();
  });

  it("remover: confirma, envia If-Match e volta às iniciais", async () => {
    const { api, onChanged } = await renderEditor({ currentVersion: VERSION });
    await fireEvent.press(screen.getByTestId("profile-photo-remove"));
    expect(api.deleteProfilePhoto).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("profile-photo-remove-confirm"));
    expect(api.deleteProfilePhoto).toHaveBeenCalledWith(VERSION);
    expect(onChanged).toHaveBeenCalledWith(null);
    expect(screen.getByTestId("profile-photo-notice")).toHaveTextContent(
      "Foto de perfil removida.",
    );
  });

  it("recurso desligado: sem envio, mas remover a foto atual continua possível", async () => {
    await renderEditor({ uploadsEnabled: false, currentVersion: VERSION });
    expect(screen.queryByTestId("profile-photo-gallery")).not.toBeOnTheScreen();
    expect(screen.queryByTestId("profile-photo-camera")).not.toBeOnTheScreen();
    expect(screen.getByTestId("profile-photo-unavailable")).toHaveTextContent(
      /Você ainda pode remover a foto atual/,
    );
    expect(screen.getByTestId("profile-photo-remove")).toBeOnTheScreen();
  });

  it("troca de conta durante o envio: a resposta atrasada não altera nada", async () => {
    pickedFromGallery();
    const api = createMockApi();
    let finish!: (value: { version: string; updatedAt: string }) => void;
    api.uploadProfilePhoto.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const { onChanged } = await renderEditor({}, api);
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    await fireEvent.press(screen.getByTestId("profile-photo-confirm"));
    await act(async () => profilePhotoStore.configure("outra-conta", api));
    await act(async () => finish({ version: "atrasada000000000001", updatedAt: "x" }));
    expect(onChanged).not.toHaveBeenCalled();
    expect(profilePhotoStore.get(testUser.id)).toBeNull();
  });
});
