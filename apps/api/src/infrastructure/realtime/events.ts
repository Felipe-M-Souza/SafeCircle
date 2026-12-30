import { randomUUID } from "node:crypto";

/**
 * Envelope versionado dos eventos realtime (Phase 5).
 *
 * Eventos transportam o mínimo: IDs e metadados seguros. O cliente busca o
 * estado atual via REST — o WebSocket é notificação de mudança, não fonte de
 * verdade. Nenhum evento carrega coordenadas, e-mail, tokens ou sessões.
 */

export const REALTIME_EVENT_VERSION = 1 as const;

export interface RealtimeEventDataMap {
  ALERT_CREATED: { alertId: string; groupId: string };
  ALERT_RESOLVED: { alertId: string; groupId: string };
  ALERT_CANCELLED: { alertId: string; groupId: string };
  ALERT_ACKNOWLEDGEMENT_CHANGED: { alertId: string; groupId: string; userId: string };
  /** Enviado apenas ao usuário afetado, para ressincronizar grupos/permissões. */
  GROUP_MEMBERSHIP_CHANGED: { groupId: string; userId: string };
  // Phase 6 — Localização ao Vivo: NUNCA carregam coordenadas; o cliente busca via REST.
  ALERT_LIVE_LOCATION_STARTED: { alertId: string; groupId: string; sessionId: string };
  ALERT_LIVE_LOCATION_UPDATED: { alertId: string; groupId: string; sessionId: string };
  ALERT_LIVE_LOCATION_STOPPED: { alertId: string; groupId: string; sessionId: string };
  // Phase 7 — Check-in de Segurança (payload mínimo; sem localização ou contato).
  CHECKIN_CREATED: { checkinId: string; groupId: string; userId: string };
  CHECKIN_SAFE: { checkinId: string; groupId: string; userId: string };
  CHECKIN_CANCELLED: { checkinId: string; groupId: string; userId: string };
  CHECKIN_OVERDUE: { checkinId: string; groupId: string; userId: string };
  // Phase 8 — Trajeto Seguro (payload mínimo; JOURNEY_LOCATION_UPDATED NUNCA
  // carrega coordenadas — o cliente busca o estado via REST).
  JOURNEY_CREATED: { journeyId: string; groupId: string; userId: string };
  JOURNEY_ARRIVED: { journeyId: string; groupId: string; userId: string };
  JOURNEY_CANCELLED: { journeyId: string; groupId: string; userId: string };
  JOURNEY_OVERDUE: { journeyId: string; groupId: string; userId: string };
  JOURNEY_LOCATION_UPDATED: { journeyId: string; groupId: string; userId: string };
  // Locais Seguros v1 (ADR 0017): só IDs — nunca coordenada, raio, nome ou endereço.
  JOURNEY_DESTINATION_AREA_ENTERED: { journeyId: string; groupId: string; userId: string };
  // Trajeto multigrupos (ADR 0021): o grupo `groupId` deixou de ver o trajeto.
  // Só para os membros desse grupo e o dono. Clientes antigos ignoram o tipo.
  JOURNEY_GROUP_REMOVED: { journeyId: string; groupId: string; userId: string };
  // Escalonamento de SOS (ADR 0019): só IDs. Clientes antigos ignoram o tipo.
  ALERT_ESCALATION_UPDATED: { alertId: string; groupId: string };
  // Status de bateria e conectividade (ADR 0020): só IDs — nunca percentual,
  // horário ou estado. Exatamente um de alertId/journeyId. Clientes antigos
  // ignoram o tipo.
  ACTIVITY_DEVICE_STATUS_UPDATED: { alertId?: string; journeyId?: string; groupId: string };
  // Missão 05.03: nome ou foto do grupo mudou — membros recarregam via REST.
  // Só o id; nunca o nome nem a imagem. Clientes antigos ignoram o tipo.
  GROUP_UPDATED: { groupId: string };
  // Encaminhamento das notificações do SOS (ADR 0024): só para quem criou o
  // alerta e só com o ID — o estado vem do REST. Clientes antigos ignoram.
  ALERT_NOTIFICATION_STATUS_CHANGED: { alertId: string };
}

export type RealtimeEventType = keyof RealtimeEventDataMap;

export interface RealtimeEvent<T extends RealtimeEventType = RealtimeEventType> {
  version: typeof REALTIME_EVENT_VERSION;
  type: T;
  /** UUID gerado na publicação (observabilidade e deduplicação no cliente). */
  eventId: string;
  occurredAt: string;
  data: RealtimeEventDataMap[T];
}

export function createRealtimeEvent<T extends RealtimeEventType>(
  type: T,
  data: RealtimeEventDataMap[T],
  now: Date = new Date(),
): RealtimeEvent<T> {
  return {
    version: REALTIME_EVENT_VERSION,
    type,
    eventId: randomUUID(),
    occurredAt: now.toISOString(),
    data,
  };
}
