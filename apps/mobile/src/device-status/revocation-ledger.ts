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
 * - **Onde:** expo-secure-store (o mesmo armazenamento da preferência), por
 *   conta, dividido em blocos pequenos (o secure-store recomenda valores de até
 *   ~2 KB). Outra conta no mesmo aparelho nunca lê nem reenvia as revogações
 *   desta. **Nenhuma intenção é descartada por falta de espaço.**
 * - **Quando sai:** só com o desfecho autoritativo do servidor para aquele
 *   compartilhamento (revogado agora, já inativo ou inexistente para a conta).
 *   Erros genéricos (rede, 5xx, 401, 403, 404 de rota/proxy) nunca apagam.
 * - **Durabilidade perdida:** se não couber nos blocos ou a gravação falhar, a
 *   intenção continua valendo em memória e é tentada na hora; além disso, um
 *   marcador mínimo (só a sessão) é gravado para que, depois de reiniciar,
 *   nada desta sessão seja retomado automaticamente. Se nem o marcador puder
 *   ser gravado (armazenamento indisponível), a durabilidade é tecnicamente
 *   impossível — ver ADR 0020 §8. Nunca há fallback para armazenamento
 *   inseguro.
 * - **Falha de leitura:** o app não sabe se havia revogação pendente, então
 *   fica no lado seguro: nada é retomado automaticamente neste processo.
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

/** Blocos de armazenamento por conta e tamanho máximo de cada um. */
export const LEDGER_SLOT_COUNT = 8;
export const LEDGER_SLOT_MAX_CHARS = 1800;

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

function safeUser(userId: string): string {
  return userId.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** Chave legada (bloco único, versão anterior do registro). */
export function ledgerKeyFor(userId: string): string {
  return `safecircle.deviceStatusRevocations.${safeUser(userId)}`;
}

export function ledgerSlotKeyFor(userId: string, slot: number): string {
  return `${ledgerKeyFor(userId)}.${slot}`;
}

/** Marcador "alguma revogação desta sessão não ficou gravada". */
export function ledgerLostKeyFor(userId: string): string {
  return `safecircle.deviceStatusRevocationsLost.${safeUser(userId)}`;
}

const NO_SESSION = "-";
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

function parseEntries(raw: string | null): Revocation[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed.filter(isRevocation) : [];
}

type Listener = () => void;

/** Retrato do que uma conta tinha em memória ao sair dela (troca de conta). */
interface DetachedSnapshot {
  userId: string;
  sessionId: string | null;
  entries: Revocation[];
  /** A leitura inicial terminou sem falha (o retrato é completo). */
  complete: boolean;
}

/** Divide as intenções em blocos; o que não couber fica só em memória. */
function pack(entries: Revocation[]): { slots: string[]; overflow: boolean } {
  const slots: Revocation[][] = Array.from({ length: LEDGER_SLOT_COUNT }, () => []);
  let overflow = false;
  for (const entry of entries) {
    const slot = slots.find(
      (candidate) => JSON.stringify([...candidate, entry]).length <= LEDGER_SLOT_MAX_CHARS,
    );
    if (slot) slot.push(entry);
    else overflow = true;
  }
  return { slots: slots.map((slot) => (slot.length > 0 ? JSON.stringify(slot) : "")), overflow };
}

class RevocationLedger {
  private userId: string | null = null;
  private sessionId: string | null = null;
  private entries: Revocation[] = [];
  private loading: Promise<void> = Promise.resolve();
  private loaded = false;
  private bindGeneration = 0;
  /** Não foi possível ler o que estava salvo: não retomar nada sozinho. */
  readFailed = false;
  /** A última gravação falhou ou não coube: a intenção vale só em memória. */
  writeFailed = false;
  /**
   * Alguma revogação DESTA sessão pode não estar gravada (marcador lido na
   * abertura ou falha neste processo): nada é retomado automaticamente.
   */
  durabilityLost = false;
  /** O marcador veio de um processo anterior (as intenções dele se perderam). */
  private lostFromPreviousProcess = false;
  private storage: LedgerStorage = defaultStorage;
  /** Último conteúdo gravado por bloco (só grava o que mudou). */
  private written: Array<string | null> = [];
  private legacyCleared = false;
  /**
   * Fila única de acesso ao armazenamento: leitura inicial, gravações,
   * marcador e limpeza rodam um de cada vez, na ordem em que foram pedidos.
   * Cada gravação tira o retrato da memória quando chega a vez dela — uma
   * gravação antiga nunca termina depois de uma nova e a sobrescreve.
   */
  private queue: Promise<void> = Promise.resolve();
  private pendingWrites = 0;
  private readonly listeners = new Set<Listener>();

  /** Conta e sessão atuais. Trocar de conta descarta o que está em memória. */
  bind(userId: string | null, sessionId: string | null): Promise<void> {
    if (userId === this.userId && this.loaded) {
      if (sessionId !== this.sessionId) {
        this.sessionId = sessionId;
        void this.dropLostMarkerIfOtherSession();
      }
      return this.loading;
    }
    if (userId === this.userId) {
      this.sessionId = sessionId;
      return this.loading;
    }
    // Gravação da conta anterior ainda na fila: ela vai encontrar outra conta
    // em memória, então leva junto o retrato final da conta que saiu.
    if (this.userId && this.pendingWrites > 0) {
      const snapshot: DetachedSnapshot = {
        userId: this.userId,
        sessionId: this.sessionId,
        entries: [...this.entries],
        complete: this.loaded && !this.readFailed,
      };
      void this.enqueue(() => this.writeDetached(snapshot));
    }
    this.bindGeneration += 1;
    const generation = this.bindGeneration;
    this.userId = userId;
    this.sessionId = sessionId;
    this.entries = [];
    this.loaded = false;
    this.readFailed = false;
    this.writeFailed = false;
    this.durabilityLost = false;
    this.lostFromPreviousProcess = false;
    this.written = [];
    this.legacyCleared = false;
    this.notify();
    if (!userId) {
      this.loaded = true;
      this.loading = Promise.resolve();
      return this.loading;
    }
    // Na fila: gravações pedidas antes terminam antes da leitura, e as pedidas
    // durante a leitura só gravam depois dela (com o que foi lido incluído).
    this.loading = this.enqueue(async () => {
      const { entries: loaded, failed } = await this.readStored(userId);
      let readFailed = failed;
      let lostSession: string | null = null;
      try {
        lostSession = await this.storage.getItem(ledgerLostKeyFor(userId));
      } catch {
        readFailed = true;
      }
      if (generation !== this.bindGeneration) return;
      this.readFailed = readFailed;
      // O que foi registrado enquanto lia também vale.
      for (const entry of loaded) {
        if (!this.entries.some((existing) => sameIntent(existing, entry))) this.entries.push(entry);
      }
      if (lostSession !== null) {
        if (lostSession === (this.sessionId ?? NO_SESSION)) {
          this.durabilityLost = true;
          this.lostFromPreviousProcess = true;
        } else {
          // Outra sessão: compartilhamentos da sessão antiga nunca são
          // retomados por esta (a retomada exige a mesma sessão de origem).
          await this.safeDelete(ledgerLostKeyFor(userId));
          // A conta pode ter mudado durante a exclusão.
          if (generation !== this.bindGeneration) return;
        }
      }
      this.loaded = true;
      this.notify();
    });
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
    this.notify();
    await this.persist(userId);
  }

  /** Remove só da conta `ownerUserId` (a que registrou); outra conta: nada. */
  async remove(entry: Revocation, ownerUserId: string | null = this.userId): Promise<void> {
    const userId = this.userId;
    if (!userId || ownerUserId !== userId) return;
    const before = this.entries.length;
    this.entries = this.entries.filter((existing) => !sameIntent(existing, entry));
    if (this.entries.length === before) return;
    this.notify();
    await this.persist(userId);
  }

  /** Exclusão de conta: não sobra nada desta conta no aparelho. */
  async clear(userId: string): Promise<void> {
    if (userId === this.userId) {
      this.entries = [];
      this.durabilityLost = false;
      this.notify();
    }
    // Na fila: uma gravação em voo não recria nada depois da limpeza.
    await this.enqueue(async () => {
      await this.safeDelete(ledgerKeyFor(userId));
      for (let slot = 0; slot < LEDGER_SLOT_COUNT; slot += 1) {
        await this.safeDelete(ledgerSlotKeyFor(userId, slot));
      }
      await this.safeDelete(ledgerLostKeyFor(userId));
      if (userId === this.userId) this.written = [];
    });
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private async safeDelete(key: string): Promise<void> {
    try {
      await this.storage.deleteItem(key);
    } catch {
      // Melhor esforço: o conteúdo é só de identificadores.
    }
  }

  private async dropLostMarkerIfOtherSession(): Promise<void> {
    const userId = this.userId;
    if (!userId || !this.durabilityLost || !this.lostFromPreviousProcess) return;
    this.durabilityLost = false;
    this.lostFromPreviousProcess = false;
    await this.enqueue(() => this.safeDelete(ledgerLostKeyFor(userId)));
    this.notify();
  }

  /** Lê todos os blocos (e o legado) da conta; `failed` se algum falhou. */
  private async readStored(userId: string): Promise<{ entries: Revocation[]; failed: boolean }> {
    const entries: Revocation[] = [];
    let failed = false;
    const keys = [ledgerKeyFor(userId)];
    for (let slot = 0; slot < LEDGER_SLOT_COUNT; slot += 1) {
      keys.push(ledgerSlotKeyFor(userId, slot));
    }
    for (const key of keys) {
      try {
        for (const entry of parseEntries(await this.storage.getItem(key))) {
          if (!entries.some((existing) => sameIntent(existing, entry))) entries.push(entry);
        }
      } catch {
        failed = true;
      }
    }
    return { entries, failed };
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Pede uma gravação; o retrato da memória é tirado quando chega a vez dela. */
  private persist(userId: string): Promise<void> {
    this.pendingWrites += 1;
    return this.enqueue(async () => {
      try {
        await this.writeCurrent(userId);
      } finally {
        this.pendingWrites -= 1;
      }
    });
  }

  private async writeCurrent(userId: string): Promise<void> {
    // Outra conta (ou leitura de novo em curso): quem saiu já deixou o próprio
    // retrato na fila (`writeDetached`).
    if (userId !== this.userId || !this.loaded) return;
    // A abertura não conseguiu ler tudo: gravar agora apagaria o que não foi
    // lido. Tenta ler de novo; se ainda falhar, não substitui nada.
    let unreadable = false;
    if (this.readFailed) {
      const stored = await this.readStored(userId);
      let lostSession: string | null = null;
      try {
        lostSession = await this.storage.getItem(ledgerLostKeyFor(userId));
      } catch {
        stored.failed = true;
      }
      if (userId !== this.userId) return;
      if (stored.failed) {
        unreadable = true;
      } else {
        for (const entry of stored.entries) {
          if (!this.entries.some((existing) => sameIntent(existing, entry))) {
            this.entries.push(entry);
          }
        }
        if (lostSession !== null && lostSession === (this.sessionId ?? NO_SESSION)) {
          this.durabilityLost = true;
          this.lostFromPreviousProcess = true;
        }
        this.readFailed = false;
        this.notify();
      }
    }
    const { slots, overflow } = pack(this.entries);
    let failed = overflow || unreadable;
    if (!unreadable) {
      try {
        for (let slot = 0; slot < LEDGER_SLOT_COUNT; slot += 1) {
          const value = slots[slot] ?? "";
          if (this.written[slot] === value) continue;
          if (value) await this.storage.setItem(ledgerSlotKeyFor(userId, slot), value);
          else await this.storage.deleteItem(ledgerSlotKeyFor(userId, slot));
          this.written[slot] = value;
        }
        // Migração da versão de bloco único.
        if (!this.legacyCleared) {
          await this.storage.deleteItem(ledgerKeyFor(userId));
          this.legacyCleared = true;
        }
      } catch {
        failed = true;
      }
    }
    this.writeFailed = failed;
    if (failed) {
      // Pelo menos o marcador mínimo: depois de reiniciar, não retomar nada
      // desta sessão sozinho.
      this.durabilityLost = true;
      try {
        await this.storage.setItem(ledgerLostKeyFor(userId), this.sessionId ?? NO_SESSION);
      } catch {
        // Armazenamento indisponível: durabilidade impossível (documentado).
      }
      this.notify();
      return;
    }
    // Tudo gravado e nada pendente: se a perda foi NESTE processo (as
    // intenções estavam todas em memória), ela foi resolvida.
    if (this.entries.length === 0 && this.durabilityLost && !this.lostFromPreviousProcess) {
      this.durabilityLost = false;
      await this.safeDelete(ledgerLostKeyFor(userId));
      this.notify();
    }
  }

  /**
   * Grava o retrato final de uma conta que já saiu da memória. Se a leitura
   * dela não tinha terminado (ou falhou), soma o que já estava gravado; se
   * ainda não der para ler, não substitui nada e deixa o marcador.
   */
  private async writeDetached(snapshot: DetachedSnapshot): Promise<void> {
    const { userId } = snapshot;
    let failed = false;
    try {
      const entries = [...snapshot.entries];
      if (!snapshot.complete) {
        const stored = await this.readStored(userId);
        if (stored.failed) throw new Error("blocos ilegíveis");
        for (const entry of stored.entries) {
          if (!entries.some((existing) => sameIntent(existing, entry))) entries.push(entry);
        }
      }
      const { slots, overflow } = pack(entries);
      failed = overflow;
      for (let slot = 0; slot < LEDGER_SLOT_COUNT; slot += 1) {
        const value = slots[slot] ?? "";
        if (value) await this.storage.setItem(ledgerSlotKeyFor(userId, slot), value);
        else await this.storage.deleteItem(ledgerSlotKeyFor(userId, slot));
      }
      await this.storage.deleteItem(ledgerKeyFor(userId));
    } catch {
      failed = true;
    }
    if (failed) {
      try {
        await this.storage.setItem(ledgerLostKeyFor(userId), snapshot.sessionId ?? NO_SESSION);
      } catch {
        // Armazenamento indisponível: durabilidade impossível (documentado).
      }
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
    this.durabilityLost = false;
    this.lostFromPreviousProcess = false;
    this.written = [];
    this.legacyCleared = false;
    this.queue = Promise.resolve();
    this.pendingWrites = 0;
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
