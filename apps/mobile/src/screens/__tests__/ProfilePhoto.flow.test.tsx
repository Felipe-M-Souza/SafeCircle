import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AuthContext } from "../../auth/AuthContext";
import { ProfilePhotoLifecycle } from "../../profile-photo/ProfilePhotoLifecycle";
import { profilePhotoStore } from "../../profile-photo/ProfilePhotoStore";
import { RealtimeContext } from "../../realtime/RealtimeProvider";
import {
  createAuthValue,
  createMockApi,
  createMockRealtime,
  testUser,
} from "../../test-utils/renderWithAuth";
import { AuthenticatedApp } from "../AuthenticatedApp";
import type { ApiClient } from "../../lib/api";

function capabilities(enabled: boolean) {
  return jest.fn(async () => ({
    enabled,
    maxUploadBytes: 5 * 1024 * 1024,
    outputSize: 256,
    acceptedTypes: ["image/jpeg", "image/png", "image/webp"],
  }));
}

async function renderApp(api: ApiClient, { profileSetupPending = false, user = testUser } = {}) {
  const dismissProfileSetup = jest.fn();
  const realtime = createMockRealtime();
  const value = createAuthValue(api, { user, profileSetupPending, dismissProfileSetup });
  const view = await render(
    <AuthContext.Provider value={value}>
      <RealtimeContext.Provider value={realtime}>
        <ProfilePhotoLifecycle />
        <AuthenticatedApp />
      </RealtimeContext.Provider>
    </AuthContext.Provider>,
  );
  return { view, realtime, dismissProfileSetup, value };
}

describe("Foto de perfil — fluxos de tela (ADR 0022)", () => {
  afterEach(async () => {
    await act(async () => profilePhotoStore.configure(null, null));
  });

  it("recém-cadastrado + recurso ligado: oferece a etapa opcional; 'Adicionar depois' vai à Home", async () => {
    const api = createMockApi({ getProfilePhotoCapabilities: capabilities(true) });
    const { dismissProfileSetup } = await renderApp(api, { profileSetupPending: true });
    expect(await screen.findByText("Personalize seu perfil")).toBeOnTheScreen();
    expect(screen.getByText("Adicionar depois")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("profile-photo-add-later"));
    expect(dismissProfileSetup).toHaveBeenCalled();
    expect(await screen.findByText("Olá, Felipe.")).toBeOnTheScreen();
  });

  it("recém-cadastrado + recurso desligado: nenhuma etapa, direto à Home", async () => {
    const api = createMockApi({ getProfilePhotoCapabilities: capabilities(false) });
    const { dismissProfileSetup } = await renderApp(api, { profileSetupPending: true });
    expect(await screen.findByText("Olá, Felipe.")).toBeOnTheScreen();
    await act(async () => undefined);
    expect(screen.queryByText("Personalize seu perfil")).not.toBeOnTheScreen();
    expect(dismissProfileSetup).toHaveBeenCalled();
  });

  it("API antiga (sem o endpoint): o app segue normal, só com iniciais", async () => {
    const api = createMockApi({
      getProfilePhotoCapabilities: jest.fn(async () => {
        throw new Error("404");
      }),
    });
    await renderApp(api, { profileSetupPending: true });
    expect(await screen.findByText("Olá, Felipe.")).toBeOnTheScreen();
    expect(screen.getByTestId("home-profile-avatar")).toBeOnTheScreen();
    expect(api.downloadProfilePhoto).not.toHaveBeenCalled();
  });

  it("login comum: sem etapa de foto", async () => {
    const api = createMockApi({ getProfilePhotoCapabilities: capabilities(true) });
    await renderApp(api);
    expect(await screen.findByText("Olá, Felipe.")).toBeOnTheScreen();
    await act(async () => undefined);
    expect(screen.queryByText("Personalize seu perfil")).not.toBeOnTheScreen();
  });

  it("Início → aba Perfil → Editar foto (conta antiga, sem foto)", async () => {
    const api = createMockApi({
      getProfilePhotoCapabilities: capabilities(true),
      me: jest.fn(async () => ({
        ...testUser,
        createdAt: "2026-01-01T00:00:00Z",
        profilePhoto: null,
      })),
    });
    await renderApp(api);
    await fireEvent.press(await screen.findByTestId("tab-profile"));
    expect(await screen.findByText("MINHA CONTA")).toBeOnTheScreen();
    expect(screen.getByTestId("profile-photo-gallery")).toBeOnTheScreen();
    expect(screen.queryByTestId("profile-photo-remove")).not.toBeOnTheScreen();
  });

  it("GROUP_MEMBERSHIP_CHANGED força reconfirmar as fotos em memória", async () => {
    const api = createMockApi({ getProfilePhotoCapabilities: capabilities(true) });
    const { realtime } = await renderApp(api);
    await screen.findByText("Olá, Felipe.");
    await act(async () => undefined);
    const spy = jest.spyOn(profilePhotoStore, "invalidateAll");
    await act(async () => {
      realtime.emit({ type: "GROUP_MEMBERSHIP_CHANGED" } as never);
    });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("logout (sem usuário): o cache é descartado", async () => {
    const api = createMockApi({ getProfilePhotoCapabilities: capabilities(true) });
    const { view, value } = await renderApp(api);
    await act(async () => undefined);
    profilePhotoStore.setOwn(testUser.id, "data:image/jpeg;base64,/9j/x", "v".repeat(22));
    expect(profilePhotoStore.get(testUser.id)).not.toBeNull();
    await view.rerender(
      <AuthContext.Provider value={{ ...value, user: null, status: "unauthenticated" }}>
        <RealtimeContext.Provider value={createMockRealtime()}>
          <ProfilePhotoLifecycle />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    expect(profilePhotoStore.get(testUser.id)).toBeNull();
    expect(profilePhotoStore.currentAccount()).toBeNull();
  });
});
