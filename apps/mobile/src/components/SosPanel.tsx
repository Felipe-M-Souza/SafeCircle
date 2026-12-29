import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../auth/AuthContext";
import { DiscreetSosTrigger, type DiscreetSendResult } from "./DiscreetSosTrigger";
import {
  getEmergencyGroupId,
  isDiscreetSosEnabled,
  isTrainingMode,
} from "../discreet-sos/discreet-sos-settings";
import { autoStartDeviceStatus } from "../device-status/auto-start";
import { HoldToActivateButton } from "./HoldToActivateButton";
import { PrimaryButton } from "./PrimaryButton";
import { GroupNotificationReadinessNotice } from "./GroupNotificationReadinessNotice";
import { strings, translateErrorCode, translateApiError } from "../i18n/pt-BR";
import {
  ApiError,
  type AlertActivationMode,
  type CreateAlertInput,
  type EmergencyAlert,
  type GroupSummary,
} from "../lib/api";
import { generateIdempotencyKey } from "../lib/idempotency";
import { captureInitialLocation } from "../lib/location";
import { isAlertEvent, type RealtimeEvent } from "../realtime/events";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import { colors } from "../theme/colors";
import { radius, spacing } from "../theme/tokens";
import type { Nav } from "../navigation/types";
import { useTabLock } from "../navigation/tab-lock";

type ActivationPhase = "idle" | "locating" | "sending";

/**
 * Painel de SOS (Phase 3 + ADR 0018), usado na Início e na Central de SOS.
 * Extraído da Home SEM mudança de regra: seleção do grupo, pressionar e
 * segurar, idempotência com retry por rede, SOS discreto e cartões de alerta
 * próprio ativo. O backend é a fonte de verdade: após qualquer ação, recarrega.
 *
 * Enquanto um alerta está sendo enviado (ou o SOS discreto conta), a barra
 * inferior fica travada (`useTabLock`), como os atalhos da Home antiga.
 */
export function SosPanel({
  nav,
  shortcutAt,
}: {
  nav: Nav;
  /**
   * Aberto por um atalho do SOS discreto (missão 05.02): pré-seleciona o grupo
   * de emergência e respeita o modo de treinamento. Nunca envia sozinho.
   */
  shortcutAt?: number;
}): React.JSX.Element {
  const setTabLock = useTabLock();
  const { user, api } = useAuth();
  const t = strings.authenticatedHome;
  const sos = strings.sos;

  const [groups, setGroups] = useState<GroupSummary[] | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [myActiveAlerts, setMyActiveAlerts] = useState<EmergencyAlert[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [phase, setPhase] = useState<ActivationPhase>("idle");
  const [activationError, setActivationError] = useState<string | null>(null);
  // Bloqueia acionamentos concorrentes da mesma interação/tela.
  const activatingRef = useRef(false);
  // Chave da intenção em andamento: reutilizada se a tentativa anterior falhou
  // por rede (o backend pode já ter registrado o alerta). O modo faz parte da
  // intenção: a mesma chave com outro modo seria rejeitada pelo servidor.
  // O corpo enviado também é guardado: o servidor compara o hash do payload,
  // então o retry precisa repetir EXATAMENTE a mesma localização (com o mesmo
  // `capturedAt`), e não uma leitura nova do GPS.
  const pendingIntentRef = useRef<{
    groupId: string;
    activationMode: AlertActivationMode;
    key: string;
    payload?: CreateAlertInput;
  } | null>(null);
  // Contagem/envio do SOS discreto em andamento: trava a troca de grupo.
  const [discreetActive, setDiscreetActive] = useState(false);
  // SOS discreto (ADR 0018): só aparece depois de ativado na configuração.
  const [discreetEnabled, setDiscreetEnabled] = useState(false);
  const [discreetLoaded, setDiscreetLoaded] = useState(false);
  // Atalho: treino (nada é enviado) e grupo de emergência preferido.
  const [training, setTraining] = useState(false);
  const preferredGroupRef = useRef<string | null>(null);
  // Lista mais recente (o efeito da preferência não pode usar um `groups` capturado).
  const groupsRef = useRef<GroupSummary[] | null>(null);
  // Abertura por atalho cuja preferência já foi lida: até lá o gatilho real fica
  // desligado, para nunca enviar ao grupo errado (corrida grupos × SecureStore).
  const [prefsReadyFor, setPrefsReadyFor] = useState<number | undefined>(undefined);
  // Leitura das preferências falhou nesta abertura: gatilho real fica bloqueado.
  const [prefsFailedFor, setPrefsFailedFor] = useState<number | undefined>(undefined);
  // Abertura por atalho com preferências lidas antes da lista de grupos: aplica no load().
  const applyShortcutGroupRef = useRef(false);
  const shortcutPrefsReady = shortcutAt === undefined || prefsReadyFor === shortcutAt;
  // Alerta criado por ESTE acionamento discreto: só ele mostra "Solicitação enviada.".
  const [discreetSentAlertId, setDiscreetSentAlertId] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    void isDiscreetSosEnabled(user.id).then((enabled) => {
      if (cancelled) return;
      setDiscreetEnabled(enabled);
      setDiscreetLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  // Cada abertura por atalho relê treino e grupo de emergência.
  useEffect(() => {
    if (!user?.id || shortcutAt === undefined) {
      setTraining(false);
      preferredGroupRef.current = null;
      return;
    }
    let cancelled = false;
    void Promise.all([isTrainingMode(user.id), getEmergencyGroupId(user.id)]).then(
      ([trainingOn, groupId]) => {
        if (cancelled) return;
        setTraining(trainingOn);
        preferredGroupRef.current = groupId;
        // Cada abertura aplica a escolha configurada (grupo salvo ou o primeiro),
        // mesmo que outro grupo tenha sido escolhido à mão antes. Nunca durante um envio.
        const latest = groupsRef.current;
        if (latest && !activatingRef.current) {
          setSelectedGroupId(shortcutGroupFor(latest, groupId));
        } else {
          applyShortcutGroupRef.current = true;
        }
        setPrefsReadyFor(shortcutAt);
      },
      () => {
        // Falha ao ler (ex.: SecureStore): sem saber se é treino, nada de envio real.
        if (!cancelled) setPrefsFailedFor(shortcutAt);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [shortcutAt, user?.id]);

  const load = useCallback(async () => {
    setLoadError(null);
    const [groupsResult, alertsResult] = await Promise.allSettled([
      api.listGroups(),
      api.listAlerts("ACTIVE"),
    ]);

    if (groupsResult.status === "fulfilled") {
      const list = groupsResult.value;
      groupsRef.current = list;
      setGroups(list);
      setSelectedGroupId((previous) => {
        if (applyShortcutGroupRef.current && !activatingRef.current) {
          applyShortcutGroupRef.current = false;
          return shortcutGroupFor(list, preferredGroupRef.current);
        }
        if (previous && list.some((group) => group.id === previous)) return previous;
        const preferred = preferredGroupRef.current;
        if (preferred && list.some((group) => group.id === preferred)) return preferred;
        return list[0]?.id ?? null;
      });
    } else {
      setGroups([]);
      setLoadError(translateApiError(groupsResult.reason, strings.groups.loadError));
    }

    if (alertsResult.status === "fulfilled") {
      setMyActiveAlerts(alertsResult.value.filter((alert) => alert.createdBy.id === user?.id));
    }
  }, [api, user?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Phase 5: eventos de alerta/grupo e cada (re)conexão recarregam pela API.
  const onRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      if (isAlertEvent(event) || event.type === "GROUP_MEMBERSHIP_CHANGED") {
        void load();
      }
    },
    [load],
  );
  useRealtimeEvents(onRealtimeEvent, load);

  const selectedGroup = groups?.find((group) => group.id === selectedGroupId) ?? null;
  const ownActiveAlert = selectedGroup
    ? (myActiveAlerts.find((alert) => alert.groupId === selectedGroup.id) ?? null)
    : null;

  /**
   * Cria o alerta (SOS normal ou discreto — o MESMO alerta no servidor).
   * Reaproveita a chave da intenção anterior só se ela falhou por rede e era
   * do mesmo grupo e modo. Lança o erro para quem chamou decidir a UI.
   */
  const requestAlert = useCallback(
    async (
      groupId: string,
      activationMode: AlertActivationMode,
      onLocated?: () => void,
    ): Promise<EmergencyAlert> => {
      const pending = pendingIntentRef.current;
      const sameIntent =
        pending !== null &&
        pending.groupId === groupId &&
        pending.activationMode === activationMode;
      const idempotencyKey = sameIntent ? pending.key : generateIdempotencyKey();
      pendingIntentRef.current = {
        groupId,
        activationMode,
        key: idempotencyKey,
        payload: sameIntent ? pending.payload : undefined,
      };
      try {
        let payload = pendingIntentRef.current.payload;
        if (!payload) {
          // Nunca bloqueia o pedido de ajuda: sem GPS, `location` é null.
          const location = await captureInitialLocation();
          // STANDARD vai sem o campo: idêntico ao cliente anterior.
          payload =
            activationMode === "DISCREET"
              ? { groupId, location, activationMode }
              : { groupId, location };
          pendingIntentRef.current.payload = payload;
        }
        onLocated?.();
        const alert = await api.createAlert(payload, idempotencyKey);
        pendingIntentRef.current = null;
        // ADR 0020: só DEPOIS da confirmação do servidor, sem aguardar e sem
        // nenhuma tela — vale igual para o SOS normal e o discreto.
        autoStartDeviceStatus(api, user?.id, "alert", alert.id);
        return alert;
      } catch (error) {
        // Resposta definitiva do servidor: a próxima ativação é uma nova intenção.
        if (!(error instanceof ApiError) || error.code !== "NETWORK") {
          pendingIntentRef.current = null;
        }
        throw error;
      }
    },
    [api, user?.id],
  );

  const handleActivate = useCallback(async () => {
    if (!selectedGroup || activatingRef.current) {
      return;
    }
    activatingRef.current = true;
    setActivationError(null);
    setPhase("locating");

    try {
      const alert = await requestAlert(selectedGroup.id, "STANDARD", () => setPhase("sending"));
      nav.navigate({ name: "alertDetails", alertId: alert.id, justActivated: true });
    } catch (error) {
      if (error instanceof ApiError) {
        setActivationError(translateErrorCode(error.code));
        if (error.code === "ALERT_ALREADY_ACTIVE") {
          await load();
        }
      } else {
        setActivationError(strings.common.genericError);
      }
    } finally {
      activatingRef.current = false;
      setPhase("idle");
    }
  }, [load, nav, requestAlert, selectedGroup]);

  /**
   * SOS discreto: mesmo alerta, sem trocar de tela. O resultado só é `ok`
   * depois da resposta do servidor; falhas voltam com texto neutro e claro.
   */
  const handleDiscreetSend = useCallback(async (): Promise<DiscreetSendResult> => {
    const d = strings.discreetSos;
    if (!selectedGroup || activatingRef.current) {
      return { ok: false, message: d.failed };
    }
    activatingRef.current = true;
    try {
      const alert = await requestAlert(selectedGroup.id, "DISCREET");
      setDiscreetSentAlertId(alert.id);
      // Usa já o alerta confirmado pelo servidor: se a recarga abaixo falhar, a
      // tela ainda mostra o cartão com "Ver detalhes" em vez de ficar presa.
      setMyActiveAlerts((previous) => [...previous.filter((item) => item.id !== alert.id), alert]);
      await load();
      return { ok: true };
    } catch (error) {
      if (error instanceof ApiError && error.code === "NETWORK") {
        return { ok: false, message: d.failedNetwork };
      }
      if (error instanceof ApiError && error.code === "ALERT_ALREADY_ACTIVE") {
        await load();
        return { ok: false, message: d.failedAlreadyActive };
      }
      return { ok: false, message: d.failed };
    } finally {
      activatingRef.current = false;
    }
  }, [load, requestAlert, selectedGroup]);

  const busy = phase !== "idle";
  const locked = busy || discreetActive;
  useEffect(() => {
    setTabLock(locked);
    return () => setTabLock(false);
  }, [locked, setTabLock]);

  if (groups === null) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.muted}>{t.loadingGroups}</Text>
      </View>
    );
  }

  if (groups.length === 0) {
    return (
      <View style={styles.noticeCard}>
        <Text style={styles.noticeText}>{t.noGroups}</Text>
        <PrimaryButton label={t.goToGroups} onPress={() => nav.navigate({ name: "groups" })} />
        {loadError ? <Text style={styles.error}>{loadError}</Text> : null}
      </View>
    );
  }

  return (
    <View style={styles.panel} testID="sos-panel">
      <View style={styles.groupHeader}>
        <Text style={styles.sectionLabel}>{t.selectedGroup}</Text>
      </View>
      <View style={styles.groupRow} accessibilityRole="radiogroup">
        {groups.map((group) => {
          const selected = group.id === selectedGroupId;
          return (
            <Pressable
              key={group.id}
              accessibilityRole="radio"
              accessibilityState={{ selected, checked: selected }}
              accessibilityLabel={group.name}
              onPress={() => setSelectedGroupId(group.id)}
              // Durante o SOS discreto o grupo fica travado: a contagem já
              // está ligada ao grupo em que o gesto foi feito.
              disabled={busy || discreetActive}
              style={[styles.groupChip, selected ? styles.groupChipSelected : null]}
            >
              <Text style={[styles.groupChipText, selected ? styles.groupChipTextSelected : null]}>
                {group.name}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {groups.length > 1 ? <Text style={styles.muted}>{t.chooseGroupHint}</Text> : null}
      <GroupNotificationReadinessNotice readiness={selectedGroup?.notificationReadiness} />

      {ownActiveAlert && ownActiveAlert.activationMode === "DISCREET" ? (
        // Discreto: cartão neutro, sem cor de emergência nem a palavra "alerta".
        <View style={styles.neutralCard} testID="discreet-active-card">
          <Text style={styles.neutralText}>
            {discreetSentAlertId === ownActiveAlert.id
              ? strings.discreetSos.sent
              : strings.discreetSos.activeRequest}
          </Text>
          <Pressable
            onPress={() => nav.navigate({ name: "alertDetails", alertId: ownActiveAlert.id })}
            accessibilityRole="button"
            testID="discreet-view-details"
          >
            <Text style={styles.neutralLink}>{strings.discreetSos.viewDetails}</Text>
          </Pressable>
        </View>
      ) : ownActiveAlert ? (
        <View style={styles.activeCard}>
          <Text style={styles.activeText}>{t.ownActiveAlert}</Text>
          <PrimaryButton
            label={t.viewAlert}
            onPress={() => nav.navigate({ name: "alertDetails", alertId: ownActiveAlert.id })}
          />
        </View>
      ) : (
        <View style={styles.sosArea}>
          <HoldToActivateButton
            label={sos.holdLabel}
            hint={sos.holdHint}
            onActivate={() => void handleActivate()}
            busy={busy}
            busyLabel={phase === "locating" ? sos.locating : sos.activating}
            disabled={!selectedGroup || discreetActive}
            accessibilityLabel={sos.accessibilityLabel}
            accessibilityHint={sos.accessibilityHint}
          />
          {busy ? <ActivityIndicator color={colors.primaryText} /> : null}
          {discreetEnabled && shortcutAt !== undefined && prefsFailedFor === shortcutAt ? (
            <View style={styles.neutralCard} testID="shortcut-prefs-error">
              <Text style={styles.neutralText}>{strings.discreetShortcuts.prefsLoadError}</Text>
            </View>
          ) : discreetEnabled && shortcutAt !== undefined && training ? (
            // Treino aberto por atalho: mesmo gesto e contagem, sem onSend — não há
            // como criar alerta por aqui.
            <View style={styles.discreetArea} testID="shortcut-training">
              <Text style={styles.muted}>{strings.discreetShortcuts.trainingBanner}</Text>
              <DiscreetSosTrigger key={`training-${shortcutAt}`} mode="practice" />
            </View>
          ) : discreetEnabled ? (
            <View style={styles.discreetArea}>
              <DiscreetSosTrigger
                // Estado (contagem, falha) ligado ao grupo: trocar de grupo recomeça do zero.
                // …e cada abertura por atalho também (falha anterior não vaza para ela).
                key={`${selectedGroup?.id ?? "none"}-${shortcutAt ?? "tab"}`}
                mode="live"
                onSend={handleDiscreetSend}
                onActiveChange={setDiscreetActive}
                disabled={!selectedGroup || busy || !shortcutPrefsReady}
              />
            </View>
          ) : shortcutAt !== undefined && discreetLoaded ? (
            // Atalho com o SOS discreto desligado: só orienta; nada é ativado daqui.
            <View style={styles.neutralCard} testID="shortcut-discreet-disabled">
              <Text style={styles.neutralText}>
                {strings.discreetShortcuts.disabledFromShortcut}
              </Text>
              <Pressable
                onPress={() => nav.navigate({ name: "discreetSosSettings" })}
                accessibilityRole="button"
              >
                <Text style={styles.neutralLink}>{strings.discreetShortcuts.openSettings}</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      )}

      {activationError ? (
        <Text style={styles.error} accessibilityRole="alert">
          {activationError}
        </Text>
      ) : null}
      {loadError ? <Text style={styles.error}>{loadError}</Text> : null}
    </View>
  );
}

/** Grupo do atalho: o salvo, se ainda existir; senão o primeiro da lista. */
function shortcutGroupFor(list: GroupSummary[], preferred: string | null): string | null {
  if (preferred && list.some((group) => group.id === preferred)) return preferred;
  return list[0]?.id ?? null;
}

const styles = StyleSheet.create({
  panel: { gap: spacing.md },
  groupHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionLabel: { color: colors.mutedText, fontSize: 13, fontWeight: "700" },
  groupRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  groupChip: {
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 40,
    justifyContent: "center",
  },
  groupChipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  groupChipText: { color: colors.primaryText, fontSize: 15, fontWeight: "600" },
  groupChipTextSelected: { color: colors.primaryText },
  muted: { color: colors.mutedText, fontSize: 13 },
  centered: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xxl },
  noticeCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  noticeText: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  sosArea: { alignItems: "center", paddingVertical: spacing.sm, gap: spacing.md },
  activeCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  activeText: { color: colors.primaryText, fontSize: 15, fontWeight: "700" },
  discreetArea: { alignSelf: "stretch" },
  neutralCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  neutralText: { color: colors.primaryText, fontSize: 15 },
  neutralLink: {
    color: colors.primaryText,
    fontSize: 14,
    fontWeight: "700",
    textDecorationLine: "underline",
    paddingVertical: 6,
  },
  error: { color: colors.danger, fontSize: 14, textAlign: "center" },
});
