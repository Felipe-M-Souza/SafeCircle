import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
  type Metric,
} from "prom-client";

/**
 * Métricas operacionais (Phase 9) — um único registry para todo o processo.
 *
 * Regras invioláveis (ADR 0010):
 * - **Baixa cardinalidade**: NENHUM label carrega userId, groupId, alertId,
 *   checkinId, journeyId, requestId, errorId, token ou URL com UUID. Todo
 *   valor de label vem de um conjunto controlado no código; entradas
 *   desconhecidas caem em `other`/`unmatched`.
 * - **Sem dado pessoal**: métricas são contadores e durações, nunca conteúdo.
 * - Todas as métricas customizadas usam o prefixo `safecircle_`.
 */

export const METRICS_PREFIX = "safecircle_";

export const registry = new Registry();

/** Métricas padrão de processo (CPU, memória, event loop, GC). */
let defaultMetricsStarted = false;
export function startDefaultMetrics(): void {
  if (defaultMetricsStarted) return;
  defaultMetricsStarted = true;
  collectDefaultMetrics({ register: registry, prefix: METRICS_PREFIX });
}

function register<T extends Metric>(metric: T): T {
  registry.registerMetric(metric);
  return metric;
}

// ------------------------------------------------------------------
// Normalização de labels (a defesa contra cardinalidade explosiva)
// ------------------------------------------------------------------

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SAFE_LABEL = /^[A-Za-z0-9_:.\-/]{1,60}$/;

/**
 * Valor de label seguro: sem UUID, curto e com alfabeto restrito. Qualquer
 * coisa fora disso vira `other` — é melhor perder detalhe do que criar uma
 * série temporal por ID.
 */
export function safeLabel(value: string | undefined | null, fallback = "other"): string {
  if (!value) return fallback;
  if (UUID_PATTERN.test(value)) return fallback;
  if (!SAFE_LABEL.test(value)) return fallback;
  return value;
}

/**
 * Rota como **template** do Fastify (`/journeys/:journeyId`), nunca a URL
 * concreta. Requisições sem rota casada viram `unmatched`.
 */
export function routeLabel(routeTemplate: string | undefined): string {
  if (!routeTemplate) return "unmatched";
  if (UUID_PATTERN.test(routeTemplate)) return "unmatched";
  return SAFE_LABEL.test(routeTemplate) ? routeTemplate : "unmatched";
}

/** Classe do status (2xx/4xx/5xx) — mantém a cardinalidade mínima. */
export function statusClass(statusCode: number): string {
  if (statusCode >= 500) return "5xx";
  if (statusCode >= 400) return "4xx";
  if (statusCode >= 300) return "3xx";
  if (statusCode >= 200) return "2xx";
  return "1xx";
}

// ------------------------------------------------------------------
// HTTP
// ------------------------------------------------------------------

export const httpRequestsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}http_requests_total`,
    help: "Total de requisições HTTP concluídas.",
    labelNames: ["method", "route", "status_class"] as const,
  }),
);

export const httpRequestDuration = register(
  new Histogram({
    name: `${METRICS_PREFIX}http_request_duration_seconds`,
    help: "Duração das requisições HTTP em segundos.",
    labelNames: ["method", "route", "status_class"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  }),
);

export const httpRequestsInFlight = register(
  new Gauge({
    name: `${METRICS_PREFIX}http_requests_in_flight`,
    help: "Requisições HTTP em andamento.",
    labelNames: ["method"] as const,
  }),
);

// ------------------------------------------------------------------
// Realtime (WebSocket)
// ------------------------------------------------------------------

export const realtimeConnections = register(
  new Gauge({
    name: `${METRICS_PREFIX}realtime_connections`,
    help: "Conexões WebSocket abertas no momento.",
  }),
);

export const realtimeConnectionsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}realtime_connections_total`,
    help: "Total de conexões WebSocket aceitas.",
  }),
);

export const realtimeDisconnectsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}realtime_disconnects_total`,
    help: "Total de desconexões WebSocket, por motivo.",
    labelNames: ["reason"] as const,
  }),
);

export const realtimeEventsPublishedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}realtime_events_published_total`,
    help: "Eventos realtime publicados, por tipo.",
    labelNames: ["event_type"] as const,
  }),
);

export const realtimePublishFailuresTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}realtime_publish_failures_total`,
    help: "Falhas ao publicar eventos realtime, por tipo.",
    labelNames: ["event_type"] as const,
  }),
);

// ------------------------------------------------------------------
// Tarefas em segundo plano
// ------------------------------------------------------------------

export const backgroundTasksStartedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}background_tasks_started_total`,
    help: "Tarefas em segundo plano iniciadas, por tipo.",
    labelNames: ["task_type"] as const,
  }),
);

export const backgroundTasksCompletedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}background_tasks_completed_total`,
    help: "Tarefas em segundo plano concluídas com sucesso, por tipo.",
    labelNames: ["task_type"] as const,
  }),
);

export const backgroundTasksFailedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}background_tasks_failed_total`,
    help: "Tarefas em segundo plano que falharam, por tipo.",
    labelNames: ["task_type"] as const,
  }),
);

export const backgroundTasksDuration = register(
  new Histogram({
    name: `${METRICS_PREFIX}background_tasks_duration_seconds`,
    help: "Duração das tarefas em segundo plano em segundos.",
    labelNames: ["task_type"] as const,
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10],
  }),
);

export const backgroundTasksPending = register(
  new Gauge({
    name: `${METRICS_PREFIX}background_tasks_pending`,
    help: "Tarefas em segundo plano pendentes.",
  }),
);

/** Tipo de tarefa a partir do nome usado no código (sem IDs). */
export function taskTypeLabel(name: string): string {
  return safeLabel(name);
}

// ------------------------------------------------------------------
// Push
// ------------------------------------------------------------------

export const pushDispatchTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}push_dispatch_total`,
    help: "Lotes de push despachados, por tipo de mensagem e resultado.",
    labelNames: ["message_type", "result"] as const,
  }),
);

export const pushMessagesTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}push_messages_total`,
    help: "Mensagens de push processadas, por tipo e resultado.",
    labelNames: ["message_type", "result"] as const,
  }),
);

export const pushInvalidTokensTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}push_invalid_tokens_total`,
    help: "Tokens de push invalidados pelo provedor (desativados).",
    labelNames: ["message_type"] as const,
  }),
);

export const pushFailuresTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}push_failures_total`,
    help: "Falhas de envio de push, por tipo de mensagem.",
    labelNames: ["message_type"] as const,
  }),
);

/** `result`: provider_accepted | failed | invalid_token | unknown. */
export const pushReceiptsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}push_receipts_total`,
    help: "Recibos de push resolvidos, por tipo de mensagem e resultado.",
    labelNames: ["message_type", "result"] as const,
  }),
);

/** Qualquer valor acima de zero = push parado para todo mundo. */
export const pushCredentialErrorsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}push_credential_errors_total`,
    help: "Recibos recusados por credencial do FCM/APNs inválida ou trocada.",
  }),
);

export const pushDuration = register(
  new Histogram({
    name: `${METRICS_PREFIX}push_duration_seconds`,
    help: "Duração do despacho de push em segundos.",
    labelNames: ["message_type"] as const,
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  }),
);

// ------------------------------------------------------------------
// Schedulers
// ------------------------------------------------------------------

export const schedulerRunsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}scheduler_runs_total`,
    help: "Execuções de scheduler, por scheduler e resultado.",
    labelNames: ["scheduler", "result"] as const,
  }),
);

export const schedulerRunDuration = register(
  new Histogram({
    name: `${METRICS_PREFIX}scheduler_run_duration_seconds`,
    help: "Duração das execuções de scheduler em segundos.",
    labelNames: ["scheduler"] as const,
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10],
  }),
);

export const schedulerItemsProcessedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}scheduler_items_processed_total`,
    help: "Itens marcados como vencidos pelos schedulers.",
    labelNames: ["scheduler"] as const,
  }),
);

export const schedulerFailuresTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}scheduler_failures_total`,
    help: "Falhas em execuções de scheduler (ou em efeitos por item).",
    labelNames: ["scheduler"] as const,
  }),
);

// ------------------------------------------------------------------
// Domínio (apenas transições — nunca conteúdo, geografia ou IDs)
// ------------------------------------------------------------------

export const alertTransitionsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}alert_transitions_total`,
    help: "Transições de estado de alertas de emergência.",
    labelNames: ["transition"] as const,
  }),
);

/**
 * SOS discreto v1 (ADR 0018): alertas criados por modo de acionamento.
 * Label fechado em `standard` | `discreet` — nunca usuário, grupo ou alerta.
 * Replays idempotentes não contam (só a criação real).
 */
export const emergencyAlertCreatedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}emergency_alert_created_total`,
    help: "Alertas de emergência criados, por modo de acionamento.",
    labelNames: ["activation_mode"] as const,
  }),
);

/**
 * Escalonamento automático de SOS (ADR 0019). Rótulos fechados:
 * `step` ∈ {1,2,3}; `outcome` ∈ {requested, superseded, acknowledged,
 * closed, no_recipients, disabled}. Nunca usuário, grupo ou alerta.
 */
export const sosEscalationStartedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}sos_escalation_started_total`,
    help: "Alertas que tiveram escalonamento programado na criação.",
  }),
);

export const sosEscalationStepsScheduledTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}sos_escalation_steps_scheduled_total`,
    help: "Etapas de reforço programadas, por etapa.",
    labelNames: ["step"] as const,
  }),
);

export const sosEscalationStepsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}sos_escalation_steps_total`,
    help: "Etapas de reforço finalizadas, por etapa e desfecho.",
    labelNames: ["step", "outcome"] as const,
  }),
);

/**
 * Desfecho da ENTREGA de cada push de reforço (handler da outbox). `result` ∈
 * {dispatched, failed, superseded, disabled, closed, acknowledged,
 * already_dispatched, no_devices}. `dispatched` = aceito pelo provedor para
 * ao menos um aparelho — não é entrega nem leitura comprovada.
 */
/**
 * Encaminhamento das notificações de SOS (issue #82, ADR 0024). `status` ∈
 * {NO_ELIGIBLE_RECIPIENTS, FORWARDED, FAILED}; conta só mudanças de estado.
 * Alerta operacional: qualquer NO_ELIGIBLE_RECIPIENTS ou FAILED.
 */
export const sosNotificationStatusTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}sos_notification_status_total`,
    help: "Desfecho do encaminhamento das notificações de SOS, por estado.",
    labelNames: ["status"] as const,
  }),
);

export const sosEscalationDeliveryTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}sos_escalation_delivery_total`,
    help: "Entregas de push de reforço de SOS, por desfecho.",
    labelNames: ["result"] as const,
  }),
);

/**
 * Reconciliação de reforços encerrados na outbox sem desfecho gravado
 * (issue #62). `reason` ∈ {expired, dead}. Só conta o que a reconciliação
 * efetivamente corrigiu; o mesmo descarte também entra em
 * `sos_escalation_delivery_total{result}`, uma única vez (quem grava conta).
 */
export const sosEscalationReconciledTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}sos_escalation_reconciled_total`,
    help: "Etapas de reforço de SOS regularizadas pela reconciliação, por motivo.",
    labelNames: ["reason"] as const,
  }),
);

/**
 * Etapas REQUESTED sem desfecho além da validade do push + carência, medidas a
 * cada reconciliação. Normal: 0. Acima de 0 por mais de um ciclo = a
 * reconciliação não consegue provar o encerramento (ver runbook §16).
 */
export const sosEscalationUnreconciledSteps = register(
  new Gauge({
    name: `${METRICS_PREFIX}sos_escalation_unreconciled_steps`,
    help: "Etapas de reforço de SOS solicitadas e ainda sem desfecho além da validade.",
  }),
);

export const sosEscalationUnreconciledOldestAge = register(
  new Gauge({
    name: `${METRICS_PREFIX}sos_escalation_unreconciled_oldest_age_seconds`,
    help: "Idade (s) da etapa de reforço sem desfecho mais antiga; 0 se não houver.",
  }),
);

/** Atraso entre o prazo da etapa e o processamento (recuperação após reinício). */
export const sosEscalationStepDelaySeconds = register(
  new Histogram({
    name: `${METRICS_PREFIX}sos_escalation_step_delay_seconds`,
    help: "Atraso entre o prazo da etapa e seu processamento, em segundos.",
    buckets: [1, 5, 15, 30, 60, 300, 900, 3600],
  }),
);

/**
 * Status de bateria e conectividade (ADR 0020). Rótulos fechados — nunca
 * usuário, atividade, percentual de bateria ou horário.
 *
 * `result` ∈ {accepted, duplicate, too_old, rate_limited, rejected, failed}:
 * `duplicate` = replay ou amostra fora de ordem ignorada; `too_old` = amostra
 * atrasada demais para renovar a validade; `rejected` = compartilhamento
 * encerrado, trocado ou sem permissão; `failed` = erro de processamento.
 */
export const deviceStatusUpdatesTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}device_status_updates_total`,
    help: "Amostras de status do aparelho recebidas, por recurso e desfecho.",
    labelNames: ["resource", "result"] as const,
  }),
);

/** Compartilhamentos iniciados (`event=started`) e encerrados (`event=<motivo>`). */
export const deviceStatusSharesTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}device_status_shares_total`,
    help: "Compartilhamentos de status do aparelho iniciados e encerrados, por motivo.",
    labelNames: ["resource", "event"] as const,
  }),
);

/** Amostras apagadas por passarem da retenção máxima sem renovação (24 h). */
export const deviceStatusSamplesExpiredTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}device_status_samples_expired_total`,
    help: "Últimas amostras de status do aparelho apagadas por retenção.",
  }),
);

export const checkinTransitionsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}checkin_transitions_total`,
    help: "Transições de estado de check-ins de segurança.",
    labelNames: ["transition"] as const,
  }),
);

export const journeyTransitionsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}journey_transitions_total`,
    help: "Transições de estado de trajetos seguros.",
    labelNames: ["transition"] as const,
  }),
);

/** Locais Seguros v1: contagens sem labels (nunca usuário, local, nome ou coordenada). */
export const safePlacesCreatedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}safe_places_created_total`,
    help: "Locais Seguros criados.",
  }),
);

export const journeyDestinationAreaEnteredTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}journey_destination_area_entered_total`,
    help: "Entradas na área do destino (Local Seguro) durante trajetos.",
  }),
);

export const liveLocationUpdatesTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}live_location_updates_total`,
    help: "Pontos de localização ao vivo aceitos, por recurso.",
    labelNames: ["resource"] as const,
  }),
);

// ------------------------------------------------------------------
// Auditoria
// ------------------------------------------------------------------

export const auditEventsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}audit_events_total`,
    help: "Eventos de auditoria persistidos, por tipo e desfecho.",
    labelNames: ["event_type", "outcome"] as const,
  }),
);

export const auditFailuresTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}audit_failures_total`,
    help: "Falhas ao persistir eventos de auditoria, por tipo.",
    labelNames: ["event_type"] as const,
  }),
);

// ------------------------------------------------------------------
// Outbox transacional (Phase 10)
// ------------------------------------------------------------------

export const outboxEnqueuedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}outbox_enqueued_total`,
    help: "Eventos inseridos na outbox, por tipo.",
    labelNames: ["event_type"] as const,
  }),
);

export const outboxProcessedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}outbox_processed_total`,
    help: "Eventos da outbox concluídos, por tipo e resultado.",
    labelNames: ["event_type", "result"] as const,
  }),
);

export const outboxRetriesTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}outbox_retries_total`,
    help: "Reprocessamentos agendados após falha transitória, por tipo.",
    labelNames: ["event_type"] as const,
  }),
);

export const outboxDeadTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}outbox_dead_total`,
    help: "Eventos da outbox que terminaram em dead-letter, por tipo.",
    labelNames: ["event_type"] as const,
  }),
);

export const outboxExpiredTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}outbox_expired_total`,
    help: "Eventos da outbox descartados por expiração, por tipo.",
    labelNames: ["event_type"] as const,
  }),
);

export const outboxProcessingDuration = register(
  new Histogram({
    name: `${METRICS_PREFIX}outbox_processing_duration_seconds`,
    help: "Duração do processamento de um evento da outbox em segundos.",
    labelNames: ["event_type"] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  }),
);

/** Sinal operacional crítico: fila parando de escoar. */
export const outboxBacklog = register(
  new Gauge({
    name: `${METRICS_PREFIX}outbox_backlog`,
    help: "Eventos da outbox por estado não terminal.",
    labelNames: ["status"] as const,
  }),
);

export const outboxOldestPendingAge = register(
  new Gauge({
    name: `${METRICS_PREFIX}outbox_oldest_pending_age_seconds`,
    help: "Idade, em segundos, do evento PENDING mais antigo.",
  }),
);

// ------------------------------------------------------------------
// Segurança (Phase 11) — só contagens; nunca e-mail, IP ou userId em label
// ------------------------------------------------------------------

/** `result`: success | invalid_credentials | rate_limited. */
export const authLoginAttemptsTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}auth_login_attempts_total`,
    help: "Tentativas de login, por resultado.",
    labelNames: ["result"] as const,
  }),
);

/** `result`: success | invalid | expired | revoked | reuse_detected. */
export const authRefreshTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}auth_refresh_total`,
    help: "Rotações de refresh token, por resultado.",
    labelNames: ["result"] as const,
  }),
);

/** `route_group`: auth | privacy | realtime | checkins | journeys | groups | other. */
export const securityRateLimitedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}security_rate_limited_total`,
    help: "Requisições recusadas por rate limit, por grupo de rota.",
    labelNames: ["route_group"] as const,
  }),
);

export const refreshReuseDetectedTotal = register(
  new Counter({
    name: `${METRICS_PREFIX}refresh_reuse_detected_total`,
    help: "Reutilizações de refresh token já rotacionado (sessão revogada em resposta).",
  }),
);

const ROUTE_GROUPS = ["auth", "privacy", "realtime", "checkins", "journeys", "groups"] as const;

/** Grupo de rota para métricas de segurança, derivado do prefixo do template. */
export function routeGroupLabel(routeTemplate: string | undefined): string {
  if (!routeTemplate) return "other";
  if (routeTemplate.startsWith("/me/privacy")) return "privacy";
  for (const group of ROUTE_GROUPS) {
    if (routeTemplate === `/${group}` || routeTemplate.startsWith(`/${group}/`)) return group;
  }
  return "other";
}

// ------------------------------------------------------------------
// Utilitários
// ------------------------------------------------------------------

export function renderMetrics(): Promise<string> {
  return registry.metrics();
}

export function metricsContentType(): string {
  return registry.contentType;
}

/**
 * Valor atual de um counter/gauge (testes e diagnóstico). Soma todas as séries
 * que casam com os labels informados; 0 quando a série ainda não existe.
 */
export async function metricValue(
  name: string,
  labels: Record<string, string> = {},
): Promise<number> {
  type Entry = { value: number; labels: Record<string, unknown>; metricName?: string };
  const json = await registry.getMetricsAsJSON();

  // Histogramas expõem séries derivadas (`_count`, `_sum`, `_bucket`) dentro da
  // métrica base; aceitamos tanto o nome base quanto o derivado.
  const base = json.find((item) => item.name === name);
  const derived = base
    ? undefined
    : json.find((item) => name.startsWith(`${item.name}_`) && "values" in item);
  const metric = base ?? derived;
  if (!metric) return 0;

  const entries = (metric as { values?: Entry[] }).values ?? [];
  return entries
    .filter((entry) => (derived ? entry.metricName === name : (entry.metricName ?? name) === name))
    .filter((entry) =>
      Object.entries(labels).every(([key, value]) => String(entry.labels[key]) === value),
    )
    .reduce((total, entry) => total + entry.value, 0);
}

/** Apenas para testes: zera todas as séries. */
export function resetMetrics(): void {
  registry.resetMetrics();
}
