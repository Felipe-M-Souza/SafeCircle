import type {
  PushDeliveryResult,
  PushMessage,
  PushProvider,
  PushReceipt,
} from "./push-provider.js";

/**
 * Provedor de push via Expo Push API (HTTP direto, encapsulado).
 *
 * - Envia em lotes de até 100 mensagens (limite da Expo).
 * - Timeout por lote: a requisição nunca fica presa indefinidamente.
 * - Mapeia os "tickets" da Expo para um resultado simples e seguro:
 *   `ok` → sent; `DeviceNotRegistered` → invalidToken; demais → failed.
 * - Nunca inclui o token nem a mensagem bruta do provedor nos resultados.
 * - A Expo recusa a requisição INTEIRA quando há tokens de projetos diferentes
 *   (migração de conta EAS). Nesse caso o lote é separado e reenviado: um token
 *   antigo não pode calar o SOS para o resto do grupo (ADR 0023).
 */

export const EXPO_PUSH_API_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_RECEIPTS_API_URL = "https://exp.host/--/api/v2/push/getReceipts";
export const EXPO_PUSH_CHUNK_SIZE = 100;
/** A Expo aceita até 1000 ids por consulta; ficamos bem abaixo. */
export const EXPO_RECEIPTS_CHUNK_SIZE = 300;
export const DEFAULT_PUSH_TIMEOUT_MS = 8000;

/** Requisição recusada por misturar tokens de projetos Expo diferentes. */
export const MIXED_PROJECTS_ERROR = "PUSH_TOO_MANY_EXPERIENCE_IDS";

/** Erros da Expo que indicam token definitivamente inválido → desativar. */
export const INVALID_TOKEN_ERRORS = new Set(["DeviceNotRegistered"]);

interface ExpoTicket {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string };
}

interface ExpoResponse {
  data?: ExpoTicket[];
  errors?: ExpoRequestError[];
}

interface ExpoRequestError {
  code?: string;
  message?: string;
  /** Em `PUSH_TOO_MANY_EXPERIENCE_IDS`: projeto → tokens da requisição. */
  details?: unknown;
}

interface ExpoReceiptsResponse {
  data?: Record<string, { status?: string; details?: { error?: string } }>;
}

export interface ExpoPushProviderOptions {
  /** Token de acesso opcional da Expo (segredo; vem do ambiente). */
  accessToken?: string;
  timeoutMs?: number;
  url?: string;
  receiptsUrl?: string;
  /** Injetável para testes; padrão: `fetch` global do Node. */
  fetchImpl?: typeof fetch;
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function safeErrorCode(value: unknown, fallback: string): string {
  // Apenas códigos alfanuméricos curtos: nunca mensagens que possam conter o token.
  return typeof value === "string" && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : fallback;
}

/**
 * Separa o lote por projeto a partir de `details`. Só vale se a resposta
 * cobrir todas as mensagens em mais de um grupo; senão, divide ao meio. Cada
 * divisão é estritamente menor que o lote, então a recursão sempre termina.
 */
function splitMixedBatch(batch: PushMessage[], details: unknown): PushMessage[][] {
  if (typeof details === "object" && details !== null) {
    const projectByToken = new Map<string, number>();
    Object.values(details).forEach((tokens, project) => {
      if (!Array.isArray(tokens)) return;
      for (const token of tokens) {
        if (typeof token === "string") projectByToken.set(token, project);
      }
    });
    if (batch.every((message) => projectByToken.has(message.to))) {
      const groups = new Map<number, PushMessage[]>();
      for (const message of batch) {
        const project = projectByToken.get(message.to) ?? 0;
        groups.set(project, [...(groups.get(project) ?? []), message]);
      }
      if (groups.size > 1) return [...groups.values()];
    }
  }
  const middle = Math.ceil(batch.length / 2);
  return [batch.slice(0, middle), batch.slice(middle)];
}

export class ExpoPushProvider implements PushProvider {
  readonly name = "expo";
  private readonly accessToken: string | undefined;
  private readonly timeoutMs: number;
  private readonly url: string;
  private readonly receiptsUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ExpoPushProviderOptions = {}) {
    this.accessToken = options.accessToken;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_PUSH_TIMEOUT_MS;
    this.url = options.url ?? EXPO_PUSH_API_URL;
    this.receiptsUrl = options.receiptsUrl ?? EXPO_RECEIPTS_API_URL;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async send(messages: PushMessage[]): Promise<PushDeliveryResult[]> {
    const results: PushDeliveryResult[] = [];
    for (const batch of chunk(messages, EXPO_PUSH_CHUNK_SIZE)) {
      results.push(...(await this.sendBatch(batch)));
    }
    return results;
  }

  async getReceipts(ticketIds: string[]): Promise<PushReceipt[]> {
    const receipts: PushReceipt[] = [];
    for (const ids of chunk(ticketIds, EXPO_RECEIPTS_CHUNK_SIZE)) {
      const response = await this.post(this.receiptsUrl, { ids });
      if (!response.ok) throw new Error(`Consulta de recibos falhou: HTTP_${response.status}`);
      const payload = (await response.json()) as ExpoReceiptsResponse;
      if (typeof payload.data !== "object" || payload.data === null) {
        throw new Error("Consulta de recibos falhou: InvalidResponse");
      }
      for (const ticketId of ids) {
        const receipt = payload.data[ticketId];
        if (receipt?.status === "ok") {
          receipts.push({ ticketId, status: "ok" });
        } else if (receipt?.status === "error") {
          const code = safeErrorCode(receipt.details?.error, "UnknownError");
          receipts.push({
            ticketId,
            status: INVALID_TOKEN_ERRORS.has(code) ? "invalidToken" : "failed",
            error: code,
          });
        }
      }
    }
    return receipts;
  }

  /** POST com timeout que cobre também a leitura do corpo. */
  private async post(url: string, body: unknown): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (this.accessToken) {
        headers.Authorization = `Bearer ${this.accessToken}`;
      }
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      return new Response(text, { status: response.status });
    } finally {
      clearTimeout(timer);
    }
  }

  private async sendBatch(batch: PushMessage[]): Promise<PushDeliveryResult[]> {
    const failAll = (error: string): PushDeliveryResult[] =>
      batch.map((message) => ({ to: message.to, status: "failed", error }));

    let response: Response;
    let payload: ExpoResponse | null = null;
    try {
      response = await this.post(
        this.url,
        batch.map((message) => ({
          to: message.to,
          title: message.title,
          body: message.body,
          data: message.data,
          channelId: message.channelId,
          priority: message.priority,
          sound: message.sound ?? "default",
        })),
      );
      // Recusas da requisição vêm com corpo JSON mesmo em 4xx/5xx.
      payload = (await response.json().catch(() => null)) as ExpoResponse | null;
    } catch (error) {
      const aborted = error instanceof Error && error.name === "AbortError";
      return failAll(aborted ? "Timeout" : "NetworkError");
    }

    const requestError = Array.isArray(payload?.errors) ? payload.errors[0] : undefined;
    // Requisição recusada por inteiro: nada foi enviado, então separar e
    // reenviar não duplica notificação.
    if (requestError?.code === MIXED_PROJECTS_ERROR && batch.length > 1) {
      const resultByToken = new Map<string, PushDeliveryResult>();
      for (const part of splitMixedBatch(batch, requestError.details)) {
        for (const result of await this.sendBatch(part)) resultByToken.set(result.to, result);
      }
      return batch.map(
        (message) =>
          resultByToken.get(message.to) ?? {
            to: message.to,
            status: "failed",
            error: MIXED_PROJECTS_ERROR,
          },
      );
    }

    if (!response.ok) {
      return failAll(safeErrorCode(requestError?.code, `HTTP_${response.status}`));
    }

    const tickets = payload?.data;
    if (!Array.isArray(tickets) || tickets.length !== batch.length) {
      return failAll(safeErrorCode(requestError?.code, "InvalidResponse"));
    }

    return batch.map((message, index) => {
      const ticket = tickets[index];
      if (ticket?.status === "ok") {
        return typeof ticket.id === "string" && ticket.id.length > 0
          ? { to: message.to, status: "sent", ticketId: ticket.id }
          : { to: message.to, status: "sent" };
      }
      const code = safeErrorCode(ticket?.details?.error, "UnknownError");
      return {
        to: message.to,
        status: INVALID_TOKEN_ERRORS.has(code) ? "invalidToken" : "failed",
        error: code,
      };
    });
  }
}
