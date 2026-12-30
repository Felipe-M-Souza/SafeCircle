import { API_BASE_URL } from "../config";
import { accessTokenIdentity } from "./jwt";
import { noteServerDate } from "./server-clock";
import {
  photoTransport,
  PhotoTransportError,
  type DownloadResult,
} from "../profile-photo/photo-transport";

/**
 * Cliente HTTP centralizado (README §17).
 * Responsável por base URL, JSON, Authorization Bearer, tratamento de erros
 * padronizado e renovação automática (single-flight) em 401.
 */

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export interface PublicUser extends AuthUser {
  createdAt: string;
  /**
   * Foto de perfil (ADR 0022): versão e data, nunca a imagem. `null` = sem
   * foto; ausente = API anterior ao recurso.
   */
  profilePhoto?: ProfilePhotoSummary | null;
}

// --- Foto de perfil (ADR 0022) ---
export interface ProfilePhotoSummary {
  version: string;
  updatedAt: string;
}

export interface ProfilePhotoCapabilities {
  enabled: boolean;
  maxUploadBytes: number;
  outputSize: number;
  acceptedTypes: string[];
}

/** Pré-condição do envio: substituir a versão conhecida, ou criar a primeira. */
export type ProfilePhotoPrecondition = { replace: string } | "create";

export interface AuthResponse {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
}

// --- Exclusão de conta (Phase 12) ---
export interface AccountDeletionBlockers {
  groupsWithOtherMembers: Array<{ groupId: string; name: string; memberCount: number }>;
  activeAlerts: string[];
  activeCheckins: string[];
  activeJourneys: string[];
}

export interface AccountDeletionPreview {
  canDelete: boolean;
  blockers: AccountDeletionBlockers;
  impact: {
    soleMemberGroups: Array<{ groupId: string; name: string }>;
    membershipsLeft: number;
    alerts: number;
    checkins: number;
    journeys: number;
    /** Locais Seguros (v1) — excluídos junto com a conta. */
    safePlaces?: number;
    pushDevices: number;
    sessions: number;
  };
}

// --- Status de bateria e conectividade (ADR 0020) ---
export type DeviceStatusActivityKind = "alert" | "journey";
export type DeviceChargingState = "CHARGING" | "FULL" | "NOT_CHARGING" | "UNKNOWN";
export type DeviceStatusState = "UNAVAILABLE" | "RECENT" | "STALE" | "STOPPED";
export type BatteryBand = "NORMAL" | "LOW" | "CRITICAL";

/** Resposta da ativação: parâmetros vêm do servidor (fonte de verdade). */
export interface DeviceStatusStart {
  shareId: string;
  lastSequence: number;
  serverNow: string;
  params: {
    updateIntervalSeconds: number;
    minIntervalSeconds: number;
    staleAfterSeconds: number;
    maxSampleAgeSeconds: number;
  };
}

export interface DeviceStatusSampleInput {
  shareId: string;
  sequence: number;
  batteryLevel: number | null;
  chargingState: DeviceChargingState;
  capturedAt: string;
}

export interface DeviceStatusSampleResult {
  result: "ACCEPTED" | "DUPLICATE" | "TOO_OLD";
  receivedAt: string | null;
  serverNow: string;
}

export interface DeviceStatusView {
  status: DeviceStatusState;
  /** Em STALE é o último valor INFORMADO, nunca o nível atual comprovado. */
  battery: {
    level: number | null;
    band: BatteryBand | null;
    chargingState: DeviceChargingState;
  } | null;
  lastCommunicationAt: string | null;
  lastLocationAt: string | null;
  serverNow: string;
  params: { staleAfterSeconds: number; lowBatteryPercent: number; criticalBatteryPercent: number };
  viewer: {
    isOwner: boolean;
    shareId: string | null;
    lastSequence: number | null;
    otherSourceActive: boolean;
  };
}

function deviceStatusPath(kind: DeviceStatusActivityKind, id: string): string {
  return `${kind === "alert" ? "/alerts" : "/journeys"}/${id}/device-status`;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  /** Correlação com os logs do servidor (Phase 9). */
  readonly requestId?: string;
  /** Só em falhas internas (500): vira o "código de suporte" na interface. */
  readonly errorId?: string;

  constructor(
    code: string,
    message: string,
    status: number,
    correlation: { requestId?: string; errorId?: string } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    if (correlation.requestId) this.requestId = correlation.requestId;
    if (correlation.errorId) this.errorId = correlation.errorId;
  }

  /**
   * Código curto que o usuário pode informar ao suporte. Preferimos o
   * `errorId` (identifica a falha exata); sem ele, o `requestId` já permite
   * achar a requisição no log.
   */
  get supportCode(): string | undefined {
    return this.errorId ?? this.requestId;
  }
}

export interface AuthBridge {
  getAccessToken(): string | null;
  /** Renova o access token (single-flight). Retorna o novo token ou null. */
  refreshAccessToken(): Promise<string | null>;
}

async function parse<T>(response: Response): Promise<T> {
  const text = await response.text();
  const data = text ? JSON.parse(text) : undefined;

  if (!response.ok) {
    const code = (data && data.code) || "INTERNAL_ERROR";
    const message = (data && data.message) || "Erro na requisição.";
    // Correlação (Phase 9): aceita só strings curtas — o corpo é entrada externa.
    const short = (value: unknown): string | undefined =>
      typeof value === "string" && value.length > 0 && value.length <= 64 ? value : undefined;
    throw new ApiError(code, message, response.status, {
      requestId: short(data?.requestId) ?? short(response.headers.get("x-request-id")),
      errorId: short(data?.errorId),
    });
  }

  return data as T;
}

/**
 * O token renovado é da mesma conta do pedido original? Pedido feito sem token
 * não tem conta a preservar.
 */
function sameAccount(original: string | null, renewed: string): boolean {
  if (!original) return true;
  const before = accessTokenIdentity(original)?.sub ?? null;
  return before !== null && before === (accessTokenIdentity(renewed)?.sub ?? null);
}

async function doFetch<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    // Content-Type só quando existe corpo: POST sem payload (resolver/cancelar
    // alerta, iniciar localização) não pode anunciar um JSON que não envia.
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError("NETWORK", "Não foi possível conectar ao servidor.", 0);
  }
  // Relógio do servidor para os contadores (o backend é a autoridade de tempo).
  noteServerDate(response.headers?.get?.("date"));
  return parse<T>(response);
}

export type GroupRole = "OWNER" | "ADMIN" | "MEMBER";

/**
 * Quantos dos OUTROS membros podem receber notificações (issue #82): só o
 * agregado, nunca quem. Ausente em APIs anteriores ao recurso.
 */
export type NotificationReadiness = "NONE" | "SOME" | "ALL";

export interface GroupSummary {
  id: string;
  name: string;
  role: GroupRole;
  memberCount: number;
  createdAt: string;
  notificationReadiness?: NotificationReadiness;
  /** Missão 05.03: versão da foto do grupo (`null` = sem foto; ausente = API anterior). */
  photoVersion?: string | null;
}

/** O que a exclusão do grupo faria agora (só OWNER). */
export interface GroupDeletionPreview {
  /** Nome atual (API da missão 05.03 em diante). */
  name?: string;
  memberCount: number;
  pendingInvitations: number;
  active: { alerts: number; checkins: number; journeys: number };
  canDelete: boolean;
}

export interface GroupMember {
  id: string;
  name: string;
  role: GroupRole;
  joinedAt: string;
  /** ADR 0022: versão da foto (`null` = sem foto; ausente = API anterior). */
  profilePhotoVersion?: string | null;
}

export interface GroupInvitation {
  id: string;
  invitedEmail: string;
  status: string;
  expiresAt: string;
  createdAt: string;
}

export interface MyInvitation {
  id: string;
  group: { id: string; name: string };
  invitedBy: { name: string };
  expiresAt: string;
}

// --- Alerta de Emergência (Phase 3) ---

export type AlertStatus = "ACTIVE" | "RESOLVED" | "CANCELLED";

/** SOS discreto v1 (ADR 0018): como o alerta foi acionado. */
export type AlertActivationMode = "STANDARD" | "DISCREET";

/** Snapshot de localização devolvido pela API (somente a membros do grupo). */
export interface AlertLocation {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  capturedAt: string;
}

/** Snapshot opcional enviado na criação do alerta. */
export interface AlertLocationInput {
  latitude: number;
  longitude: number;
  accuracy?: number;
  capturedAt?: string;
}

export interface EmergencyAlert {
  id: string;
  groupId: string;
  groupName: string;
  status: AlertStatus;
  createdBy: { id: string; name: string };
  activatedAt: string;
  resolvedAt: string | null;
  cancelledAt: string | null;
  location: AlertLocation | null;
  /**
   * Só o criador recebe o modo; para os demais membros vem `null` (e APIs
   * anteriores ao SOS discreto não enviam o campo).
   */
  activationMode?: AlertActivationMode | null;
  /**
   * Escalonamento automático (ADR 0019), calculado pelo servidor. `null` ou
   * ausente quando o alerta não tem reforços programados (recurso desligado,
   * alerta antigo ou API anterior ao recurso).
   */
  escalation?: AlertEscalation | null;
  /**
   * Encaminhamento das notificações (issue #82). Só quem criou recebe; `null`
   * para os demais, para alertas antigos e ausente em APIs anteriores.
   * `FORWARDED` NÃO quer dizer que alguém viu.
   */
  notificationStatus?: AlertNotificationStatus | null;
}

export type AlertNotificationStatus =
  | "PENDING"
  | "NO_ELIGIBLE_RECIPIENTS"
  | "FORWARDED"
  | "FAILED"
  // O envio foi interrompido e não dá para confirmar se chegou ao serviço de push.
  | "UNCONFIRMED";

/**
 * Três níveis que nunca se confundem (ADR 0019): QUEUED = na fila de envio;
 * DISPATCHED = repassado ao serviço de notificações (não é entrega comprovada);
 * CONFIRMED = confirmação humana de um membro.
 */
export type AlertEscalationStatus =
  | "WAITING_CONFIRMATION"
  | "REINFORCEMENT_QUEUED"
  | "REINFORCEMENT_DISPATCHED"
  | "CONFIRMED"
  | "STOPPED"
  | "CLOSED";

export interface AlertEscalation {
  status: AlertEscalationStatus;
  /** Reforços na fila de envio (ainda podem sair). */
  reinforcementsQueued: number;
  /** Reforços repassados ao serviço de notificações — NÃO é entrega comprovada. */
  reinforcementsDispatched: number;
  lastDispatchedAt: string | null;
  confirmation: { user: { id: string; name: string }; confirmedAt: string } | null;
}

export interface CreateAlertInput {
  groupId: string;
  /** Opcional: a falta de GPS nunca impede o pedido de ajuda. */
  location?: AlertLocationInput | null;
  /** Omitido = STANDARD (compatível com a API anterior). */
  activationMode?: AlertActivationMode;
}

// --- Acknowledgements (Phase 5) ---

export type AcknowledgementType =
  "SEEN" | "ACKNOWLEDGED" | "GOING_TO_HELP" | "EMERGENCY_SERVICES_CONTACTED";

export interface AlertAcknowledgement {
  user: { id: string; name: string };
  type: AcknowledgementType;
  updatedAt: string;
  /**
   * ADR 0019: preenchido só na confirmação humana explícita. `null` = o
   * "visto" automático ao abrir. Ausente = API anterior ao recurso.
   */
  confirmedAt?: string | null;
}

// --- Localização ao vivo (Phase 6) ---

export type LiveLocationStatus = "ACTIVE" | "STOPPED" | "INACTIVE";

export interface LiveLocationPoint {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  altitude: number | null;
  heading: number | null;
  speed: number | null;
  capturedAt: string;
  receivedAt: string;
}

export interface LiveLocationSession {
  sessionId: string;
  status: "ACTIVE" | "STOPPED";
  startedAt: string;
  stoppedAt: string | null;
}

export interface LiveLocationState {
  status: LiveLocationStatus;
  sessionId: string | null;
  startedAt: string | null;
  stoppedAt: string | null;
  latest: LiveLocationPoint | null;
}

export interface LiveLocationHistory {
  sessionId: string | null;
  points: LiveLocationPoint[];
}

/** Ponto enviado pelo criador; `clientUpdateId` garante idempotência no retry. */
export interface LiveLocationUpdateInput {
  clientUpdateId: string;
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  altitude?: number | null;
  heading?: number | null;
  speed?: number | null;
  capturedAt: string;
}

// --- Check-in de Segurança (Phase 7) ---

export type CheckinStatus = "ACTIVE" | "SAFE" | "CANCELLED" | "OVERDUE";

export interface SafetyCheckin {
  id: string;
  groupId: string;
  groupName: string;
  user: { id: string; name: string };
  status: CheckinStatus;
  /** Prazo absoluto (UTC) — o servidor é o relógio autoritativo. */
  dueAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
  overdueAt: string | null;
  createdAt: string;
}

/**
 * Criação de check-in: o app envia só a DURAÇÃO; o servidor calcula `dueAt`
 * com o próprio relógio (RC, 2026-12-16). A resposta traz o `dueAt` absoluto.
 */
export interface CreateCheckinInput {
  groupId: string;
  /** Inteiro, 5..1440. */
  durationMinutes: number;
}

// --- Trajeto Seguro (Phase 8) ---

export type JourneyStatus = "ACTIVE" | "ARRIVED" | "CANCELLED" | "OVERDUE";

/** Origem do destino: nenhum, texto livre ou um Local Seguro (snapshot). */
export type JourneyDestinationKind = "NONE" | "TEXT" | "SAFE_PLACE";

/** Um grupo do trajeto, como a API o mostra para QUEM pede (ADR 0021). */
export interface JourneyGroupRef {
  id: string;
  name: string;
}

export interface SafeJourney {
  id: string;
  /** Grupo exibido: para o dono, o principal; para os demais, um grupo DELES. */
  groupId: string;
  groupName: string;
  /**
   * Trajeto multigrupos (ADR 0021): grupos com quem o trajeto está
   * compartilhado e que quem pede pode ver (dono: todos). Ausente em APIs
   * anteriores ao recurso — use `groupId`/`groupName`.
   */
  groups?: JourneyGroupRef[];
  /** Cancelado pela pessoa (`OWNER`) ou por ficar sem grupos (`NO_GROUPS`). */
  cancellationReason?: "OWNER" | "NO_GROUPS" | null;
  user: { id: string; name: string };
  status: JourneyStatus;
  destinationLabel: string | null;
  /**
   * Locais Seguros v1: tipo do destino e raio da área de chegada (snapshot do
   * Local Seguro no momento da criação). A API nunca devolve as coordenadas
   * do destino neste recurso.
   */
  destinationKind?: JourneyDestinationKind;
  destinationRadiusMeters?: number | null;
  /** Quando a pessoa entrou na área do destino — NÃO é confirmação de chegada. */
  destinationAreaEnteredAt?: string | null;
  /** Chegada prevista absoluta (UTC) — o servidor é o relógio autoritativo. */
  expectedArrivalAt: string;
  liveLocationEnabled: boolean;
  startedAt: string;
  arrivedAt: string | null;
  cancelledAt: string | null;
  overdueAt: string | null;
  /** Meio de transporte (Trajeto Seguro 2.0). Ausente em APIs anteriores. */
  transportMode?: JourneyTransportMode | null;
  createdAt: string;
}

/** Meios de transporte do Trajeto Seguro 2.0 (opcional, só apresentação). */
export const JOURNEY_TRANSPORT_MODES = [
  "CAR",
  "MOTORCYCLE",
  "WALK",
  "BICYCLE",
  "PUBLIC_TRANSPORT",
  "OTHER",
] as const;
export type JourneyTransportMode = (typeof JOURNEY_TRANSPORT_MODES)[number];

/** Ponto da rota percorrida (só posição e horário da captura). */
export interface JourneyRoutePoint {
  latitude: number;
  longitude: number;
  capturedAt: string;
}

/**
 * Rota realmente percorrida (Trajeto Seguro 2.0): trechos contínuos (nunca
 * ligados entre si), ponto de início e distância percorrida desde o início.
 */
export interface JourneyRoute {
  segments: JourneyRoutePoint[][];
  start: JourneyRoutePoint | null;
  distanceMeters: number;
  /** Interrupções sem dados: > 0 → a distância é aproximada. */
  gaps: number;
  pointCount: number;
  truncated: boolean;
}

/**
 * Criação de trajeto: o app envia só a DURAÇÃO; o servidor calcula
 * `expectedArrivalAt` com o próprio relógio (RC, 2026-12-16). A resposta traz o
 * `expectedArrivalAt` absoluto, que é a verdade usada depois da criação.
 */
export interface CreateJourneyInput {
  /** Um grupo (formato de sempre — aceito por qualquer versão da API). */
  groupId?: string;
  /** Dois ou mais grupos (ADR 0021; só quando a API anuncia o recurso). */
  groupIds?: string[];
  destinationLabel?: string;
  /** Local Seguro do próprio usuário (exclusivo com `destinationLabel`). */
  destinationSafePlaceId?: string;
  /** Inteiro, 10..1440. */
  durationMinutes: number;
  liveLocationEnabled?: boolean;
  /** Opcional; só enviado quando a pessoa escolhe (API antiga ignora). */
  transportMode?: JourneyTransportMode;
}

/** O que a API permite na criação de trajetos (ADR 0021). */
export interface JourneyCapabilities {
  multiGroup: boolean;
  maxGroups: number;
}

// --- Locais Seguros (v1) ---

/** Item da lista: sem coordenadas (a lista nunca precisa delas). */
export interface SafePlaceSummary {
  id: string;
  name: string;
  radiusMeters: number;
  createdAt: string;
  updatedAt: string;
}

/** Detalhe (só o dono): inclui o ponto, necessário para editar no mapa. */
export interface SafePlace extends SafePlaceSummary {
  latitude: number;
  longitude: number;
}

export interface SafePlaceInput {
  name: string;
  latitude: number;
  longitude: number;
  /** Inteiro, 50..1000 m. */
  radiusMeters: number;
}

// --- Notificações Push (Phase 4) ---

export type PushPlatform = "IOS" | "ANDROID";

export interface RegisterPushDeviceInput {
  /** Expo Push Token — nunca logar nem exibir. */
  token: string;
  platform: PushPlatform;
  /** UUID de instalação gerado pelo app. */
  deviceId: string;
}

/** Resposta do backend: o token nunca é devolvido. */
export interface PushDeviceView {
  id: string;
  platform: PushPlatform;
  deviceId: string;
  isActive: boolean;
  updatedAt: string;
}

interface AuthedOptions {
  headers?: Record<string, string>;
}

export function createApiClient(bridge?: AuthBridge) {
  /**
   * Requisição binária autenticada com o mesmo contrato de `authed`: em 401,
   * renova UMA vez e só repete pela mesma conta.
   */
  async function authedBinary<T extends { status: number }>(
    run: (authorization: Record<string, string>) => Promise<T>,
  ): Promise<T> {
    const token = bridge?.getAccessToken() ?? null;
    const header = (value: string | null): Record<string, string> =>
      value ? { Authorization: `Bearer ${value}` } : {};
    let result: T;
    try {
      result = await run(header(token));
    } catch (error) {
      if (error instanceof PhotoTransportError && error.reason === "aborted") throw error;
      throw new ApiError("NETWORK", "Não foi possível conectar ao servidor.", 0);
    }
    if (result.status === 401 && bridge) {
      const refreshed = await bridge.refreshAccessToken();
      if (refreshed && sameAccount(token, refreshed)) {
        try {
          result = await run(header(refreshed));
        } catch (error) {
          if (error instanceof PhotoTransportError && error.reason === "aborted") throw error;
          throw new ApiError("NETWORK", "Não foi possível conectar ao servidor.", 0);
        }
      }
    }
    return result;
  }

  async function authed<T>(
    method: string,
    path: string,
    body?: unknown,
    options: AuthedOptions = {},
    retry = true,
    renewedToken?: string,
  ): Promise<T> {
    const token = renewedToken ?? bridge?.getAccessToken() ?? null;
    try {
      return await doFetch<T>(path, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(options.headers ?? {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && retry && bridge) {
        const refreshed = await bridge.refreshAccessToken();
        // Só repete pela MESMA conta, com o token renovado: se outra conta
        // entrou enquanto renovava, o pedido antigo nunca sai em nome dela.
        if (refreshed && sameAccount(token, refreshed)) {
          return authed<T>(method, path, body, options, false, refreshed);
        }
      }
      throw error;
    }
  }

  return {
    register(input: { name: string; email: string; password: string }): Promise<AuthResponse> {
      return doFetch<AuthResponse>("/auth/register", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    login(input: { email: string; password: string }): Promise<AuthResponse> {
      return doFetch<AuthResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    refresh(refreshToken: string): Promise<TokenPair> {
      return doFetch<TokenPair>("/auth/refresh", {
        method: "POST",
        body: JSON.stringify({ refreshToken }),
      });
    },
    async logout(refreshToken: string): Promise<void> {
      await doFetch<void>("/auth/logout", {
        method: "POST",
        body: JSON.stringify({ refreshToken }),
      });
    },
    me(): Promise<PublicUser> {
      return authed<PublicUser>("GET", "/me");
    },

    // --- Exclusão de conta (Phase 12) ---
    getAccountDeletionPreview(): Promise<AccountDeletionPreview> {
      return authed<AccountDeletionPreview>("GET", "/me/account-deletion");
    },
    /** Irreversível; exige a senha atual. Depois disto nenhum token vale mais. */
    async deleteAccount(password: string): Promise<void> {
      // Sem retry por refresh: se a sessão morreu, a exclusão não deve se repetir.
      await authed<void>("POST", "/me/delete-account", { password }, {}, false);
    },

    // --- Grupos de Confiança (Phase 2) ---
    listGroups(): Promise<GroupSummary[]> {
      return authed<GroupSummary[]>("GET", "/groups");
    },
    createGroup(name: string): Promise<GroupSummary> {
      return authed<GroupSummary>("POST", "/groups", { name });
    },
    getGroup(groupId: string): Promise<GroupSummary> {
      return authed<GroupSummary>("GET", `/groups/${groupId}`);
    },
    updateGroup(groupId: string, name: string): Promise<GroupSummary> {
      return authed<GroupSummary>("PATCH", `/groups/${groupId}`, { name });
    },
    /** Missão 05.03: consequências da exclusão (só OWNER). */
    getGroupDeletionPreview(groupId: string): Promise<GroupDeletionPreview> {
      return authed<GroupDeletionPreview>("GET", `/groups/${groupId}/deletion-preview`);
    },
    /** Exclui o grupo. `confirmName`: o nome digitado pela pessoa. */
    async deleteGroup(groupId: string, confirmName: string): Promise<void> {
      await authed<void>("DELETE", `/groups/${groupId}`, { confirmName });
    },
    listMembers(groupId: string): Promise<GroupMember[]> {
      return authed<GroupMember[]>("GET", `/groups/${groupId}/members`);
    },
    leaveGroup(groupId: string): Promise<void> {
      return authed<void>("DELETE", `/groups/${groupId}/members/me`);
    },
    removeMember(groupId: string, userId: string): Promise<void> {
      return authed<void>("DELETE", `/groups/${groupId}/members/${userId}`);
    },
    changeMemberRole(
      groupId: string,
      userId: string,
      role: "ADMIN" | "MEMBER",
    ): Promise<GroupMember> {
      return authed<GroupMember>("PATCH", `/groups/${groupId}/members/${userId}/role`, { role });
    },
    /** Phase 12: o OWNER passa a propriedade a outro membro e vira ADMIN. */
    transferOwnership(groupId: string, userId: string): Promise<void> {
      return authed<void>("POST", `/groups/${groupId}/transfer-ownership`, { userId });
    },
    createInvitation(groupId: string, email: string): Promise<GroupInvitation> {
      return authed<GroupInvitation>("POST", `/groups/${groupId}/invitations`, { email });
    },
    listGroupInvitations(groupId: string): Promise<GroupInvitation[]> {
      return authed<GroupInvitation[]>("GET", `/groups/${groupId}/invitations`);
    },
    revokeInvitation(groupId: string, invitationId: string): Promise<void> {
      return authed<void>("DELETE", `/groups/${groupId}/invitations/${invitationId}`);
    },
    listMyInvitations(): Promise<MyInvitation[]> {
      return authed<MyInvitation[]>("GET", "/me/group-invitations");
    },
    acceptInvitation(invitationId: string): Promise<{ groupId: string }> {
      return authed<{ groupId: string }>("POST", `/me/group-invitations/${invitationId}/accept`);
    },
    rejectInvitation(invitationId: string): Promise<void> {
      return authed<void>("POST", `/me/group-invitations/${invitationId}/reject`);
    },

    // --- Alerta de Emergência (Phase 3) ---
    /**
     * Cria um alerta. A `idempotencyKey` identifica a intenção de ativação:
     * o retry da mesma intenção deve reutilizar a mesma chave.
     */
    createAlert(input: CreateAlertInput, idempotencyKey: string): Promise<EmergencyAlert> {
      return authed<EmergencyAlert>("POST", "/alerts", input, {
        headers: { "Idempotency-Key": idempotencyKey },
      });
    },
    listAlerts(status: AlertStatus = "ACTIVE"): Promise<EmergencyAlert[]> {
      return authed<EmergencyAlert[]>("GET", `/alerts?status=${status}`);
    },
    getAlert(alertId: string): Promise<EmergencyAlert> {
      return authed<EmergencyAlert>("GET", `/alerts/${alertId}`);
    },
    resolveAlert(alertId: string): Promise<EmergencyAlert> {
      return authed<EmergencyAlert>("POST", `/alerts/${alertId}/resolve`);
    },
    cancelAlert(alertId: string): Promise<EmergencyAlert> {
      return authed<EmergencyAlert>("POST", `/alerts/${alertId}/cancel`);
    },

    // --- Acknowledgements (Phase 5) ---
    listAcknowledgements(alertId: string): Promise<AlertAcknowledgement[]> {
      return authed<AlertAcknowledgement[]>("GET", `/alerts/${alertId}/acknowledgements`);
    },
    /**
     * `explicit`: a pessoa tocou no botão. O "visto" automático ao abrir a tela
     * não envia o campo e, por isso, não conta como confirmação (ADR 0019).
     */
    setAcknowledgement(
      alertId: string,
      type: AcknowledgementType,
      explicit = false,
    ): Promise<AlertAcknowledgement> {
      return authed<AlertAcknowledgement>(
        "PUT",
        `/alerts/${alertId}/acknowledgement`,
        explicit ? { type, explicit: true } : { type },
      );
    },

    // --- Localização ao vivo (Phase 6) ---
    startLiveLocation(alertId: string): Promise<LiveLocationSession> {
      return authed<LiveLocationSession>("POST", `/alerts/${alertId}/live-location/start`);
    },
    sendLiveLocation(
      alertId: string,
      input: LiveLocationUpdateInput,
    ): Promise<{ sessionId: string; point: LiveLocationPoint }> {
      return authed("POST", `/alerts/${alertId}/live-location`, input);
    },
    stopLiveLocation(alertId: string): Promise<LiveLocationState> {
      return authed<LiveLocationState>("POST", `/alerts/${alertId}/live-location/stop`);
    },
    getLiveLocation(alertId: string): Promise<LiveLocationState> {
      return authed<LiveLocationState>("GET", `/alerts/${alertId}/live-location`);
    },
    getLiveLocationHistory(alertId: string): Promise<LiveLocationHistory> {
      return authed<LiveLocationHistory>("GET", `/alerts/${alertId}/live-location/history`);
    },

    // --- Check-in de Segurança (Phase 7) ---
    createCheckin(input: CreateCheckinInput, idempotencyKey: string): Promise<SafetyCheckin> {
      return authed<SafetyCheckin>("POST", "/checkins", input, {
        headers: { "Idempotency-Key": idempotencyKey },
      });
    },
    listMyCheckins(status?: CheckinStatus): Promise<SafetyCheckin[]> {
      return authed<SafetyCheckin[]>("GET", status ? `/checkins?status=${status}` : "/checkins");
    },
    getCheckin(checkinId: string): Promise<SafetyCheckin> {
      return authed<SafetyCheckin>("GET", `/checkins/${checkinId}`);
    },
    listGroupCheckins(groupId: string): Promise<SafetyCheckin[]> {
      return authed<SafetyCheckin[]>("GET", `/groups/${groupId}/checkins`);
    },
    confirmCheckinSafe(checkinId: string): Promise<SafetyCheckin> {
      return authed<SafetyCheckin>("POST", `/checkins/${checkinId}/safe`);
    },
    cancelCheckin(checkinId: string): Promise<SafetyCheckin> {
      return authed<SafetyCheckin>("POST", `/checkins/${checkinId}/cancel`);
    },

    // --- Trajeto Seguro (Phase 8) ---
    createJourney(input: CreateJourneyInput, idempotencyKey: string): Promise<SafeJourney> {
      return authed<SafeJourney>("POST", "/journeys", input, {
        headers: { "Idempotency-Key": idempotencyKey },
      });
    },
    listMyJourneys(status?: JourneyStatus): Promise<SafeJourney[]> {
      return authed<SafeJourney[]>("GET", status ? `/journeys?status=${status}` : "/journeys");
    },
    getJourney(journeyId: string): Promise<SafeJourney> {
      return authed<SafeJourney>("GET", `/journeys/${journeyId}`);
    },
    listGroupJourneys(groupId: string): Promise<SafeJourney[]> {
      return authed<SafeJourney[]>("GET", `/groups/${groupId}/journeys`);
    },
    arriveJourney(journeyId: string): Promise<SafeJourney> {
      return authed<SafeJourney>("POST", `/journeys/${journeyId}/arrive`);
    },
    cancelJourney(journeyId: string): Promise<SafeJourney> {
      return authed<SafeJourney>("POST", `/journeys/${journeyId}/cancel`);
    },
    /** ADR 0021. API sem o recurso → 404 (o app segue com um grupo só). */
    getJourneyCapabilities(): Promise<JourneyCapabilities> {
      return authed<JourneyCapabilities>("GET", "/journeys/capabilities");
    },
    /** ADR 0021: o dono para de compartilhar o trajeto com UM grupo. */
    removeJourneyGroup(journeyId: string, groupId: string): Promise<SafeJourney> {
      return authed<SafeJourney>("DELETE", `/journeys/${journeyId}/groups/${groupId}`);
    },
    startJourneyLiveLocation(journeyId: string): Promise<LiveLocationSession> {
      return authed<LiveLocationSession>("POST", `/journeys/${journeyId}/live-location/start`);
    },
    sendJourneyLiveLocation(
      journeyId: string,
      input: LiveLocationUpdateInput,
    ): Promise<{ sessionId: string; point: LiveLocationPoint }> {
      return authed("POST", `/journeys/${journeyId}/live-location`, input);
    },
    stopJourneyLiveLocation(journeyId: string): Promise<LiveLocationState> {
      return authed<LiveLocationState>("POST", `/journeys/${journeyId}/live-location/stop`);
    },
    getJourneyLiveLocation(journeyId: string): Promise<LiveLocationState> {
      return authed<LiveLocationState>("GET", `/journeys/${journeyId}/live-location`);
    },
    getJourneyLiveLocationHistory(journeyId: string): Promise<LiveLocationHistory> {
      return authed<LiveLocationHistory>("GET", `/journeys/${journeyId}/live-location/history`);
    },
    /** Trajeto Seguro 2.0. API anterior → 404 (o app volta à trilha recente). */
    getJourneyRoute(journeyId: string): Promise<JourneyRoute> {
      return authed<JourneyRoute>("GET", `/journeys/${journeyId}/live-location/route`);
    },

    // --- Status de bateria e conectividade (ADR 0020) ---
    /**
     * Ativa. Com `restoreShareId`, só RESTAURA esse compartilhamento se ainda
     * estiver ativo nesta sessão (retomada automática) — nunca cria; senão 409
     * `DEVICE_STATUS_NOT_RESTORABLE`.
     */
    startDeviceStatus(
      kind: DeviceStatusActivityKind,
      id: string,
      replaceOtherSource = false,
      restoreShareId?: string,
    ): Promise<DeviceStatusStart> {
      return authed<DeviceStatusStart>(
        "POST",
        `${deviceStatusPath(kind, id)}/start`,
        restoreShareId !== undefined
          ? { restoreShareId }
          : replaceOtherSource
            ? { replaceOtherSource: true }
            : {},
      );
    },
    sendDeviceStatus(
      kind: DeviceStatusActivityKind,
      id: string,
      input: DeviceStatusSampleInput,
    ): Promise<DeviceStatusSampleResult> {
      return authed<DeviceStatusSampleResult>("PUT", deviceStatusPath(kind, id), input);
    },
    stopDeviceStatus(
      kind: DeviceStatusActivityKind,
      id: string,
      shareId?: string,
    ): Promise<{ changed: boolean }> {
      return authed<{ changed: boolean }>(
        "POST",
        `${deviceStatusPath(kind, id)}/stop`,
        shareId ? { shareId } : {},
      );
    },
    /** Revoga todos os compartilhamentos cuja origem é esta sessão (este aparelho). */
    stopDeviceStatusForThisDevice(
      input: { sourceSessionId?: string; startedBefore?: string; ownerUserId?: string } = {},
    ): Promise<{ stopped: number }> {
      return authed<{ stopped: number }>("POST", "/me/device-status/stop", input);
    },
    /**
     * Revogação por compartilhamento (reenvio do registro durável): desfecho
     * autoritativo por item, sem depender de acesso ao grupo.
     */
    revokeDeviceStatusShares(input: { shareIds: string[]; ownerUserId: string }): Promise<{
      stopped: number;
      results: Array<{ shareId: string; outcome: "STOPPED" | "ALREADY_INACTIVE" | "NOT_FOUND" }>;
    }> {
      return authed("POST", "/me/device-status/stop", input);
    },
    getDeviceStatus(kind: DeviceStatusActivityKind, id: string): Promise<DeviceStatusView> {
      return authed<DeviceStatusView>("GET", deviceStatusPath(kind, id));
    },

    // --- Locais Seguros (v1) ---
    listSafePlaces(): Promise<SafePlaceSummary[]> {
      return authed<SafePlaceSummary[]>("GET", "/safe-places");
    },
    getSafePlace(safePlaceId: string): Promise<SafePlace> {
      return authed<SafePlace>("GET", `/safe-places/${safePlaceId}`);
    },
    createSafePlace(input: SafePlaceInput): Promise<SafePlace> {
      return authed<SafePlace>("POST", "/safe-places", input);
    },
    updateSafePlace(safePlaceId: string, input: Partial<SafePlaceInput>): Promise<SafePlace> {
      return authed<SafePlace>("PATCH", `/safe-places/${safePlaceId}`, input);
    },
    deleteSafePlace(safePlaceId: string): Promise<void> {
      return authed<void>("DELETE", `/safe-places/${safePlaceId}`);
    },

    // --- Foto de perfil (ADR 0022) ---
    /** API anterior ao recurso → 404: o app trata como desligado. */
    getProfilePhotoCapabilities(): Promise<ProfilePhotoCapabilities> {
      return authed<ProfilePhotoCapabilities>("GET", "/me/profile-photo/capabilities");
    },
    /** Remove a própria foto; com `version`, só se ainda for aquela (412 se mudou). */
    async deleteProfilePhoto(version?: string | null): Promise<void> {
      await authed<void>(
        "DELETE",
        "/me/profile-photo",
        undefined,
        version ? { headers: { "If-Match": `"${version}"` } } : {},
      );
    },
    /**
     * Baixa a foto de alguém (o servidor decide se quem pede pode ver). Com
     * `knownVersion`, responde 304 quando nada mudou — sem baixar de novo.
     */
    downloadProfilePhoto(
      userId: string,
      knownVersion: string | null,
      signal?: AbortSignal,
    ): Promise<DownloadResult> {
      return authedBinary((authorization) =>
        photoTransport().download({
          url: `${API_BASE_URL}/users/${encodeURIComponent(userId)}/profile-photo`,
          headers: {
            ...authorization,
            ...(knownVersion ? { "If-None-Match": `"${knownVersion}"` } : {}),
          },
          signal,
        }),
      );
    },
    /** Envia a própria foto (bytes JPEG já reduzidos no aparelho). */
    async uploadProfilePhoto(
      body: Uint8Array,
      precondition: ProfilePhotoPrecondition,
      options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
    ): Promise<ProfilePhotoSummary> {
      const result = await authedBinary((authorization) =>
        photoTransport().upload({
          url: `${API_BASE_URL}/me/profile-photo`,
          headers: {
            ...authorization,
            "Content-Type": "image/jpeg",
            ...(precondition === "create"
              ? { "If-None-Match": "*" }
              : { "If-Match": `"${precondition.replace}"` }),
          },
          body,
          onProgress: options.onProgress,
          signal: options.signal,
        }),
      );
      if (result.status >= 200 && result.status < 300) {
        const summary = (result.body as { profilePhoto?: ProfilePhotoSummary })?.profilePhoto;
        if (summary && typeof summary.version === "string") return summary;
        throw new ApiError("INTERNAL_ERROR", "Resposta inesperada.", result.status);
      }
      const code = (result.body as { code?: string } | undefined)?.code ?? "INTERNAL_ERROR";
      throw new ApiError(code, "Falha ao enviar a foto.", result.status);
    },

    // --- Foto do grupo (missão 05.03) — mesma infraestrutura da foto de perfil ---
    downloadGroupPhoto(
      groupId: string,
      knownVersion: string | null,
      signal?: AbortSignal,
    ): Promise<DownloadResult> {
      return authedBinary((authorization) =>
        photoTransport().download({
          url: `${API_BASE_URL}/groups/${encodeURIComponent(groupId)}/photo`,
          headers: {
            ...authorization,
            ...(knownVersion ? { "If-None-Match": `"${knownVersion}"` } : {}),
          },
          signal,
        }),
      );
    },
    async uploadGroupPhoto(
      groupId: string,
      body: Uint8Array,
      precondition: ProfilePhotoPrecondition,
      options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
    ): Promise<ProfilePhotoSummary> {
      const result = await authedBinary((authorization) =>
        photoTransport().upload({
          url: `${API_BASE_URL}/groups/${encodeURIComponent(groupId)}/photo`,
          headers: {
            ...authorization,
            "Content-Type": "image/jpeg",
            ...(precondition === "create"
              ? { "If-None-Match": "*" }
              : { "If-Match": `"${precondition.replace}"` }),
          },
          body,
          onProgress: options.onProgress,
          signal: options.signal,
        }),
      );
      if (result.status >= 200 && result.status < 300) {
        const summary = (result.body as { photo?: ProfilePhotoSummary })?.photo;
        if (summary && typeof summary.version === "string") return summary;
        throw new ApiError("INTERNAL_ERROR", "Resposta inesperada.", result.status);
      }
      const code = (result.body as { code?: string } | undefined)?.code ?? "INTERNAL_ERROR";
      throw new ApiError(code, "Falha ao enviar a foto.", result.status);
    },
    async deleteGroupPhoto(groupId: string, version?: string | null): Promise<void> {
      await authed<void>(
        "DELETE",
        `/groups/${groupId}/photo`,
        undefined,
        version ? { headers: { "If-Match": `"${version}"` } } : {},
      );
    },

    // --- Notificações Push (Phase 4) ---
    registerPushDevice(input: RegisterPushDeviceInput): Promise<PushDeviceView> {
      return authed<PushDeviceView>("POST", "/me/push-devices", input);
    },
    unregisterPushDevice(deviceId: string): Promise<void> {
      return authed<void>("DELETE", `/me/push-devices/${deviceId}`);
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
