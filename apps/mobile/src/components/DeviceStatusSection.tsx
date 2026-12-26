import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useAuth } from "../auth/AuthContext";
import { isDeviceStatusSharingEnabled } from "../device-status/device-status-settings";
import {
  getDeviceStatusController,
  hasPendingDeviceRevocation,
  isDeviceStatusSupportedHint,
  markDeviceStatusUnsupported,
  type DeviceStatusSnapshot,
} from "../device-status/DeviceStatusController";
import { revocationLedger } from "../device-status/revocation-ledger";
import { strings } from "../i18n/pt-BR";
import { ApiError, type DeviceStatusActivityKind, type DeviceStatusView } from "../lib/api";
import { formatTime } from "../lib/time";
import type { RealtimeEvent } from "../realtime/events";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import { colors } from "../theme/colors";
import { PrimaryButton } from "./PrimaryButton";

/**
 * Bateria e última comunicação da origem autorizada (ADR 0020), nos detalhes
 * do SOS e do Trajeto Seguro.
 *
 * - O ESTADO vem do servidor. A idade ("há 18 segundos") e a passagem para
 *   "Sem atualização recente" são calculadas aqui com o relógio do SERVIDOR
 *   (`serverNow` da resposta + tempo decorrido), sem consultar de novo: a tela
 *   envelhece sozinha mesmo sem evento realtime.
 * - Informação antiga aparece como "Última bateria informada", nunca como o
 *   nível atual. Ausência de comunicação nunca vira "desligado" nem "OFFLINE".
 * - A conexão DESTE aparelho com a API é mostrada à parte.
 * - Texto e ícone além da cor; barra com valor acessível.
 * - Recurso indisponível (API antiga ou desligada): a seção some.
 */
export interface DeviceStatusSectionProps {
  kind: DeviceStatusActivityKind;
  activityId: string;
  /** Dono da atividade (quem pode compartilhar). */
  isOwner: boolean;
  /** Atividade aberta (alerta ACTIVE; trajeto ACTIVE/OVERDUE). */
  activityOpen: boolean;
  /**
   * Trajeto multigrupos (ADR 0021): grupos que veriam a bateria. Com mais de
   * um, o texto do dono nomeia os grupos — quem compartilha sabe exatamente
   * quem vê, sem ampliar o consentimento dado para "seu grupo".
   */
  audienceGroupNames?: string[];
}

interface Loaded {
  view: DeviceStatusView;
  /** Instante local (ms) em que a resposta chegou. */
  fetchedAtLocal: number;
  /**
   * Revisão do registro de revogações (desta conta, já carregado) quando a
   * consulta COMEÇOU; nula se ainda não estava pronto. A retomada automática
   * só confia numa leitura posterior a tudo que o registro já sabia.
   */
  ledgerRevisionAtFetch: number | null;
}

const TICK_MS = 1000;
/**
 * Localização ao vivo atualiza bem mais que a bateria. O horário exibido tem
 * precisão de minuto: no máximo uma consulta por intervalo, agrupando eventos.
 */
const LOCATION_REFRESH_MIN_GAP_MS = 15_000;

/**
 * Uma instância por atividade: a tela de detalhes pode ser reaproveitada para
 * outro alerta (ex.: notificação aberta com a tela já visível). A `key` remonta
 * a seção, descartando o estado da atividade anterior e ignorando respostas
 * que chegarem dela — nunca a bateria de uma pessoa sob o alerta de outra.
 */
export function DeviceStatusSection(props: DeviceStatusSectionProps): React.JSX.Element {
  return <ActivityDeviceStatus key={`${props.kind}:${props.activityId}`} {...props} />;
}

function ActivityDeviceStatus({
  kind,
  activityId,
  isOwner,
  activityOpen,
  audienceGroupNames,
}: DeviceStatusSectionProps): React.JSX.Element | null {
  const { api, user } = useAuth();
  const userId = user?.id ?? null;
  const t = strings.deviceStatus;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [hidden, setHidden] = useState(() => !isDeviceStatusSupportedHint());
  const [viewerOffline, setViewerOffline] = useState(false);
  const [localNow, setLocalNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const controller = isOwner ? getDeviceStatusController(kind, activityId, api) : null;
  const manyGroups = audienceGroupNames !== undefined && audienceGroupNames.length > 1;
  const [snapshot, setSnapshot] = useState<DeviceStatusSnapshot | null>(
    () => controller?.getSnapshot() ?? null,
  );
  const mounted = useRef(true);
  const resumeTried = useRef(false);
  const requestGeneration = useRef(0);
  const lastLoadStartedAt = useRef(0);
  const locationRefresh = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Revogação deste aparelho ainda sem confirmação do servidor (registro durável).
  const [revocationPending, setRevocationPending] = useState(
    () => isOwner && revocationLedger.hasActivityRevocation(kind, activityId),
  );
  // Muda a cada notificação do registro (inclusive quando termina de carregar
  // ou recupera uma leitura): a retomada automática é reavaliada.
  const [ledgerRevision, setLedgerRevision] = useState(0);
  const ledgerRevisionRef = useRef(0);
  // Revogação (desta atividade ou do aparelho inteiro) vista nesta tela: a
  // decisão de parar prevalece até a pessoa reabrir a atividade — confirmar a
  // revogação (sair do registro) NÃO é consentimento novo.
  const revocationSeen = useRef(false);
  const refreshForResume = useRef(false);
  useEffect(() => {
    if (!isOwner) return undefined;
    const refresh = () => {
      const pending = revocationLedger.hasActivityRevocation(kind, activityId);
      if (pending || revocationLedger.hasDeviceRevocation()) revocationSeen.current = true;
      setRevocationPending(pending);
      ledgerRevisionRef.current += 1;
      setLedgerRevision(ledgerRevisionRef.current);
    };
    refresh();
    return revocationLedger.subscribe(refresh);
  }, [isOwner, kind, activityId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (locationRefresh.current) clearTimeout(locationRefresh.current);
      locationRefresh.current = null;
    };
  }, []);

  useEffect(() => {
    if (!controller) return undefined;
    setSnapshot(controller.getSnapshot());
    return controller.subscribe(setSnapshot);
  }, [controller]);

  const load = useCallback(async () => {
    // Só a consulta mais recente vale: uma resposta atrasada (ex.: lida antes
    // da revogação) nunca sobrescreve um estado mais novo já exibido.
    const generation = ++requestGeneration.current;
    const current = () => mounted.current && generation === requestGeneration.current;
    // Esta consulta já traz a localização mais recente: a agendada sobra.
    lastLoadStartedAt.current = Date.now();
    if (locationRefresh.current) clearTimeout(locationRefresh.current);
    locationRefresh.current = null;
    const ledgerRevisionAtFetch =
      isOwner && revocationLedger.isReady() && revocationLedger.currentUserId() === userId
        ? ledgerRevisionRef.current
        : null;
    try {
      const view = await api.getDeviceStatus(kind, activityId);
      if (!current()) return;
      refreshForResume.current = false;
      setLoaded({ view, fetchedAtLocal: Date.now(), ledgerRevisionAtFetch });
      setViewerOffline(false);
      setHidden(false);
    } catch (error) {
      if (!current()) return;
      if (error instanceof ApiError && error.status === 404) {
        // Sem suporte, recurso desligado ou sem acesso à atividade: some, e o
        // que estava em cache é descartado.
        if (error.code === "DEVICE_STATUS_UNAVAILABLE" || error.code === "NOT_FOUND") {
          markDeviceStatusUnsupported();
        }
        setLoaded(null);
        setHidden(true);
        return;
      }
      if (error instanceof ApiError && error.status === 403) {
        setLoaded(null);
        setHidden(true);
        return;
      }
      setViewerOffline(true);
    }
  }, [api, kind, activityId, isOwner, userId]);

  useEffect(() => {
    void load();
  }, [load]);

  // A cada amostra do próprio aparelho, a tela do dono se atualiza também.
  useEffect(() => {
    if (snapshot?.lastSentAt) void load();
  }, [snapshot?.lastSentAt, snapshot?.state, load]);

  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      // Mudança de grupo do PRÓPRIO visualizador (evento sem id de atividade):
      // revalida — se perdeu o acesso, o GET dá 404 e o cache some.
      if (event.type === "GROUP_MEMBERSHIP_CHANGED") {
        void load();
        return;
      }
      const matches =
        kind === "alert" ? event.data.alertId === activityId : event.data.journeyId === activityId;
      if (!matches) return;
      // Localização ao vivo nova: o horário da última localização muda mesmo
      // sem amostra de bateria. Agrupa: no máximo uma consulta por intervalo.
      if (
        (kind === "alert" && event.type === "ALERT_LIVE_LOCATION_UPDATED") ||
        (kind === "journey" && event.type === "JOURNEY_LOCATION_UPDATED")
      ) {
        // Seção oculta (recurso indisponível ou sem acesso): nada a atualizar.
        if (hidden || locationRefresh.current) return;
        const wait = lastLoadStartedAt.current + LOCATION_REFRESH_MIN_GAP_MS - Date.now();
        if (wait <= 0) {
          void load();
        } else {
          locationRefresh.current = setTimeout(() => {
            locationRefresh.current = null;
            if (mounted.current) void load();
          }, wait);
        }
        return;
      }
      if (
        event.type === "ACTIVITY_DEVICE_STATUS_UPDATED" ||
        event.type === "ALERT_RESOLVED" ||
        event.type === "ALERT_CANCELLED" ||
        event.type === "JOURNEY_ARRIVED" ||
        event.type === "JOURNEY_CANCELLED"
      ) {
        void load();
      }
    },
    [kind, activityId, load, hidden],
  );
  const onResync = useCallback(() => {
    void load();
  }, [load]);
  useRealtimeEvents(onEvent, onResync);

  // Relógio local só para envelhecer a exibição (sem rede).
  useEffect(() => {
    const timer = setInterval(() => setLocalNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  // Mesma sessão já autorizou esta atividade (ex.: app reiniciado): retoma.
  // Retomada automática = RESTAURAR um compartilhamento que esta sessão já
  // tinha autorizado e que o servidor ainda mantém ativo. Nunca é
  // consentimento novo e nunca cria compartilhamento (o servidor recusa).
  // Reavaliada quando a consulta chega e quando o registro muda; só confia
  // numa leitura feita depois de o registro desta conta estar pronto e sem
  // mudança desde então. Uma tentativa por montagem.
  useEffect(() => {
    if (!controller || !loaded || resumeTried.current || !activityOpen) return;
    const shareId = loaded.view.viewer.shareId;
    if (!shareId || !userId) return;
    // Revogação vista nesta tela prevalece sobre qualquer leitura.
    if (revocationSeen.current) return;
    const sameAccount = () => revocationLedger.currentUserId() === userId;
    if (!sameAccount() || !revocationLedger.isReady()) return;
    if (loaded.ledgerRevisionAtFetch !== ledgerRevisionRef.current) {
      // Leitura anterior ao que o registro sabe agora: pede outra (uma por vez).
      if (!refreshForResume.current) {
        refreshForResume.current = true;
        void load();
      }
      return;
    }
    if (!controller.canAutoResume() || hasPendingDeviceRevocation()) return;
    resumeTried.current = true;
    const decidedAt = ledgerRevisionRef.current;
    // Só com o consentimento prévio ainda ligado: quem desligou "Bateria e
    // conexão" nunca vê a coleta voltar sozinha (o botão continua disponível).
    void isDeviceStatusSharingEnabled(userId).then((enabled) => {
      if (!enabled || !mounted.current || !sameAccount() || revocationSeen.current) return;
      if (ledgerRevisionRef.current !== decidedAt) {
        // O registro mudou enquanto lia a preferência: reavalia com leitura nova.
        resumeTried.current = false;
        void load();
        return;
      }
      if (controller.canAutoResume()) void controller.restore(shareId);
    });
  }, [controller, loaded, activityOpen, userId, ledgerRevision, load]);

  if (hidden) return null;

  const view = loaded?.view ?? null;
  const serverNowMs = view
    ? Date.parse(view.serverNow) + (localNow - (loaded?.fetchedAtLocal ?? localNow))
    : localNow;
  const receivedMs = view?.lastCommunicationAt ? Date.parse(view.lastCommunicationAt) : null;
  const ageSeconds =
    receivedMs === null ? null : Math.max(0, Math.round((serverNowMs - receivedMs) / 1000));
  const status =
    view?.status === "RECENT" && ageSeconds !== null && ageSeconds > view.params.staleAfterSeconds
      ? "STALE"
      : (view?.status ?? null);

  async function startSharing(replaceOtherSource = false) {
    if (!controller) return;
    setBusy(true);
    try {
      await controller.start({ replaceOtherSource });
    } finally {
      if (mounted.current) setBusy(false);
      void load();
    }
  }

  async function stopSharing() {
    if (!controller) return;
    setBusy(true);
    try {
      await controller.stop({ notifyBackend: true });
    } finally {
      if (mounted.current) setBusy(false);
      void load();
    }
  }

  return (
    <View style={styles.card} testID="device-status">
      <Text style={styles.title}>{t.sectionTitle}</Text>
      {view === null ? null : renderBody()}
      {view && view.battery && status !== "STOPPED" ? (
        <Text style={styles.note} testID="device-status-not-safety">
          {t.notSafetyConfirmation}
        </Text>
      ) : null}
      {viewerOffline ? (
        <Text style={styles.note} testID="device-status-viewer-offline">
          {t.viewerOffline}
        </Text>
      ) : null}
      {revocationPending && activityOpen ? (
        <Text style={styles.note} testID="device-status-revocation-pending">
          {revocationLedger.writeFailed ? t.ownerRevocationNotDurable : t.ownerRevocationPending}
        </Text>
      ) : null}
      {renderOwnerControls()}
    </View>
  );

  function renderBody(): React.JSX.Element {
    if (!view) return <></>;
    if (status === "STOPPED") {
      return (
        <Text style={styles.status} testID="device-status-state">
          {t.stopped}
        </Text>
      );
    }
    if (status === "UNAVAILABLE" || !view.battery) {
      return (
        <>
          <Text style={styles.status} testID="device-status-state">
            {t.unavailable}
          </Text>
          {renderLocation()}
        </>
      );
    }
    const battery = view.battery;
    const stale = status === "STALE";
    const level = battery.level;
    const band = level === null ? null : battery.band;
    const icon = band === "CRITICAL" || band === "LOW" ? "🪫" : "🔋";
    let batteryText: string;
    if (level === null) batteryText = t.levelUnknown;
    else if (stale) batteryText = t.lastReported(level);
    else if (band === "CRITICAL") batteryText = t.batteryCritical(level);
    else if (band === "LOW") batteryText = t.batteryLow(level);
    else batteryText = t.battery(level);
    const barColor = stale
      ? colors.mutedText
      : band === "CRITICAL" || band === "LOW"
        ? colors.danger
        : colors.accent;
    const chargingText =
      battery.chargingState === "CHARGING"
        ? t.charging
        : battery.chargingState === "FULL"
          ? t.full
          : battery.chargingState === "NOT_CHARGING"
            ? t.notCharging
            : null;

    return (
      <>
        {stale ? (
          <Text style={styles.status} testID="device-status-state" accessibilityLiveRegion="polite">
            {t.staleTitle}
          </Text>
        ) : null}
        <View style={styles.row}>
          <Text
            style={styles.icon}
            accessibilityElementsHidden
            importantForAccessibility="no"
            testID="device-status-icon"
          >
            {icon}
          </Text>
          <Text
            style={[styles.status, band && !stale && band !== "NORMAL" ? styles.warning : null]}
            testID="device-status-battery"
          >
            {batteryText}
          </Text>
        </View>
        {level !== null ? (
          <View
            style={styles.barTrack}
            accessibilityRole="progressbar"
            accessibilityLabel={t.batteryA11y(level)}
            accessibilityValue={{ min: 0, max: 100, now: level }}
            testID="device-status-bar"
          >
            <View style={[styles.barFill, { width: `${level}%`, backgroundColor: barColor }]} />
          </View>
        ) : null}
        {chargingText && !stale ? (
          <Text style={styles.meta} testID="device-status-charging">
            {battery.chargingState === "CHARGING" ? `⚡ ${chargingText}` : chargingText}
          </Text>
        ) : null}
        <Text style={styles.meta} testID="device-status-last" accessibilityLiveRegion="polite">
          {stale || ageSeconds === null
            ? t.staleAt(formatTime(view.lastCommunicationAt ?? view.serverNow))
            : t.recentAgo(ageSeconds)}
        </Text>
        {stale ? <Text style={styles.note}>{t.staleExplanation}</Text> : null}
        {renderLocation()}
      </>
    );
  }

  function renderLocation(): React.JSX.Element | null {
    if (!view?.lastLocationAt) return null;
    return (
      <Text style={styles.meta} testID="device-status-location">
        {t.lastLocation(formatTime(view.lastLocationAt))}
      </Text>
    );
  }

  function renderOwnerControls(): React.JSX.Element | null {
    if (!controller || !activityOpen) return null;
    const state = snapshot?.state ?? "IDLE";
    if (state === "UNSUPPORTED") {
      return <Text style={styles.note}>{t.ownerUnsupported}</Text>;
    }
    if (state === "ACTIVE") {
      return (
        <View style={styles.owner}>
          <Text style={styles.note} testID="device-status-owner-sharing">
            {manyGroups ? t.ownerSharingGroups(audienceGroupNames ?? []) : t.ownerSharing}
          </Text>
          {snapshot?.degraded ? <Text style={styles.note}>{t.ownerDegraded}</Text> : null}
          <PrimaryButton
            label={t.ownerStop}
            onPress={() => void stopSharing()}
            loading={busy}
            testID="device-status-stop"
          />
        </View>
      );
    }
    if (state === "OTHER_SOURCE" || view?.viewer.otherSourceActive) {
      return (
        <View style={styles.owner}>
          <Text style={styles.note}>{t.ownerOtherDevice}</Text>
          <PrimaryButton
            label={t.ownerUseThisDevice}
            onPress={() => void startSharing(true)}
            loading={busy}
            testID="device-status-use-this-device"
          />
        </View>
      );
    }
    return (
      <View style={styles.owner}>
        <Text style={styles.note}>
          {manyGroups ? t.ownerOfferGroups(audienceGroupNames ?? []) : t.ownerOffer}
        </Text>
        <PrimaryButton
          label={t.ownerStart}
          onPress={() => void startSharing(false)}
          loading={busy || state === "STARTING"}
          testID="device-status-start"
        />
      </View>
    );
  }
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 6,
  },
  title: { color: colors.primaryText, fontSize: 16, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  icon: { fontSize: 18 },
  status: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  warning: { color: colors.danger, fontWeight: "700" },
  barTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.border,
    overflow: "hidden",
  },
  barFill: { height: 8, borderRadius: 4 },
  meta: { color: colors.mutedText, fontSize: 13 },
  note: { color: colors.mutedText, fontSize: 12, lineHeight: 18 },
  owner: { gap: 8, marginTop: 6 },
});
