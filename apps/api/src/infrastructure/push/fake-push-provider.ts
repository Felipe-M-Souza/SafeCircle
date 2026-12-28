import type {
  PushDeliveryResult,
  PushDeliveryStatus,
  PushMessage,
  PushProvider,
  PushReceipt,
} from "./push-provider.js";

/**
 * Provedor de push em memória para testes: nunca chama a API da Expo.
 *
 * Permite inspecionar mensagens/destinatários/payload e simular erros
 * (falha total do provedor, token inválido, erro transitório).
 */
export class FakePushProvider implements PushProvider {
  readonly name = "fake";
  /** Lotes enviados, na ordem. */
  readonly batches: PushMessage[][] = [];
  private failNextWith: Error | null = null;
  private readonly resultsByToken = new Map<
    string,
    { status: PushDeliveryStatus; error?: string }
  >();

  private readonly receiptsByToken = new Map<string, Omit<PushReceipt, "ticketId">>();
  private readonly tokenByTicket = new Map<string, string>();
  private failNextReceiptsWith: Error | null = null;
  private ticketCounter = 0;
  /** Consultas de recibo recebidas (ids por chamada). */
  readonly receiptRequests: string[][] = [];

  /** Todas as mensagens enviadas, em ordem. */
  get messages(): PushMessage[] {
    return this.batches.flat();
  }

  /** Tokens destinatários de todas as mensagens enviadas. */
  get recipients(): string[] {
    return this.messages.map((message) => message.to);
  }

  /** A próxima chamada a `send` lança este erro (simula provedor indisponível). */
  failNext(error: Error = new Error("Provedor de push indisponível.")): void {
    this.failNextWith = error;
  }

  /** Define o resultado devolvido para um token específico. */
  setResult(token: string, status: PushDeliveryStatus, error?: string): void {
    this.resultsByToken.set(token, { status, error });
  }

  /** Define o recibo do token. Sem definição, o recibo ainda não existe. */
  setReceipt(token: string, status: PushReceipt["status"], error?: string): void {
    this.receiptsByToken.set(token, { status, ...(error ? { error } : {}) });
  }

  /** A próxima consulta de recibos lança este erro. */
  failNextReceipts(error: Error = new Error("Recibos indisponíveis.")): void {
    this.failNextReceiptsWith = error;
  }

  async getReceipts(ticketIds: string[]): Promise<PushReceipt[]> {
    this.receiptRequests.push([...ticketIds]);
    if (this.failNextReceiptsWith) {
      const error = this.failNextReceiptsWith;
      this.failNextReceiptsWith = null;
      throw error;
    }
    return ticketIds.flatMap((ticketId) => {
      const receipt = this.receiptsByToken.get(this.tokenByTicket.get(ticketId) ?? "");
      return receipt ? [{ ticketId, ...receipt }] : [];
    });
  }

  reset(): void {
    this.receiptsByToken.clear();
    this.tokenByTicket.clear();
    this.receiptRequests.length = 0;
    this.failNextReceiptsWith = null;
    this.batches.length = 0;
    this.failNextWith = null;
    this.resultsByToken.clear();
  }

  async send(messages: PushMessage[]): Promise<PushDeliveryResult[]> {
    if (this.failNextWith) {
      const error = this.failNextWith;
      this.failNextWith = null;
      throw error;
    }
    this.batches.push(messages.map((message) => ({ ...message })));
    return messages.map((message) => {
      const configured = this.resultsByToken.get(message.to);
      if (configured && configured.status !== "sent") {
        return { to: message.to, status: configured.status, error: configured.error };
      }
      this.ticketCounter += 1;
      const ticketId = `fake-ticket-${this.ticketCounter}`;
      this.tokenByTicket.set(ticketId, message.to);
      return { to: message.to, status: "sent", ticketId };
    });
  }
}
