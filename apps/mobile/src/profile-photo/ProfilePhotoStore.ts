import type { ApiClient } from "../lib/api";
import { PhotoTransportError } from "./photo-transport";

/**
 * Cache das fotos de perfil (ADR 0022) — SÓ em memória.
 *
 * Regras:
 * - **Isolamento por conta**: o cache pertence à conta autenticada. Trocar de
 *   conta ou sair limpa tudo, aborta downloads em andamento e incrementa a
 *   "época": uma resposta atrasada da conta anterior é descartada ao chegar.
 * - **Sem disco**: nada de fotos de terceiros em arquivo, AsyncStorage ou
 *   cache HTTP. O app reabre sem nenhuma foto e pede de novo.
 * - **Limites**: no máximo {@link MAX_ENTRIES} pessoas e {@link MAX_BYTES}
 *   (estimados pelos `data:` URIs); a menos usada sai primeiro.
 * - **Revalidação**: depois de {@link SOFT_TTL_MS} a foto continua na tela e é
 *   conferida em segundo plano (`If-None-Match` → 304 barato). Depois de
 *   {@link HARD_TTL_MS} sem conseguir revalidar (offline, erro), a foto SAI
 *   e voltam as iniciais: uma autorização que não pôde ser reconfirmada não
 *   continua valendo.
 * - **Perda de acesso**: 404 do servidor (saiu do grupo, foto removida) tira a
 *   foto na hora. Mudança de participação em grupos marca tudo para revalidar.
 * - **Sem rajadas**: atualizações de GPS não disparam download; cada pessoa
 *   tem no máximo um pedido em andamento, e no máximo
 *   {@link MAX_CONCURRENT_DOWNLOADS} pedidos ao mesmo tempo no app.
 */

export const SOFT_TTL_MS = 2 * 60_000;
export const HARD_TTL_MS = 10 * 60_000;
/** Depois de uma falha (rede/5xx), espera antes de tentar de novo. */
export const RETRY_AFTER_FAILURE_MS = 30_000;
export const MAX_ENTRIES = 40;
export const MAX_BYTES = 6 * 1024 * 1024;
export const MAX_CONCURRENT_DOWNLOADS = 3;

type Downloader = Pick<ApiClient, "downloadProfilePhoto">;

type Entry =
  | {
      kind: "photo";
      dataUri: string;
      version: string | null;
      bytes: number;
      /** Última confirmação do servidor (200/304). */
      confirmedAt: number;
      /** Não pedir antes disto (falha recente). */
      retryAt: number;
    }
  | { kind: "none"; confirmedAt: number; retryAt: number }
  /** Conhecida só pela dica (versão da lista de membros), ainda não baixada. */
  | { kind: "hinted"; version: string; confirmedAt: 0; retryAt: number };

type Listener = () => void;
const CAPABILITIES_KEY = "\u0000capabilities";

export class ProfilePhotoStore {
  private accountId: string | null = null;
  private api: Downloader | null = null;
  private enabled = false;
  /** O servidor já respondeu sobre o recurso para a conta atual? */
  private capabilitiesKnown = false;
  private epoch = 0;
  /**
   * Muda a cada mudança de participação em grupos (`invalidateAll`). Uma
   * resposta 200/304 de um pedido autorizado ANTES disso não reconfirma nada:
   * a foto continua precisando de uma checagem nova (Codex P2).
   */
  private accessEpoch = 0;
  /** Um só timer, na próxima expiração (HARD_TTL) entre as fotos em cache. */
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly entries = new Map<string, Entry>();
  /**
   * Geração por pessoa: muda quando a própria pessoa troca/remove a foto.
   * Um download iniciado antes disso é descartado ao chegar — uma resposta
   * antiga nunca recria uma foto removida nem desfaz uma troca.
   */
  private readonly generations = new Map<string, number>();
  private readonly inflight = new Set<string>();
  private readonly controllers = new Set<AbortController>();
  private readonly queue: Array<() => void> = [];
  private active = 0;
  private readonly listeners = new Map<string, Set<Listener>>();
  /** Avisados de QUALQUER mudança de foto (ex.: cache dos marcadores do mapa). */
  private readonly changeListeners = new Set<(userId: string) => void>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  // --- ciclo de vida ---

  /** Conta autenticada atual (ou `null`). Outra conta → tudo é descartado. */
  configure(accountId: string | null, api: Downloader | null): void {
    if (accountId !== this.accountId) {
      this.reset();
      this.accountId = accountId;
      this.enabled = false;
      this.capabilitiesKnown = false;
      this.notify(CAPABILITIES_KEY);
    }
    this.api = accountId ? api : null;
  }

  /** O servidor oferece o recurso? Desligado → só iniciais, nada é pedido. */
  setEnabled(accountId: string, enabled: boolean): void {
    if (accountId !== this.accountId) return;
    const changed = enabled !== this.enabled || !this.capabilitiesKnown;
    this.capabilitiesKnown = true;
    if (!changed) return;
    this.enabled = enabled;
    if (!enabled) this.clearEntries();
    this.notify(CAPABILITIES_KEY);
  }

  isEnabled(): boolean {
    return this.enabled && this.accountId !== null;
  }

  /** `unknown` até o servidor responder (a etapa do cadastro espera por isto). */
  capabilityState(): "unknown" | "enabled" | "disabled" {
    if (!this.accountId || !this.capabilitiesKnown) return "unknown";
    return this.enabled ? "enabled" : "disabled";
  }

  currentAccount(): string | null {
    return this.accountId;
  }

  /** Logout/troca de conta: aborta pedidos, descarta respostas atrasadas, limpa. */
  reset(): void {
    this.epoch += 1;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    this.inflight.clear();
    this.queue.length = 0;
    this.active = 0;
    this.generations.clear();
    this.clearEntries();
    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
  }

  private bumpGeneration(userId: string): void {
    this.generations.set(userId, (this.generations.get(userId) ?? 0) + 1);
  }

  private clearEntries(): void {
    const keys = [...this.entries.keys()];
    this.entries.clear();
    for (const key of keys) this.notify(key);
  }

  // --- leitura ---

  /** `data:` URI para exibir, ou `null` (→ iniciais). Nunca bloqueia. */
  get(userId: string): string | null {
    if (!this.isEnabled()) return null;
    const entry = this.entries.get(userId);
    if (!entry || entry.kind !== "photo") return null;
    if (this.now() - entry.confirmedAt > HARD_TTL_MS) return null;
    return entry.dataUri;
  }

  /**
   * Dica vinda de uma resposta já autorizada (lista de membros, /me):
   * `null` = a pessoa não tem foto (nada é pedido); versão diferente da que
   * está em cache = foto trocada (revalida). `undefined` = sem dica.
   */
  hint(userId: string, version: string | null | undefined): void {
    if (version === undefined || !this.isEnabled()) return;
    const entry = this.entries.get(userId);
    if (version === null) {
      if (entry?.kind === "photo") {
        // A dica pode ser mais velha que a foto em cache (ex.: acabou de ser
        // enviada): não apaga, só força reconfirmar com o servidor.
        entry.confirmedAt = Math.min(entry.confirmedAt, this.now() - SOFT_TTL_MS - 1);
        entry.retryAt = 0;
        this.armExpiry();
        return;
      }
      if (entry?.kind !== "none") {
        this.set(userId, { kind: "none", confirmedAt: this.now(), retryAt: 0 });
      }
      return;
    }
    if (entry?.kind === "photo" && entry.version === version) return;
    if (entry?.kind === "hinted" && entry.version === version) return;
    if (entry?.kind === "photo") {
      // Mantém a foto antiga visível enquanto a nova chega.
      entry.confirmedAt = Math.min(entry.confirmedAt, this.now() - SOFT_TTL_MS - 1);
      entry.retryAt = 0;
      this.armExpiry();
      return;
    }
    this.set(userId, { kind: "hinted", version, confirmedAt: 0, retryAt: 0 });
  }

  /** Busca/revalida se necessário. Idempotente e barato quando está fresco. */
  ensure(userId: string): void {
    if (!this.isEnabled() || !this.api || !userId) return;
    if (this.inflight.has(userId)) return;
    const entry = this.entries.get(userId);
    const now = this.now();
    // Passou do prazo máximo sem reconfirmação: a tela troca para as iniciais.
    if (entry?.kind === "photo" && now - entry.confirmedAt > HARD_TTL_MS) this.notify(userId);
    if (entry) {
      if (now < entry.retryAt) return;
      if (entry.kind !== "hinted" && now - entry.confirmedAt < SOFT_TTL_MS) return;
    }
    this.inflight.add(userId);
    this.schedule(() => this.fetch(userId, this.epoch));
  }

  /** Participação em grupos mudou: tudo precisa ser reconfirmado. */
  invalidateAll(): void {
    this.accessEpoch += 1;
    for (const entry of this.entries.values()) {
      entry.confirmedAt = Math.min(entry.confirmedAt, this.now() - SOFT_TTL_MS - 1);
      entry.retryAt = 0;
    }
    for (const key of [...this.entries.keys()]) this.notify(key);
    // Quem está na tela agora é reconfirmado JÁ (não no próximo ciclo de 2 min):
    // um 404 tira a foto assim que o servidor responder.
    for (const key of [...this.listeners.keys()]) {
      if (key !== CAPABILITIES_KEY && this.entries.has(key)) this.ensure(key);
    }
  }

  /** A própria pessoa acabou de enviar: mostra a nova sem baixar de novo. */
  setOwn(userId: string, dataUri: string, version: string): void {
    if (userId !== this.accountId) return;
    this.bumpGeneration(userId);
    this.set(userId, {
      kind: "photo",
      dataUri,
      version,
      bytes: dataUri.length,
      confirmedAt: this.now(),
      retryAt: 0,
    });
  }

  /** A própria pessoa removeu: iniciais na hora. */
  removeOwn(userId: string): void {
    if (userId !== this.accountId) return;
    this.bumpGeneration(userId);
    this.set(userId, { kind: "none", confirmedAt: this.now(), retryAt: 0 });
  }

  /**
   * Fotos de GRUPO (missão 05.03): a chave é o id do grupo, não o da conta,
   * então `setOwn`/`removeOwn` (que só aceitam a própria conta) não servem.
   * Mesmo efeito — invalida downloads em andamento (geração) e mostra o novo
   * estado na hora — e só com uma conta configurada (logout já limpou tudo).
   */
  setLocal(key: string, dataUri: string, version: string): void {
    if (!this.accountId || !key) return;
    this.bumpGeneration(key);
    this.set(key, {
      kind: "photo",
      dataUri,
      version,
      bytes: dataUri.length,
      confirmedAt: this.now(),
      retryAt: 0,
    });
  }

  removeLocal(key: string): void {
    if (!this.accountId || !key) return;
    this.bumpGeneration(key);
    this.set(key, { kind: "none", confirmedAt: this.now(), retryAt: 0 });
  }

  // --- assinatura (React) ---

  subscribe(userId: string, listener: Listener): () => void {
    let set = this.listeners.get(userId);
    if (!set) {
      set = new Set();
      this.listeners.set(userId, set);
    }
    set.add(listener);
    return () => {
      set!.delete(listener);
      if (set!.size === 0) this.listeners.delete(userId);
    };
  }

  /**
   * Toda mudança na foto de qualquer pessoa (troca, remoção, perda de acesso,
   * expiração, logout). Usado para tirar da memória cópias derivadas da foto.
   */
  subscribeAll(listener: (userId: string) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  subscribeCapabilities(listener: Listener): () => void {
    return this.subscribe(CAPABILITIES_KEY, listener);
  }

  /** Diagnóstico/testes: tamanho do cache, sem conteúdo. */
  stats(): { entries: number; bytes: number; inflight: number; queued: number } {
    let bytes = 0;
    for (const entry of this.entries.values()) if (entry.kind === "photo") bytes += entry.bytes;
    return {
      entries: this.entries.size,
      bytes,
      inflight: this.inflight.size,
      queued: this.queue.length,
    };
  }

  // --- interno ---

  private notify(key: string): void {
    this.armExpiry();
    if (key !== CAPABILITIES_KEY) {
      for (const listener of [...this.changeListeners]) listener(key);
    }
    const set = this.listeners.get(key);
    if (!set) return;
    for (const listener of [...set]) listener();
  }

  /**
   * Agenda o aviso da próxima expiração: no prazo máximo a tela troca a foto
   * pelas iniciais na hora, sem depender da checagem periódica (Codex P2).
   */
  private armExpiry(): void {
    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    const now = this.now();
    let next = Infinity;
    for (const entry of this.entries.values()) {
      if (entry.kind !== "photo") continue;
      const at = entry.confirmedAt + HARD_TTL_MS;
      if (at >= now) next = Math.min(next, at);
    }
    if (next === Infinity) return;
    this.expiryTimer = setTimeout(
      () => {
        this.expiryTimer = null;
        const t = this.now();
        const expired: string[] = [];
        for (const [key, entry] of this.entries) {
          if (entry.kind === "photo" && t - entry.confirmedAt > HARD_TTL_MS) expired.push(key);
        }
        for (const key of expired) this.notify(key);
        this.armExpiry();
      },
      next - now + 1,
    );
  }

  private set(userId: string, entry: Entry): void {
    // Reinsere para manter a ordem de uso (LRU = primeira chave do Map).
    this.entries.delete(userId);
    this.entries.set(userId, entry);
    this.evict(userId);
    this.notify(userId);
  }

  private evict(keep: string): void {
    let bytes = this.stats().bytes;
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= MAX_ENTRIES && bytes <= MAX_BYTES) break;
      if (key === keep) continue;
      this.entries.delete(key);
      if (entry.kind === "photo") bytes -= entry.bytes;
      this.notify(key);
    }
  }

  private schedule(task: () => Promise<void>): void {
    const run = () => {
      this.active += 1;
      void task().finally(() => {
        this.active = Math.max(0, this.active - 1);
        const next = this.queue.shift();
        if (next) next();
      });
    };
    if (this.active < MAX_CONCURRENT_DOWNLOADS) run();
    else this.queue.push(run);
  }

  private async fetch(userId: string, epoch: number): Promise<void> {
    const api = this.api;
    if (!api || epoch !== this.epoch) return;
    const controller = new AbortController();
    this.controllers.add(controller);
    const before = this.entries.get(userId);
    const known = before?.kind === "photo" ? before.version : null;
    const generation = this.generations.get(userId) ?? 0;
    const access = this.accessEpoch;
    try {
      const result = await api.downloadProfilePhoto(userId, known, controller.signal);
      // Resposta de outra conta (ou de antes de um logout): descartada.
      if (epoch !== this.epoch) return;
      // A própria pessoa trocou/removeu a foto enquanto isto vinha: descartada.
      if (generation !== (this.generations.get(userId) ?? 0)) return;
      const now = this.now();
      // Autorizado antes de uma mudança de grupo: 200/304 não valem como
      // reconfirmação (um 404 vale: tirar a foto é sempre seguro).
      const authorizedBefore = access !== this.accessEpoch;
      if (authorizedBefore && (result.status === 200 || result.status === 304)) return;
      if (result.status === 200 && "dataUri" in result) {
        this.set(userId, {
          kind: "photo",
          dataUri: result.dataUri,
          version: result.version,
          bytes: result.dataUri.length,
          confirmedAt: now,
          retryAt: 0,
        });
      } else if (result.status === 304) {
        const current = this.entries.get(userId);
        if (current?.kind === "photo") {
          current.confirmedAt = now;
          current.retryAt = 0;
          this.notify(userId);
        }
      } else if (result.status >= 400 && result.status < 500 && result.status !== 429) {
        // 404 (sem acesso, sem foto, recurso desligado), 401/403: iniciais.
        this.set(userId, { kind: "none", confirmedAt: now, retryAt: 0 });
      } else {
        this.markFailure(userId, now);
      }
    } catch (error) {
      if (epoch !== this.epoch) return;
      if (error instanceof PhotoTransportError && error.reason === "aborted") return;
      this.markFailure(userId, this.now());
    } finally {
      this.controllers.delete(controller);
      if (epoch === this.epoch) {
        this.inflight.delete(userId);
        // Houve mudança de grupo durante o pedido: checar de novo agora, com
        // a participação atual, para quem está na tela.
        if (access !== this.accessEpoch && this.listeners.has(userId)) this.ensure(userId);
      }
    }
  }

  /** Rede/5xx/429: mantém o que havia (até o HARD_TTL) e espera para tentar. */
  private markFailure(userId: string, now: number): void {
    const current = this.entries.get(userId);
    if (current) {
      current.retryAt = now + RETRY_AFTER_FAILURE_MS;
      this.notify(userId);
    } else {
      this.set(userId, { kind: "none", confirmedAt: 0, retryAt: now + RETRY_AFTER_FAILURE_MS });
    }
  }
}

/** Instância única do app (como os controladores de localização). */
export const profilePhotoStore = new ProfilePhotoStore();

/**
 * Fotos de GRUPO (missão 05.03): a mesma loja — só em memória, com TTL,
 * limites, downloads concorrentes limitados e descarte no logout — com a
 * chave sendo o id do grupo e o download apontando para `/groups/:id/photo`.
 */
export const groupPhotoStore = new ProfilePhotoStore();
