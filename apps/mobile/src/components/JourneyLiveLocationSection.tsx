import { useMemo, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { strings } from "../i18n/pt-BR";
import type { SafeJourney } from "../lib/api";
import { serverNow } from "../lib/server-clock";
import {
  FIRST_FIX_HINT_AFTER_MS,
  isStale,
  pickLatestPoint,
  secondsSince,
  useJourneyLiveLocationSharing,
  useJourneyLiveLocationView,
  useNow,
  useReconcileOnOwnUpdate,
  useStaleRecheck,
} from "../live-location/useLiveLocation";
import { colors } from "../theme/colors";
import { LiveLocationMap } from "./LiveLocationMap";
import { JourneyMetrics } from "./JourneyMetrics";
import { useJourneyRoute } from "../journeys/useJourneyRoute";
import { MapStatusStrip } from "./MapStatusStrip";
import { PrimaryButton } from "./PrimaryButton";

interface JourneyLiveLocationSectionProps {
  journey: SafeJourney;
  isOwner: boolean;
}

/**
 * Seção "Localização do trajeto" (Phase 8). Reutiliza o mapa e o controller de
 * GPS da Phase 6 (via transporte de trajeto). O opt-in foi feito na criação
 * (`liveLocationEnabled`); aqui o dono liga/desliga o watcher (permissão do
 * SO) enquanto o trajeto está em andamento. Membros veem o estado via REST.
 * A limitação de primeiro plano é a mesma do alerta (ADR 0007/0009).
 */
export function JourneyLiveLocationSection({
  journey,
  isOwner,
}: JourneyLiveLocationSectionProps): React.JSX.Element {
  const t = strings.liveLocation;
  const tj = strings.journeys;
  const trackable = journey.status === "ACTIVE" || journey.status === "OVERDUE";
  const enabled = journey.liveLocationEnabled;
  const view = useJourneyLiveLocationView(journey.id, enabled);
  // Quem está no trajeto: a tela do trajeto já mostra essa pessoa (ADR 0022).
  const ownerId = journey.user?.id;
  const ownerName = journey.user?.name;
  const person = useMemo(
    () => (ownerId && ownerName ? { userId: ownerId, name: ownerName } : null),
    [ownerId, ownerName],
  );
  const sharing = useJourneyLiveLocationSharing(journey.id, isOwner && enabled);
  const now = useNow();
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [busy, setBusy] = useState(false);

  const snapshot = sharing.snapshot;
  const sharingState = snapshot?.state ?? "INACTIVE";
  const isSharing = sharingState === "ACTIVE" || sharingState === "DEGRADED";
  // A própria tela não depende do realtime: o 1º ponto gravado já recarrega.
  useReconcileOnOwnUpdate(snapshot?.lastSentAt, view.reload);
  const ownPoint = isSharing ? (snapshot?.lastPoint ?? null) : null;
  const waitingFirstFix = isSharing && !ownPoint && !view.state?.latest;
  const slowFirstFix =
    waitingFirstFix &&
    snapshot?.activeSince != null &&
    now - snapshot.activeSince > FIRST_FIX_HINT_AFTER_MS;

  async function handleStart() {
    setBusy(true);
    try {
      await sharing.start();
      await view.reload();
    } finally {
      setBusy(false);
    }
  }

  async function handleStop() {
    setBusy(true);
    setConfirmingStop(false);
    try {
      await sharing.stop({ notifyBackend: true });
      await view.reload();
    } finally {
      setBusy(false);
    }
  }

  const latest = pickLatestPoint(view.state?.latest ?? null, ownPoint);
  // Horários do servidor (receivedAt, startedAt) comparados com o relógio do
  // SERVIDOR estimado: um celular adiantado/atrasado não muda "há X s", o
  // tempo de trajeto nem o "desatualizado" (Codex P2; mesmo ajuste do
  // contador de prazo em JourneyDetailsScreen).
  const clockNow = serverNow(now);
  // Exceção (Codex P2): o ponto do PRÓPRIO aparelho, recém-enviado, tem
  // horários do relógio local (`sentAt`/captura). Compará-lo com o relógio do
  // servidor somaria a diferença à idade dele; usa o relógio local.
  const latestIsOwn = latest !== null && latest === ownPoint;
  const pointNow = latestIsOwn ? now : clockNow;
  const stale = latest ? isStale(latest.receivedAt, pointNow) : false;
  const serverStatus = view.state?.status ?? "INACTIVE";
  // Trajeto Seguro 2.0: rota percorrida e distância (recalculadas a cada ponto
  // novo, no máximo a cada 30 s). API anterior → trilha recente de sempre.
  const routeState = useJourneyRoute(journey.id, enabled, latest?.receivedAt ?? null);
  const route = routeState.status === "ready" ? routeState.route : null;
  const mapRoute = useMemo(
    () => (route ? { segments: route.segments, start: route.start } : null),
    [route],
  );
  useStaleRecheck(stale && serverStatus === "ACTIVE", view.reload);

  function statusLabel(): string {
    if (serverStatus === "ACTIVE") return stale ? t.statusStale : t.statusActive;
    if (serverStatus === "STOPPED") return t.statusStopped;
    return t.statusInactive;
  }

  if (!enabled) {
    return (
      <View style={styles.card} testID="journey-live-location-section">
        <Text style={styles.title}>{tj.locationTitle}</Text>
        <Text style={styles.muted}>{tj.locationNotShared}</Text>
      </View>
    );
  }

  return (
    <View style={styles.card} testID="journey-live-location-section">
      <Text style={styles.title}>{tj.locationTitle}</Text>

      {isOwner && trackable ? (
        isSharing || sharingState === "STARTING" ? (
          <View style={styles.block}>
            <Text style={styles.statusOn}>
              {sharingState === "STARTING" ? t.starting : t.statusActive}
            </Text>
            {sharingState === "DEGRADED" ? <Text style={styles.muted}>{t.degraded}</Text> : null}
            <Text style={styles.body}>{t.creatorNote}</Text>
            {waitingFirstFix ? <Text style={styles.muted}>{t.acquiringPosition}</Text> : null}
            {slowFirstFix ? <Text style={styles.error}>{t.noFixYet}</Text> : null}
            {snapshot?.lastSentAt ? (
              <Text style={styles.muted}>
                {t.lastUpdate(Math.max(0, Math.round((now - snapshot.lastSentAt) / 1000)))}
              </Text>
            ) : null}
            <Text style={styles.note}>{t.sharingScopeNote}</Text>
            {confirmingStop ? (
              <View style={styles.confirmBar}>
                <Text style={styles.body}>{t.confirmStopMessage}</Text>
                <View style={styles.inlineActions}>
                  <Pressable
                    style={[styles.confirmButton, styles.confirmDanger]}
                    onPress={() => void handleStop()}
                    disabled={busy}
                    accessibilityRole="button"
                  >
                    <Text style={styles.confirmDangerText}>{t.confirmStop}</Text>
                  </Pressable>
                  <Pressable
                    style={styles.confirmButton}
                    onPress={() => setConfirmingStop(false)}
                    disabled={busy}
                    accessibilityRole="button"
                  >
                    <Text style={styles.secondaryText}>{t.keepSharing}</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <Pressable
                style={[styles.stopButton, busy ? styles.disabled : null]}
                onPress={() => setConfirmingStop(true)}
                disabled={busy || sharingState === "STARTING"}
                accessibilityRole="button"
              >
                <Text style={styles.stopText}>{t.stop}</Text>
              </Pressable>
            )}
          </View>
        ) : (
          <View style={styles.block}>
            {sharingState === "STOPPED" ? (
              <Text style={styles.muted}>{t.statusStopped}</Text>
            ) : null}
            <PrimaryButton label={t.enable} onPress={() => void handleStart()} loading={busy} />
            {snapshot?.error ? (
              <>
                <Text style={styles.error}>{snapshot.error}</Text>
                {snapshot.permission === "blocked" ||
                snapshot.permission === "services-disabled" ? (
                  <Pressable onPress={() => void Linking.openSettings()} accessibilityRole="button">
                    <Text style={styles.link}>{t.openSettings}</Text>
                  </Pressable>
                ) : null}
              </>
            ) : null}
          </View>
        )
      ) : null}

      {serverStatus === "INACTIVE" && !isSharing ? (
        isOwner ? null : (
          <Text style={styles.muted}>{t.notSharing}</Text>
        )
      ) : (
        <View style={styles.block}>
          <LiveLocationMap
            latest={latest}
            trail={view.history?.points ?? []}
            stale={stale}
            person={person}
            route={mapRoute}
          />
          <JourneyMetrics
            journey={journey}
            latest={latest}
            recent={view.history?.points ?? []}
            stale={stale}
            secondsSinceUpdate={latest ? secondsSince(latest.receivedAt, pointNow) : null}
            distance={
              route
                ? {
                    meters: route.distanceMeters,
                    approximate: route.gaps > 0,
                    partial: route.truncated,
                  }
                : null
            }
            now={clockNow}
            pointNow={pointNow}
            latestIsLocal={latestIsOwn}
            isOwner={isOwner}
          />
          <MapStatusStrip
            status={
              !(isOwner && trackable)
                ? {
                    label: statusLabel(),
                    tone: serverStatus === "ACTIVE" && !stale ? "success" : "neutral",
                  }
                : null
            }
            stale={stale}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 12,
  },
  block: { gap: 10 },
  title: { color: colors.primaryText, fontSize: 16, fontWeight: "700" },
  body: { color: colors.primaryText, fontSize: 14, lineHeight: 20 },
  muted: { color: colors.mutedText, fontSize: 14, lineHeight: 20 },
  note: { color: colors.mutedText, fontSize: 12, lineHeight: 18, fontStyle: "italic" },
  statusOn: { color: colors.accent, fontSize: 15, fontWeight: "800" },
  staleText: { color: colors.danger, fontSize: 14, fontWeight: "700" },
  link: { color: colors.primary, fontWeight: "700", textAlign: "center" },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  stopButton: {
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
  },
  stopText: { color: colors.danger, fontSize: 15, fontWeight: "800" },
  disabled: { opacity: 0.6 },
  confirmBar: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.danger,
    padding: 12,
    gap: 10,
  },
  inlineActions: { flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" },
  confirmButton: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  confirmDanger: { backgroundColor: colors.danger, borderColor: colors.danger },
  confirmDangerText: { color: "#450a0a", fontWeight: "800" },
  secondaryText: { color: colors.primaryText, fontWeight: "600" },
});
