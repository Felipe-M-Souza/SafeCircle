import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Schema Drizzle do SafeCircle.
 *
 * Phase 1 — Autenticação: introduz `users` e `auth_sessions`.
 * Phase 2 — Grupos de Confiança: introduz `trusted_groups`, `group_memberships`
 * e `group_invitations`.
 * Phase 3 — Alerta de Emergência: introduz `emergency_alerts`, `alert_locations`
 * e `idempotency_keys`.
 * Phase 4 — Notificações Push: introduz `push_devices`.
 * Phase 5 — Tempo Real: introduz `alert_acknowledgements`.
 * Phase 6 — Localização ao Vivo: introduz `alert_location_sessions` e
 * `alert_location_updates` (a `alert_locations` da Phase 3 segue sendo a
 * localização pontual da ativação).
 * Phase 7 — Check-in de Segurança: introduz `safety_checkins`.
 * Locais Seguros v1 (ADR 0017): introduz `safe_places` e o snapshot do destino
 * em `safe_journeys`.
 * Identificadores internos permanecem em inglês por consistência técnica.
 */

export const users = pgTable(
  "users",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text("name").notNull(),
    // E-mail é normalizado (trim + lowercase) na camada de aplicação antes de persistir.
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("users_email_unique").on(table.email)],
);

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Somente o hash (SHA-256) do refresh token é armazenado — nunca o token em texto puro.
    refreshTokenHash: text("refresh_token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // Phase 11: último uso (atualizado com folga, não a cada requisição) e o
    // motivo da revogação — conjunto controlado em `auth.service.ts`.
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
  },
  (table) => [
    uniqueIndex("auth_sessions_refresh_token_hash_unique").on(table.refreshTokenHash),
    index("auth_sessions_user_id_idx").on(table.userId),
    // Sessões ativas por usuário (limite e listagem) e retenção.
    index("auth_sessions_user_revoked_expires_idx").on(
      table.userId,
      table.revokedAt,
      table.expiresAt,
    ),
  ],
);

/**
 * Histórico de refresh tokens já rotacionados (Phase 11).
 *
 * Guarda **apenas o hash** dos tokens antigos de cada sessão, por tempo
 * limitado. Serve a um único propósito: se um token já rotacionado reaparecer,
 * alguém está reutilizando uma credencial que deveria ter morrido — sinal de
 * roubo ou replay. A sessão inteira é revogada nesse caso.
 */
export const authRefreshTokenHistory = pgTable(
  "auth_refresh_token_history",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => authSessions.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }).notNull().defaultNow(),
    // Depois disso o hash é apagado: não guardamos credencial morta para sempre.
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("auth_refresh_token_history_token_hash_unique").on(table.tokenHash),
    index("auth_refresh_token_history_session_id_idx").on(table.sessionId),
    index("auth_refresh_token_history_expires_at_idx").on(table.expiresAt),
  ],
);

// ------------------------------------------------------------------
// Phase 2 — Grupos de Confiança
// ------------------------------------------------------------------

export const groupRole = pgEnum("group_role", ["OWNER", "ADMIN", "MEMBER"]);
export const invitationStatus = pgEnum("invitation_status", [
  "PENDING",
  "ACCEPTED",
  "REJECTED",
  "REVOKED",
  "EXPIRED",
]);

export const trustedGroups = pgTable("trusted_groups", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const groupMemberships = pgTable(
  "group_memberships",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    groupId: uuid("group_id")
      .notNull()
      .references(() => trustedGroups.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: groupRole("role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Um usuário não pode ter duas memberships no mesmo grupo.
    uniqueIndex("group_memberships_group_user_unique").on(table.groupId, table.userId),
    // Exatamente um OWNER por grupo (garantido no PostgreSQL).
    uniqueIndex("group_memberships_single_owner_unique")
      .on(table.groupId)
      .where(sql`${table.role} = 'OWNER'`),
    index("group_memberships_user_id_idx").on(table.userId),
    index("group_memberships_group_id_idx").on(table.groupId),
  ],
);

export const groupInvitations = pgTable(
  "group_invitations",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    groupId: uuid("group_id")
      .notNull()
      .references(() => trustedGroups.id, { onDelete: "cascade" }),
    invitedByUserId: uuid("invited_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // E-mail normalizado (trim + lowercase) do convidado.
    invitedEmail: text("invited_email").notNull(),
    status: invitationStatus("status").notNull().default("PENDING"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    // No máximo um convite PENDING por (grupo, e-mail).
    uniqueIndex("group_invitations_group_email_pending_unique")
      .on(table.groupId, table.invitedEmail)
      .where(sql`${table.status} = 'PENDING'`),
    index("group_invitations_group_id_idx").on(table.groupId),
    index("group_invitations_invited_email_idx").on(table.invitedEmail),
  ],
);

// ------------------------------------------------------------------
// Phase 3 — Alerta de Emergência
// ------------------------------------------------------------------

export const alertStatus = pgEnum("alert_status", ["ACTIVE", "RESOLVED", "CANCELLED"]);

/**
 * SOS discreto v1 (ADR 0018): COMO o alerta foi acionado. É o mesmo alerta,
 * com as mesmas regras; só muda a apresentação no aparelho de quem pediu ajuda.
 * Registros anteriores à coluna valem como STANDARD (default da migration).
 */
export const alertActivationMode = pgEnum("alert_activation_mode", ["STANDARD", "DISCREET"]);

export const emergencyAlerts = pgTable(
  "emergency_alerts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    groupId: uuid("group_id")
      .notNull()
      .references(() => trustedGroups.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: alertStatus("status").notNull().default("ACTIVE"),
    activationMode: alertActivationMode("activation_mode").notNull().default("STANDARD"),
    activatedAt: timestamp("activated_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // No máximo um alerta ACTIVE por (usuário, grupo) — garantido no PostgreSQL.
    uniqueIndex("emergency_alerts_active_per_user_group_unique")
      .on(table.createdByUserId, table.groupId)
      .where(sql`${table.status} = 'ACTIVE'`),
    index("emergency_alerts_group_id_status_idx").on(table.groupId, table.status),
    index("emergency_alerts_created_by_user_id_idx").on(table.createdByUserId),
  ],
);

/**
 * Snapshot de localização capturado no início do alerta (Phase 3).
 * Dado sensível: só é exposto a membros do grupo e nunca aparece em logs.
 * Nesta fase existe no máximo um snapshot por alerta (sem tracking contínuo).
 */
export const alertLocations = pgTable(
  "alert_locations",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => emergencyAlerts.id, { onDelete: "cascade" }),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    accuracy: doublePrecision("accuracy"),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("alert_locations_alert_id_idx").on(table.alertId)],
);

/**
 * Idempotência persistente para operações críticas sujeitas a retry
 * (README §17). A chave é escopada por usuário + operação: a mesma chave
 * enviada por usuários diferentes não interfere entre si.
 */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Operação a que a chave se refere (ex.: "alerts.create").
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    // Hash do payload canônico: detecta reuso da mesma chave com dados diferentes.
    requestHash: text("request_hash").notNull(),
    // Recurso criado pela requisição original (ex.: id do alerta).
    resourceId: uuid("resource_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idempotency_keys_user_scope_key_unique").on(table.userId, table.scope, table.key),
  ],
);

// ------------------------------------------------------------------
// Phase 4 — Notificações Push
// ------------------------------------------------------------------

export const pushPlatform = pgEnum("push_platform", ["IOS", "ANDROID"]);

/**
 * Registro de push por instalação do app (Phase 4).
 *
 * - `token`: Expo Push Token — dado sensível, único e pertencente a um único
 *   usuário por vez (nunca devolvido pela API nem registrado em logs).
 * - `deviceId`: UUID de instalação gerado pelo próprio app (sem IMEI, MAC ou
 *   advertising ID); um registro por (usuário, instalação).
 * - `isActive`: tokens inválidos são desativados sem apagar o registro.
 */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    platform: pushPlatform("platform").notNull(),
    deviceId: uuid("device_id").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("push_devices_token_unique").on(table.token),
    uniqueIndex("push_devices_user_device_unique").on(table.userId, table.deviceId),
    index("push_devices_user_id_idx").on(table.userId),
  ],
);

// ------------------------------------------------------------------
// Phase 5 — Atualizações em Tempo Real (acknowledgements)
// ------------------------------------------------------------------

export const acknowledgementType = pgEnum("acknowledgement_type", [
  "SEEN",
  "ACKNOWLEDGED",
  "GOING_TO_HELP",
  "EMERGENCY_SERVICES_CONTACTED",
]);

/**
 * Estado declarado por um membro sobre um alerta (Phase 5).
 * Um usuário possui exatamente um estado atual por alerta (upsert). Não é
 * garantia real de socorro: representa apenas o que o membro declarou.
 */
export const alertAcknowledgements = pgTable(
  "alert_acknowledgements",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => emergencyAlerts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: acknowledgementType("type").notNull(),
    /**
     * Escalonamento de SOS (ADR 0019): quando o membro CONFIRMOU de forma
     * explícita (ESTOU INDO, ACIONEI EMERGÊNCIA ou o botão VI com `explicit`).
     * O "visto" automático ao abrir a tela NÃO preenche este campo.
     */
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("alert_acknowledgements_alert_user_unique").on(table.alertId, table.userId),
    index("alert_acknowledgements_alert_id_idx").on(table.alertId),
  ],
);

// ------------------------------------------------------------------
// Escalonamento automático de SOS v1 (ADR 0019)
// ------------------------------------------------------------------

/**
 * Estado de cada etapa de reforço. PENDING é a única que o scheduler processa;
 * todas as outras são finais.
 * - REQUESTED: push de reforço enfileirado na outbox (não é entrega comprovada).
 * - STOPPED_ACKNOWLEDGED / STOPPED_CLOSED / STOPPED_NO_RECIPIENTS /
 *   STOPPED_DISABLED: interrompida antes do envio, pelo motivo do nome.
 * - SUPERSEDED: venceu junto com uma etapa posterior (servidor fora do ar) e
 *   foi pulada para não disparar uma rajada de notificações atrasadas.
 */
export const alertEscalationStepStatus = pgEnum("alert_escalation_step_status", [
  "PENDING",
  "REQUESTED",
  "STOPPED_ACKNOWLEDGED",
  "STOPPED_CLOSED",
  "STOPPED_NO_RECIPIENTS",
  "STOPPED_DISABLED",
  "SUPERSEDED",
]);

/**
 * Etapas de reforço de um alerta (1, 2 e 3). Criadas na MESMA transação do
 * alerta, só quando o recurso está ligado — alertas antigos nunca ganham
 * etapas. `UNIQUE (alert_id, step)` impede etapa duplicada; o índice parcial
 * de PENDING por prazo é o que o scheduler varre.
 */
export const alertEscalationSteps = pgTable(
  "alert_escalation_steps",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => emergencyAlerts.id, { onDelete: "cascade" }),
    step: integer("step").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: alertEscalationStepStatus("status").notNull().default("PENDING"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    /**
     * Entrega (handler da outbox): `dispatched_at` = repassado ao provedor de push
     * (aceito por ele para ao menos um aparelho — NÃO é entrega nem leitura
     * comprovada); `discarded_at` = descartado na entrega (etapa mais nova já
     * solicitada, recurso desligado, alerta encerrado ou confirmado, ninguém com
     * aparelho). Um dos dois, no máximo, por etapa REQUESTED.
     */
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    discardedAt: timestamp("discarded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("alert_escalation_steps_alert_step_unique").on(table.alertId, table.step),
    index("alert_escalation_steps_pending_due_idx")
      .on(table.dueAt)
      .where(sql`${table.status} = 'PENDING'`),
    check("alert_escalation_steps_step_range", sql`${table.step} between 1 and 3`),
  ],
);

/**
 * Encaminhamento das notificações de um SOS (issue #82, ADR 0024). Separado do
 * alerta: o SOS existe com ou sem destinatários, e falhar ao gravar este estado
 * nunca desfaz nem atrasa o alerta.
 *
 * - PENDING: na fila da outbox.
 * - NO_ELIGIBLE_RECIPIENTS: nenhum outro membro com aparelho ativo (ou todos
 *   os tokens recusados como inválidos).
 * - FORWARDED: o serviço de push aceitou para ao menos um aparelho. NÃO é
 *   entrega nem leitura: só a confirmação de um membro prova que alguém viu.
 * - FAILED: tentativas esgotadas sem nenhum aparelho aceito.
 *
 * Guarda só totais (`eligible_members` = pessoas, não aparelhos): nunca token,
 * aparelho ou identidade. Alertas anteriores ao recurso não têm linha.
 */
export const alertNotificationStatus = pgEnum("alert_notification_status", [
  "PENDING",
  "NO_ELIGIBLE_RECIPIENTS",
  "FORWARDED",
  "FAILED",
  // Uma tentativa chegou ao serviço de push e o processo caiu antes de gravar o
  // desfecho, sem aceite persistido: pode ter havido aceite (issue #82).
  "UNCONFIRMED",
]);

export const alertNotificationStatuses = pgTable("alert_notification_statuses", {
  alertId: uuid("alert_id")
    .primaryKey()
    .references(() => emergencyAlerts.id, { onDelete: "cascade" }),
  status: alertNotificationStatus("status").notNull().default("PENDING"),
  eligibleMembers: integer("eligible_members").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  // Marcador de envio em andamento: gravado antes de chamar o serviço de push e
  // limpo quando o desfecho fica registrado. Sobrou de uma tentativa anterior =
  // o processo caiu no meio do envio.
  dispatchStartedAt: timestamp("dispatch_started_at", { withTimezone: true }),
});

// ------------------------------------------------------------------
// Phase 6 — Localização ao Vivo
// ------------------------------------------------------------------

export const liveLocationSessionStatus = pgEnum("live_location_session_status", [
  "ACTIVE",
  "STOPPED",
]);

/**
 * Sessão de compartilhamento ao vivo (Phase 6): opt-in explícito do criador
 * do alerta, no máximo uma ACTIVE por alerta, encerrada manualmente ou
 * automaticamente quando o alerta deixa de estar ACTIVE.
 */
export const alertLocationSessions = pgTable(
  "alert_location_sessions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => emergencyAlerts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: liveLocationSessionStatus("status").notNull().default("ACTIVE"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("alert_location_sessions_active_per_alert_unique")
      .on(table.alertId)
      .where(sql`${table.status} = 'ACTIVE'`),
    index("alert_location_sessions_alert_id_idx").on(table.alertId),
  ],
);

/**
 * Pontos de localização ao vivo (Phase 6). Dado altamente sensível: só
 * membros atuais do grupo leem, nunca aparece em logs nem em eventos
 * realtime, e é apagado pela política de retenção (30 dias após o
 * encerramento do alerta).
 */
export const alertLocationUpdates = pgTable(
  "alert_location_updates",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => alertLocationSessions.id, { onDelete: "cascade" }),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => emergencyAlerts.id, { onDelete: "cascade" }),
    // Idempotência do ponto: retry de rede com o mesmo id não duplica.
    clientUpdateId: uuid("client_update_id").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    accuracy: doublePrecision("accuracy"),
    altitude: doublePrecision("altitude"),
    heading: doublePrecision("heading"),
    speed: doublePrecision("speed"),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("alert_location_updates_session_client_unique").on(
      table.sessionId,
      table.clientUpdateId,
    ),
    index("alert_location_updates_session_created_idx").on(table.sessionId, table.createdAt),
    index("alert_location_updates_alert_id_idx").on(table.alertId),
  ],
);

// ------------------------------------------------------------------
// Phase 7 — Check-in de Segurança
// ------------------------------------------------------------------

export const checkinStatus = pgEnum("checkin_status", ["ACTIVE", "SAFE", "CANCELLED", "OVERDUE"]);

/**
 * Check-in temporizado (Phase 7): o usuário se compromete a confirmar que
 * está bem até `dueAt`. O servidor é o relógio autoritativo: um scheduler
 * marca `ACTIVE -> OVERDUE` quando o prazo vence. Um check-in vencido NÃO é
 * uma emergência confirmada e nunca cria alerta automaticamente.
 */
export const safetyCheckins = pgTable(
  "safety_checkins",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    groupId: uuid("group_id")
      .notNull()
      .references(() => trustedGroups.id, { onDelete: "cascade" }),
    status: checkinStatus("status").notNull().default("ACTIVE"),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    overdueAt: timestamp("overdue_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // No máximo um check-in ACTIVE por (usuário, grupo) — garantido no PostgreSQL.
    uniqueIndex("safety_checkins_active_per_user_group_unique")
      .on(table.userId, table.groupId)
      .where(sql`${table.status} = 'ACTIVE'`),
    index("safety_checkins_user_id_idx").on(table.userId),
    index("safety_checkins_group_id_idx").on(table.groupId),
    // Scheduler: ACTIVE com due_at vencido.
    index("safety_checkins_status_due_at_idx").on(table.status, table.dueAt),
  ],
);

// ------------------------------------------------------------------
// Phase 8 — Trajeto Seguro
// ------------------------------------------------------------------

/** Meios de transporte do Trajeto Seguro 2.0 (missão 05.03). */
export const JOURNEY_TRANSPORT_MODES = [
  "CAR",
  "MOTORCYCLE",
  "WALK",
  "BICYCLE",
  "PUBLIC_TRANSPORT",
  "OTHER",
] as const;
export type JourneyTransportMode = (typeof JOURNEY_TRANSPORT_MODES)[number];

export const journeyStatus = pgEnum("journey_status", [
  "ACTIVE",
  "ARRIVED",
  "CANCELLED",
  "OVERDUE",
]);

/**
 * Trajeto seguro (Phase 8): o usuário avisa um grupo que está a caminho e se
 * compromete a confirmar a chegada até `expectedArrivalAt`. O servidor é o
 * relógio autoritativo: um scheduler marca `ACTIVE -> OVERDUE` quando o prazo
 * vence. Um trajeto atrasado NÃO é uma emergência confirmada e nunca cria
 * alerta automaticamente. O destino é textual e opcional; a localização ao
 * vivo é opt-in explícito (`liveLocationEnabled`).
 */
export const safeJourneys = pgTable(
  "safe_journeys",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Grupo PRINCIPAL (ADR 0021). Desde o Trajeto Multigrupos, os grupos com
    // quem o trajeto é compartilhado vivem em `safe_journey_groups`; esta
    // coluna aponta sempre para um deles enquanto houver algum (o servidor
    // reaponta ao remover um grupo, e um gatilho reaponta antes de apagar um
    // grupo). Serve à compatibilidade (`groupId` das respostas do dono) e às
    // FKs legadas — NUNCA decide acesso.
    groupId: uuid("group_id")
      .notNull()
      .references(() => trustedGroups.id, { onDelete: "cascade" }),
    status: journeyStatus("status").notNull().default("ACTIVE"),
    // Descrição textual e opcional do destino (ex.: "Casa"). Nunca um endereço
    // exato obrigatório nem coordenada — sem geocoding.
    destinationLabel: text("destination_label"),
    expectedArrivalAt: timestamp("expected_arrival_at", { withTimezone: true }).notNull(),
    liveLocationEnabled: boolean("live_location_enabled").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    arrivedAt: timestamp("arrived_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    overdueAt: timestamp("overdue_at", { withTimezone: true }),
    // Locais Seguros v1 (ADR 0017): referência ao Local Seguro escolhido como
    // destino (SET NULL se o local for apagado) + SNAPSHOT da área no momento
    // da criação. O nome do local vai para `destination_label`. Editar ou
    // apagar o local depois nunca muda um trajeto já criado. As coordenadas do
    // snapshot ficam só no servidor (detecção de entrada); a API não as expõe.
    destinationSafePlaceId: uuid("destination_safe_place_id").references(() => safePlaces.id, {
      onDelete: "set null",
    }),
    destinationLatitude: doublePrecision("destination_latitude"),
    destinationLongitude: doublePrecision("destination_longitude"),
    destinationRadiusMeters: integer("destination_radius_meters"),
    // Entrada na área do destino: gravada UMA vez (update condicional). Não é
    // chegada — o trajeto continua até a confirmação humana.
    destinationAreaEnteredAt: timestamp("destination_area_entered_at", { withTimezone: true }),
    // Motivo do cancelamento (ADR 0021): `OWNER` (a pessoa cancelou) ou
    // `NO_GROUPS` (o trajeto ficou sem nenhum grupo autorizado — p. ex. a
    // pessoa saiu ou foi removida do último grupo). Nulo nos cancelamentos
    // anteriores à coluna e em qualquer outro estado.
    cancelReason: text("cancel_reason", { enum: ["OWNER", "NO_GROUPS"] }),
    // Trajeto Seguro 2.0 (missão 05.03): meio de transporte OPCIONAL, escolhido
    // na criação. Só apresentação (ícone/rótulo); nunca decide alerta. Nulo nos
    // trajetos anteriores à coluna e quando a pessoa não escolhe.
    transportMode: text("transport_mode", { enum: JOURNEY_TRANSPORT_MODES }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "safe_journeys_transport_mode_valid",
      sql`${table.transportMode} is null or ${table.transportMode} in ('CAR', 'MOTORCYCLE', 'WALK', 'BICYCLE', 'PUBLIC_TRANSPORT', 'OTHER')`,
    ),
    check(
      "safe_journeys_cancel_reason_valid",
      sql`${table.cancelReason} is null or (${table.status} = 'CANCELLED' and ${table.cancelReason} in ('OWNER', 'NO_GROUPS'))`,
    ),
    // Snapshot da área: os três campos juntos ou nenhum.
    check(
      "safe_journeys_destination_area_complete",
      sql`(${table.destinationLatitude} is null) = (${table.destinationLongitude} is null) and (${table.destinationLatitude} is null) = (${table.destinationRadiusMeters} is null)`,
    ),
    // No máximo um trajeto não-finalizado (ACTIVE ou OVERDUE) por usuário.
    uniqueIndex("safe_journeys_unfinished_per_user_unique")
      .on(table.userId)
      .where(sql`${table.status} in ('ACTIVE', 'OVERDUE')`),
    index("safe_journeys_user_id_idx").on(table.userId),
    index("safe_journeys_group_id_idx").on(table.groupId),
    // ON DELETE SET NULL ao apagar um Local Seguro.
    index("safe_journeys_destination_safe_place_id_idx").on(table.destinationSafePlaceId),
    // Scheduler: ACTIVE com expected_arrival_at vencido.
    index("safe_journeys_status_expected_idx").on(table.status, table.expectedArrivalAt),
  ],
);

/**
 * Trajeto Seguro Multigrupos v1 (ADR 0021): os grupos de confiança com quem UM
 * trajeto é compartilhado. Continua existindo um único trajeto (um destino, um
 * prazo, uma sessão de localização, um status do aparelho, um vencimento); esta
 * tabela só diz QUEM pode vê-lo. Acesso, realtime e push são decididos por ela
 * — nunca por `safe_journeys.group_id`.
 *
 * - Chave primária (trajeto, grupo): o mesmo grupo nunca aparece duas vezes.
 * - Apagar o trajeto ou o grupo apaga a associação (cascade).
 * - Remover um grupo do trajeto apaga a linha (sem histórico de quem via):
 *   não há "readicionar" — grupos só entram na criação.
 */
export const safeJourneyGroups = pgTable(
  "safe_journey_groups",
  {
    journeyId: uuid("journey_id")
      .notNull()
      .references(() => safeJourneys.id, { onDelete: "cascade" }),
    groupId: uuid("group_id")
      .notNull()
      .references(() => trustedGroups.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "safe_journey_groups_pk", columns: [table.journeyId, table.groupId] }),
    // Trajetos de um grupo (lista do grupo, saída de membro, exclusão do grupo).
    index("safe_journey_groups_group_id_idx").on(table.groupId),
  ],
);

/**
 * Sessão de compartilhamento ao vivo de um trajeto (Phase 8). Tabela própria
 * (não reutiliza as de alerta): opt-in explícito, no máximo uma ACTIVE por
 * trajeto, encerrada ao chegar/cancelar ou manualmente.
 */
export const journeyLocationSessions = pgTable(
  "journey_location_sessions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    journeyId: uuid("journey_id")
      .notNull()
      .references(() => safeJourneys.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: liveLocationSessionStatus("status").notNull().default("ACTIVE"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("journey_location_sessions_active_per_journey_unique")
      .on(table.journeyId)
      .where(sql`${table.status} = 'ACTIVE'`),
    index("journey_location_sessions_journey_id_idx").on(table.journeyId),
  ],
);

/**
 * Pontos de localização ao vivo do trajeto (Phase 8). Dado altamente
 * sensível: só membros atuais do grupo leem, nunca aparece em logs nem em
 * eventos realtime, e é apagado pela retenção (30 dias após o encerramento).
 */
export const journeyLocationUpdates = pgTable(
  "journey_location_updates",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => journeyLocationSessions.id, { onDelete: "cascade" }),
    journeyId: uuid("journey_id")
      .notNull()
      .references(() => safeJourneys.id, { onDelete: "cascade" }),
    // Idempotência do ponto: retry de rede com o mesmo id não duplica.
    clientUpdateId: uuid("client_update_id").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    accuracy: doublePrecision("accuracy"),
    altitude: doublePrecision("altitude"),
    heading: doublePrecision("heading"),
    speed: doublePrecision("speed"),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("journey_location_updates_session_client_unique").on(
      table.sessionId,
      table.clientUpdateId,
    ),
    index("journey_location_updates_session_created_idx").on(table.sessionId, table.createdAt),
    index("journey_location_updates_journey_id_idx").on(table.journeyId),
  ],
);

// ------------------------------------------------------------------
// Locais Seguros v1 (ADR 0017)
// ------------------------------------------------------------------

/**
 * Local Seguro: um ponto e um raio que a PRÓPRIA pessoa cadastra (ex.: "Casa")
 * para usar como destino de um Trajeto Seguro. Dado sensível: só o dono lê,
 * edita e apaga (anti-IDOR → 404); membros do grupo nunca listam locais de
 * terceiros. Não há geofence permanente nem rastreamento fora de um trajeto.
 */
export const safePlaces = pgTable(
  "safe_places",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    radiusMeters: integer("radius_meters").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("safe_places_user_id_idx").on(table.userId),
    // Defesa em profundidade: a validação da API repete estes limites.
    check("safe_places_latitude_range", sql`${table.latitude} between -90 and 90`),
    check("safe_places_longitude_range", sql`${table.longitude} between -180 and 180`),
    check("safe_places_radius_range", sql`${table.radiusMeters} between 50 and 1000`),
    check("safe_places_name_length", sql`char_length(${table.name}) between 1 and 60`),
  ],
);

// ------------------------------------------------------------------
// Status de Bateria e Conectividade v1 (ADR 0020)
// ------------------------------------------------------------------

export const deviceStatusShareStatus = pgEnum("device_status_share_status", ["ACTIVE", "STOPPED"]);

/** Por que um compartilhamento terminou (conjunto fechado; vira rótulo de métrica). */
export const deviceStatusStopReason = pgEnum("device_status_stop_reason", [
  "STOPPED_BY_USER",
  "ACTIVITY_ENDED",
  "REPLACED",
  "SIGNED_OUT",
  "ACCESS_LOST",
  "DISABLED",
]);

export const deviceChargingState = pgEnum("device_charging_state", [
  "CHARGING",
  "FULL",
  "NOT_CHARGING",
  "UNKNOWN",
]);

/**
 * Compartilhamento de bateria e última comunicação de UMA atividade (SOS ou
 * Trajeto Seguro), com consentimento do dono.
 *
 * - Guarda só a **última amostra**: cada envio sobrescreve a anterior, não há
 *   histórico. Encerrar, revogar ou expirar apaga a amostra (colunas nulas).
 * - `id` é o identificador opaco do compartilhamento que o app usa para enviar.
 *   A origem é a sessão de login que ativou (`source_session_id`): outro
 *   aparelho da mesma conta não escreve aqui sem trocar a origem de forma
 *   explícita (que encerra esta linha como REPLACED e cria outra).
 * - `last_sequence` cresce a cada amostra aceita: replay ou amostra fora de
 *   ordem nunca sobrescreve um estado mais novo. `last_received_at` é o
 *   relógio do servidor, nunca o do aparelho.
 * - Nenhum identificador de hardware, rede, operadora ou IP.
 */
export const activityDeviceStatus = pgTable(
  "activity_device_status",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    alertId: uuid("alert_id").references(() => emergencyAlerts.id, { onDelete: "cascade" }),
    journeyId: uuid("journey_id").references(() => safeJourneys.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Sessão removida pela retenção: a origem deixa de existir e nada mais escreve.
    sourceSessionId: uuid("source_session_id").references(() => authSessions.id, {
      onDelete: "set null",
    }),
    status: deviceStatusShareStatus("status").notNull().default("ACTIVE"),
    stopReason: deviceStatusStopReason("stop_reason"),
    batteryLevel: integer("battery_level"),
    chargingState: deviceChargingState("charging_state"),
    lastSequence: integer("last_sequence").notNull().default(0),
    sampleCapturedAt: timestamp("sample_captured_at", { withTimezone: true }),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Um compartilhamento ACTIVE por atividade.
    uniqueIndex("activity_device_status_active_alert_unique")
      .on(table.alertId)
      .where(sql`${table.status} = 'ACTIVE' and ${table.alertId} is not null`),
    uniqueIndex("activity_device_status_active_journey_unique")
      .on(table.journeyId)
      .where(sql`${table.status} = 'ACTIVE' and ${table.journeyId} is not null`),
    index("activity_device_status_alert_id_idx").on(table.alertId),
    index("activity_device_status_journey_id_idx").on(table.journeyId),
    index("activity_device_status_user_id_idx").on(table.userId),
    index("activity_device_status_source_session_idx").on(table.sourceSessionId),
    // Varredura de amostras vencidas (retenção de 24 h).
    index("activity_device_status_active_received_idx")
      .on(table.lastReceivedAt)
      .where(sql`${table.status} = 'ACTIVE'`),
    check(
      "activity_device_status_one_activity",
      sql`num_nonnulls(${table.alertId}, ${table.journeyId}) = 1`,
    ),
    check(
      "activity_device_status_battery_range",
      sql`${table.batteryLevel} is null or ${table.batteryLevel} between 0 and 100`,
    ),
    check("activity_device_status_sequence_positive", sql`${table.lastSequence} >= 0`),
  ],
);

// ------------------------------------------------------------------
// Phase 9 — Observabilidade e Confiabilidade
// ------------------------------------------------------------------

/**
 * Trilha de auditoria de ações críticas (Phase 9).
 *
 * Objetivo: segurança, investigação e suporte — NÃO é event sourcing e não
 * reconstrói estado. Guarda quem fez o quê, sobre qual recurso e com que
 * desfecho, correlacionado ao `requestId`.
 *
 * Privacidade: `metadata` é allow-listed no código (ver observability/audit.ts)
 * — nunca body completo, senha, token, coordenada, endereço ou resposta bruta
 * de provedor. IP e User-Agent não são persistidos nesta fase.
 *
 * `actorUserId`/`groupId` usam ON DELETE SET NULL: apagar um usuário ou grupo
 * não pode apagar a trilha de auditoria. `targetId` é intencionalmente sem FK
 * (o recurso citado pode já ter sido removido pela retenção do domínio).
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    // Conjunto controlado no código (AuditEventType) — texto para não exigir
    // migration a cada novo evento auditável.
    eventType: text("event_type").notNull(),
    // Nulo em eventos do sistema (ex.: vencimento por scheduler).
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    targetType: text("target_type"),
    targetId: uuid("target_id"),
    groupId: uuid("group_id").references(() => trustedGroups.id, { onDelete: "set null" }),
    outcome: text("outcome").notNull(),
    requestId: uuid("request_id"),
    metadata: jsonb("metadata").$type<Record<string, string | number | boolean>>(),
    /**
     * Evento da outbox que materializou esta linha (Phase 10).
     * UNIQUE: reprocessar o mesmo evento (entrega at-least-once) não cria uma
     * segunda linha de auditoria. Nulo nas linhas anteriores à Phase 10.
     */
    sourceOutboxEventId: uuid("source_outbox_event_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("audit_events_source_outbox_event_unique").on(table.sourceOutboxEventId),
    // Retenção e consultas por janela de tempo.
    index("audit_events_created_at_idx").on(table.createdAt),
    index("audit_events_event_type_created_idx").on(table.eventType, table.createdAt),
    index("audit_events_actor_created_idx").on(table.actorUserId, table.createdAt),
    index("audit_events_target_idx").on(table.targetType, table.targetId),
    index("audit_events_group_created_idx").on(table.groupId, table.createdAt),
  ],
);

// ------------------------------------------------------------------
// Phase 10 — Outbox Transacional
// ------------------------------------------------------------------

export const outboxStatus = pgEnum("outbox_status", ["PENDING", "PROCESSING", "PROCESSED", "DEAD"]);

/**
 * Outbox transacional (Phase 10).
 *
 * Resolve a janela de perda pós-commit: o efeito (push, realtime, auditoria) é
 * inserido aqui **na mesma transação** da mudança de domínio. Se o processo
 * morrer logo após o COMMIT, o evento continua no banco e o worker o processa
 * depois — em vez de simplesmente sumir.
 *
 * Semântica: **at-least-once**. O worker pode reprocessar um evento cujo efeito
 * externo já ocorreu (crash entre o envio e o UPDATE para PROCESSED), então os
 * handlers precisam tolerar repetição. Exactly-once externo NÃO é garantido.
 *
 * Privacidade: `payload` guarda apenas IDs e dados mínimos versionados — nunca
 * token, coordenada, credencial, corpo de requisição ou resposta de provedor.
 * `lastErrorCode` é um código controlado, nunca stack ou mensagem crua.
 */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    // Conjunto controlado no código (OutboxEventType).
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: uuid("aggregate_id"),
    // Sem FK: apagar o grupo não pode travar nem apagar o efeito pendente.
    groupId: uuid("group_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: outboxStatus("status").notNull().default("PENDING"),
    // Quando o evento fica elegível (usado pelo backoff dos retries).
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull(),
    // Lease: PROCESSING com lockedAt antigo é recuperável (worker morto).
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    // Nulo = não expira (auditoria). Realtime/push expiram para não entregar
    // notificação antiga depois de um outage longo.
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    requestId: uuid("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Claim: PENDING elegíveis, mais antigos primeiro.
    index("outbox_events_claim_idx").on(table.status, table.availableAt),
    // Lease recovery: PROCESSING com lock vencido.
    index("outbox_events_lease_idx").on(table.status, table.lockedAt),
    // Backlog e idade do mais antigo pendente.
    index("outbox_events_status_created_idx").on(table.status, table.createdAt),
    index("outbox_events_event_type_idx").on(table.eventType),
    // Retenção.
    index("outbox_events_processed_at_idx").on(table.processedAt),
    index("outbox_events_dead_lettered_at_idx").on(table.deadLetteredAt),
  ],
);

// ------------------------------------------------------------------
// Entregas de push e recibos (ADR 0023)
// ------------------------------------------------------------------

/**
 * ACCEPTED = a Expo aceitou (ticket). PROVIDER_ACCEPTED = o FCM/APNs aceitou
 * (recibo). FAILED = o recibo trouxe erro. UNKNOWN = o recibo nunca apareceu.
 * Nenhum deles prova que o aparelho mostrou a notificação.
 */
export const pushDeliveryStatus = pgEnum("push_delivery_status", [
  "ACCEPTED",
  "PROVIDER_ACCEPTED",
  "FAILED",
  "UNKNOWN",
]);

/**
 * Uma linha por aparelho que teve a mensagem aceita pela Expo. Serve para
 * consultar o recibo e para não reenviar a quem já foi atendido no mesmo
 * evento. O token não é copiado: só a impressão digital truncada. Some junto
 * com o aparelho (FK ON DELETE CASCADE) e, portanto, com a conta.
 */
export const pushDeliveries = pgTable(
  "push_deliveries",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    // Sem FK: a retenção da outbox não pode travar nem apagar a entrega.
    outboxEventId: uuid("outbox_event_id").notNull(),
    pushDeviceId: uuid("push_device_id")
      .notNull()
      .references(() => pushDevices.id, { onDelete: "cascade" }),
    tokenFingerprint: text("token_fingerprint").notNull(),
    messageType: text("message_type").notNull(),
    ticketId: text("ticket_id"),
    status: pushDeliveryStatus("status").notNull().default("ACCEPTED"),
    errorCode: text("error_code"),
    receiptAttempts: integer("receipt_attempts").notNull().default(0),
    // Nulo = sem recibo a consultar (já resolvida ou sem ticket).
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("push_deliveries_event_token_unique").on(
      table.outboxEventId,
      table.tokenFingerprint,
    ),
    index("push_deliveries_push_device_id_idx").on(table.pushDeviceId),
    index("push_deliveries_next_check_at_idx").on(table.nextCheckAt),
    index("push_deliveries_accepted_at_idx").on(table.acceptedAt),
  ],
);

// ------------------------------------------------------------------
// Foto de perfil v1 (ADR 0022)
// ------------------------------------------------------------------

/** `bytea` do PostgreSQL ↔ `Buffer` do Node (o Drizzle não tem tipo nativo). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * Foto de perfil OPCIONAL: no máximo uma por pessoa, sempre a versão
 * normalizada pelo servidor (JPEG quadrado, sem EXIF). Fica fora de `users`
 * para que nenhuma consulta de usuário arraste bytes de imagem, e cai junto
 * com a conta (FK ON DELETE CASCADE). `version` é um token aleatório trocado a
 * cada upload: vira o ETag e invalida caches sem revelar horário nem conteúdo.
 */
export const userProfilePhotos = pgTable(
  "user_profile_photos",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    content: bytea("content").notNull(),
    mediaType: text("media_type").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    byteSize: integer("byte_size").notNull(),
    version: text("version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Defesa em profundidade: o serviço repete estes limites (ADR 0022).
    check("user_profile_photos_media_type", sql`${table.mediaType} = 'image/jpeg'`),
    check(
      "user_profile_photos_dimensions",
      sql`${table.width} between 1 and 1024 and ${table.height} between 1 and 1024`,
    ),
    check(
      "user_profile_photos_byte_size",
      sql`${table.byteSize} between 1 and 131072 and ${table.byteSize} = octet_length(${table.content})`,
    ),
    check(
      "user_profile_photos_version_length",
      sql`char_length(${table.version}) between 16 and 64`,
    ),
  ],
);

/**
 * Foto do grupo (missão 05.03): mesma infraestrutura da foto de perfil
 * (ADR 0022) — JPEG normalizado no servidor, sem metadados, até 128 KiB, lido
 * só por membros (nunca URL pública). Some com o grupo (cascade).
 */
export const trustedGroupPhotos = pgTable(
  "trusted_group_photos",
  {
    groupId: uuid("group_id")
      .primaryKey()
      .references(() => trustedGroups.id, { onDelete: "cascade" }),
    content: bytea("content").notNull(),
    mediaType: text("media_type").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    byteSize: integer("byte_size").notNull(),
    version: text("version").notNull(),
    /** Quem enviou por último (OWNER/ADMIN). Conta excluída → nulo. */
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("trusted_group_photos_media_type", sql`${table.mediaType} = 'image/jpeg'`),
    check(
      "trusted_group_photos_dimensions",
      sql`${table.width} between 1 and 1024 and ${table.height} between 1 and 1024`,
    ),
    check(
      "trusted_group_photos_byte_size",
      sql`${table.byteSize} between 1 and 131072 and ${table.byteSize} = octet_length(${table.content})`,
    ),
    check(
      "trusted_group_photos_version_length",
      sql`char_length(${table.version}) between 16 and 64`,
    ),
  ],
);

export const userProfilePhotosRelations = relations(userProfilePhotos, ({ one }) => ({
  user: one(users, { fields: [userProfilePhotos.userId], references: [users.id] }),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  sessions: many(authSessions),
  memberships: many(groupMemberships),
  alerts: many(emergencyAlerts),
  pushDevices: many(pushDevices),
  acknowledgements: many(alertAcknowledgements),
  liveLocationSessions: many(alertLocationSessions),
  safetyCheckins: many(safetyCheckins),
  safeJourneys: many(safeJourneys),
  safePlaces: many(safePlaces),
  profilePhoto: one(userProfilePhotos),
}));

export const safePlacesRelations = relations(safePlaces, ({ one }) => ({
  user: one(users, {
    fields: [safePlaces.userId],
    references: [users.id],
  }),
}));

export const safeJourneysRelations = relations(safeJourneys, ({ one, many }) => ({
  user: one(users, {
    fields: [safeJourneys.userId],
    references: [users.id],
  }),
  group: one(trustedGroups, {
    fields: [safeJourneys.groupId],
    references: [trustedGroups.id],
  }),
  locationSessions: many(journeyLocationSessions),
}));

export const journeyLocationSessionsRelations = relations(
  journeyLocationSessions,
  ({ one, many }) => ({
    journey: one(safeJourneys, {
      fields: [journeyLocationSessions.journeyId],
      references: [safeJourneys.id],
    }),
    user: one(users, {
      fields: [journeyLocationSessions.userId],
      references: [users.id],
    }),
    updates: many(journeyLocationUpdates),
  }),
);

export const journeyLocationUpdatesRelations = relations(journeyLocationUpdates, ({ one }) => ({
  session: one(journeyLocationSessions, {
    fields: [journeyLocationUpdates.sessionId],
    references: [journeyLocationSessions.id],
  }),
}));

export const safetyCheckinsRelations = relations(safetyCheckins, ({ one }) => ({
  user: one(users, {
    fields: [safetyCheckins.userId],
    references: [users.id],
  }),
  group: one(trustedGroups, {
    fields: [safetyCheckins.groupId],
    references: [trustedGroups.id],
  }),
}));

export const alertLocationSessionsRelations = relations(alertLocationSessions, ({ one, many }) => ({
  alert: one(emergencyAlerts, {
    fields: [alertLocationSessions.alertId],
    references: [emergencyAlerts.id],
  }),
  user: one(users, {
    fields: [alertLocationSessions.userId],
    references: [users.id],
  }),
  updates: many(alertLocationUpdates),
}));

export const alertLocationUpdatesRelations = relations(alertLocationUpdates, ({ one }) => ({
  session: one(alertLocationSessions, {
    fields: [alertLocationUpdates.sessionId],
    references: [alertLocationSessions.id],
  }),
}));

export const alertAcknowledgementsRelations = relations(alertAcknowledgements, ({ one }) => ({
  alert: one(emergencyAlerts, {
    fields: [alertAcknowledgements.alertId],
    references: [emergencyAlerts.id],
  }),
  user: one(users, {
    fields: [alertAcknowledgements.userId],
    references: [users.id],
  }),
}));

export const pushDevicesRelations = relations(pushDevices, ({ one }) => ({
  user: one(users, {
    fields: [pushDevices.userId],
    references: [users.id],
  }),
}));

export const authSessionsRelations = relations(authSessions, ({ one }) => ({
  user: one(users, {
    fields: [authSessions.userId],
    references: [users.id],
  }),
}));

export const trustedGroupsRelations = relations(trustedGroups, ({ many }) => ({
  memberships: many(groupMemberships),
  invitations: many(groupInvitations),
}));

export const groupMembershipsRelations = relations(groupMemberships, ({ one }) => ({
  group: one(trustedGroups, {
    fields: [groupMemberships.groupId],
    references: [trustedGroups.id],
  }),
  user: one(users, {
    fields: [groupMemberships.userId],
    references: [users.id],
  }),
}));

export const groupInvitationsRelations = relations(groupInvitations, ({ one }) => ({
  group: one(trustedGroups, {
    fields: [groupInvitations.groupId],
    references: [trustedGroups.id],
  }),
  invitedBy: one(users, {
    fields: [groupInvitations.invitedByUserId],
    references: [users.id],
  }),
}));

export const emergencyAlertsRelations = relations(emergencyAlerts, ({ one, many }) => ({
  group: one(trustedGroups, {
    fields: [emergencyAlerts.groupId],
    references: [trustedGroups.id],
  }),
  createdBy: one(users, {
    fields: [emergencyAlerts.createdByUserId],
    references: [users.id],
  }),
  locations: many(alertLocations),
}));

export const alertLocationsRelations = relations(alertLocations, ({ one }) => ({
  alert: one(emergencyAlerts, {
    fields: [alertLocations.alertId],
    references: [emergencyAlerts.id],
  }),
}));

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type AuthSession = typeof authSessions.$inferSelect;
export type NewAuthSession = typeof authSessions.$inferInsert;
export type AuthRefreshTokenHistory = typeof authRefreshTokenHistory.$inferSelect;
export type TrustedGroup = typeof trustedGroups.$inferSelect;
export type GroupMembership = typeof groupMemberships.$inferSelect;
export type GroupInvitation = typeof groupInvitations.$inferSelect;
export type GroupRole = (typeof groupRole.enumValues)[number];
export type InvitationStatus = (typeof invitationStatus.enumValues)[number];
export type EmergencyAlert = typeof emergencyAlerts.$inferSelect;
export type AlertLocation = typeof alertLocations.$inferSelect;
export type IdempotencyKey = typeof idempotencyKeys.$inferSelect;
export type AlertStatus = (typeof alertStatus.enumValues)[number];
export type AlertActivationMode = (typeof alertActivationMode.enumValues)[number];
export type AlertEscalationStepStatus = (typeof alertEscalationStepStatus.enumValues)[number];
export type AlertNotificationStatus = (typeof alertNotificationStatus.enumValues)[number];
export type PushDevice = typeof pushDevices.$inferSelect;
export type PushPlatform = (typeof pushPlatform.enumValues)[number];
export type AlertAcknowledgement = typeof alertAcknowledgements.$inferSelect;
export type AcknowledgementType = (typeof acknowledgementType.enumValues)[number];
export type AlertLocationSession = typeof alertLocationSessions.$inferSelect;
export type AlertLocationUpdate = typeof alertLocationUpdates.$inferSelect;
export type LiveLocationSessionStatus = (typeof liveLocationSessionStatus.enumValues)[number];
export type SafetyCheckin = typeof safetyCheckins.$inferSelect;
export type CheckinStatus = (typeof checkinStatus.enumValues)[number];
export type SafeJourney = typeof safeJourneys.$inferSelect;
export type JourneyStatus = (typeof journeyStatus.enumValues)[number];
export type JourneyLocationSession = typeof journeyLocationSessions.$inferSelect;
export type JourneyLocationUpdate = typeof journeyLocationUpdates.$inferSelect;
export type AuditEvent = typeof auditEvents.$inferSelect;
export type OutboxEvent = typeof outboxEvents.$inferSelect;
export type NewOutboxEvent = typeof outboxEvents.$inferInsert;
export type OutboxStatus = (typeof outboxStatus.enumValues)[number];
export type NewAuditEvent = typeof auditEvents.$inferInsert;
