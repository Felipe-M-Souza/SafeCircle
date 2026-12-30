import { render, type RenderResult } from "@testing-library/react-native";
import { AuthContext, type AuthContextValue } from "../auth/AuthContext";
import { ApiError, type ApiClient, type AuthUser, type EmergencyAlert } from "../lib/api";
import type { Nav } from "../navigation/types";
import type { RealtimeEvent } from "../realtime/events";
import { RealtimeContext, type RealtimeContextValue } from "../realtime/RealtimeProvider";

/** Usuário sintético para testes. */
export const testUser: AuthUser = { id: "user-1", name: "Felipe", email: "felipe@example.com" };

/**
 * Cliente de API falso: todos os métodos são `jest.fn()` que, por padrão,
 * resolvem valores neutros. Sobrescreva o necessário em cada teste.
 */
export function createMockApi(overrides: Partial<ApiClient> = {}): jest.Mocked<ApiClient> {
  const api = {
    register: jest.fn(),
    login: jest.fn(),
    refresh: jest.fn(),
    logout: jest.fn(),
    me: jest.fn(),
    listGroups: jest.fn(async () => []),
    createGroup: jest.fn(),
    getGroup: jest.fn(),
    updateGroup: jest.fn(),
    listMembers: jest.fn(),
    leaveGroup: jest.fn(),
    removeMember: jest.fn(),
    changeMemberRole: jest.fn(),
    transferOwnership: jest.fn(async () => undefined),
    getAccountDeletionPreview: jest.fn(async () => ({
      canDelete: true,
      blockers: {
        groupsWithOtherMembers: [],
        activeAlerts: [],
        activeCheckins: [],
        activeJourneys: [],
      },
      impact: {
        soleMemberGroups: [],
        membershipsLeft: 0,
        alerts: 0,
        checkins: 0,
        journeys: 0,
        pushDevices: 0,
        sessions: 1,
      },
    })),
    deleteAccount: jest.fn(async () => undefined),
    // Foto de perfil (ADR 0022): desligada por padrão nos testes (só iniciais).
    getProfilePhotoCapabilities: jest.fn(async () => ({
      enabled: false,
      maxUploadBytes: 5 * 1024 * 1024,
      outputSize: 256,
      acceptedTypes: ["image/jpeg", "image/png", "image/webp"],
    })),
    deleteProfilePhoto: jest.fn(async () => undefined),
    downloadProfilePhoto: jest.fn(async () => ({ status: 404 })),
    uploadProfilePhoto: jest.fn(async () => ({
      version: "versaoSintetica000001",
      updatedAt: "2026-12-26T12:00:00.000Z",
    })),
    // Missão 05.03: foto e exclusão do grupo.
    downloadGroupPhoto: jest.fn(async () => ({ status: 404 })),
    uploadGroupPhoto: jest.fn(async () => ({
      version: "versaoGrupoSintetica01",
      updatedAt: "2026-12-29T12:00:00.000Z",
    })),
    deleteGroupPhoto: jest.fn(async () => undefined),
    getGroupDeletionPreview: jest.fn(async () => ({
      memberCount: 1,
      pendingInvitations: 0,
      active: { alerts: 0, checkins: 0, journeys: 0 },
      canDelete: true,
    })),
    deleteGroup: jest.fn(async () => undefined),
    createInvitation: jest.fn(),
    listGroupInvitations: jest.fn(),
    revokeInvitation: jest.fn(),
    listMyInvitations: jest.fn(async () => []),
    acceptInvitation: jest.fn(),
    rejectInvitation: jest.fn(),
    createAlert: jest.fn(),
    listAlerts: jest.fn(async () => []),
    getAlert: jest.fn(),
    resolveAlert: jest.fn(),
    cancelAlert: jest.fn(),
    listAcknowledgements: jest.fn(async () => []),
    setAcknowledgement: jest.fn(async () => ({
      user: { id: "user-1", name: "Felipe" },
      type: "SEEN" as const,
      updatedAt: "2026-09-11T20:31:00.000Z",
    })),
    startLiveLocation: jest.fn(async () => ({
      sessionId: "session-1",
      status: "ACTIVE" as const,
      startedAt: "2026-09-11T20:30:00.000Z",
      stoppedAt: null,
    })),
    sendLiveLocation: jest.fn(async () => ({
      sessionId: "session-1",
      point: {
        latitude: -23,
        longitude: -46,
        accuracy: 12,
        altitude: null,
        heading: null,
        speed: null,
        capturedAt: "2026-09-11T20:30:00.000Z",
        receivedAt: "2026-09-11T20:30:00.000Z",
      },
    })),
    stopLiveLocation: jest.fn(async () => ({
      status: "STOPPED" as const,
      sessionId: "session-1",
      startedAt: "2026-09-11T20:30:00.000Z",
      stoppedAt: "2026-09-11T20:35:00.000Z",
      latest: null,
    })),
    getLiveLocation: jest.fn(async () => ({
      status: "INACTIVE" as const,
      sessionId: null,
      startedAt: null,
      stoppedAt: null,
      latest: null,
    })),
    getLiveLocationHistory: jest.fn(async () => ({ sessionId: null, points: [] })),
    // ADR 0020: por padrão a API "não oferece" o recurso (como uma API antiga):
    // a seção some e nada é coletado. Os testes do recurso sobrescrevem.
    startDeviceStatus: jest.fn(async () => {
      throw new ApiError("NOT_FOUND", "Rota não encontrada.", 404);
    }),
    sendDeviceStatus: jest.fn(async () => {
      throw new ApiError("NOT_FOUND", "Rota não encontrada.", 404);
    }),
    stopDeviceStatus: jest.fn(async () => ({ changed: false })),
    stopDeviceStatusForThisDevice: jest.fn(async () => ({ stopped: 0 })),
    revokeDeviceStatusShares: jest.fn(async (input: { shareIds: string[] }) => ({
      stopped: input.shareIds.length,
      results: input.shareIds.map((shareId) => ({ shareId, outcome: "STOPPED" as const })),
    })),
    getDeviceStatus: jest.fn(async () => {
      throw new ApiError("NOT_FOUND", "Rota não encontrada.", 404);
    }),
    createCheckin: jest.fn(),
    listMyCheckins: jest.fn(async () => []),
    getCheckin: jest.fn(),
    listGroupCheckins: jest.fn(async () => []),
    confirmCheckinSafe: jest.fn(),
    cancelCheckin: jest.fn(),
    createJourney: jest.fn(),
    listMyJourneys: jest.fn(async () => []),
    getJourney: jest.fn(),
    listGroupJourneys: jest.fn(async () => []),
    arriveJourney: jest.fn(),
    cancelJourney: jest.fn(),
    getJourneyCapabilities: jest.fn(async () => ({ multiGroup: false, maxGroups: 1 })),
    removeJourneyGroup: jest.fn(),
    startJourneyLiveLocation: jest.fn(async () => ({
      sessionId: "journey-session-1",
      status: "ACTIVE" as const,
      startedAt: "2026-09-11T20:30:00.000Z",
      stoppedAt: null,
    })),
    sendJourneyLiveLocation: jest.fn(async () => ({
      sessionId: "journey-session-1",
      point: {
        latitude: -23,
        longitude: -46,
        accuracy: 12,
        altitude: null,
        heading: null,
        speed: null,
        capturedAt: "2026-09-11T20:30:00.000Z",
        receivedAt: "2026-09-11T20:30:00.000Z",
      },
    })),
    stopJourneyLiveLocation: jest.fn(async () => ({
      status: "STOPPED" as const,
      sessionId: "journey-session-1",
      startedAt: "2026-09-11T20:30:00.000Z",
      stoppedAt: "2026-09-11T20:35:00.000Z",
      latest: null,
    })),
    getJourneyLiveLocation: jest.fn(async () => ({
      status: "INACTIVE" as const,
      sessionId: null,
      startedAt: null,
      stoppedAt: null,
      latest: null,
    })),
    getJourneyLiveLocationHistory: jest.fn(async () => ({ sessionId: null, points: [] })),
    getJourneyRoute: jest.fn(async () => ({
      segments: [],
      start: null,
      distanceMeters: 0,
      gaps: 0,
      pointCount: 0,
      truncated: false,
    })),
    listSafePlaces: jest.fn(async () => []),
    getSafePlace: jest.fn(),
    createSafePlace: jest.fn(),
    updateSafePlace: jest.fn(),
    deleteSafePlace: jest.fn(async () => undefined),
    registerPushDevice: jest.fn(async () => ({
      id: "device-1",
      platform: "IOS" as const,
      deviceId: "11111111-1111-4111-8111-111111111111",
      isActive: true,
      updatedAt: "2026-09-11T20:00:00.000Z",
    })),
    unregisterPushDevice: jest.fn(async () => undefined),
    ...overrides,
  };
  return api as unknown as jest.Mocked<ApiClient>;
}

export function createMockNav(): jest.Mocked<Nav> {
  return {
    navigate: jest.fn(),
    replace: jest.fn(),
    goBack: jest.fn(),
    reset: jest.fn(),
  };
}

/** Alerta sintético (coordenadas fictícias, nunca localização real). */
export function makeAlert(overrides: Partial<EmergencyAlert> = {}): EmergencyAlert {
  return {
    id: "alert-1",
    groupId: "group-1",
    groupName: "Família",
    status: "ACTIVE",
    createdBy: { id: testUser.id, name: testUser.name },
    activatedAt: "2026-09-11T20:30:00.000Z",
    resolvedAt: null,
    cancelledAt: null,
    location: {
      latitude: -23,
      longitude: -46,
      accuracy: 15,
      capturedAt: "2026-09-11T20:30:00.000Z",
    },
    ...overrides,
  };
}

interface RenderWithAuthOptions {
  api: ApiClient;
  user?: AuthUser | null;
  realtime?: RealtimeContextValue | null;
}

/** Valor de AuthContext para testes (autenticado por padrão). */
export function createAuthValue(
  api: ApiClient,
  overrides: Partial<AuthContextValue> = {},
): AuthContextValue {
  return {
    status: "authenticated",
    user: testUser,
    sessionPersistent: true,
    api,
    getAccessToken: () => "access-token-de-teste",
    refreshAccessToken: jest.fn(async () => "access-token-renovado"),
    accessTokenVersion: 1,
    signIn: jest.fn(),
    signUp: jest.fn(),
    signOut: jest.fn(),
    profileSetupPending: false,
    dismissProfileSetup: jest.fn(),
    ...overrides,
  };
}

/** RealtimeContext controlável nos testes: `emit` dispara eventos aos assinantes. */
export function createMockRealtime(
  overrides: Partial<RealtimeContextValue> = {},
): RealtimeContextValue & { emit: (event: RealtimeEvent) => void } {
  const listeners = new Set<(event: RealtimeEvent) => void>();
  return {
    state: "CONNECTED",
    resyncVersion: 0,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (event) => {
      for (const listener of listeners) listener(event);
    },
    ...overrides,
  };
}

/** Renderiza a tela dentro de um AuthContext de teste (RNTL v14: assíncrono). */
export function renderWithAuth(
  ui: React.ReactElement,
  { api, user = testUser, realtime = null }: RenderWithAuthOptions,
): Promise<RenderResult> {
  const value = createAuthValue(api, { user });
  return render(
    <AuthContext.Provider value={value}>
      <RealtimeContext.Provider value={realtime}>{ui}</RealtimeContext.Provider>
    </AuthContext.Provider>,
  );
}
