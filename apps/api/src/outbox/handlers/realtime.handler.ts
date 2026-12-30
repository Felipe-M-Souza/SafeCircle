import {
  REALTIME_EVENT_VERSION,
  type RealtimeEvent,
  type RealtimeEventType as DomainRealtimeEventType,
} from "../../infrastructure/realtime/events.js";
import {
  permanent,
  success,
  transient,
  type HandlerResult,
  type RealtimeEventType,
  type RealtimePayload,
} from "../outbox.types.js";
import { loadJourneyAudience } from "../../modules/journeys/journey-audience.js";
import type { OutboxHandlerContext } from "./index.js";

/**
 * Publicação realtime a partir da outbox (Phase 10).
 *
 * Duas decisões importantes:
 *
 * 1. **`eventId` estável**: usamos o id do evento da outbox. Um retry publica o
 *    MESMO `eventId`, então o cliente consegue deduplicar. Gerar um id novo a
 *    cada tentativa tornaria a duplicata invisível para o app.
 * 2. **Expiração curta**: realtime é acelerador de UX, não fonte de verdade.
 *    Publicar um evento de 10 minutos atrás só faria a interface piscar com
 *    informação velha — o app já ressincronizou via REST. O worker descarta
 *    eventos expirados antes de chegar aqui.
 */

/** `REALTIME_CHECKIN_SAFE` → `CHECKIN_SAFE` (envelope da Phase 5). */
const DOMAIN_TYPES: Record<RealtimeEventType, DomainRealtimeEventType> = {
  REALTIME_ALERT_CREATED: "ALERT_CREATED",
  REALTIME_ALERT_RESOLVED: "ALERT_RESOLVED",
  REALTIME_ALERT_CANCELLED: "ALERT_CANCELLED",
  REALTIME_ALERT_ACKNOWLEDGEMENT_CHANGED: "ALERT_ACKNOWLEDGEMENT_CHANGED",
  REALTIME_ALERT_LIVE_LOCATION_STARTED: "ALERT_LIVE_LOCATION_STARTED",
  REALTIME_ALERT_LIVE_LOCATION_UPDATED: "ALERT_LIVE_LOCATION_UPDATED",
  REALTIME_ALERT_LIVE_LOCATION_STOPPED: "ALERT_LIVE_LOCATION_STOPPED",
  REALTIME_CHECKIN_CREATED: "CHECKIN_CREATED",
  REALTIME_CHECKIN_SAFE: "CHECKIN_SAFE",
  REALTIME_CHECKIN_CANCELLED: "CHECKIN_CANCELLED",
  REALTIME_CHECKIN_OVERDUE: "CHECKIN_OVERDUE",
  REALTIME_JOURNEY_CREATED: "JOURNEY_CREATED",
  REALTIME_JOURNEY_ARRIVED: "JOURNEY_ARRIVED",
  REALTIME_JOURNEY_CANCELLED: "JOURNEY_CANCELLED",
  REALTIME_JOURNEY_OVERDUE: "JOURNEY_OVERDUE",
  REALTIME_JOURNEY_LOCATION_UPDATED: "JOURNEY_LOCATION_UPDATED",
  REALTIME_JOURNEY_DESTINATION_AREA_ENTERED: "JOURNEY_DESTINATION_AREA_ENTERED",
  REALTIME_JOURNEY_GROUP_REMOVED: "JOURNEY_GROUP_REMOVED",
  REALTIME_GROUP_MEMBERSHIP_CHANGED: "GROUP_MEMBERSHIP_CHANGED",
  REALTIME_ALERT_ESCALATION_UPDATED: "ALERT_ESCALATION_UPDATED",
  REALTIME_ACTIVITY_DEVICE_STATUS_UPDATED: "ACTIVITY_DEVICE_STATUS_UPDATED",
  REALTIME_GROUP_UPDATED: "GROUP_UPDATED",
};

/**
 * Eventos de um trajeto (ADR 0021): os destinatários são o dono e os membros
 * ATUAIS dos grupos do trajeto, calculados agora; cada um recebe UMA vez, com
 * o `groupId` de um grupo dele. O status do aparelho de um trajeto também.
 */
const JOURNEY_AUDIENCE_EVENTS = new Set<RealtimeEventType>([
  "REALTIME_JOURNEY_CREATED",
  "REALTIME_JOURNEY_ARRIVED",
  "REALTIME_JOURNEY_CANCELLED",
  "REALTIME_JOURNEY_OVERDUE",
  "REALTIME_JOURNEY_LOCATION_UPDATED",
  "REALTIME_JOURNEY_DESTINATION_AREA_ENTERED",
  "REALTIME_ACTIVITY_DEVICE_STATUS_UPDATED",
]);

export async function handleRealtimeEvent(
  ctx: OutboxHandlerContext,
  eventType: RealtimeEventType,
  payload: RealtimePayload,
  occurredAt: Date,
): Promise<HandlerResult> {
  const domainType = DOMAIN_TYPES[eventType];
  if (!domainType) return permanent("UNKNOWN_EVENT_TYPE");

  // Só os IDs do payload entram no envelope: nunca coordenadas.
  const data: Record<string, string> = {};
  for (const key of ["alertId", "checkinId", "journeyId", "sessionId", "userId"] as const) {
    const value = payload[key];
    if (value) data[key] = value;
  }
  if (payload.groupId) data.groupId = payload.groupId;

  const event = {
    version: REALTIME_EVENT_VERSION,
    type: domainType,
    // Estável entre retries: permite dedupe no cliente.
    eventId: ctx.eventId,
    occurredAt: occurredAt.toISOString(),
    data,
  } as RealtimeEvent;

  try {
    if (payload.journeyId && !payload.targetUserId && JOURNEY_AUDIENCE_EVENTS.has(eventType)) {
      const audience = await loadJourneyAudience(ctx.db, payload.journeyId);
      // Trajeto apagado (retenção, exclusão da conta): ninguém mais a avisar.
      if (!audience) return success;
      ctx.realtime.publishPerUser(
        [...audience.recipients].map(([userId, groupId]) => ({
          userId,
          event: { ...event, data: { ...data, groupId } } as RealtimeEvent,
        })),
      );
      return success;
    }
    if (eventType === "REALTIME_JOURNEY_GROUP_REMOVED") {
      // Membros do grupo tirado (só eles sabem desse grupo) e o dono, que pode
      // já não ser membro (saiu do grupo).
      if (!payload.groupId || !payload.userId) return permanent("PAYLOAD_INVALID");
      await ctx.realtime.publishToGroup(payload.groupId, event, { exclude: [payload.userId] });
      ctx.realtime.publishToUser(payload.userId, event);
      return success;
    }
    if (payload.targetUserId) {
      ctx.realtime.publishToUser(payload.targetUserId, event);
      return success;
    }
    if (!payload.groupId) {
      // Sem destinatário possível: o evento nunca vai funcionar.
      return permanent("PAYLOAD_INVALID");
    }
    await ctx.realtime.publishToGroup(payload.groupId, event);
    return success;
  } catch {
    // Hub indisponível: tenta de novo enquanto o evento não expirar.
    return transient("REALTIME_PUBLISH_FAILED");
  }
}
