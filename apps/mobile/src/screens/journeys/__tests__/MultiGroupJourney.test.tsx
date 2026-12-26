import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AuthContext } from "../../../auth/AuthContext";
import * as AutoStartModule from "../../../device-status/auto-start";
import * as DeviceStatusModule from "../../../device-status/DeviceStatusController";
import {
  ApiError,
  type GroupSummary,
  type JourneyCapabilities,
  type SafeJourney,
} from "../../../lib/api";
import {
  getJourneyLiveLocationController,
  resetLiveLocationRegistry,
} from "../../../live-location/LiveLocationController";
import { RealtimeContext } from "../../../realtime/RealtimeProvider";
import { JourneysHomeSection } from "../../../components/JourneysHomeSection";
import {
  createAuthValue,
  createMockApi,
  createMockNav,
  createMockRealtime,
  renderWithAuth,
  testUser,
} from "../../../test-utils/renderWithAuth";
import { GroupJourneysScreen } from "../GroupJourneysScreen";
import { JourneyDetailsScreen } from "../JourneyDetailsScreen";
import { NewJourneyScreen } from "../NewJourneyScreen";

/**
 * Trajeto Seguro Multigrupos v1 (ADR 0021) no app: escolha de vários grupos só
 * quando a API anuncia o recurso, pelo menos um grupo, grupos na confirmação,
 * parar de compartilhar com um grupo, nunca o último, e o que a pessoa vê
 * quando perde o acesso.
 */

const NOW = new Date("2026-09-12T21:00:00.000Z");
const group = (id: string, name: string): GroupSummary => ({
  id,
  name,
  role: "MEMBER",
  memberCount: 3,
  createdAt: "2026-09-01T00:00:00.000Z",
});
const familia = group("group-1", "Família");
const amigos = group("group-2", "Amigos");
const trabalho = group("group-3", "Trabalho");
const MULTI: JourneyCapabilities = { multiGroup: true, maxGroups: 10 };

function journey(overrides: Partial<SafeJourney> = {}): SafeJourney {
  return {
    id: "journey-1",
    groupId: "group-1",
    groupName: "Família",
    groups: [
      { id: "group-1", name: "Família" },
      { id: "group-2", name: "Amigos" },
    ],
    cancellationReason: null,
    user: { id: testUser.id, name: testUser.name },
    status: "ACTIVE",
    destinationLabel: "Casa",
    expectedArrivalAt: new Date(NOW.getTime() + 30 * 60_000).toISOString(),
    liveLocationEnabled: false,
    startedAt: NOW.toISOString(),
    arrivedAt: null,
    cancelledAt: null,
    overdueAt: null,
    createdAt: NOW.toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  resetLiveLocationRegistry();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("Novo trajeto com vários grupos", () => {
  it.each([
    ["API sem o recurso (404)", true],
    ["flag desligada", false],
  ])("%s: um grupo, enviado no formato de sempre (groupId)", async (_label, missing) => {
    {
      const capabilities = missing
        ? jest.fn(async () => {
            throw new ApiError("NOT_FOUND", "x", 404);
          })
        : jest.fn(async () => ({ multiGroup: false, maxGroups: 1 }));
      const api = createMockApi({
        listGroups: jest.fn(async () => [familia, amigos]),
        getJourneyCapabilities: capabilities,
        createJourney: jest.fn(async () => journey()),
      });
      await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
      expect(await screen.findByRole("radio", { name: "Família" })).toBeSelected();
      expect(screen.queryByRole("checkbox", { name: "Família" })).not.toBeOnTheScreen();
      await fireEvent.press(screen.getByRole("radio", { name: "Amigos" }));
      expect(screen.getByRole("radio", { name: "Família" })).not.toBeSelected();
      await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
      expect(await screen.findByText("Grupo: Amigos")).toBeOnTheScreen();
      await fireEvent.press(screen.getByText("Iniciar"));
      await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
      const [input] = api.createJourney.mock.calls[0]!;
      expect(input.groupId).toBe("group-2");
      expect(input.groupIds).toBeUndefined();
    }
  });

  it("recurso ligado: escolhe dois grupos, vê os dois na confirmação e cria UM trajeto com groupIds", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos, trabalho]),
      getJourneyCapabilities: jest.fn(async () => MULTI),
      createJourney: jest.fn(async () => journey()),
    });
    const nav = createMockNav();
    await renderWithAuth(<NewJourneyScreen nav={nav} />, { api });
    expect(await screen.findByRole("checkbox", { name: "Família" })).toBeChecked();
    expect(screen.getByText(/Escolha um ou mais grupos \(até 10\)/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Amigos" }));
    expect(screen.getByRole("checkbox", { name: "Amigos" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Trabalho" })).not.toBeChecked();
    expect(
      screen.getByText(
        "Os membros dos grupos escolhidos poderão acompanhar sua posição enquanto o trajeto estiver ativo.",
      ),
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    expect(await screen.findByText("Grupos: Família, Amigos")).toBeOnTheScreen();
    expect(
      screen.getByText(/^Os grupos escolhidos serão avisados se você não confirmar a chegada/),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("Iniciar"));
    await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
    const [input, key] = api.createJourney.mock.calls[0]!;
    expect(input.groupIds).toEqual(["group-1", "group-2"]);
    expect(input.groupId).toBeUndefined();
    expect(key).toEqual(expect.any(String));
    expect(nav.replace).toHaveBeenCalledWith({ name: "journeyDetails", journeyId: "journey-1" });
  });

  it("consentimento de bateria NÃO é ampliado: início automático só com um grupo", async () => {
    const autoStart = jest
      .spyOn(AutoStartModule, "autoStartDeviceStatus")
      .mockImplementation(() => undefined);
    for (const pick of [["Amigos"], []]) {
      const api = createMockApi({
        listGroups: jest.fn(async () => [familia, amigos]),
        getJourneyCapabilities: jest.fn(async () => MULTI),
        createJourney: jest.fn(async () => journey()),
      });
      const view = await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
      await screen.findByRole("checkbox", { name: "Família" });
      for (const name of pick) await fireEvent.press(screen.getByRole("checkbox", { name }));
      await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
      await fireEvent.press(await screen.findByText("Iniciar"));
      await waitFor(() => expect(api.createJourney).toHaveBeenCalledTimes(1));
      await view.unmount();
    }
    // Dois grupos: nenhuma chamada. Um grupo: a de sempre.
    expect(autoStart).toHaveBeenCalledTimes(1);
    expect(autoStart).toHaveBeenCalledWith(expect.anything(), testUser.id, "journey", "journey-1");
  });

  it("exige pelo menos um grupo: sem nenhum, avisa e não abre a confirmação", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos]),
      getJourneyCapabilities: jest.fn(async () => MULTI),
    });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Família" }));
    expect(screen.getByText("Escolha pelo menos um grupo.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    expect(screen.queryByText("Iniciar trajeto seguro?")).not.toBeOnTheScreen();
    expect(api.createJourney).not.toHaveBeenCalled();
  });

  it("respeita o limite anunciado pela API", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos, trabalho]),
      getJourneyCapabilities: jest.fn(async () => ({ multiGroup: true, maxGroups: 2 })),
    });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Amigos" }));
    expect(screen.getByRole("checkbox", { name: "Trabalho" })).toBeDisabled();
    expect(screen.getByText("Você pode escolher até 2 grupos.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Trabalho" }));
    expect(screen.getByRole("checkbox", { name: "Trabalho" })).not.toBeChecked();
  });

  it("API desligou o recurso entre a tela e o envio: volta a um grupo e explica em pt-BR", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos]),
      getJourneyCapabilities: jest.fn(async () => MULTI),
      createJourney: jest.fn(async () => {
        throw new ApiError("MULTI_GROUP_JOURNEY_UNAVAILABLE", "x", 409);
      }),
    });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Amigos" }));
    await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
    await fireEvent.press(await screen.findByText("Iniciar"));
    expect(
      await screen.findByText(
        "Compartilhar com mais de um grupo ainda não está disponível. Escolha um grupo.",
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole("radio", { name: "Família" })).toBeSelected();
    expect(screen.getByRole("radio", { name: "Amigos" })).not.toBeSelected();
  });

  it("mudar os grupos depois de um erro de rede é outro pedido (nova Idempotency-Key)", async () => {
    const api = createMockApi({
      listGroups: jest.fn(async () => [familia, amigos]),
      getJourneyCapabilities: jest.fn(async () => MULTI),
      createJourney: jest.fn(async () => {
        throw new ApiError("NETWORK", "offline", 0);
      }),
    });
    await renderWithAuth(<NewJourneyScreen nav={createMockNav()} />, { api });
    await fireEvent.press(await screen.findByRole("checkbox", { name: "Amigos" }));
    const submit = async () => {
      await fireEvent.press(screen.getByText("INICIAR TRAJETO"));
      await fireEvent.press(await screen.findByText("Iniciar"));
      await waitFor(() => expect(screen.getByText("INICIAR TRAJETO")).toBeOnTheScreen());
    };
    await submit();
    await submit();
    await fireEvent.press(screen.getByRole("checkbox", { name: "Amigos" }));
    await submit();
    const keys = api.createJourney.mock.calls.map(([, key]) => key);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(api.createJourney.mock.calls[2]![0]).toMatchObject({ groupId: "group-1" });
  });
});

describe("Detalhe do trajeto com vários grupos", () => {
  it("dono vê com quem compartilha e para de compartilhar com um grupo, com confirmação", async () => {
    const api = createMockApi({
      getJourney: jest.fn(async () => journey()),
      removeJourneyGroup: jest.fn(async () =>
        journey({ groups: [{ id: "group-1", name: "Família" }] }),
      ),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(await screen.findByText("Compartilhado com")).toBeOnTheScreen();
    expect(screen.getByText("Família, Amigos")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Parar de compartilhar com Amigos" }));
    expect(screen.getByText(/^Parar de compartilhar este trajeto com Amigos\?/)).toBeOnTheScreen();
    expect(api.removeJourneyGroup).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Sim, parar"));
    await waitFor(() =>
      expect(api.removeJourneyGroup).toHaveBeenCalledWith("journey-1", "group-2"),
    );
    expect(
      await screen.findByText("O trajeto não é mais compartilhado com Amigos."),
    ).toBeOnTheScreen();
    // Sobrou um grupo: não há mais como tirá-lo — só cancelar.
    expect(
      screen.getByText("Este é o último grupo. Para parar de compartilhar, cancele o trajeto."),
    ).toBeOnTheScreen();
    expect(
      screen.queryByRole("button", { name: /Parar de compartilhar com/ }),
    ).not.toBeOnTheScreen();
    expect(screen.getByText("CANCELAR TRAJETO")).toBeOnTheScreen();
  });

  it("desistir da confirmação não tira o grupo", async () => {
    const api = createMockApi({ getJourney: jest.fn(async () => journey()) });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    await fireEvent.press(
      await screen.findByRole("button", { name: "Parar de compartilhar com Família" }),
    );
    await fireEvent.press(screen.getByText("Continuar compartilhando"));
    expect(api.removeJourneyGroup).not.toHaveBeenCalled();
    expect(screen.getByText("Família, Amigos")).toBeOnTheScreen();
  });

  it("corrida com outra remoção: o servidor recusa o último grupo e a tela explica", async () => {
    const api = createMockApi({
      getJourney: jest
        .fn()
        .mockResolvedValueOnce(journey())
        .mockResolvedValue(journey({ groups: [{ id: "group-2", name: "Amigos" }] })),
      removeJourneyGroup: jest.fn(async () => {
        throw new ApiError("JOURNEY_LAST_GROUP", "x", 409);
      }),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    await fireEvent.press(
      await screen.findByRole("button", { name: "Parar de compartilhar com Amigos" }),
    );
    await fireEvent.press(screen.getByText("Sim, parar"));
    expect(
      await screen.findByText(
        "Este é o último grupo do trajeto. Para parar de compartilhar, cancele o trajeto.",
      ),
    ).toBeOnTheScreen();
    // A tela recarrega o estado real: sobrou só Amigos, sem botão de tirar.
    expect(
      await screen.findByText(
        "Este é o último grupo. Para parar de compartilhar, cancele o trajeto.",
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText("Família")).not.toBeOnTheScreen();
  });

  it("quem acompanha vê só os próprios grupos e não pode tirar grupos", async () => {
    const api = createMockApi({
      getJourney: jest.fn(async () =>
        journey({
          user: { id: "user-2", name: "Maria" },
          groupId: "group-2",
          groupName: "Amigos",
          groups: [{ id: "group-2", name: "Amigos" }],
        }),
      ),
    });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(await screen.findByText("Amigos")).toBeOnTheScreen();
    expect(screen.queryByText("Família")).not.toBeOnTheScreen();
    expect(screen.queryByText("Compartilhado com")).not.toBeOnTheScreen();
  });

  it("grupo tirado (realtime): quem via por ele passa a ver só 'não está disponível'", async () => {
    const api = createMockApi({
      getJourney: jest
        .fn()
        .mockResolvedValueOnce(
          journey({
            user: { id: "user-2", name: "Maria" },
            groupId: "group-2",
            groupName: "Amigos",
            groups: [{ id: "group-2", name: "Amigos" }],
          }),
        )
        .mockRejectedValue(new ApiError("JOURNEY_NOT_FOUND", "x", 404)),
    });
    const realtime = createMockRealtime();
    await render(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText("Casa")).toBeOnTheScreen();
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "JOURNEY_GROUP_REMOVED",
        eventId: "e1",
        occurredAt: NOW.toISOString(),
        data: { journeyId: "journey-1", groupId: "group-2", userId: "user-2" },
      }),
    );
    expect(
      await screen.findByText(
        "Este trajeto não está disponível para você. Ele pode ter deixado de ser compartilhado com o seu grupo.",
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText("Casa")).not.toBeOnTheScreen();
    expect(screen.queryByText("Amigos")).not.toBeOnTheScreen();
  });

  it("Codex P2: resposta antiga que chega depois do 404 não devolve o trajeto revogado", async () => {
    const viewer = journey({
      user: { id: "user-2", name: "Maria" },
      groupId: "group-2",
      groupName: "Amigos",
      groups: [{ id: "group-2", name: "Amigos" }],
    });
    let releaseStale: (value: SafeJourney) => void = () => undefined;
    const api = createMockApi({
      getJourney: jest
        .fn()
        .mockResolvedValueOnce(viewer)
        // Leitura lenta, começada ANTES de o grupo ser tirado.
        .mockImplementationOnce(
          () => new Promise<SafeJourney>((resolve) => (releaseStale = resolve)),
        )
        .mockRejectedValue(new ApiError("JOURNEY_NOT_FOUND", "x", 404)),
    });
    const realtime = createMockRealtime();
    await render(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText("Casa")).toBeOnTheScreen();
    const emit = (type: "JOURNEY_OVERDUE" | "JOURNEY_GROUP_REMOVED", eventId: string) =>
      act(async () =>
        realtime.emit({
          version: 1,
          type,
          eventId,
          occurredAt: NOW.toISOString(),
          data: { journeyId: "journey-1", groupId: "group-2", userId: "user-2" },
        }),
      );
    await emit("JOURNEY_OVERDUE", "e-slow");
    await emit("JOURNEY_GROUP_REMOVED", "e-removed");
    const revoked =
      "Este trajeto não está disponível para você. Ele pode ter deixado de ser compartilhado com o seu grupo.";
    expect(await screen.findByText(revoked)).toBeOnTheScreen();
    await act(async () => releaseStale(viewer));
    expect(screen.getByText(revoked)).toBeOnTheScreen();
    expect(screen.queryByText("Casa")).not.toBeOnTheScreen();
  });

  it("cancelado por ficar sem grupos (NO_GROUPS): explica e para GPS e bateria deste aparelho", async () => {
    const api = createMockApi({
      getJourney: jest.fn(async () =>
        journey({
          status: "CANCELLED",
          cancelledAt: NOW.toISOString(),
          cancellationReason: "NO_GROUPS",
          groups: [],
          liveLocationEnabled: true,
        }),
      ),
    });
    const live = getJourneyLiveLocationController("journey-1", api);
    const liveStop = jest.spyOn(live, "stop");
    const deviceStop = jest.fn(async () => undefined);
    jest
      .spyOn(DeviceStatusModule, "findDeviceStatusController")
      .mockReturnValue({ stop: deviceStop } as unknown as ReturnType<
        typeof DeviceStatusModule.findDeviceStatusController
      >);
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(
      await screen.findByText(
        "O trajeto foi encerrado porque não está mais compartilhado com nenhum grupo (você saiu ou foi removido do grupo).",
      ),
    ).toBeOnTheScreen();
    await waitFor(() => expect(liveStop).toHaveBeenCalledWith({ notifyBackend: false }));
    expect(deviceStop).toHaveBeenCalledWith({ notifyBackend: false });
    expect(screen.queryByText("Compartilhado com")).not.toBeOnTheScreen();
    expect(screen.queryByText("CHEGUEI EM SEGURANÇA")).not.toBeOnTheScreen();
  });

  it("API anterior ao recurso (sem `groups`): mostra o grupo de sempre, sem controles novos", async () => {
    const legacy = journey();
    delete legacy.groups;
    delete legacy.cancellationReason;
    const api = createMockApi({ getJourney: jest.fn(async () => legacy) });
    await renderWithAuth(<JourneyDetailsScreen nav={createMockNav()} journeyId="journey-1" />, {
      api,
    });
    expect(await screen.findByText("Família")).toBeOnTheScreen();
    expect(screen.queryByText("Compartilhado com")).not.toBeOnTheScreen();
  });
});

describe("Home: trajeto encerrado no servidor", () => {
  it("quando o trajeto some da lista de em andamento, o GPS deste aparelho para na hora", async () => {
    let open = true;
    const api = createMockApi({
      listMyJourneys: jest.fn(async (status?: string) =>
        open && status === "ACTIVE" ? [journey({ liveLocationEnabled: true })] : [],
      ),
      getJourney: jest.fn(async () =>
        journey({ status: "CANCELLED", cancelledAt: NOW.toISOString() }),
      ),
    });
    const live = getJourneyLiveLocationController("journey-1", api);
    const liveStop = jest.spyOn(live, "stop");
    const realtime = createMockRealtime();
    await render(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <JourneysHomeSection nav={createMockNav()} />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText("Trajeto em andamento")).toBeOnTheScreen();
    expect(liveStop).not.toHaveBeenCalled();
    open = false;
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "JOURNEY_CANCELLED",
        eventId: "e2",
        occurredAt: NOW.toISOString(),
        data: { journeyId: "journey-1", groupId: "group-1", userId: testUser.id },
      }),
    );
    await waitFor(() => expect(liveStop).toHaveBeenCalledWith({ notifyBackend: false }));
  });
});

describe("Home: Codex P2 — trajeto ausente das listas só para o GPS se estiver encerrado", () => {
  async function renderRace(current: SafeJourney | ApiError) {
    let open = true;
    const api = createMockApi({
      // Corrida ACTIVE→OVERDUE entre as duas consultas: some das duas.
      listMyJourneys: jest.fn(async (status?: string) =>
        open && status === "ACTIVE" ? [journey({ liveLocationEnabled: true })] : [],
      ),
      getJourney: jest.fn(async () => {
        if (current instanceof ApiError) throw current;
        return current;
      }),
    });
    const live = getJourneyLiveLocationController("journey-1", api);
    const liveStop = jest.spyOn(live, "stop");
    const realtime = createMockRealtime();
    await render(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <JourneysHomeSection nav={createMockNav()} />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText("Trajeto em andamento")).toBeOnTheScreen();
    open = false;
    await act(async () =>
      realtime.emit({
        version: 1,
        type: "JOURNEY_OVERDUE",
        eventId: "e3",
        occurredAt: NOW.toISOString(),
        data: { journeyId: "journey-1", groupId: "group-1", userId: testUser.id },
      }),
    );
    await waitFor(() => expect(api.getJourney).toHaveBeenCalledWith("journey-1"));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    return liveStop;
  }

  it("ainda OVERDUE no servidor: o GPS continua", async () => {
    const liveStop = await renderRace(journey({ status: "OVERDUE", liveLocationEnabled: true }));
    expect(liveStop).not.toHaveBeenCalled();
  });

  it("falha de rede ao confirmar: o GPS continua (na dúvida, não para)", async () => {
    const liveStop = await renderRace(new ApiError("NETWORK", "offline", 0));
    expect(liveStop).not.toHaveBeenCalled();
  });

  it("confirmado CANCELLED, ou inacessível (404): o GPS para", async () => {
    const cancelled = await renderRace(
      journey({ status: "CANCELLED", cancellationReason: "NO_GROUPS" }),
    );
    await waitFor(() => expect(cancelled).toHaveBeenCalledWith({ notifyBackend: false }));
  });

  it("inacessível (404): o GPS para", async () => {
    const gone = await renderRace(new ApiError("JOURNEY_NOT_FOUND", "x", 404));
    await waitFor(() => expect(gone).toHaveBeenCalledWith({ notifyBackend: false }));
  });
});

describe("Codex P2: listas ignoram respostas antigas", () => {
  const emit = (realtime: ReturnType<typeof createMockRealtime>, type: string, eventId: string) =>
    act(async () =>
      realtime.emit({
        version: 1,
        type: type as "JOURNEY_GROUP_REMOVED",
        eventId,
        occurredAt: NOW.toISOString(),
        data: { journeyId: "journey-1", groupId: "group-2", userId: "user-2" },
      }),
    );

  it("lista do grupo: resposta antiga que chega depois não devolve o trajeto tirado do grupo", async () => {
    const shared = journey({
      user: { id: "user-2", name: "Maria" },
      groupId: "group-2",
      groupName: "Amigos",
      destinationLabel: "Rua Secreta",
    });
    let releaseStale: (value: SafeJourney[]) => void = () => undefined;
    const api = createMockApi({
      listGroupJourneys: jest
        .fn()
        .mockResolvedValueOnce([shared])
        .mockImplementationOnce(
          () => new Promise<SafeJourney[]>((resolve) => (releaseStale = resolve)),
        )
        .mockResolvedValue([]),
    });
    const realtime = createMockRealtime();
    await render(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <GroupJourneysScreen nav={createMockNav()} groupId="group-2" groupName="Amigos" />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText("Destino: Rua Secreta")).toBeOnTheScreen();
    await emit(realtime, "JOURNEY_LOCATION_UPDATED", "e-slow");
    await emit(realtime, "JOURNEY_GROUP_REMOVED", "e-removed");
    expect(await screen.findByText("Nenhum trajeto neste grupo.")).toBeOnTheScreen();
    await act(async () => releaseStale([shared]));
    expect(screen.getByText("Nenhum trajeto neste grupo.")).toBeOnTheScreen();
    expect(screen.queryByText("Destino: Rua Secreta")).not.toBeOnTheScreen();
  });

  it("Home: resposta antiga não devolve como em andamento um trajeto já encerrado", async () => {
    let releaseStale: (value: SafeJourney[]) => void = () => undefined;
    let call = 0;
    const api = createMockApi({
      listMyJourneys: jest.fn(async (status?: string) => {
        if (status !== "ACTIVE") return [];
        call += 1;
        if (call === 1) return [journey()];
        if (call === 2) return new Promise<SafeJourney[]>((resolve) => (releaseStale = resolve));
        return [];
      }),
      getJourney: jest.fn(async () => journey({ status: "CANCELLED" })),
    });
    const realtime = createMockRealtime();
    await render(
      <AuthContext.Provider value={createAuthValue(api)}>
        <RealtimeContext.Provider value={realtime}>
          <JourneysHomeSection nav={createMockNav()} />
        </RealtimeContext.Provider>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText("Trajeto em andamento")).toBeOnTheScreen();
    await emit(realtime, "JOURNEY_LOCATION_UPDATED", "e-slow");
    await emit(realtime, "JOURNEY_CANCELLED", "e-cancelled");
    await waitFor(() => expect(screen.queryByText("Trajeto em andamento")).not.toBeOnTheScreen());
    await act(async () => releaseStale([journey()]));
    expect(screen.queryByText("Trajeto em andamento")).not.toBeOnTheScreen();
  });
});
