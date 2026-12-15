import { act, fireEvent, screen } from "@testing-library/react-native";
import { BackHandler } from "react-native";
import type { SafeJourney, SafetyCheckin } from "../../lib/api";
import {
  openAlertFromNotification,
  openCheckinFromNotification,
  openJourneyFromNotification,
  resetPendingAlert,
} from "../../notifications/pending-alert";
import { createMockApi, makeAlert, renderWithAuth } from "../../test-utils/renderWithAuth";
import { AuthenticatedApp } from "../AuthenticatedApp";

/**
 * Botão/gesto Voltar do Android (RC bugfix ANDROID-BACK-01).
 *
 * O preset do Jest roda como iOS, onde o BackHandler não emite eventos. Aqui
 * os listeners de `hardwareBackPress` são capturados e acionados como o
 * Android faz: do mais recente para o mais antigo, parando no primeiro que
 * devolver `true`. Se nenhum consumir, o Android sairia do app (`"exit"`).
 */
type Listener = () => boolean | null | undefined;
let listeners: Listener[] = [];

beforeEach(() => {
  listeners = [];
  resetPendingAlert();
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event, handler) => {
    const listener = handler as Listener;
    listeners.push(listener);
    return {
      remove: () => {
        listeners = listeners.filter((item) => item !== listener);
      },
    };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function pressHardwareBack(): Promise<"handled" | "exit"> {
  let result: "handled" | "exit" = "exit";
  await act(async () => {
    for (const listener of [...listeners].reverse()) {
      if (listener() === true) {
        result = "handled";
        return;
      }
    }
  });
  return result;
}

const HOME = "Olá, Felipe.";

const journey: SafeJourney = {
  id: "journey-1",
  groupId: "group-1",
  groupName: "Família",
  user: { id: "user-2", name: "Maria" },
  status: "OVERDUE",
  destinationLabel: "Casa",
  expectedArrivalAt: "2026-09-12T20:00:00.000Z",
  liveLocationEnabled: false,
  startedAt: "2026-09-12T19:30:00.000Z",
  arrivedAt: null,
  cancelledAt: null,
  overdueAt: "2026-09-12T20:00:05.000Z",
  createdAt: "2026-09-12T19:30:00.000Z",
};

const checkin: SafetyCheckin = {
  id: "checkin-1",
  groupId: "group-1",
  groupName: "Família",
  user: { id: "user-2", name: "Maria" },
  status: "OVERDUE",
  dueAt: "2026-09-12T20:00:00.000Z",
  confirmedAt: null,
  cancelledAt: null,
  overdueAt: "2026-09-12T20:00:05.000Z",
  createdAt: "2026-09-12T19:30:00.000Z",
};

describe("Android Voltar — pilha da área autenticada", () => {
  it("na Home (raiz) não consome o Voltar: o Android pode sair do app", async () => {
    await renderWithAuth(<AuthenticatedApp />, { api: createMockApi() });
    expect(await screen.findByText(HOME)).toBeOnTheScreen();

    expect(await pressHardwareBack()).toBe("exit");
    expect(screen.getByText(HOME)).toBeOnTheScreen();
  });

  it.each([
    ["Alertas ativos", "activeAlerts"],
    ["Meus grupos", "groups"],
    ["Convites recebidos", "invitations"],
  ])("Home -> %s -> Voltar -> Home", async (label) => {
    await renderWithAuth(<AuthenticatedApp />, { api: createMockApi() });
    expect(await screen.findByText(HOME)).toBeOnTheScreen();

    await fireEvent.press(screen.getByText(label));
    expect(screen.queryByText(HOME)).not.toBeOnTheScreen();

    expect(await pressHardwareBack()).toBe("handled");
    expect(await screen.findByText(HOME)).toBeOnTheScreen();

    // De volta à raiz, o próximo Voltar é do sistema.
    expect(await pressHardwareBack()).toBe("exit");
  });

  it("pilha profunda volta uma tela por vez: Home -> Meus grupos -> Criar grupo", async () => {
    await renderWithAuth(<AuthenticatedApp />, { api: createMockApi() });
    await fireEvent.press(await screen.findByText("Meus grupos"));
    await fireEvent.press(await screen.findByText("+ Criar grupo"));
    expect(await screen.findByText("Criar grupo de confiança")).toBeOnTheScreen();

    expect(await pressHardwareBack()).toBe("handled");
    expect(await screen.findByText("+ Criar grupo")).toBeOnTheScreen();
    expect(screen.queryByText(HOME)).not.toBeOnTheScreen();

    expect(await pressHardwareBack()).toBe("handled");
    expect(await screen.findByText(HOME)).toBeOnTheScreen();
  });

  it("Home -> detalhe do trajeto (push com app aberto) -> Voltar -> Home", async () => {
    const api = createMockApi({ getJourney: jest.fn(async () => journey) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    expect(await screen.findByText(HOME)).toBeOnTheScreen();

    await act(async () => {
      openJourneyFromNotification("journey-1");
    });
    expect(await screen.findByText("Chegada não confirmada")).toBeOnTheScreen();

    expect(await pressHardwareBack()).toBe("handled");
    expect(await screen.findByText(HOME)).toBeOnTheScreen();
  });

  it("cold start por push no detalhe do trajeto: Voltar leva à Home, não fecha o app", async () => {
    openJourneyFromNotification("journey-1");
    const api = createMockApi({ getJourney: jest.fn(async () => journey) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    expect(await screen.findByText("Chegada não confirmada")).toBeOnTheScreen();

    expect(await pressHardwareBack()).toBe("handled");
    expect(await screen.findByText(HOME)).toBeOnTheScreen();
    expect(await pressHardwareBack()).toBe("exit");
  });

  it("cold start por push no detalhe do check-in: Voltar leva à Home", async () => {
    openCheckinFromNotification("checkin-1");
    const api = createMockApi({ getCheckin: jest.fn(async () => checkin) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    expect(api.getCheckin).toHaveBeenCalledWith("checkin-1");
    expect(screen.queryByText(HOME)).not.toBeOnTheScreen();

    expect(await pressHardwareBack()).toBe("handled");
    expect(await screen.findByText(HOME)).toBeOnTheScreen();
  });

  it("cold start por push no detalhe do alerta: Voltar leva à Home", async () => {
    openAlertFromNotification("alert-1");
    const api = createMockApi({ getAlert: jest.fn(async () => makeAlert({ id: "alert-1" })) });
    await renderWithAuth(<AuthenticatedApp />, { api });
    expect(await screen.findByText("🚨 Alerta ativo")).toBeOnTheScreen();

    expect(await pressHardwareBack()).toBe("handled");
    expect(await screen.findByText(HOME)).toBeOnTheScreen();
  });

  it("Voltar do Android e '‹ Voltar' do cabeçalho têm o mesmo efeito", async () => {
    await renderWithAuth(<AuthenticatedApp />, { api: createMockApi() });
    await fireEvent.press(await screen.findByText("Convites recebidos"));
    await fireEvent.press(screen.getByText("‹ Voltar"));
    expect(await screen.findByText(HOME)).toBeOnTheScreen();
  });

  it("ao desmontar (logout) o listener é removido", async () => {
    const { unmount } = await renderWithAuth(<AuthenticatedApp />, { api: createMockApi() });
    expect(await screen.findByText(HOME)).toBeOnTheScreen();
    expect(listeners).toHaveLength(1);
    await act(async () => {
      unmount();
    });
    expect(listeners).toHaveLength(0);
  });
});
