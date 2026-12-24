import { AppState, type AppStateStatus } from "react-native";
import {
  ApiError,
  type ApiClient,
  type DeviceChargingState,
  type DeviceStatusActivityKind,
} from "../lib/api";
import { serverNow as estimatedServerNow } from "../lib/server-clock";
import { addLocationTickListener } from "../live-location/background-location";
import { readBatterySnapshot, watchChargingState, type BatterySnapshot } from "./battery";
import {
  RELEVANT_CHANGE_MIN_INTERVAL_SECONDS,
  UNSUPPORTED_BACKOFF_MS,
  batteryBandOf,
  resolveParams,
  type ClientDeviceStatusParams,
} from "./device-status-params";

/**
 * Compartilhamento de bateria e conectividade de UMA atividade (ADR 0020).
 *
 * Ciclo:
 * - ativação: uma chamada ao servidor e, logo depois, a primeira amostra.
 *   Nunca é aguardada pelo SOS: quem chama dispara e segue;
 * - periódico: a cada `updateIntervalSeconds` (30 s) **só com o app em
 *   primeiro plano** — o timer é desligado em segundo plano;
 * - com a tela bloqueada, só se a localização ao vivo estiver ligada: o envio
 *   aproveita a execução que ela já mantém (sem serviço, tarefa ou wake lock
 *   próprios). Sem localização ao vivo, o envio para até o app voltar;
 * - ao voltar ao app, ao reconectar e quando o carregador ou a faixa de
 *   bateria mudam (no máximo a cada 15 s): amostra nova.
 *
 * Sem fila: amostra que falha por rede é descartada. Ao reconectar o app lê a
 * bateria de novo e envia só o estado vigente — nunca um histórico.
 *
 * Interrupção: revogação, fim da atividade, perda de acesso, outra origem,
 * logout e recurso desligado. Todo timer e ouvinte é removido na hora. A
 * revogação feita sem conexão para a coleta imediatamente e é repetida no
 * servidor quando a comunicação volta (até lá o servidor não sabe dela).
 */

export type DeviceStatusState =
  "IDLE" | "STARTING" | "ACTIVE" | "STOPPED" | "UNSUPPORTED" | "OTHER_SOURCE";

export interface DeviceStatusSnapshot {
  state: DeviceStatusState;
  /** Último envio aceito (relógio local, ms). */
  lastSentAt: number | null;
  /** Último envio falhou por rede: o grupo pode estar vendo informação antiga. */
  degraded: boolean;
}

export interface DeviceStatusDeps {
  readBattery?: () => Promise<BatterySnapshot>;
  watchCharging?: (onChange: (state: DeviceChargingState) => void) => { remove: () => void };
  addTick?: (listener: () => void) => () => void;
  addAppStateListener?: (listener: (state: AppStateStatus) => void) => { remove: () => void };
  isForeground?: () => boolean;
  now?: () => number;
  serverNow?: () => number;
}

type Api = Pick<ApiClient, "startDeviceStatus" | "sendDeviceStatus" | "stopDeviceStatus">;
type Listener = (snapshot: DeviceStatusSnapshot) => void;

/** API sem suporte ou recurso desligado: não insistir por um tempo. */
let unsupportedUntil = 0;

export function isDeviceStatusSupportedHint(now: number = Date.now()): boolean {
  return now >= unsupportedUntil;
}

export function markDeviceStatusUnsupported(now: number = Date.now()): void {
  unsupportedUntil = now + UNSUPPORTED_BACKOFF_MS;
}

/** 404 de rota inexistente (API antiga) ou do recurso desligado. */
function isUnsupportedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 404 &&
    (error.code === "DEVICE_STATUS_UNAVAILABLE" || error.code === "NOT_FOUND")
  );
}

function isNetworkError(error: unknown): boolean {
  return !(error instanceof ApiError) || error.code === "NETWORK" || error.status >= 500;
}

export class DeviceStatusController {
  private snapshot: DeviceStatusSnapshot = { state: "IDLE", lastSentAt: null, degraded: false };
  private readonly listeners = new Set<Listener>();
  private params: ClientDeviceStatusParams = resolveParams(undefined);
  private shareId: string | null = null;
  private sequence = 0;
  private serverOffsetMs = 0;
  /** RTT da melhor estimativa do relógio do servidor (menor = mais confiável). */
  private bestRttMs = Number.POSITIVE_INFINITY;
  /** Já tentou de novo depois de um TOO_OLD (evita laço). */
  private retriedTooOld = false;
  private lastAttemptAt = 0;
  private inFlight = false;
  private lastSent: BatterySnapshot | null = null;
  /** Revogação que não chegou ao servidor (sem conexão): repetida no resync. */
  private pendingRevocation: string | null = null;
  /** Revogação enviada e ainda sem resposta: ativar de novo espera por ela. */
  private revocationInFlight: Promise<void> | null = null;
  /**
   * Geração da ativação. Parar ou ativar de novo a incrementa: uma resposta de
   * ativação que chega depois (sucesso ou erro) de uma tentativa superada é
   * ignorada e nunca muda o estado da tentativa atual.
   */
  private startGeneration = 0;
  /** A pessoa quer compartilhar (ativação falhou por rede): tentar de novo no resync. */
  private wanted = false;
  private interval: ReturnType<typeof setInterval> | null = null;
  private detachers: Array<() => void> = [];

  private readonly readBattery: () => Promise<BatterySnapshot>;
  private readonly watchCharging: NonNullable<DeviceStatusDeps["watchCharging"]>;
  private readonly addTick: NonNullable<DeviceStatusDeps["addTick"]>;
  private readonly addAppStateListener: NonNullable<DeviceStatusDeps["addAppStateListener"]>;
  private readonly isForeground: () => boolean;
  private readonly now: () => number;
  private readonly serverNow: () => number;

  constructor(
    readonly kind: DeviceStatusActivityKind,
    readonly activityId: string,
    private readonly api: Api,
    deps: DeviceStatusDeps = {},
  ) {
    this.readBattery = deps.readBattery ?? readBatterySnapshot;
    this.watchCharging = deps.watchCharging ?? watchChargingState;
    this.addTick = deps.addTick ?? addLocationTickListener;
    this.addAppStateListener =
      deps.addAppStateListener ?? ((listener) => AppState.addEventListener("change", listener));
    this.isForeground = deps.isForeground ?? (() => AppState.currentState === "active");
    this.now = deps.now ?? Date.now;
    this.serverNow = deps.serverNow ?? (() => estimatedServerNow(this.now()));
  }

  getSnapshot(): DeviceStatusSnapshot {
    return this.snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isActive(): boolean {
    return this.snapshot.state === "ACTIVE";
  }

  /** Timers e ouvintes vivos (testes de vazamento). */
  attachedCount(): number {
    return this.detachers.length + (this.interval ? 1 : 0);
  }

  private update(patch: Partial<DeviceStatusSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener(this.snapshot);
  }

  /**
   * Ativa (consentimento já dado). Nunca lança: qualquer falha vira estado.
   * `replaceOtherSource` só por ação explícita da pessoa ("usar este aparelho").
   */
  async start(options: { replaceOtherSource?: boolean } = {}): Promise<boolean> {
    if (this.isActive() || this.snapshot.state === "STARTING") return this.isActive();
    if (!isDeviceStatusSupportedHint(this.now())) {
      this.update({ state: "UNSUPPORTED" });
      return false;
    }
    this.wanted = true;
    const generation = ++this.startGeneration;
    const superseded = () => generation !== this.startGeneration;
    this.update({ state: "STARTING", degraded: false });
    // Revogação em voo: espera a resposta antes de qualquer outra coisa.
    if (this.revocationInFlight) {
      await this.revocationInFlight;
      if (superseded() || !this.wanted) return false;
    }
    // Revogação anterior ainda não confirmada pelo servidor: resolve ANTES de
    // ativar. Senão a ativação (idempotente na mesma sessão) devolveria o
    // compartilhamento antigo e a revogação atrasada o derrubaria depois.
    if (this.pendingRevocation) {
      const pending = this.pendingRevocation;
      try {
        await this.api.stopDeviceStatus(this.kind, this.activityId, pending);
        if (this.pendingRevocation === pending) this.pendingRevocation = null;
      } catch (error) {
        if (superseded()) return false;
        if (isNetworkError(error)) {
          this.update({ state: "IDLE", degraded: true });
          return false;
        }
        if (this.pendingRevocation === pending) this.pendingRevocation = null;
      }
      if (superseded() || !this.wanted) return false;
    }
    // Revogação do aparelho inteiro (preferência desligada) pendente ou em voo.
    if (hasDeviceRevocationWork()) {
      const deviceSettled = await settleDeviceRevocation();
      if (superseded() || !this.wanted) return false;
      if (!deviceSettled) {
        this.update({ state: "IDLE", degraded: true });
        return false;
      }
    }
    let response;
    const startSentAt = this.now();
    try {
      response = await this.api.startDeviceStatus(
        this.kind,
        this.activityId,
        options.replaceOtherSource === true,
      );
    } catch (error) {
      // Tentativa superada (parou ou ativou de novo): o erro dela não vale mais.
      if (superseded()) return false;
      if (isUnsupportedError(error)) {
        markDeviceStatusUnsupported(this.now());
        this.wanted = false;
        this.update({ state: "UNSUPPORTED" });
      } else if (error instanceof ApiError && error.code === "DEVICE_STATUS_OTHER_SOURCE") {
        this.wanted = false;
        this.update({ state: "OTHER_SOURCE" });
      } else if (isNetworkError(error)) {
        // Mantém a intenção: tenta de novo ao reconectar ou voltar ao app.
        this.update({ state: "IDLE", degraded: true });
      } else {
        // Atividade encerrada, sem permissão ou sem acesso: nada a coletar.
        this.wanted = false;
        this.update({ state: "STOPPED" });
      }
      return false;
    }
    // Tentativa superada por outra ativação em andamento ou já ativa: essa
    // cuida do compartilhamento (a mesma sessão só tem um ativo por atividade).
    if (superseded() && this.wanted) return false;
    // A pessoa revogou enquanto a ativação estava em voo.
    if (superseded() || !this.wanted) {
      void this.api.stopDeviceStatus(this.kind, this.activityId, response.shareId).catch(() => {
        this.pendingRevocation = response.shareId;
      });
      return false;
    }

    this.shareId = response.shareId;
    this.sequence = Math.max(this.sequence, response.lastSequence);
    this.params = resolveParams(response.params);
    this.serverOffsetMs = this.serverNow() - this.now();
    this.bestRttMs = Number.POSITIVE_INFINITY;
    this.noteServerTime(response.serverNow, startSentAt, this.now());
    this.update({ state: "ACTIVE", degraded: false });
    this.attach();
    void this.sendNow("start");
    return true;
  }

  private attach(): void {
    this.detach();
    const appState = this.addAppStateListener((state) => {
      if (state === "active") {
        this.startTimer();
        void this.sendNow("foreground");
      } else {
        // Em segundo plano o timer JS não é confiável nem desejável: sem
        // localização ao vivo, o envio para até a pessoa voltar ao app.
        this.stopTimer();
      }
    });
    const charging = this.watchCharging((state) => {
      // Só em primeiro plano: em segundo plano, envio apenas pela execução que
      // a localização ao vivo já mantém (ouvinte de tick), nunca por evento.
      if (!this.isForeground()) return;
      if (this.lastSent && state !== this.lastSent.chargingState) {
        void this.sendNow("change");
      }
    });
    const tick = this.addTick(() => {
      if (this.now() - this.lastAttemptAt >= this.params.updateIntervalSeconds * 1000) {
        void this.sendNow("tick");
      }
    });
    this.detachers = [() => appState.remove(), () => charging.remove(), tick];
    if (this.isForeground()) this.startTimer();
  }

  private startTimer(): void {
    this.stopTimer();
    this.interval = setInterval(() => {
      void this.sendNow("interval");
    }, this.params.updateIntervalSeconds * 1000);
  }

  private stopTimer(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  private detach(): void {
    this.stopTimer();
    for (const detach of this.detachers) detach();
    this.detachers = [];
  }

  /**
   * Lê a bateria AGORA e envia só esse estado. Pula (sem fila) quando já há um
   * envio em voo ou quando o intervalo mínimo ainda não passou.
   */
  async sendNow(
    reason: "start" | "interval" | "tick" | "foreground" | "change" | "resync",
  ): Promise<void> {
    if (!this.isActive() || this.inFlight || !this.shareId) return;
    const sinceLast = this.now() - this.lastAttemptAt;
    const minimum =
      reason === "change"
        ? Math.max(RELEVANT_CHANGE_MIN_INTERVAL_SECONDS, this.params.minIntervalSeconds)
        : this.params.minIntervalSeconds;
    // Reconexão depois de falha de rede: o servidor não recebeu a última
    // tentativa, então a amostra nova sai já, sem esperar o intervalo mínimo.
    const reconnecting = reason === "resync" && this.snapshot.degraded;
    if (reason !== "start" && !reconnecting && sinceLast < minimum * 1000) return;

    this.inFlight = true;
    const shareId = this.shareId;
    let retryNow = false;
    try {
      const battery = await this.readBattery().catch((): BatterySnapshot => ({
        batteryLevel: null,
        chargingState: "UNKNOWN",
      }));
      if (reason === "change" && this.lastSent && !this.isRelevantChange(battery)) return;
      if (!this.isActive() || this.shareId !== shareId) return;
      this.lastAttemptAt = this.now();
      this.sequence += 1;
      const sentAt = this.now();
      const result = await this.api.sendDeviceStatus(this.kind, this.activityId, {
        shareId,
        sequence: this.sequence,
        batteryLevel: battery.batteryLevel,
        chargingState: battery.chargingState,
        capturedAt: new Date(this.now() + this.serverOffsetMs).toISOString(),
      });
      if (this.shareId !== shareId) return;
      this.noteServerTime(result.serverNow, sentAt, this.now(), result.result === "TOO_OLD");
      if (result.result === "ACCEPTED") {
        this.lastSent = battery;
        this.retriedTooOld = false;
        this.update({ lastSentAt: this.now(), degraded: false });
      } else if (result.result === "TOO_OLD") {
        // Relógio estimado atrasado (ex.: resposta da ativação demorou): a
        // estimativa acabou de ser refeita; tenta UMA vez já, com leitura nova.
        // Se ainda for recusada, avisa e espera o próximo ciclo.
        this.update({ degraded: true });
        if (!this.retriedTooOld) {
          this.retriedTooOld = true;
          retryNow = true;
        }
      } else if (result.result === "DUPLICATE") {
        // Sequência atrás da do servidor (ex.: processo reiniciado): retoma.
        void this.resume();
      }
    } catch (error) {
      // Resposta atrasada de um compartilhamento que já foi trocado ou parado
      // não pode derrubar o atual.
      if (this.shareId === shareId) await this.handleSendError(error);
    } finally {
      this.inFlight = false;
    }
    if (retryNow) await this.sendNow("start");
  }

  /**
   * Estima o relógio do servidor pelo ponto médio da requisição. Fica com a
   * amostra de menor RTT: uma resposta que demorou (rede lenta, app suspenso)
   * não desvia a estimativa. `force` refaz a estimativa (depois de TOO_OLD).
   */
  private noteServerTime(iso: string, sentAt: number, receivedAt: number, force = false): void {
    const server = Date.parse(iso);
    if (Number.isNaN(server)) return;
    const rtt = Math.max(0, receivedAt - sentAt);
    if (!force && rtt > this.bestRttMs) return;
    this.bestRttMs = rtt;
    this.serverOffsetMs = server - (sentAt + rtt / 2);
  }

  private isRelevantChange(battery: BatterySnapshot): boolean {
    const previous = this.lastSent;
    if (!previous) return true;
    if (previous.chargingState !== battery.chargingState) return true;
    if (previous.batteryLevel === null || battery.batteryLevel === null) {
      return previous.batteryLevel !== battery.batteryLevel;
    }
    return batteryBandOf(previous.batteryLevel) !== batteryBandOf(battery.batteryLevel);
  }

  /**
   * Recuperação da sequência (DUPLICATE). Só serve para RETOMAR o mesmo
   * compartilhamento: se a resposta trouxer outro (o nosso já foi encerrado no
   * servidor) ou chegar depois de a pessoa parar, o compartilhamento devolvido
   * é revogado — a recuperação nunca cria um compartilhamento novo sozinha.
   */
  private async resume(): Promise<void> {
    const shareId = this.shareId;
    const generation = this.startGeneration;
    try {
      const response = await this.api.startDeviceStatus(this.kind, this.activityId, false);
      const stillCurrent =
        generation === this.startGeneration && this.isActive() && this.shareId === shareId;
      if (stillCurrent && response.shareId === shareId) {
        this.sequence = Math.max(this.sequence, response.lastSequence);
        return;
      }
      if (response.shareId === this.shareId && this.isActive()) return;
      await this.revokeOrphan(response.shareId);
      if (stillCurrent) await this.stop({ notifyBackend: false });
    } catch (error) {
      if (generation === this.startGeneration && this.shareId === shareId) {
        await this.handleSendError(error);
      }
    }
  }

  /** Revoga um compartilhamento que ninguém autorizou manter; sem rede, fica pendente. */
  private async revokeOrphan(orphanShareId: string): Promise<void> {
    try {
      await this.api.stopDeviceStatus(this.kind, this.activityId, orphanShareId);
    } catch (error) {
      if (isNetworkError(error)) this.pendingRevocation = orphanShareId;
    }
  }

  /**
   * Retomada automática (app reiniciado com compartilhamento ainda ativo no
   * servidor para esta sessão). Só quando nada aconteceu neste processo: se a
   * pessoa parou aqui — mesmo com a revogação ainda pendente —, nunca retoma.
   */
  canAutoResume(): boolean {
    return this.snapshot.state === "IDLE" && !this.wanted && this.pendingRevocation === null;
  }

  private async handleSendError(error: unknown): Promise<void> {
    if (isUnsupportedError(error)) {
      markDeviceStatusUnsupported(this.now());
      await this.stop({ notifyBackend: false, state: "UNSUPPORTED" });
      return;
    }
    if (error instanceof ApiError && error.status === 429) return;
    if (isNetworkError(error)) {
      // Sem fila: a próxima amostra será lida de novo, na hora do envio.
      this.update({ degraded: true });
      return;
    }
    // Compartilhamento encerrado, trocado, atividade fechada ou sem acesso.
    await this.stop({ notifyBackend: false });
  }

  /**
   * Para a coleta IMEDIATAMENTE (timers e ouvintes removidos antes de qualquer
   * rede). Com `notifyBackend`, avisa o servidor; sem conexão, guarda a
   * revogação para repetir quando a comunicação voltar.
   */
  async stop(options: { notifyBackend?: boolean; state?: DeviceStatusState } = {}): Promise<void> {
    const shareId = this.shareId;
    const wasRunning = this.isActive() || this.snapshot.state === "STARTING";
    this.wanted = false;
    this.startGeneration += 1;
    this.detach();
    this.shareId = null;
    this.lastSent = null;
    if (wasRunning || options.state) {
      this.update({ state: options.state ?? "STOPPED", degraded: false });
    }
    if (options.notifyBackend && shareId) {
      // Registrada ANTES de esperar a rede: uma reativação nesse intervalo vê a
      // revogação e espera por ela (a ativação é idempotente na mesma sessão e
      // devolveria o compartilhamento que está sendo revogado).
      this.pendingRevocation = shareId;
      const attempt = this.api.stopDeviceStatus(this.kind, this.activityId, shareId).then(
        () => {
          if (this.pendingRevocation === shareId) this.pendingRevocation = null;
        },
        (error: unknown) => {
          if (!isNetworkError(error) && this.pendingRevocation === shareId) {
            this.pendingRevocation = null;
          }
        },
      );
      this.revocationInFlight = attempt;
      await attempt;
      if (this.revocationInFlight === attempt) this.revocationInFlight = null;
    }
  }

  /** Volta ao app ou reconexão: reconcilia revogação, retoma ou envia agora. */
  async resync(): Promise<void> {
    if (this.pendingRevocation) {
      const shareId = this.pendingRevocation;
      try {
        await this.api.stopDeviceStatus(this.kind, this.activityId, shareId);
        this.pendingRevocation = null;
      } catch (error) {
        if (!isNetworkError(error)) this.pendingRevocation = null;
      }
    }
    if (this.isActive()) {
      await this.sendNow("resync");
    } else if (this.wanted && this.snapshot.state === "IDLE") {
      await this.start();
    }
  }

  /** Só para testes. */
  hasPendingRevocation(): boolean {
    return this.pendingRevocation !== null;
  }
}

// ------------------------------------------------------------------
// Registro por atividade
// ------------------------------------------------------------------

const controllers = new Map<string, DeviceStatusController>();

export function getDeviceStatusController(
  kind: DeviceStatusActivityKind,
  activityId: string,
  api: Api,
  deps?: DeviceStatusDeps,
): DeviceStatusController {
  const key = `${kind}:${activityId}`;
  let controller = controllers.get(key);
  if (!controller) {
    controller = new DeviceStatusController(kind, activityId, api, deps);
    controllers.set(key, controller);
  }
  return controller;
}

export function findDeviceStatusController(
  kind: DeviceStatusActivityKind,
  activityId: string,
): DeviceStatusController | null {
  return controllers.get(`${kind}:${activityId}`) ?? null;
}

/**
 * Revogação de TODO o aparelho pendente (desligou a preferência sem conexão):
 * repetida no resync. Até confirmar, nada é retomado automaticamente.
 */
let pendingDeviceRevocation: Pick<ApiClient, "stopDeviceStatusForThisDevice"> | null = null;

export function hasPendingDeviceRevocation(): boolean {
  return pendingDeviceRevocation !== null;
}

/**
 * A pessoa desligou "Bateria e conexão": para a coleta local na hora e revoga
 * no servidor tudo que tem esta sessão como origem — inclusive compartilhamentos
 * que o app ainda não restaurou (ex.: depois de reiniciar).
 */
export async function revokeAllDeviceStatusForThisDevice(
  api: Pick<ApiClient, "stopDeviceStatusForThisDevice">,
): Promise<void> {
  pendingDeviceRevocation = api;
  await stopAllDeviceStatus({ notifyBackend: true });
  await reconcileDeviceRevocation();
}

let deviceRevocationInFlight: Promise<void> | null = null;

/** Uma revogação do aparelho por vez; chamadas concorrentes esperam a mesma. */
function reconcileDeviceRevocation(): Promise<void> {
  if (deviceRevocationInFlight) return deviceRevocationInFlight;
  const api = pendingDeviceRevocation;
  if (!api) return Promise.resolve();
  const attempt = (async () => {
    try {
      await api.stopDeviceStatusForThisDevice();
      if (pendingDeviceRevocation === api) pendingDeviceRevocation = null;
    } catch (error) {
      // Sem rede: tenta de novo no próximo resync. API antiga/recurso desligado
      // (404) ou qualquer resposta definitiva: não há o que revogar.
      if (!isNetworkError(error) && pendingDeviceRevocation === api) pendingDeviceRevocation = null;
    } finally {
      deviceRevocationInFlight = null;
    }
  })();
  deviceRevocationInFlight = attempt;
  return attempt;
}

/**
 * Antes de ativar: a revogação do aparelho inteiro (preferência desligada)
 * precisa terminar, senão ela derrubaria o compartilhamento recém-autorizado.
 * `false` quando ela continua pendente (sem rede).
 */
function hasDeviceRevocationWork(): boolean {
  return pendingDeviceRevocation !== null || deviceRevocationInFlight !== null;
}

async function settleDeviceRevocation(): Promise<boolean> {
  if (!hasDeviceRevocationWork()) return true;
  await reconcileDeviceRevocation();
  return pendingDeviceRevocation === null;
}

/** Logout / sessão inválida / preferência desligada: para tudo. */
export async function stopAllDeviceStatus(
  options: { notifyBackend?: boolean } = {},
): Promise<void> {
  await Promise.all([...controllers.values()].map((controller) => controller.stop(options)));
}

export async function resyncAllDeviceStatus(): Promise<void> {
  await reconcileDeviceRevocation();
  await Promise.all([...controllers.values()].map((controller) => controller.resync()));
}

/** Só para testes. */
export function resetDeviceStatusRegistry(): void {
  for (const controller of controllers.values()) void controller.stop();
  controllers.clear();
  unsupportedUntil = 0;
  pendingDeviceRevocation = null;
  deviceRevocationInFlight = null;
}
