import { and, eq } from "drizzle-orm";
import type { PushMessage } from "../../infrastructure/push/push-provider.js";
import {
  groupInvitations,
  pushDevices,
  safeJourneys,
  trustedGroups,
  users,
} from "../../infrastructure/database/schema.js";
import { buildAlertPushMessage } from "../../modules/notifications/alert-notifications.service.js";
import { buildAlertEscalationPushMessage } from "../../modules/notifications/alert-escalation-notifications.service.js";
import {
  decideEscalationDelivery,
  markEscalationDelivery,
} from "../../modules/alerts/escalation.service.js";
import {
  pushMessagesTotal,
  safeLabel,
  sosEscalationDeliveryTotal,
} from "../../observability/metrics.js";
import {
  countEligibleMembers,
  beginSosDispatch,
  finishSosDispatch,
  hasPersistedAcceptance,
  hasUnfinishedDispatch,
  setNotificationStatus,
  type NotificationStatusChange,
} from "../../modules/alerts/notification-status.service.js";
import { buildInvitationPushMessage } from "../../modules/groups/invitation-notifications.service.js";
import { buildCheckinOverdueMessage } from "../../modules/checkins/checkin-notifications.service.js";
import {
  buildJourneyAreaEnteredMessage,
  buildJourneyOverdueMessage,
} from "../../modules/journeys/journey-notifications.service.js";
import {
  dispatchPush,
  loadGroupRecipientTokens,
  type PushDispatchSummary,
} from "../../modules/notifications/push-dispatch.js";
import { loadJourneyPushRecipients } from "../../modules/journeys/journey-audience.js";
import {
  permanent,
  success,
  transient,
  type HandlerResult,
  type PushEventType,
  type PushPayload,
} from "../outbox.types.js";
import type { OutboxHandlerContext } from "./index.js";

/**
 * Entrega de push a partir da outbox (Phase 10).
 *
 * Os destinatários são carregados **no momento da entrega**, não no enfileira-
 * mento: quem saiu do grupo entre o commit e o envio não recebe, e quem entrou
 * recebe. É também por isso que o payload guarda apenas IDs — o push token
 * nunca é persistido na outbox.
 *
 * Semântica at-least-once: se o processo cair depois de o provedor aceitar a
 * mensagem e antes de marcar PROCESSED, o evento é reprocessado e a notificação
 * pode chegar duas vezes. Preferimos duplicar a perder um aviso de emergência.
 *
 * Trajeto (ADR 0021): destinatários = membros atuais dos grupos do trajeto
 * naquele momento (um trajeto pode estar em vários), deduplicados por aparelho,
 * cada um com o `groupId` de um grupo dele — nunca o de outro grupo.
 *
 * Convite (Phase 13) é a exceção ao "destinatários = membros do grupo": quem foi
 * convidado ainda NÃO é membro. O handler resolve o destinatário pelo e-mail do
 * convite, e só existe push se essa pessoa já tiver conta e aparelho ativo.
 */

type MessageBuilder = (token: string, resource: { id: string; groupId: string }) => PushMessage;

const BUILDERS: Record<PushEventType, MessageBuilder> = {
  PUSH_ALERT_CREATED: (token, resource) =>
    buildAlertPushMessage(token, {
      id: resource.id,
      groupId: resource.groupId,
      // Destinatários já foram filtrados por loadGroupRecipientTokens.
      createdByUserId: "",
    }),
  PUSH_CHECKIN_OVERDUE: (token, resource) =>
    buildCheckinOverdueMessage(token, { id: resource.id, groupId: resource.groupId, userId: "" }),
  PUSH_JOURNEY_OVERDUE: (token, resource) =>
    buildJourneyOverdueMessage(token, { id: resource.id, groupId: resource.groupId, userId: "" }),
  // Entrada na área usa um caminho próprio (nomes carregados na entrega).
  PUSH_JOURNEY_DESTINATION_AREA_ENTERED: (token, resource) =>
    buildJourneyAreaEnteredMessage(token, {
      id: resource.id,
      groupId: resource.groupId,
      userName: "",
      destinationName: null,
    }),
  // Reforço usa um caminho próprio (precisa do número da etapa); nunca chega aqui.
  PUSH_ALERT_ESCALATION: (token, resource) => buildAlertEscalationPushMessage(token, resource, 3),
  // Convite usa um caminho próprio (buildInvitationRecipients); nunca chega aqui.
  PUSH_GROUP_INVITATION_CREATED: (token, resource) =>
    buildInvitationPushMessage(token, {
      invitationId: resource.id,
      groupId: resource.groupId,
      groupName: "",
      invitedByName: "",
      expiresAt: new Date(),
    }),
};

const DESCRIPTIONS: Record<PushEventType, string> = {
  PUSH_ALERT_CREATED: "alerta de emergência",
  PUSH_CHECKIN_OVERDUE: "check-in vencido",
  PUSH_JOURNEY_OVERDUE: "trajeto atrasado",
  PUSH_GROUP_INVITATION_CREATED: "convite para grupo",
  PUSH_JOURNEY_DESTINATION_AREA_ENTERED: "entrada na área do destino",
  PUSH_ALERT_ESCALATION: "reforço de alerta de emergência",
};

/**
 * Entrada na área do destino: o texto precisa do nome da pessoa e do local,
 * lidos AGORA do banco (a outbox só guarda IDs). Trajeto já finalizado ou
 * apagado → nada a enviar: avisar "entrou na área" depois da chegada confirmada
 * só confundiria.
 */
async function loadAreaEnteredJourney(ctx: OutboxHandlerContext, payload: PushPayload) {
  const [row] = await ctx.db
    .select({
      status: safeJourneys.status,
      userName: users.name,
      destinationName: safeJourneys.destinationLabel,
    })
    .from(safeJourneys)
    .innerJoin(users, eq(users.id, safeJourneys.userId))
    .where(eq(safeJourneys.id, payload.resourceId))
    .limit(1);
  if (!row || (row.status !== "ACTIVE" && row.status !== "OVERDUE")) return null;
  return row;
}

/**
 * Push de convite: destinatário é a pessoa convidada, identificada pelo e-mail
 * do convite. Sem conta ou sem aparelho ativo, não há nada a enviar — o convite
 * segue visível no app e (se configurado) sai por e-mail.
 */
async function buildInvitationMessages(
  ctx: OutboxHandlerContext,
  payload: PushPayload,
): Promise<PushMessage[]> {
  const [row] = await ctx.db
    .select({
      invitedEmail: groupInvitations.invitedEmail,
      status: groupInvitations.status,
      expiresAt: groupInvitations.expiresAt,
      groupId: groupInvitations.groupId,
      groupName: trustedGroups.name,
      invitedByName: users.name,
    })
    .from(groupInvitations)
    .innerJoin(trustedGroups, eq(trustedGroups.id, groupInvitations.groupId))
    .innerJoin(users, eq(users.id, groupInvitations.invitedByUserId))
    .where(eq(groupInvitations.id, payload.resourceId))
    .limit(1);
  if (!row || row.status !== "PENDING" || row.expiresAt.getTime() <= Date.now()) return [];

  const tokens = await ctx.db
    .select({ token: pushDevices.token })
    .from(pushDevices)
    .innerJoin(users, eq(users.id, pushDevices.userId))
    .where(and(eq(users.email, row.invitedEmail), eq(pushDevices.isActive, true)));

  const invitation = {
    invitationId: payload.resourceId,
    groupId: row.groupId,
    groupName: row.groupName,
    invitedByName: row.invitedByName,
    expiresAt: row.expiresAt,
  };
  return [...new Set(tokens.map((t) => t.token))].map((token) =>
    buildInvitationPushMessage(token, invitation),
  );
}

/**
 * Issue #82 (ADR 0024): grava o desfecho do encaminhamento do SOS. Melhor
 * esforço: uma falha aqui é logada e nunca muda o resultado da entrega — o SOS
 * já existe e o push já saiu (ou não) independentemente disto.
 */
async function recordSosNotificationStatus(
  ctx: OutboxHandlerContext,
  payload: PushPayload,
  status: NotificationStatusChange["status"],
  eligibleMembers?: number,
): Promise<void> {
  try {
    await setNotificationStatus(
      ctx,
      {
        alertId: payload.resourceId,
        creatorUserId: payload.actorUserId,
        status,
        eligibleMembers:
          eligibleMembers ??
          (await countEligibleMembers(ctx.db, payload.groupId, payload.actorUserId)),
      },
      { outboxEventId: ctx.eventId },
    );
  } catch (error) {
    ctx.log.error(
      { event: "sos_notification_status_write_failed", err: error, alertId: payload.resourceId },
      "Falha ao gravar o estado do encaminhamento do SOS (o alerta não é afetado)",
    );
  }
}

/** Nenhum destinatário em avisos que não são SOS: só a métrica, sem estado. */
function countNoRecipients(eventType: PushEventType, payload: PushPayload): void {
  const sample = BUILDERS[eventType]("", { id: payload.resourceId, groupId: payload.groupId });
  pushMessagesTotal.inc({
    message_type: safeLabel(sample.data?.type, "unknown"),
    result: "no_recipients",
  });
}

/** Vale repetir? Só se alguém falhou e a repetição não duplicar quem recebeu. */
function shouldRetry(summary: PushDispatchSummary): boolean {
  return summary.failed > 0 && (summary.sent === 0 || summary.retrySafe);
}

export async function handlePushEvent(
  ctx: OutboxHandlerContext,
  eventType: PushEventType,
  payload: PushPayload,
): Promise<HandlerResult> {
  const build = BUILDERS[eventType];
  if (!build) return permanent("UNKNOWN_EVENT_TYPE");

  if (eventType === "PUSH_GROUP_INVITATION_CREATED") {
    const messages = await buildInvitationMessages(ctx, payload);
    if (messages.length === 0) {
      countNoRecipients(eventType, payload);
      return success;
    }
    const summary = await dispatchPush(
      { db: ctx.db, pushProvider: ctx.pushProvider, log: ctx.log },
      messages,
      { outboxEventId: ctx.eventId, groupId: payload.groupId },
      DESCRIPTIONS[eventType],
      ctx.eventId,
    );
    if (shouldRetry(summary)) return transient("PUSH_PROVIDER_FAILED");
    return success;
  }

  // ADR 0019: decide na ENTREGA. Recurso desligado, alerta encerrado ou
  // confirmado, ou uma etapa mais nova já solicitada → descarta sem enviar e
  // marca o evento como processado (o retry obsoleto não volta).
  const escalationStep =
    eventType === "PUSH_ALERT_ESCALATION" ? (payload.escalationStep ?? 3) : null;
  if (escalationStep !== null) {
    const decision = await decideEscalationDelivery(
      ctx.db,
      payload.resourceId,
      escalationStep,
      ctx.isSosEscalationEnabled?.() ?? true,
    );
    if (!decision.send) {
      sosEscalationDeliveryTotal.inc({ result: decision.reason });
      if (decision.reason !== "already_dispatched" && decision.reason !== "already_finalized") {
        await markEscalationDelivery(
          ctx.db,
          payload.resourceId,
          payload.groupId,
          escalationStep,
          "discarded",
        );
      }
      ctx.log.info(
        {
          event: "sos_escalation_push_discarded",
          alertId: payload.resourceId,
          step: escalationStep,
          reason: decision.reason,
        },
        "Reforço de SOS descartado na entrega",
      );
      return success;
    }
  }

  let areaJourney: Awaited<ReturnType<typeof loadAreaEnteredJourney>> = null;
  if (eventType === "PUSH_JOURNEY_DESTINATION_AREA_ENTERED") {
    areaJourney = await loadAreaEnteredJourney(ctx, payload);
    if (!areaJourney) return success;
  }

  // Excluir o autor é regra de produto: quem acionou não precisa do aviso.
  const isJourneyEvent =
    eventType === "PUSH_JOURNEY_OVERDUE" || eventType === "PUSH_JOURNEY_DESTINATION_AREA_ENTERED";
  const recipients = isJourneyEvent
    ? await loadJourneyPushRecipients(ctx.db, payload.resourceId, payload.actorUserId)
    : (await loadGroupRecipientTokens(ctx.db, payload.groupId, payload.actorUserId)).map(
        (token) => ({ token, groupId: payload.groupId }),
      );
  const isSos = eventType === "PUSH_ALERT_CREATED";
  if (recipients.length === 0) {
    // Ninguém com dispositivo ativo: não é erro de entrega, mas no SOS quem
    // pediu ajuda precisa saber (issue #82).
    // Numa nova tentativa, o aceite de uma tentativa anterior que caiu antes
    // de gravar o estado continua valendo (o último aparelho pode ter saído).
    // Sem aceite registrado, mas com um envio anterior interrompido, não dá
    // para afirmar que ninguém foi avisado: o estado é de incerteza.
    if (isSos) {
      const accepted = await hasPersistedAcceptance(ctx.db, ctx.eventId);
      const unfinished = !accepted && (await hasUnfinishedDispatch(ctx.db, payload.resourceId));
      await recordSosNotificationStatus(
        ctx,
        payload,
        accepted ? "FORWARDED" : unfinished ? "UNCONFIRMED" : "NO_ELIGIBLE_RECIPIENTS",
        accepted || unfinished ? undefined : 0,
      );
      await finishSosDispatch(ctx.db, payload.resourceId);
    } else if (escalationStep === null) countNoRecipients(eventType, payload);
    if (escalationStep !== null) {
      sosEscalationDeliveryTotal.inc({ result: "no_devices" });
      await markEscalationDelivery(
        ctx.db,
        payload.resourceId,
        payload.groupId,
        escalationStep,
        "discarded",
      );
    }
    return success;
  }

  const messages = recipients.map(({ token, groupId }) =>
    areaJourney
      ? buildJourneyAreaEnteredMessage(token, {
          id: payload.resourceId,
          groupId,
          userName: areaJourney.userName,
          destinationName: areaJourney.destinationName,
        })
      : eventType === "PUSH_ALERT_ESCALATION"
        ? buildAlertEscalationPushMessage(
            token,
            { id: payload.resourceId, groupId },
            payload.escalationStep ?? 3,
          )
        : build(token, { id: payload.resourceId, groupId }),
  );
  // SOS: marca o envio em andamento antes de chamar o serviço de push. Se uma
  // tentativa anterior deixou o marcador, ela caiu no meio do envio e pode ter
  // tido aceite que não ficou registrado (ex.: aparelho removido no meio).
  const unfinished = isSos ? await beginSosDispatch(ctx.db, payload.resourceId) : false;
  const summary = await dispatchPush(
    { db: ctx.db, pushProvider: ctx.pushProvider, log: ctx.log },
    messages,
    { outboxEventId: ctx.eventId, groupId: payload.groupId },
    DESCRIPTIONS[eventType],
    ctx.eventId,
  );

  // Conta também a tentativa anterior: se o processo caiu entre o envio e a
  // marcação da etapa, o reforço saiu e não pode constar como descartado.
  const accepted = summary.sent + summary.alreadyAccepted;

  if (isSos) {
    // Aceito para ao menos um aparelho (nesta tentativa ou numa anterior que
    // caiu antes de marcar o evento): encaminhado. Nenhum aceito e nenhuma
    // falha transitória = todos os tokens recusados como inválidos. Falha
    // transitória fica PENDING; esgotadas as tentativas, vira FAILED.
    // Envio anterior interrompido sem aceite registrado: incerteza, nunca
    // "ninguém pôde ser avisado".
    if (accepted > 0 || (await hasPersistedAcceptance(ctx.db, ctx.eventId))) {
      await recordSosNotificationStatus(ctx, payload, "FORWARDED");
    } else if (unfinished) {
      await recordSosNotificationStatus(ctx, payload, "UNCONFIRMED");
    } else if (summary.failed === 0) {
      await recordSosNotificationStatus(ctx, payload, "NO_ELIGIBLE_RECIPIENTS");
    }
    // Desfecho desta tentativa conhecido (mesmo que seja "tentar de novo").
    await finishSosDispatch(ctx.db, payload.resourceId);
  }

  // Provedor totalmente indisponível: transitório, vale a pena tentar de novo.
  if (accepted === 0 && summary.failed > 0) {
    if (escalationStep !== null) sosEscalationDeliveryTotal.inc({ result: "failed" });
    return transient("PUSH_PROVIDER_FAILED");
  }
  // Nenhum aparelho aceitou e nenhum falhou de forma transitória (ex.: todos
  // os tokens inválidos): não há retry possível, então o desfecho é descarte.
  if (escalationStep !== null && accepted === 0) {
    sosEscalationDeliveryTotal.inc({ result: "no_devices" });
    await markEscalationDelivery(
      ctx.db,
      payload.resourceId,
      payload.groupId,
      escalationStep,
      "discarded",
    );
    return success;
  }
  // Reforço aceito pelo provedor para ao menos um aparelho (não é leitura).
  if (escalationStep !== null) {
    sosEscalationDeliveryTotal.inc({ result: "dispatched" });
    await markEscalationDelivery(
      ctx.db,
      payload.resourceId,
      payload.groupId,
      escalationStep,
      "dispatched",
    );
  }
  // Sucesso parcial: a repetição só alcança quem falhou (ADR 0023). O reforço
  // de SOS fica de fora: a etapa já foi marcada como despachada, e a próxima
  // etapa do escalonamento cobre quem falhou.
  if (escalationStep === null && shouldRetry(summary)) return transient("PUSH_PROVIDER_FAILED");
  return success;
}
