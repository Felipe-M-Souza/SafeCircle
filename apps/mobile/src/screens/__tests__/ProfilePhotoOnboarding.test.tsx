import * as ImagePicker from "expo-image-picker";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { ApiError } from "../../lib/api";
import { profilePhotoStore } from "../../profile-photo/ProfilePhotoStore";
import { createMockApi, renderWithAuth, testUser } from "../../test-utils/renderWithAuth";
import { ProfilePhotoOnboardingScreen } from "../profile/ProfilePhotoOnboardingScreen";
import type { Nav } from "../../navigation/types";

const picker = jest.mocked(ImagePicker);
const nav = { navigate: jest.fn(), goBack: jest.fn(), reset: jest.fn() } as unknown as Nav;

/**
 * Codex P2 (PR #68): o 1º envio chegou ao servidor mas a resposta se perdeu.
 * O retry recebe 412; a etapa recarrega a versão real e o retry se recupera.
 */
describe("ProfilePhotoOnboardingScreen", () => {
  afterEach(async () => {
    await act(async () => profilePhotoStore.configure(null, null));
  });

  it("412 no cadastro → recarrega a versão → 'Tentar novamente' troca com If-Match", async () => {
    const REAL = "versaoQueChegou000001";
    picker.launchImageLibraryAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: "file:///sintetica.jpg", width: 800, height: 800 }],
    } as never);
    const api = createMockApi({
      me: jest.fn(async () => ({
        ...testUser,
        createdAt: "2026-12-26T00:00:00Z",
        profilePhoto: { version: REAL, updatedAt: "2026-12-26T00:00:00Z" },
      })),
    });
    api.uploadProfilePhoto
      .mockRejectedValueOnce(new ApiError("PROFILE_PHOTO_CONFLICT", "x", 412))
      .mockResolvedValueOnce({
        version: "depoisDoRetry00000001",
        updatedAt: "2026-12-26T00:00:00Z",
      });
    profilePhotoStore.configure(testUser.id, api);
    profilePhotoStore.setEnabled(testUser.id, true);

    await renderWithAuth(<ProfilePhotoOnboardingScreen nav={nav} />, { api });
    await fireEvent.press(screen.getByTestId("profile-photo-gallery"));
    await fireEvent.press(screen.getByTestId("profile-photo-confirm"));
    expect(api.uploadProfilePhoto).toHaveBeenLastCalledWith(
      expect.any(Uint8Array),
      "create",
      expect.anything(),
    );
    expect(api.me).toHaveBeenCalled();
    await act(async () => undefined);

    await fireEvent.press(screen.getByTestId("profile-photo-retry"));
    expect(api.uploadProfilePhoto).toHaveBeenLastCalledWith(
      expect.any(Uint8Array),
      { replace: REAL },
      expect.anything(),
    );
    expect(nav.reset).toHaveBeenCalledWith({ name: "home" });
  });
});
