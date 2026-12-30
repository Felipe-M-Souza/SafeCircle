import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { JourneyLiveLocationSection } from "../../components/JourneyLiveLocationSection";
import { DeviceStatusSection } from "../../components/DeviceStatusSection";
import { PrimaryButton } from "../../components/PrimaryButton";
import { Screen } from "../../components/Screen";
import { findDeviceStatusController } from "../../device-status/DeviceStatusController";
import {
  findJourneyLiveLocationController,
  getJourneyLiveLocationController,
} from "../../live-location/LiveLocationController";
import { strings, translateApiError } from "../../i18n/pt-BR";
import { ApiError, type JourneyGroupRef, type SafeJourney } from "../../lib/api";
import { useDeadlineResync } from "../../lib/deadline-resync";
import { useServerNow } from "../../lib/server-clock";
import { formatTime, secondsUntil } from "../../lib/time";
import { isJourneyEvent, type RealtimeEvent } from "../../realtime/events";
import { useRealtimeEvents } from "../../realtime/RealtimeProvider";
import { colors } from "../../theme/colors";
import type { Nav } from "../../navigation/types";
import { Collapsible } from "../../components/ui/primitives";
import { PersonName } from "../../components/PersonName";

/**
 * Detalhe do trajeto (Phase 8).
 *
 * - O contador é visual (relógio estimado do servidor); ao zerar, mostra o
 *   estado intermediário e consulta o backend com backoff curto e limitado
 *   até ele confirmar (nunca marca OVERDUE nem ARRIVED localmente).
 * - Dono: CHEGUEI EM SEGURANÇA (ACTIVE/OVERDUE) e CANCELAR (com confirmação).
 * - Membros em OVERDUE: aviso honesto — não confirma emergência.
 * - Locais Seguros v1: "Destino" e "Área de chegada"; ao entrar na área, aviso
 *   para dono/membros SEM afirmar chegada segura (só o botão confirma).
 * - Eventos realtime do trajeto (exceto localização, tratada pela seção),
 *   (re)conexão e volta ao primeiro plano recarregam via REST.
 * - Multigrupos (ADR 0021): o dono vê com quem o trajeto está compartilhado e
 *   pode parar de compartilhar com UM grupo (nunca o último — para isso,
 *   cancela). Quem perde o acesso vê só "não está disponível para você".
 */
export function JourneyDetailsScreen({
  nav,
  journeyId,
}: {
  nav: Nav;
  journeyId: string;
}): React.JSX.Element {
  const { api, user } = useAuth();
  const t = strings.journeys;
  const now = useServerNow(1000);
  const [journey, setJourney] = useState<SafeJourney | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [confirmingRemoval, setConfirmingRemoval] = useState<JourneyGroupRef | null>(null);

  // Geração da leitura (Codex P2): só a resposta mais recente vale. Uma leitura
  // lenta que começou antes de o grupo ser tirado nunca devolve à tela um
  // trajeto já revogado — nem sobrescreve o resultado de uma ação do dono.
  const generationRef = useRef(0);

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    try {
      const next = await api.getJourney(journeyId);
      if (generation !== generationRef.current) return;
      setJourney(next);
      setError(null);
    } catch (e) {
      if (generation !== generationRef.current) return;
      if (e instanceof ApiError && e.code === "JOURNEY_NOT_FOUND") {
        // Inexistente ou não mais compartilhado com um grupo desta pessoa:
        // nada do que estava na tela continua aparecendo.
        setJourney(null);
        setError(t.notAvailable);
        return;
      }
      setError(translateApiError(e, t.loadError));
    }
  }, [api, journeyId, t.loadError, t.notAvailable]);

  useEffect(() => {
    void load();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void load();
    });
    return () => subscription.remove();
  }, [load]);

  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      // Eventos de localização são tratados pela própria seção.
      if (
        event.data.journeyId === journeyId &&
        isJourneyEvent(event) &&
        event.type !== "JOURNEY_LOCATION_UPDATED"
      ) {
        void load();
      }
    },
    [journeyId, load],
  );
  useRealtimeEvents(onEvent, load);

  // Encerrado no servidor (outro aparelho, ou sem grupos — ADR 0021): o GPS e
  // a bateria deste aparelho param na hora, sem esperar um envio recusado.
  const finishedOwnJourney =
    journey !== null &&
    journey.user.id === user?.id &&
    journey.status !== "ACTIVE" &&
    journey.status !== "OVERDUE";
  useEffect(() => {
    if (!finishedOwnJourney) return;
    void findJourneyLiveLocationController(journeyId)?.stop({ notifyBackend: false });
    void findDeviceStatusController("journey", journeyId)?.stop({ notifyBackend: false });
  }, [finishedOwnJourney, journeyId]);

  const remaining = journey ? secondsUntil(journey.expectedArrivalAt, now) : 0;
  // Prazo zerado localmente e servidor ainda em ACTIVE: resync limitado.
  const deadlineReached = journey?.status === "ACTIVE" && remaining <= 0;
  useDeadlineResync(deadlineReached && journey ? journey.id : null, load);

  async function run(action: () => Promise<SafeJourney>, message: string) {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      generationRef.current += 1;
      setJourney(next);
      setFeedback(message);
      // O backend já encerrou a sessão ao vivo na mesma transação; o watcher
      // local para imediatamente (nunca continuar enviando depois).
      void getJourneyLiveLocationController(journeyId, api).stop({ notifyBackend: false });
      // ADR 0020: idem para a bateria — sem esperar o evento do realtime.
      void findDeviceStatusController("journey", journeyId)?.stop({ notifyBackend: false });
    } catch (e) {
      await load();
      setError(translateApiError(e, strings.common.genericError));
    } finally {
      setBusy(false);
      setConfirmingCancel(false);
    }
  }

  async function removeGroup(group: JourneyGroupRef) {
    setBusy(true);
    setError(null);
    try {
      const next = await api.removeJourneyGroup(journeyId, group.id);
      generationRef.current += 1;
      setJourney(next);
      setFeedback(t.stopSharingFeedback(group.name));
    } catch (e) {
      await load();
      setError(translateApiError(e, strings.common.genericError));
    } finally {
      setBusy(false);
      setConfirmingRemoval(null);
    }
  }

  if (!journey) {
    return (
      <Screen title={t.detailsTitle} onBack={() => nav.goBack()}>
        {error ? (
          <Text style={styles.error}>{error}</Text>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )}
      </Screen>
    );
  }

  const isOwner = journey.user.id === user?.id;
  const isActive = journey.status === "ACTIVE";
  const isOverdue = journey.status === "OVERDUE";
  // Locais Seguros v1: entrar na área NÃO é chegada confirmada. O aviso só
  // aparece enquanto o trajeto segue aberto; a chegada é sempre manual.
  const areaEntered = Boolean(journey.destinationAreaEnteredAt) && (isActive || isOverdue);
  const areaRadius = journey.destinationRadiusMeters ?? null;
  // API anterior ao recurso: só `groupName`.
  const groups: JourneyGroupRef[] =
    journey.groups && journey.groups.length > 0
      ? journey.groups
      : [{ id: journey.groupId, name: journey.groupName }];

  return (
    <Screen title={t.detailsTitle} onBack={() => nav.goBack()}>
      <Text
        style={
          isOverdue || deadlineReached
            ? styles.overdue
            : isActive
              ? styles.statusOn
              : styles.statusDone
        }
        accessibilityRole="header"
      >
        {deadlineReached
          ? t.deadlineReachedTitle
          : (t.statusLabels[journey.status] ?? journey.status)}
      </Text>

      {feedback ? (
        <View style={styles.feedback} accessibilityRole="alert">
          <Text style={styles.body}>{feedback}</Text>
        </View>
      ) : null}

      {isActive ? <Text style={styles.countdown}>{t.remaining(remaining)}</Text> : null}

      {areaEntered ? (
        <View style={styles.areaNotice} accessibilityRole="alert" testID="journey-area-entered">
          <Text style={styles.body}>
            {isOwner ? t.ownerAreaEntered : t.memberAreaEntered(journey.user.name)}
          </Text>
        </View>
      ) : null}

      {isOwner && journey.cancellationReason === "NO_GROUPS" ? (
        <View style={styles.notice} accessibilityRole="alert" testID="journey-no-groups">
          <Text style={styles.body}>{t.noGroupsCancelled}</Text>
        </View>
      ) : null}

      {isOverdue && isOwner ? (
        <View style={styles.notice} accessibilityRole="alert">
          <Text style={styles.noticeTitle}>{t.overdueTitle}</Text>
          <Text style={styles.body}>{t.ownerOverdue}</Text>
          <Text style={styles.body}>{t.ownerOverdueAction}</Text>
          <Text style={styles.muted}>{t.ownerOverdueNote}</Text>
        </View>
      ) : null}
      {isOverdue && !isOwner ? (
        <View style={styles.notice} accessibilityRole="alert">
          <Text style={styles.noticeTitle}>{t.overdueTitle}</Text>
          <Text style={styles.body}>{t.memberOverdue(journey.user.name)}</Text>
          <Text style={styles.muted}>{t.memberOverdueNote}</Text>
          <Text style={styles.muted}>{t.memberOverdueGuidance}</Text>
        </View>
      ) : null}

      {/* O mapa vem logo depois dos avisos de segurança (design system v2). */}
      <JourneyLiveLocationSection journey={journey} isOwner={isOwner} />

      <View style={styles.rows}>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{t.user}</Text>
          <PersonName
            userId={journey.user.id}
            name={journey.user.name}
            textStyle={styles.rowValue}
          />
        </View>
        <Row
          label={groups.length > 1 ? t.groupsRow : t.group}
          value={groups.map((group) => group.name).join(", ")}
        />
        <Row label={t.destinationRow} value={journey.destinationLabel ?? t.noDestination} />
        {journey.transportMode ? (
          <Row
            label={t.transportRow}
            value={`${t.transportIcons[journey.transportMode] ?? ""} ${
              t.transportModes[journey.transportMode] ?? journey.transportMode
            }`.trim()}
          />
        ) : null}
        <Row label={t.expectedAt} value={formatTime(journey.expectedArrivalAt)} />
        {journey.arrivedAt ? (
          <Row label={t.arrivedAt} value={formatTime(journey.arrivedAt)} />
        ) : null}
        {journey.cancelledAt ? (
          <Row label={t.cancelledAt} value={formatTime(journey.cancelledAt)} />
        ) : null}
        {journey.overdueAt ? (
          <Row label={t.overdueAt} value={formatTime(journey.overdueAt)} />
        ) : null}
        {/* Complementares numa seção expansível (design system v2). */}
        <Collapsible title={t.moreDetails} testID="journey-more-details">
          <Row label={t.startedAt} value={formatTime(journey.startedAt)} />
          {areaRadius !== null ? <Row label={t.areaRow} value={t.areaValue(areaRadius)} /> : null}
          {journey.destinationAreaEnteredAt ? (
            <Row label={t.areaEnteredAt} value={formatTime(journey.destinationAreaEnteredAt)} />
          ) : null}
        </Collapsible>
      </View>

      {isOwner && (isActive || isOverdue) && journey.groups ? (
        <View style={styles.sharedWith} testID="journey-shared-with">
          <Text style={styles.noticeTitle}>{t.sharedWithTitle}</Text>
          {groups.length > 1 ? <Text style={styles.muted}>{t.sharedWithHint}</Text> : null}
          {groups.map((group) => (
            <View key={group.id} style={styles.groupRow}>
              <Text style={styles.body}>{group.name}</Text>
              {groups.length > 1 && confirmingRemoval?.id !== group.id ? (
                <Pressable
                  onPress={() => setConfirmingRemoval(group)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={t.stopSharingWith(group.name)}
                >
                  <Text style={styles.link}>{t.stopSharingWith(group.name)}</Text>
                </Pressable>
              ) : null}
              {confirmingRemoval?.id === group.id ? (
                <View style={styles.confirmBar}>
                  <Text style={styles.body}>{t.confirmStopSharing(group.name)}</Text>
                  <View style={styles.inlineActions}>
                    <Pressable
                      style={[styles.confirmButton, styles.confirmDanger]}
                      onPress={() => void removeGroup(group)}
                      disabled={busy}
                      accessibilityRole="button"
                    >
                      <Text style={styles.confirmDangerText}>{t.confirmStopSharingYes}</Text>
                    </Pressable>
                    <Pressable
                      style={styles.confirmButton}
                      onPress={() => setConfirmingRemoval(null)}
                      disabled={busy}
                      accessibilityRole="button"
                    >
                      <Text style={styles.secondaryText}>{t.keepSharing}</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </View>
          ))}
          {groups.length === 1 ? <Text style={styles.muted}>{t.lastGroupHint}</Text> : null}
        </View>
      ) : null}

      <DeviceStatusSection
        kind="journey"
        activityId={journey.id}
        isOwner={isOwner}
        activityOpen={isActive || isOverdue}
        audienceGroupNames={isOwner ? groups.map((group) => group.name) : undefined}
      />

      {isOwner && (isActive || isOverdue) ? (
        <View style={styles.actions}>
          <PrimaryButton
            label={t.arrived}
            onPress={() => void run(() => api.arriveJourney(journey.id), t.arrivedFeedback)}
            loading={busy}
          />
          {confirmingCancel ? (
            <View style={styles.confirmBar}>
              <Text style={styles.body}>{t.confirmCancelMessage}</Text>
              <View style={styles.inlineActions}>
                <Pressable
                  style={[styles.confirmButton, styles.confirmDanger]}
                  onPress={() => void run(() => api.cancelJourney(journey.id), t.cancelledFeedback)}
                  disabled={busy}
                  accessibilityRole="button"
                >
                  <Text style={styles.confirmDangerText}>{t.confirmCancel}</Text>
                </Pressable>
                <Pressable
                  style={styles.confirmButton}
                  onPress={() => setConfirmingCancel(false)}
                  disabled={busy}
                  accessibilityRole="button"
                >
                  <Text style={styles.secondaryText}>{t.keep}</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              style={styles.cancelButton}
              onPress={() => setConfirmingCancel(true)}
              disabled={busy}
              accessibilityRole="button"
            >
              <Text style={styles.cancelText}>{t.cancel}</Text>
            </Pressable>
          )}
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Screen>
  );
}

function Row({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  statusOn: { color: colors.accent, fontSize: 18, fontWeight: "800" },
  statusDone: { color: colors.mutedText, fontSize: 18, fontWeight: "800" },
  overdue: { color: colors.danger, fontSize: 18, fontWeight: "800" },
  countdown: { color: colors.primaryText, fontSize: 16, fontWeight: "700" },
  body: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  muted: { color: colors.mutedText, fontSize: 14, lineHeight: 20 },
  feedback: {
    backgroundColor: colors.surface,
    borderColor: colors.accent,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
  },
  notice: {
    backgroundColor: colors.surface,
    borderColor: colors.danger,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    gap: 6,
  },
  areaNotice: {
    backgroundColor: colors.surface,
    borderColor: colors.accent,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
  },
  noticeTitle: { color: colors.primaryText, fontSize: 16, fontWeight: "800" },
  // Design system v2: um cartão só, linhas rótulo/valor com divisória —
  // antes eram cinco cartões empilhados que empurravam o mapa para baixo.
  rows: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 16,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowLabel: { color: colors.mutedText, fontSize: 14, fontWeight: "600" },
  rowValue: {
    color: colors.primaryText,
    fontSize: 15,
    fontWeight: "700",
    flexShrink: 1,
    textAlign: "right",
  },
  actions: { gap: 12 },
  sharedWith: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 10,
  },
  groupRow: { gap: 6 },
  link: { color: colors.primary, fontWeight: "700" },
  cancelButton: {
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
  },
  cancelText: { color: colors.danger, fontSize: 15, fontWeight: "800" },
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
  error: { color: colors.danger, fontSize: 14 },
});
