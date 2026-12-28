import { createHash } from "node:crypto";

/**
 * Abstração do provedor de push (Phase 4).
 *
 * O domínio (alertas, dispositivos) depende apenas desta interface — nunca do
 * SDK/API da Expo. Implementações: `ExpoPushProvider` (produção) e
 * `FakePushProvider` (testes).
 */

export interface PushMessage {
  /** Push token do destinatário (dado sensível: nunca logar completo). */
  to: string;
  title: string;
  body: string;
  /** Apenas IDs de navegação — nunca dados sensíveis. */
  data?: Record<string, string>;
  /** Canal Android (ex.: "emergency"). */
  channelId?: string;
  priority?: "default" | "normal" | "high";
  sound?: "default" | null;
}

/**
 * `sent` = o serviço de push ACEITOU a mensagem (ticket). Não prova que o FCM/
 * APNs aceitou, nem que o aparelho recebeu: isso só aparece no recibo.
 */
export type PushDeliveryStatus = "sent" | "failed" | "invalidToken";

export interface PushDeliveryResult {
  to: string;
  status: PushDeliveryStatus;
  /** Código curto e seguro do erro (sem token, sem mensagem bruta do provedor). */
  error?: string;
  /** Id do ticket, usado depois para consultar o recibo. */
  ticketId?: string;
}

/** `ok` = o FCM/APNs aceitou. Ainda não prova o recebimento no aparelho. */
export interface PushReceipt {
  ticketId: string;
  status: "ok" | "failed" | "invalidToken";
  /** Código curto e seguro do erro. */
  error?: string;
}

export interface PushProvider {
  readonly name: string;
  send(messages: PushMessage[]): Promise<PushDeliveryResult[]>;
  /**
   * Recibos já disponíveis. Ticket sem recibo ainda é omitido. Lança em falha
   * de transporte (quem chama tenta de novo mais tarde).
   */
  getReceipts?(ticketIds: string[]): Promise<PushReceipt[]>;
}

/**
 * Fingerprint curta de um token para correlação em logs, sem expor o token.
 */
export function fingerprintToken(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 12);
}
