import * as ImagePicker from "expo-image-picker";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, type GroupSummary } from "../../../lib/api";
import { groupPhotoStore } from "../../../profile-photo/ProfilePhotoStore";
import {
  createMockApi,
  createMockNav,
  createMockRealtime,
  renderWithAuth,
  testUser,
} from "../../../test-utils/renderWithAuth";
import { confirmationMatches, DeleteGroupScreen } from "../DeleteGroupScreen";
import { GroupDetailsScreen } from "../GroupDetailsScreen";

/**
 * Gestão do grupo (missão 05.03): menu por papel, foto do grupo, exclusão com
 * confirmação e atualização por realtime. Dados sintéticos.
 */
const picker = jest.mocked(ImagePicker);

function group(overrides: Partial<GroupSummary> = {}): GroupSummary {
  return {
    id: "group-1",
    name: "Família Teste",
    role: "OWNER",
    memberCount: 3,
    createdAt: "2026-12-01T00:00:00.000Z",
    notificationReadiness: "ALL",
    photoVersion: null,
    ...overrides,
  };
}

function apiFor(g: GroupSummary) {
  return createMockApi({
    getGroup: jest.fn(async () => g),
    listMembers: jest.fn(async () => [
      { id: testUser.id, name: "Felipe", role: g.role, joinedAt: g.createdAt },
    ]),
    listGroupInvitations: jest.fn(async () => []),
  });
}

function enablePhotos(api: ReturnType<typeof createMockApi>) {
  groupPhotoStore.configure(testUser.id, {
    downloadProfilePhoto: (id, known, signal) => api.downloadGroupPhoto(id, known, signal),
  });
  groupPhotoStore.setEnabled(testUser.id, true);
}

afterEach(async () => {
  await act(async () => groupPhotoStore.configure(null, null));
  jest.clearAllMocks();
});

describe("menu de gestão por papel", () => {
  it("OWNER: gerenciar, convidar, renomear, foto e excluir", async () => {
    const api = apiFor(group());
    enablePhotos(api);
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, { api });
    expect(await screen.findByText("GERENCIAR GRUPO")).toBeOnTheScreen();
    expect(screen.getByText("Convidar pessoa")).toBeOnTheScreen();
    expect(screen.getByText("Renomear grupo")).toBeOnTheScreen();
    expect(screen.getByTestId("group-photo-change")).toHaveTextContent("Adicionar foto do grupo");
    expect(screen.getByTestId("group-delete")).toBeOnTheScreen();
    // Sem foto: ícone genérico, nada baixado.
    expect(screen.getByTestId("group-photo-avatar-generic")).toBeOnTheScreen();
    expect(api.downloadGroupPhoto).not.toHaveBeenCalled();
  });

  it("ADMIN: gerencia e troca a foto, mas não vê excluir", async () => {
    const api = apiFor(group({ role: "ADMIN" }));
    enablePhotos(api);
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, { api });
    expect(await screen.findByText("GERENCIAR GRUPO")).toBeOnTheScreen();
    expect(screen.getByTestId("group-photo-change")).toBeOnTheScreen();
    expect(screen.queryByTestId("group-delete")).not.toBeOnTheScreen();
  });

  it("MEMBER: só vê a foto; sem gerenciar, sem foto editável, sem excluir", async () => {
    const api = apiFor(group({ role: "MEMBER" }));
    enablePhotos(api);
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, { api });
    expect(await screen.findByTestId("group-photo-avatar")).toBeOnTheScreen();
    expect(screen.queryByText("GERENCIAR GRUPO")).not.toBeOnTheScreen();
    expect(screen.queryByTestId("group-photo-change")).not.toBeOnTheScreen();
    expect(screen.queryByTestId("group-delete")).not.toBeOnTheScreen();
  });

  it("API anterior (sem photoVersion): nenhuma opção de foto", async () => {
    const g = group();
    delete g.photoVersion;
    const api = apiFor(g);
    enablePhotos(api);
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, { api });
    expect(await screen.findByText("GERENCIAR GRUPO")).toBeOnTheScreen();
    expect(screen.queryByTestId("group-photo-change")).not.toBeOnTheScreen();
  });

  it("OWNER abre a exclusão com o nome do grupo", async () => {
    const api = apiFor(group());
    const nav = createMockNav();
    await renderWithAuth(<GroupDetailsScreen nav={nav} groupId="group-1" />, { api });
    await fireEvent.press(await screen.findByTestId("group-delete"));
    expect(nav.navigate).toHaveBeenCalledWith({
      name: "deleteGroup",
      groupId: "group-1",
      groupName: "Família Teste",
    });
  });
});

describe("foto do grupo", () => {
  it("adiciona pela galeria: pré-visualiza e só envia ao confirmar (criar, If-None-Match)", async () => {
    const api = apiFor(group());
    enablePhotos(api);
    picker.launchImageLibraryAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: "file:///sintetica.jpg", width: 1200, height: 900 }],
    } as never);
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, { api });
    await fireEvent.press(await screen.findByTestId("group-photo-change"));
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("group-photo-gallery"));
    expect(await screen.findByTestId("group-photo-save")).toBeOnTheScreen();
    expect(api.uploadGroupPhoto).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("group-photo-save"));
    await waitFor(() => expect(api.uploadGroupPhoto).toHaveBeenCalledTimes(1));
    const [groupId, bytes, precondition] = jest.mocked(api.uploadGroupPhoto).mock.calls[0]!;
    expect(groupId).toBe("group-1");
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(precondition).toBe("create");
    expect(await screen.findByTestId("group-photo-notice")).toHaveTextContent(
      "Foto do grupo atualizada.",
    );
  });

  it("remove com a versão atual (If-Match) após confirmar", async () => {
    const api = apiFor(group({ photoVersion: "versaoGrupoAtual0001" }));
    enablePhotos(api);
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, { api });
    expect(await screen.findByTestId("group-photo-change")).toHaveTextContent(
      "Alterar foto do grupo",
    );
    await fireEvent.press(screen.getByTestId("group-photo-remove"));
    expect(api.deleteGroupPhoto).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("group-photo-remove-confirm"));
    await waitFor(() =>
      expect(api.deleteGroupPhoto).toHaveBeenCalledWith("group-1", "versaoGrupoAtual0001"),
    );
  });

  it("recurso desligado: sem adicionar, mas remover a foto atual continua possível", async () => {
    const api = apiFor(group({ photoVersion: "versaoGrupoAtual0001" }));
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, { api });
    expect(await screen.findByTestId("group-photo-remove")).toBeOnTheScreen();
    expect(screen.queryByTestId("group-photo-change")).not.toBeOnTheScreen();
  });
});

describe("exclusão do grupo", () => {
  it("confirmationMatches: espaços e maiúsculas, nunca outro nome ou vazio", () => {
    expect(confirmationMatches("Família Teste", " família  TESTE ")).toBe(true);
    expect(confirmationMatches("Família Teste", "Familia Teste")).toBe(false);
    expect(confirmationMatches("Família Teste", "")).toBe(false);
  });

  it("mostra as consequências; botão só habilita com o nome; exclui e volta aos grupos", async () => {
    const api = createMockApi({
      getGroupDeletionPreview: jest.fn(async () => ({
        memberCount: 3,
        pendingInvitations: 2,
        active: { alerts: 0, checkins: 0, journeys: 0 },
        canDelete: true,
      })),
    });
    const nav = createMockNav();
    await renderWithAuth(
      <DeleteGroupScreen nav={nav} groupId="group-1" groupName="Família Teste" />,
      { api },
    );
    expect(
      await screen.findByText("Esta ação é permanente e não pode ser desfeita."),
    ).toBeOnTheScreen();
    const consequences = screen.getByTestId("delete-group-consequences");
    expect(consequences).toHaveTextContent(/As 3 pessoas do grupo/);
    expect(consequences).toHaveTextContent(/2 convites pendentes deixam de valer/);
    expect(consequences).toHaveTextContent(/SOS discreto/);

    const submit = screen.getByTestId("delete-group-submit");
    expect(submit).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("delete-group-name"), "Outro");
    expect(submit).toBeDisabled();
    await fireEvent.press(submit);
    expect(api.deleteGroup).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId("delete-group-name"), "família teste");
    expect(screen.getByTestId("delete-group-submit")).toBeEnabled();
    await fireEvent.press(screen.getByTestId("delete-group-submit"));
    await waitFor(() => expect(api.deleteGroup).toHaveBeenCalledWith("group-1", "família teste"));
    expect(nav.reset).toHaveBeenCalledWith({ name: "groups" });
  });

  it("bloqueada por atividade em andamento: explica e não oferece o botão", async () => {
    const api = createMockApi({
      getGroupDeletionPreview: jest.fn(async () => ({
        memberCount: 2,
        pendingInvitations: 0,
        active: { alerts: 1, checkins: 0, journeys: 2 },
        canDelete: false,
      })),
    });
    await renderWithAuth(
      <DeleteGroupScreen nav={createMockNav()} groupId="group-1" groupName="Família Teste" />,
      { api },
    );
    expect(await screen.findByTestId("delete-group-blocked")).toHaveTextContent(
      /1 alerta de SOS ativo, 2 trajetos em andamento\. Aguarde o encerramento e tente de novo\./,
    );
    expect(screen.queryByTestId("delete-group-submit")).not.toBeOnTheScreen();
  });

  it("Codex P2: bloqueio acaba → 'Verificar de novo' ou evento do grupo liberam a exclusão", async () => {
    const blocked = {
      memberCount: 2,
      pendingInvitations: 0,
      active: { alerts: 0, checkins: 0, journeys: 1 },
      canDelete: false,
    };
    const free = { ...blocked, active: { alerts: 0, checkins: 0, journeys: 0 }, canDelete: true };
    const preview = jest
      .fn()
      .mockResolvedValueOnce(blocked)
      .mockResolvedValueOnce(blocked)
      .mockResolvedValue(free);
    const api = createMockApi({ getGroupDeletionPreview: preview });
    const realtime = createMockRealtime();
    await renderWithAuth(
      <DeleteGroupScreen nav={createMockNav()} groupId="group-1" groupName="Família Teste" />,
      { api, realtime },
    );
    expect(await screen.findByTestId("delete-group-blocked")).toBeOnTheScreen();
    // Botão manual: ainda bloqueado.
    await fireEvent.press(screen.getByTestId("delete-group-recheck"));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("delete-group-blocked")).toBeOnTheScreen();
    // Evento de outro grupo: ignorado.
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "JOURNEY_ARRIVED",
        eventId: "evt-x",
        occurredAt: "2026-12-29T12:00:00.000Z",
        data: { journeyId: "j-x", groupId: "group-outro", userId: "u-2" },
      } as never),
    );
    expect(preview).toHaveBeenCalledTimes(2);
    // Trajeto do grupo chegou: revalida e libera.
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "JOURNEY_ARRIVED",
        eventId: "evt-y",
        occurredAt: "2026-12-29T12:00:01.000Z",
        data: { journeyId: "j-1", groupId: "group-1", userId: "u-2" },
      } as never),
    );
    expect(await screen.findByTestId("delete-group-submit")).toBeOnTheScreen();
    expect(screen.queryByTestId("delete-group-blocked")).not.toBeOnTheScreen();
  });

  it("Codex P2: grupo renomeado com a tela aberta → confirma pelo nome NOVO", async () => {
    const base = {
      memberCount: 2,
      pendingInvitations: 0,
      active: { alerts: 0, checkins: 0, journeys: 0 },
      canDelete: true,
    };
    const preview = jest
      .fn()
      .mockResolvedValueOnce({ ...base, name: "Família Teste" })
      .mockResolvedValue({ ...base, name: "Família Nova" });
    const api = createMockApi({ getGroupDeletionPreview: preview });
    const realtime = createMockRealtime();
    await renderWithAuth(
      <DeleteGroupScreen nav={createMockNav()} groupId="group-1" groupName="Família Teste" />,
      { api, realtime },
    );
    await screen.findByTestId("delete-group-name");
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "GROUP_UPDATED",
        eventId: "evt-r",
        occurredAt: "2026-12-29T12:00:00.000Z",
        data: { groupId: "group-1" },
      } as never),
    );
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
    await fireEvent.changeText(screen.getByTestId("delete-group-name"), "Família Teste");
    expect(screen.getByTestId("delete-group-submit")).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("delete-group-name"), "família nova");
    expect(screen.getByTestId("delete-group-submit")).toBeEnabled();
  });

  it("corrida: SOS começou entre a tela e o envio → erro honesto e resumo recarregado", async () => {
    const preview = jest
      .fn()
      .mockResolvedValueOnce({
        memberCount: 2,
        pendingInvitations: 0,
        active: { alerts: 0, checkins: 0, journeys: 0 },
        canDelete: true,
      })
      .mockResolvedValueOnce({
        memberCount: 2,
        pendingInvitations: 0,
        active: { alerts: 1, checkins: 0, journeys: 0 },
        canDelete: false,
      });
    const api = createMockApi({
      getGroupDeletionPreview: preview,
      deleteGroup: jest.fn(async () => {
        throw new ApiError("GROUP_DELETION_BLOCKED_BY_ACTIVE_RESOURCES", "bloqueado", 409);
      }),
    });
    const nav = createMockNav();
    await renderWithAuth(
      <DeleteGroupScreen nav={nav} groupId="group-1" groupName="Família Teste" />,
      { api },
    );
    await fireEvent.changeText(await screen.findByTestId("delete-group-name"), "Família Teste");
    await fireEvent.press(screen.getByTestId("delete-group-submit"));
    expect(await screen.findByTestId("delete-group-blocked")).toBeOnTheScreen();
    expect(nav.reset).not.toHaveBeenCalled();
  });

  it("não OWNER (403): explica que só o proprietário exclui", async () => {
    const api = createMockApi({
      getGroupDeletionPreview: jest.fn(async () => {
        throw new ApiError("INSUFFICIENT_GROUP_ROLE", "403", 403);
      }),
    });
    await renderWithAuth(
      <DeleteGroupScreen nav={createMockNav()} groupId="group-1" groupName="Família Teste" />,
      { api },
    );
    expect(
      await screen.findByText("Só quem é proprietário do grupo pode excluí-lo."),
    ).toBeOnTheScreen();
  });

  it("membro com a tela aberta: realtime da exclusão recarrega e avisa que o grupo não existe mais", async () => {
    const getGroup = jest
      .fn()
      .mockResolvedValueOnce(group({ role: "MEMBER" }))
      .mockRejectedValue(new ApiError("GROUP_NOT_FOUND", "não encontrado", 404));
    const api = createMockApi({
      getGroup,
      listMembers: jest.fn(async () => []),
    });
    const realtime = createMockRealtime();
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, {
      api,
      realtime,
    });
    expect(await screen.findByText("Família Teste")).toBeOnTheScreen();
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "GROUP_MEMBERSHIP_CHANGED",
        eventId: "evt-1",
        occurredAt: "2026-12-29T12:00:00.000Z",
        data: { groupId: "group-1", userId: testUser.id },
      } as never),
    );
    expect(await screen.findByTestId("group-gone")).toHaveTextContent(
      "Este grupo não existe mais ou você não participa mais dele.",
    );
  });
});

describe("Codex P2 — cache e atualização da foto do grupo", () => {
  it("prévia aberta e outra pessoa troca a foto: salvar usa a versão VISTA (412, nunca sobrescreve)", async () => {
    const getGroup = jest
      .fn()
      .mockResolvedValueOnce(group({ photoVersion: "versaoVistaPelaDona01" }))
      .mockResolvedValue(group({ photoVersion: "versaoDeOutraPessoa01" }));
    const api = createMockApi({
      getGroup,
      listMembers: jest.fn(async () => []),
      listGroupInvitations: jest.fn(async () => []),
    });
    enablePhotos(api);
    picker.launchImageLibraryAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: "file:///sintetica.jpg", width: 1200, height: 900 }],
    } as never);
    const realtime = createMockRealtime();
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, {
      api,
      realtime,
    });
    await fireEvent.press(await screen.findByTestId("group-photo-change"));
    await fireEvent.press(screen.getByTestId("group-photo-gallery"));
    await screen.findByTestId("group-photo-save");
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "GROUP_UPDATED",
        eventId: "evt-p",
        occurredAt: "2026-12-29T12:00:00.000Z",
        data: { groupId: "group-1" },
      } as never),
    );
    await waitFor(() => expect(getGroup).toHaveBeenCalledTimes(2));
    await fireEvent.press(screen.getByTestId("group-photo-save"));
    await waitFor(() => expect(api.uploadGroupPhoto).toHaveBeenCalledTimes(1));
    expect(jest.mocked(api.uploadGroupPhoto).mock.calls[0]![2]).toEqual({
      replace: "versaoVistaPelaDona01",
    });
  });

  it("setLocal/removeLocal aceitam o id do grupo (setOwn não), só com conta configurada", () => {
    const api = createMockApi();
    enablePhotos(api);
    groupPhotoStore.setOwn("group-1", "data:image/jpeg;base64,AAAA", "versaoGrupoSintetica01");
    expect(groupPhotoStore.get("group-1")).toBeNull();
    groupPhotoStore.setLocal("group-1", "data:image/jpeg;base64,AAAA", "versaoGrupoSintetica01");
    expect(groupPhotoStore.get("group-1")).toBe("data:image/jpeg;base64,AAAA");
    groupPhotoStore.removeLocal("group-1");
    expect(groupPhotoStore.get("group-1")).toBeNull();
    groupPhotoStore.configure(null, null);
    groupPhotoStore.setLocal("group-1", "data:image/jpeg;base64,BBBB", "versaoGrupoSintetica02");
    expect(groupPhotoStore.get("group-1")).toBeNull();
  });

  it("grupo sem foto: GROUP_UPDATED recarrega e a primeira foto aparece sem sair da tela", async () => {
    const getGroup = jest
      .fn()
      .mockResolvedValueOnce(group({ role: "MEMBER", photoVersion: null }))
      .mockResolvedValue(group({ role: "MEMBER", photoVersion: "versaoGrupoNova00001" }));
    const api = createMockApi({
      getGroup,
      listMembers: jest.fn(async () => []),
      downloadGroupPhoto: jest.fn(async () => ({
        status: 200,
        dataUri: "data:image/jpeg;base64,QUFB",
        version: "versaoGrupoNova00001",
        bytes: 4,
      })),
    });
    enablePhotos(api);
    const realtime = createMockRealtime();
    await renderWithAuth(<GroupDetailsScreen nav={createMockNav()} groupId="group-1" />, {
      api,
      realtime,
    });
    expect(await screen.findByTestId("group-photo-avatar-generic")).toBeOnTheScreen();
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "GROUP_UPDATED",
        eventId: "evt-2",
        occurredAt: "2026-12-29T12:00:00.000Z",
        data: { groupId: "group-1" },
      } as never),
    );
    await waitFor(() => expect(getGroup).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(api.downloadGroupPhoto).toHaveBeenCalledWith("group-1", null, expect.anything()),
    );
  });
});
