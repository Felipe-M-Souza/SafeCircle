import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import type { DeviceStatusActivityKind } from "../lib/api";

/**
 * Registro DURÁVEL das revogações ainda não confirmadas pelo servidor
 * (ADR 0020 §8).
 *
 * Quando a pessoa para de compartilhar sem conexão, a coleta para na hora, mas
 * o servidor só fica sabendo quando a rede volta. Este registro garante que a
 * intenção sobreviva ao encerramento do app e ao reinício do aparelho.
 *
 * - **O que guarda:** só identificadores — o compartilhamento (`shareId`), a
 *   atividade, a sessão de origem e o instante. Nunca bateria, localização,
 *   telemetria ou token.
 * - **Onde:** expo-secure-store (o mesmo armazenamento da preferência), uma
 *   chave por conta. Outra conta no mesmo aparelho nunca lê nem reenvia as
 *   revogações desta.
 * - **Quando sai:** só depois de o servidor confirmar, ou de uma resposta
 *   definitiva provar que não há mais o que revogar (compartilhamento já
 *   encerrado ou trocado, atividade ou acesso inexistente, API sem o recurso).
 * - **Falha de leitura:** o app não sabe se havia revogação pendente, então
 *   fica no lado seguro: nada é retomado automaticamente neste processo.
 *   **Falha de escrita:** a revogação continua valendo em memória e é tentada
 *   na hora; só a durabilidade se perde (registrado em `writeFailed`).
 */

export interface ShareRevocation {
  type: "share";
  /** Compartilhamento revogado (identidade e "geração"). */
  shareId: string;
  kind: DeviceStatusActivityKind;
  activityId: string;
  /** Sessão de login que revogou (informativo; a revogação vale para o dono). */
  sessionId: string | null;
  createdAt: string;
}

export interface DeviceRevocation {
  type: "device";
  /** Sessão cujos compartilhamentos devem parar (a do aparelho que desligou). */
  sessionId: string | null;
  /** Só compartilhamentos iniciados até aqui (relógio estimado do servidor). */
  startedBefore: string;
  createdAt: string;
}

export type Revocation = ShareRevocation | DeviceRevocation;

/** Teto de itens: o secure-store recomenda valores pequenos (~2 KB). */
export const MAX_PENDING_REVOCATIONS = 10;

export interface LedgerStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

const memory = new Map<string, string>();

const defaultStorage: LedgerStorage =
  Platform.OS === "web"
    ? {
        getItem: async (key) => memory.get(key) ?? null,
        setItem: async (key, value) => {
          memory.set(key, value);
        },
        deleteItem: async (key) => {
          memory.delete(key);
        },
      }
    : {
        getItem: (key) => SecureStore.getItemAsync(key),
        setItem: (key, value) => SecureStore.setItemAsync(key, value),
        deleteItem: (key) => SecureStore.deleteItemAsync(key),
      };

export function ledgerKeyFor(userId: string): string {
  return `safecircle.deviceStatusRevocations.${userId.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRevocation(value: unknown): value is Revocation {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  const session =
    item.sessionId === null || (typeof item.sessionId === "string" && UUID.test(item.sessionId));
  if (!session || typeof item.createdAt !== "string") return false;
  if (item.type === "share") {
    return (
      typeof item.shareId === "string" &&
      UUID.test(item.shareId) &&
      (item.kind === "alert" || item.kind === "journey") &&
      typeof item.activityId === "string" &&
      item.activityId.length > 0 &&
      item.activityId.length <= 64
    );
  }
  if (item.type === "device") {
    return typeof item.startedBefore === "string" && !Number.isNaN(Date.parse(item.startedBefore));
  }
  return false;
}

function sameIntent(a: Revocation, b: Revocation): boolean {
  if (a.type === "share" && b.type === "share") return a.shareId === b.shareId;
  if (a.type === "device" && b.type === "device") return a.sessionId === b.sessionId;
  return false;
}

type Listener = () => void;

class RevocationLedger {
  private userId: string | null = null;
  private sessionId: string | null = null;
  private entries: Revocation[] = [];
  private loading: Promise<void> = Promise.resolve();
  private loaded = false;
  private bindGeneration = 0;
  /** Não foi possível ler o que estava salvo: não retomar nada sozinho. */
  readFailed = false;
  /** A última gravação falhou: a intenção vale só em memória. */
  writeFailed = false;
  private storage: LedgerStorage = defaultStorage;
  private readonly listeners = new Set<Listener>();

  /** Conta e sessão atuais. Trocar de conta descarta o que está em memória. */
  bind(userId: string | null, sessionId: string | null): Promise<void> {
    if (userId === this.userId) {
      this.sessionId = sessionId;
      return this.loading;
    }
    this.bindGeneration += 1;
    const generation = this.bindGeneration;
    this.userId = userId;
    this.sessionId = sessionId;
    this.entries = [];
    this.loaded = false;
    this.readFailed = false;
    this.writeFailed = false;
    this.notify();
    if (!userId) {
      this.loaded = true;
      this.loading = Promise.resolve();
      return this.loading;
    }
    this.loading = (async () => {
      let loaded: Revocation[] = [];
      try {
        const raw = await this.storage.getItem(ledgerKeyFor(userId));
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          loaded = Array.isArray(parsed) ? parsed.filter(isRevocation) : [];
        }
      } catch {
        if (generation === this.bindGeneration) this.readFailed = true;
      }
      if (generation !== this.bindGeneration) return;
      // O que foi registrado enquanto lia também vale.
      for (const entry of loaded) {
        if (!this.entries.some((existing) => sameIntent(existing, entry))) this.entries.push(entry);
      }
      this.loaded = true;
      this.notify();
    })();
    return this.loading;
  }

  currentUserId(): string | null {
    return this.userId;
  }

  currentSessionId(): string | null {
    return this.sessionId;
  }

  whenReady(): Promise<void> {
    return this.loading;
  }

  isReady(): boolean {
    return this.loaded;
  }

  list(): Revocation[] {
    return [...this.entries];
  }

  hasShareRevocation(shareId: string): boolean {
    return this.entries.some((entry) => entry.type === "share" && entry.shareId === shareId);
  }

  hasActivityRevocation(kind: DeviceStatusActivityKind, activityId: string): boolean {
    return this.entries.some(
      (entry) => entry.type === "share" && entry.kind === kind && entry.activityId === activityId,
    );
  }

  hasDeviceRevocation(): boolean {
    return this.entries.some((entry) => entry.type === "device");
  }

  /** Registra (idempotente) e grava ANTES de qualquer tentativa de rede. */
  async add(entry: Revocation): Promise<void> {
    const userId = this.userId;
    if (!userId) return;
    this.entries = [...this.entries.filter((existing) => !sameIntent(existing, entry)), entry];
    // Teto: descarta os pedidos de compartilhamento mais antigos, nunca o do aparelho.
    while (this.entries.length > MAX_PENDING_REVOCATIONS) {
      const index = this.entries.findIndex((existing) => existing.type === "share");
      if (index < 0) break;
      this.entries.splice(index, 1);
    }
    this.notify();
    await this.persist(userId);
  }

  async remove(entry: Revocation): Promise<void> {
    const userId = this.userId;
    const before = this.entries.length;
    this.entries = this.entries.filter((existing) => !sameIntent(existing, entry));
    if (this.entries.length === before || !userId) return;
    this.notify();
    await this.persist(userId);
  }

  /** Exclusão de conta: não sobra nada desta conta no aparelho. */
  async clear(userId: string): Promise<void> {
    if (userId === this.userId) {
      this.entries = [];
      this.notify();
    }
    try {
      await this.storage.deleteItem(ledgerKeyFor(userId));
    } catch {
      // Melhor esforço: o conteúdo é só de identificadores.
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private async persist(userId: string): Promise<void> {
    if (userId !== this.userId) return;
    try {
      if (this.entries.length === 0) {
        await this.storage.deleteItem(ledgerKeyFor(userId));
      } else {
        await this.storage.setItem(ledgerKeyFor(userId), JSON.stringify(this.entries));
      }
      this.writeFailed = false;
    } catch {
      this.writeFailed = true;
    }
  }

  /** Só para testes. */
  reset(storage: LedgerStorage = defaultStorage): void {
    this.userId = null;
    this.sessionId = null;
    this.entries = [];
    this.loaded = true;
    this.loading = Promise.resolve();
    this.bindGeneration += 1;
    this.readFailed = false;
    this.writeFailed = false;
    this.storage = storage;
    this.notify();
  }
}

export const revocationLedger = new RevocationLedger();

/**
 * `sid` (sessão de login) do access token — só o identificador, para associar
 * a revogação à sessão. O token em si nunca é guardado.
 */
export function sessionIdFromAccessToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const json = decodeBase64Url(payload);
    const sid = (JSON.parse(json) as { sid?: unknown }).sid;
    return typeof sid === "string" && UUID.test(sid) ? sid : null;
  } catch {
    return null;
  }
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64Url(input: string): string {
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  let bits = 0;
  let value = 0;
  let output = "";
  for (const char of base64) {
    if (char === "=") break;
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error("base64 inválido");
    value = (value << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output += String.fromCharCode((value >> bits) & 0xff);
    }
  }
  // O payload do JWT é ASCII (ids e números); não precisa de UTF-8 completo.
  return output;
}
