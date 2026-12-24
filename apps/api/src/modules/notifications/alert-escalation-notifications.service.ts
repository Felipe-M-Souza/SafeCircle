import type { PushMessage } from "../../infrastructure/push/push-provider.js";
import {
  ALERT_NOTIFICATION_CHANNEL,
  ALERT_NOTIFICATION_TYPE,
} from "./alert-notifications.service.js";

/**
 * Textos dos reforços do escalonamento de SOS (ADR 0019).
 *
 * - Mesmo canal (`emergency`) e mesmo `type` de navegação do SOS original
 *   (`EMERGENCY_ALERT` + `alertId`): o app atual (versionCode 6) já abre o
 *   alerta certo ao tocar, sem atualização.
 * - Podem aparecer na tela bloqueada: sem nome, sem localização, sem o modo
 *   de acionamento (nunca "discreto") e sem prometer entrega ou atendimento.
 */
export const ESCALATION_MESSAGES: Record<1 | 2 | 3, { title: string; body: string }> = {
  1: {
    title: "Alerta de segurança pendente",
    body: "Uma solicitação de ajuda do seu grupo ainda aguarda confirmação.",
  },
  2: {
    title: "SOS aguardando resposta",
    body: "Uma solicitação de ajuda continua sem confirmação. Verifique o alerta no SafeCircle.",
  },
  3: {
    title: "SOS ainda ativo",
    body: "O alerta de segurança continua ativo e aguarda uma resposta.",
  },
};

export function buildAlertEscalationPushMessage(
  token: string,
  alert: { id: string; groupId: string },
  step: number,
): PushMessage {
  const text = ESCALATION_MESSAGES[(step >= 1 && step <= 3 ? step : 3) as 1 | 2 | 3];
  return {
    to: token,
    title: text.title,
    body: text.body,
    data: { type: ALERT_NOTIFICATION_TYPE, alertId: alert.id, groupId: alert.groupId },
    channelId: ALERT_NOTIFICATION_CHANNEL,
    priority: "high",
    sound: "default",
  };
}
