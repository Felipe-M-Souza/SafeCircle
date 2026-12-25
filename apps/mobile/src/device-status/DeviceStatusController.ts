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
import { resetDeviceStatusConsentState } from "./device-status-settings";
import { revocationLedger, type Revocation, type ShareRevocation } from "./revocation-ledger";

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
 * revogação é gravada no registro DURÁVEL (`revocation-ledger`) antes de
 * qualquer rede: sem conexão, a coleta para imediatamente e a revogação é
 * repetida quando a comunicação volta — inclusive depois de o app ser
 * encerrado ou o aparelho reiniciar. Até lá o servidor não sabe dela.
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

type Api = Pick<ApiClient, "startDeviceStatus" | "sendDeviceStatus" | "stopDeviceStatus"> &
  Partial<Pick<ApiClient, "stopDeviceStatusForThisDevice" | "revokeDeviceStatusShares">>;
type RevocationApi = Partial<
  Pick<ApiClient, "stopDeviceStatus" | "stopDeviceStatusForThisDevice" | "revokeDeviceStatusShares">
>;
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
  /** Conta da intenção acima: reconectar só repete a intenção da mesma conta. */
  private wantedBy: string | null = null;
  /**
   * Compartilhamentos devolvidos por respostas OBSOLETAS (recuperação ou
   * ativação superada) enquanto outra ativação estava em curso. A ativação é
   * idempotente na mesma sessão: a resposta atual pode trazer o mesmo. Quem
   * decide é a ativação em curso — adota um deles e revoga o resto; se falhar
   * ou for interrompida, revoga todos. Nunca sobra compartilhamento sem dono.
   */
  private unclaimedShares = new Map<string, string | null>();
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
   * Retomada automática: só RESTAURA `shareId` se ele ainda estiver ativo
   * nesta sessão (o servidor confere). Nunca cria compartilhamento, nunca
   * troca de aparelho e, se não der, não fica "querendo" ativar: voltar a
   * compartilhar exige toque explícito (`start`).
   */
  restore(shareId: string): Promise<boolean> {
    return this.start({ restoreShareId: shareId });
  }

  /**
   * Início automático (consentimento prévio, ao criar SOS ou trajeto). A
   * intenção é registrada AGORA, antes de ler a preferência: qualquer coisa
   * que aconteça durante a leitura — parada, revogação (inclusive offline),
   * ativação manual, fim da atividade (parada), logout (parada) ou outra
   * conta — a invalida, e a leitura atrasada não ativa nada. A decisão e a
   * ativação acontecem na mesma volta, sem espera entre elas.
   */
  async startAutomatically(userId: string, readConsent: () => Promise<boolean>): Promise<boolean> {
    const generation = this.startGeneration;
    const stillValid = () =>
      generation === this.startGeneration &&
      this.snapshot.state === "IDLE" &&
      !this.wanted &&
      this.revocationInFlight === null &&
      revocationLedger.currentUserId() === userId &&
      !this.hasBlockingRevocation();
    if (!stillValid()) return false;
    let enabled: boolean;
    try {
      enabled = await readConsent();
    } catch {
      return false;
    }
    if (!enabled || !stillValid()) return false;
    return this.start({ automatic: true });
  }

  /**
   * Ativa (consentimento já dado). Nunca lança: qualquer falha vira estado.
   * `replaceOtherSource` só por ação explícita da pessoa ("usar este aparelho").
   */
  async start(
    options: { replaceOtherSource?: boolean; restoreShareId?: string; automatic?: boolean } = {},
  ): Promise<boolean> {
    if (this.isActive() || this.snapshot.state === "STARTING") return this.isActive();
    if (!isDeviceStatusSupportedHint(this.now())) {
      this.update({ state: "UNSUPPORTED" });
      return false;
    }
    const restoring = options.restoreShareId !== undefined;
    this.wanted = true;
    const generation = ++this.startGeneration;
    const superseded = () => generation !== this.startGeneration;
    // Conta dona desta tentativa: outra conta no meio invalida a resposta.
    const owner = revocationLedger.currentUserId();
    const otherAccount = () => revocationLedger.currentUserId() !== owner;
    this.wantedBy = owner;
    this.update({ state: "STARTING", degraded: false });
    // O registro durável precisa estar carregado: pode haver revogação de antes
    // de o app ser encerrado.
    if (!revocationLedger.isReady()) {
      await revocationLedger.whenReady();
      if (superseded() || !this.wanted) return false;
    }
    // Restauração ou início automático: uma revogação (pendente ou em voo)
    // sempre prevalece — não reconcilia para depois ativar. Voltar a
    // compartilhar exige o botão.
    if (
      (restoring || options.automatic === true) &&
      (this.revocationInFlight || this.hasBlockingRevocation())
    ) {
      this.giveUpRestore();
      return false;
    }
    // Revogação em voo: espera a resposta antes de qualquer outra coisa.
    if (this.revocationInFlight) {
      await this.revocationInFlight;
      if (superseded() || !this.wanted) return false;
    }
    // Revogação ainda não confirmada (desta atividade ou do aparelho inteiro):
    // resolve ANTES de ativar. Senão a ativação (idempotente na mesma sessão)
    // devolveria o compartilhamento antigo e a revogação atrasada o derrubaria
    // depois. Sem rede, não ativa.
    if (this.hasBlockingRevocation()) {
      await reconcileRevocations(this.api);
      if (superseded() || !this.wanted) return false;
      if (this.hasBlockingRevocation()) {
        this.update({ state: "IDLE", degraded: true });
        this.settleUnclaimed(null);
        return false;
      }
    }
    let response;
    const startSentAt = this.now();
    try {
      response =
        options.restoreShareId !== undefined
          ? await this.api.startDeviceStatus(
              this.kind,
              this.activityId,
              false,
              options.restoreShareId,
            )
          : await this.api.startDeviceStatus(
              this.kind,
              this.activityId,
              options.replaceOtherSource === true,
            );
    } catch (error) {
      // Tentativa superada (parou ou ativou de novo): o erro dela não vale mais.
      if (superseded()) return false;
      if (otherAccount()) {
        this.abandonForOtherAccount();
        return false;
      }
      this.settleUnclaimed(null);
      if (restoring) {
        // Restauração recusada (revogado, encerrado, outro aparelho), sem rede
        // ou qualquer erro: não insiste e não vira intenção de ativar.
        const unsupported = isUnsupportedError(error);
        if (unsupported) markDeviceStatusUnsupported(this.now());
        this.giveUpRestore(unsupported ? "UNSUPPORTED" : "IDLE");
        return false;
      }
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
    // Outra conta entrou: nada desta tentativa é adotado nem revogado em nome
    // dela (o logout já encerrou os compartilhamentos da sessão antiga).
    if (otherAccount()) {
      if (!superseded()) this.abandonForOtherAccount();
      return false;
    }
    // Tentativa superada (a pessoa parou, talvez ativou de novo): a resposta é
    // obsoleta e quem decide o destino do compartilhamento é o estado atual.
    if (superseded() || !this.wanted) {
      this.releaseStaleShare(response.shareId, owner);
      return false;
    }
    // Restauração devolvendo OUTRO compartilhamento (API sem o modo de
    // restauração): nunca adota um compartilhamento que não pediu.
    if (restoring && response.shareId !== options.restoreShareId) {
      this.giveUpRestore();
      void this.revokeOrphan(response.shareId, owner);
      return false;
    }

    this.shareId = response.shareId;
    this.sequence = Math.max(this.sequence, response.lastSequence);
    this.params = resolveParams(response.params);
    this.serverOffsetMs = this.serverNow() - this.now();
    this.bestRttMs = Number.POSITIVE_INFINITY;
    this.noteServerTime(response.serverNow, startSentAt, this.now());
    this.update({ state: "ACTIVE", degraded: false });
    this.settleUnclaimed(response.shareId);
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
    // Compartilhamento com revogação registrada: nunca mais envia por ele.
    if (revocationLedger.hasShareRevocation(this.shareId)) {
      await this.stop({ notifyBackend: false });
      return;
    }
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
    // Mesma geração E mesmo compartilhamento: reativar pode devolver o mesmo
    // shareId, e um envio da ativação anterior não mexe na atual.
    const generation = this.startGeneration;
    const current = () => this.shareId === shareId && generation === this.startGeneration;
    let retryNow = false;
    try {
      const battery = await this.readBattery().catch((): BatterySnapshot => ({
        batteryLevel: null,
        chargingState: "UNKNOWN",
      }));
      if (reason === "change" && this.lastSent && !this.isRelevantChange(battery)) return;
      if (!this.isActive() || !current()) return;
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
      if (!current()) return;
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
      if (current()) await this.handleSendError(error);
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
    if (!shareId) return;
    const generation = this.startGeneration;
    const owner = revocationLedger.currentUserId();
    // Revalidado DEPOIS de cada espera: geração, estado, compartilhamento e
    // conta. Uma recuperação antiga nunca altera a ativação de agora.
    const stillCurrent = () =>
      generation === this.startGeneration &&
      this.isActive() &&
      this.shareId === shareId &&
      revocationLedger.currentUserId() === owner;
    try {
      // Só restaura o próprio compartilhamento: o servidor nunca cria outro.
      const response = await this.api.startDeviceStatus(this.kind, this.activityId, false, shareId);
      if (response.shareId === shareId) {
        if (stillCurrent()) this.sequence = Math.max(this.sequence, response.lastSequence);
        return;
      }
      // API sem o modo de restauração devolveu outro: nunca adota. Decide e
      // para na mesma volta, sem espera entre a checagem e a parada.
      const current = stillCurrent();
      this.releaseStaleShare(response.shareId, owner);
      if (current) await this.stop({ notifyBackend: false });
    } catch (error) {
      if (!stillCurrent()) return;
      if (error instanceof ApiError && error.code === "DEVICE_STATUS_NOT_RESTORABLE") {
        // O nosso foi encerrado no servidor: para (nunca cria outro).
        await this.stop({ notifyBackend: false });
        return;
      }
      await this.handleSendError(error);
    }
  }

  /**
   * Destino de um compartilhamento vindo de resposta obsoleta:
   * - é o que está ativo agora: nada a fazer;
   * - há ativação em curso (que a pessoa quer): guarda para ela decidir;
   * - senão: ninguém vai adotá-lo, revoga.
   */
  private releaseStaleShare(shareId: string, owner: string | null): void {
    if (this.isActive() && this.shareId === shareId) return;
    if (this.snapshot.state === "STARTING" && this.wanted) {
      this.unclaimedShares.set(shareId, owner);
      return;
    }
    void this.revokeOrphan(shareId, owner);
  }

  /** A ativação em curso terminou (`adopted` = o que ela adotou, se adotou). */
  private settleUnclaimed(adopted: string | null): void {
    const orphans = [...this.unclaimedShares].filter(([shareId]) => shareId !== adopted);
    this.unclaimedShares.clear();
    for (const [shareId, owner] of orphans) void this.revokeOrphan(shareId, owner);
  }

  /** Restauração que não deu certo: parada, sem intenção de ativar. */
  private giveUpRestore(state: DeviceStatusState = "IDLE"): void {
    this.wanted = false;
    this.settleUnclaimed(null);
    this.update({ state, degraded: false });
  }

  /** Outra conta entrou durante a tentativa: abandona sem tocar no registro dela. */
  private abandonForOtherAccount(): void {
    this.wanted = false;
    this.unclaimedShares.clear();
    this.update({ state: "IDLE", degraded: false });
  }

  /**
   * Revoga um compartilhamento que ninguém autorizou manter; sem rede, fica
   * pendente. Só em nome da conta que o recebeu (`owner`): depois de trocar
   * de conta, nada é registrado nem enviado pela conta nova.
   */
  private async revokeOrphan(
    orphanShareId: string,
    owner: string | null = revocationLedger.currentUserId(),
  ): Promise<void> {
    if (!owner || revocationLedger.currentUserId() !== owner) return;
    const entry = this.shareRevocation(orphanShareId);
    await revocationLedger.add(entry, owner);
    await attemptRevocations(this.api, [entry], { direct: true, owner });
  }

  private shareRevocation(shareId: string): ShareRevocation {
    return {
      type: "share",
      shareId,
      kind: this.kind,
      activityId: this.activityId,
      sessionId: revocationLedger.currentSessionId(),
      createdAt: new Date(this.now()).toISOString(),
    };
  }

  /** Revogação pendente que impede ativar ou retomar ESTA atividade. */
  private hasBlockingRevocation(): boolean {
    return (
      revocationLedger.hasActivityRevocation(this.kind, this.activityId) ||
      revocationLedger.hasDeviceRevocation()
    );
  }

  /**
   * Retomada automática (app reiniciado com compartilhamento ainda ativo no
   * servidor para esta sessão). Só quando nada aconteceu neste processo: se a
   * pessoa parou aqui — mesmo com a revogação ainda pendente —, nunca retoma.
   */
  canAutoResume(): boolean {
    return (
      this.snapshot.state === "IDLE" &&
      !this.wanted &&
      this.revocationInFlight === null &&
      // Registro durável carregado e legível: sem saber se havia revogação
      // pendente (falha de leitura), não retoma nada sozinho.
      revocationLedger.isReady() &&
      !revocationLedger.readFailed &&
      // Alguma revogação desta sessão pode não ter sido gravada (falha de
      // escrita ou de espaço, inclusive num processo anterior).
      !revocationLedger.durabilityLost &&
      !this.hasBlockingRevocation()
    );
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
    // A ativação que ia decidir foi interrompida: nada mais será adotado.
    this.settleUnclaimed(null);
    if (wasRunning || options.state) {
      this.update({ state: options.state ?? "STOPPED", degraded: false });
    }
    if (options.notifyBackend && shareId) {
      // Registrada (e gravada) ANTES de esperar a rede: sobrevive ao app ser
      // encerrado, e uma reativação nesse intervalo vê a revogação e espera por
      // ela (a ativação é idempotente na mesma sessão e devolveria o
      // compartilhamento que está sendo revogado).
      // Conta e sessão capturadas AGORA: se outra conta entrar enquanto grava,
      // a intenção continua desta conta e nada sai em nome da outra.
      const owner = revocationLedger.currentUserId();
      const entry = this.shareRevocation(shareId);
      const attempt = (async () => {
        await revocationLedger.add(entry, owner);
        await attemptRevocations(this.api, [entry], { direct: true, owner });
      })();
      this.revocationInFlight = attempt;
      await attempt;
      if (this.revocationInFlight === attempt) this.revocationInFlight = null;
    }
  }

  /** Volta ao app ou reconexão: reconcilia revogação, retoma ou envia agora. */
  async resync(): Promise<void> {
    await reconcileRevocations(this.api);
    if (this.isActive()) {
      await this.sendNow("resync");
    } else if (this.wanted && this.snapshot.state === "IDLE") {
      // Intenção de outra conta (registro trocou de conta): descartada.
      if (revocationLedger.currentUserId() !== this.wantedBy) {
        this.wanted = false;
        return;
      }
      await this.start();
    }
  }

  /** Revogação desta atividade ainda sem confirmação do servidor. */
  hasPendingRevocation(): boolean {
    return revocationLedger.hasActivityRevocation(this.kind, this.activityId);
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

/** Tolerância do instante da revogação do aparelho (relógio estimado). */
export const DEVICE_REVOCATION_CLOCK_TOLERANCE_MS = 2 * 60 * 1000;

export function hasPendingDeviceRevocation(): boolean {
  return revocationLedger.hasDeviceRevocation();
}

/** Compartilhamentos por pedido de revogação (limite da API). */
const REVOCATION_BATCH_SIZE = 50;

/**
 * Envia revogações. Só um desfecho AUTORITATIVO do servidor remove a
 * pendência:
 * - parada imediata: a resposta 200 da rota da atividade;
 * - por compartilhamento: `STOPPED`, `ALREADY_INACTIVE` ou `NOT_FOUND` (não
 *   existe para esta conta) — respondidos sem depender de acesso ao grupo nem
 *   do recurso ligado;
 * - do aparelho inteiro: a resposta 200 do servidor.
 * Qualquer erro (rede, 5xx, 401, 403, 404 de rota ou proxy, 409 de conta
 * diferente, 400) mantém a intenção: ausência de acesso NÃO é confirmação.
 * A conta que registrou (`owner`, capturada quando a operação começou) viaja
 * no pedido (`ownerUserId`) e a resposta só é aplicada a ela. Antes de CADA
 * pedido a conta vinculada é conferida: se outra conta entrou (ou houve
 * logout), nada mais sai — o token agora seria o de outra conta. A intenção
 * fica no registro da conta dona para quando ela voltar.
 */
async function attemptRevocations(
  api: RevocationApi,
  entries: Revocation[],
  options: { direct?: boolean; owner: string | null },
): Promise<void> {
  // Sem conta vinculada (janela antes do vínculo): a parada imediata ainda vai
  // ao servidor enquanto nenhuma conta for vinculada; só o reenvio durável
  // depende da conta.
  const { owner } = options;
  const sameAccount = () => revocationLedger.currentUserId() === owner;
  const shares = entries.filter((entry): entry is ShareRevocation => entry.type === "share");
  // Parada imediata (o controller acabou de parar): rota da atividade, e só o
  // 200 dela remove a pendência — qualquer erro deixa para o reenvio em lote.
  const direct = options.direct === true || !api.revokeDeviceStatusShares;
  if (direct && api.stopDeviceStatus) {
    for (const entry of shares) {
      if (!sameAccount()) return;
      try {
        await api.stopDeviceStatus(entry.kind, entry.activityId, entry.shareId);
      } catch {
        continue;
      }
      await revocationLedger.remove(entry, owner);
    }
  }
  if (!owner) return;
  for (let i = 0; !direct && i < shares.length; i += REVOCATION_BATCH_SIZE) {
    const batch = shares.slice(i, i + REVOCATION_BATCH_SIZE);
    if (!api.revokeDeviceStatusShares) break;
    if (!sameAccount()) return;
    let results: Array<{ shareId: string; outcome: string }>;
    try {
      const response = await api.revokeDeviceStatusShares({
        shareIds: batch.map((entry) => entry.shareId),
        ownerUserId: owner,
      });
      results = Array.isArray(response?.results) ? response.results : [];
    } catch {
      continue;
    }
    for (const entry of batch) {
      const result = results.find((item) => item.shareId === entry.shareId);
      if (
        result &&
        (result.outcome === "STOPPED" ||
          result.outcome === "ALREADY_INACTIVE" ||
          result.outcome === "NOT_FOUND")
      ) {
        await revocationLedger.remove(entry, owner);
      }
    }
  }
  for (const entry of entries) {
    if (entry.type !== "device" || !api.stopDeviceStatusForThisDevice) continue;
    if (!sameAccount()) return;
    try {
      await api.stopDeviceStatusForThisDevice({
        ...(entry.sessionId ? { sourceSessionId: entry.sessionId } : {}),
        startedBefore: entry.startedBefore,
        ownerUserId: owner,
      });
    } catch {
      continue;
    }
    await revocationLedger.remove(entry, owner);
  }
}

let reconcileInFlight: { owner: string | null; round: Promise<void> } | null = null;

/**
 * Reenvia as revogações pendentes da conta atual. Disparado por eventos
 * (ativar, voltar ao app, reconectar, login) — nunca por timer, então não há
 * laço de tentativas: cada intenção é tentada no máximo uma vez por rodada,
 * inclusive as registradas DURANTE a rodada. Chamadas concorrentes DA MESMA
 * conta esperam a mesma rodada; a rodada de outra conta para sozinha e não é
 * reaproveitada. A conta da rodada é a do momento da chamada: se outra entrar
 * enquanto o registro carrega, a rodada não envia nada.
 */
export function reconcileRevocations(api: RevocationApi): Promise<void> {
  const owner = revocationLedger.currentUserId();
  if (reconcileInFlight && reconcileInFlight.owner === owner) return reconcileInFlight.round;
  const flight = { owner, round: Promise.resolve() };
  flight.round = (async () => {
    try {
      await revocationLedger.whenReady();
      const attempted = new Set<string>();
      const keyOf = (entry: Revocation) =>
        entry.type === "share" ? `s:${entry.shareId}` : `d:${entry.sessionId ?? "-"}`;
      for (;;) {
        if (revocationLedger.currentUserId() !== owner) break;
        const fresh = revocationLedger.list().filter((entry) => !attempted.has(keyOf(entry)));
        if (fresh.length === 0) break;
        for (const entry of fresh) attempted.add(keyOf(entry));
        await attemptRevocations(api, fresh, { owner });
      }
    } finally {
      if (reconcileInFlight === flight) reconcileInFlight = null;
    }
  })();
  reconcileInFlight = flight;
  return flight.round;
}

/**
 * A pessoa desligou "Bateria e conexão": registra (de forma durável) a
 * revogação de tudo que esta sessão compartilha, para a coleta local na hora e
 * avisa o servidor — inclusive sobre compartilhamentos que o app ainda não
 * restaurou depois de reiniciar.
 */
export async function revokeAllDeviceStatusForThisDevice(
  api: RevocationApi,
  now: number = estimatedServerNow(),
): Promise<void> {
  // Conta e sessão de QUEM desligou, capturadas antes de qualquer espera: se
  // outra conta entrar enquanto o registro carrega ou grava, esta revogação
  // continua sendo da conta e da sessão originais (Codex P2).
  const owner = revocationLedger.currentUserId();
  const sessionId = revocationLedger.currentSessionId();
  // A coleta para NA HORA: `stop` remove timers e ouvintes de forma síncrona,
  // antes de qualquer espera do armazenamento (que pode estar lento). Cada
  // controller grava a própria revogação antes de chamar o servidor.
  const stopping = stopAllDeviceStatus({ notifyBackend: true });
  // Registrada na hora, mesmo com o registro ainda carregando (a leitura soma
  // o que já estava gravado): uma ativação logo em seguida já vê a revogação.
  const recording = revocationLedger.add(
    {
      type: "device",
      sessionId,
      // Folga para o erro do relógio estimado: enquanto esta revogação estiver
      // pendente, nenhuma ativação nesta sessão acontece (ver `start`).
      startedBefore: new Date(now + DEVICE_REVOCATION_CLOCK_TOLERANCE_MS).toISOString(),
      createdAt: new Date(now).toISOString(),
    },
    owner,
  );
  await recording;
  await stopping;
  // Outra conta (ou nenhuma) entrou nesse meio-tempo: a intenção ficou gravada
  // para a conta original e só ela a reenvia, quando voltar.
  if (!owner || revocationLedger.currentUserId() !== owner) return;
  // Só depois de gravada a intenção do aparelho inteiro.
  await reconcileRevocations(api);
}

/** Logout / sessão inválida / preferência desligada: para tudo. */
export async function stopAllDeviceStatus(
  options: { notifyBackend?: boolean } = {},
): Promise<void> {
  await Promise.all([...controllers.values()].map((controller) => controller.stop(options)));
}

export async function resyncAllDeviceStatus(api?: RevocationApi): Promise<void> {
  if (api) await reconcileRevocations(api);
  await Promise.all([...controllers.values()].map((controller) => controller.resync()));
}

/** Só para testes. */
export function resetDeviceStatusRegistry(): void {
  for (const controller of controllers.values()) void controller.stop();
  controllers.clear();
  unsupportedUntil = 0;
  reconcileInFlight = null;
  revocationLedger.reset();
  resetDeviceStatusConsentState();
}
