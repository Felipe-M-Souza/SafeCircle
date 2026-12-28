import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BrandLogo } from "../components/BrandLogo";
import { Avatar } from "../components/Avatar";
import { useAuth } from "../auth/AuthContext";
import { CheckinsHomeSection } from "../components/CheckinsHomeSection";
import { DiscreetSosTrigger, type DiscreetSendResult } from "../components/DiscreetSosTrigger";
import { isDiscreetSosEnabled } from "../discreet-sos/discreet-sos-settings";
import { autoStartDeviceStatus } from "../device-status/auto-start";
import { JourneysHomeSection } from "../components/JourneysHomeSection";
import { HoldToActivateButton } from "../components/HoldToActivateButton";
import { NotificationsCard } from "../components/NotificationsCard";
import { PrimaryButton } from "../components/PrimaryButton";
import { strings, translateErrorCode, translateApiError } from "../i18n/pt-BR";
import {
  ApiError,
  type AlertActivationMode,
  type CreateAlertInput,
  type EmergencyAlert,
  type GroupSummary,
} from "../lib/api";
import { buildInfoLabel } from "../lib/build-info";
import { generateIdempotencyKey } from "../lib/idempotency";
import { captureInitialLocation } from "../lib/location";
import { isAlertEvent, type RealtimeEvent } from "../realtime/events";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import { colors } from "../theme/colors";
import type { Nav } from "../navigation/types";
import { GroupNotificationReadinessNotice } from "../components/GroupNotificationReadinessNotice";

type ActivationPhase = "idle" | "locating" | "sending";

/**
 * Home autenticada (Phase 3): seleção do grupo de confiança e botão SOS com
 * pressionar-e-segurar. O backend é a fonte de verdade: após qualquer ação a
 * tela refaz a consulta.
 */
export function AuthenticatedHomeScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { user, signOut, sessionPersistent, api } = useAuth();
  const t = strings.authenticatedHome;
  const sos = strings.sos;

  const [signingOut, setSigningOut] = useState(false);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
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
  // Alerta criado por ESTE acionamento discreto: só ele mostra "Solicitação enviada.".
  const [discreetSentAlertId, setDiscreetSentAlertId] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    void isDiscreetSosEnabled(user.id).then((enabled) => {
      if (!cancelled) setDiscreetEnabled(enabled);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const load = useCallback(async () => {
    setLoadError(null);
    const [groupsResult, alertsResult, invitationsResult] = await Promise.allSettled([
      api.listGroups(),
      api.listAlerts("ACTIVE"),
      api.listMyInvitations(),
    ]);

    if (groupsResult.status === "fulfilled") {
      const list = groupsResult.value;
      setGroups(list);
      setSelectedGroupId((previous) =>
        previous && list.some((group) => group.id === previous) ? previous : (list[0]?.id ?? null),
      );
    } else {
      setGroups([]);
      const error = groupsResult.reason;
      setLoadError(translateApiError(error, strings.groups.loadError));
    }

    if (alertsResult.status === "fulfilled") {
      setMyActiveAlerts(alertsResult.value.filter((alert) => alert.createdBy.id === user?.id));
    }

    setPendingCount(
      invitationsResult.status === "fulfilled" ? invitationsResult.value.length : null,
    );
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
      // Home ainda mostra o cartão com "Ver detalhes" em vez de ficar presa.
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

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  }

  const busy = phase !== "idle";

  function renderSosArea(): React.JSX.Element {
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
        </View>
      );
    }

    return (
      <>
        <Text style={styles.sectionLabel}>{t.selectedGroup}</Text>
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
                <Text
                  style={[styles.groupChipText, selected ? styles.groupChipTextSelected : null]}
                >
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
            {discreetEnabled ? (
              <View style={styles.discreetArea}>
                <DiscreetSosTrigger
                  // Estado (contagem, falha) ligado ao grupo: trocar de grupo recomeça do zero.
                  key={selectedGroup?.id ?? "none"}
                  mode="live"
                  onSend={handleDiscreetSend}
                  onActiveChange={setDiscreetActive}
                  disabled={!selectedGroup || busy}
                />
              </View>
            ) : null}
          </View>
        )}

        {activationError ? (
          <Text style={styles.error} accessibilityRole="alert">
            {activationError}
          </Text>
        ) : null}
      </>
    );
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
      testID="home-scroll"
    >
      <View style={styles.card}>
        <BrandLogo />
        <Pressable
          style={styles.greetingRow}
          onPress={() => nav.navigate({ name: "profile" })}
          accessibilityRole="button"
          accessibilityHint={t.myProfile}
          disabled={busy}
          testID="home-profile-avatar"
        >
          <Avatar userId={user?.id} name={user?.name ?? ""} size={40} />
          <Text style={[styles.greeting, styles.greetingText]}>{t.greeting(user?.name ?? "")}</Text>
        </Pressable>

        {renderSosArea()}
        {loadError ? <Text style={styles.error}>{loadError}</Text> : null}

        <CheckinsHomeSection nav={nav} />

        <JourneysHomeSection nav={nav} />

        <NotificationsCard />

        <PrimaryButton
          label={t.activeAlerts}
          onPress={() => nav.navigate({ name: "activeAlerts" })}
          disabled={busy}
        />

        <Pressable
          style={styles.row}
          onPress={() => nav.navigate({ name: "groups" })}
          accessibilityRole="button"
          disabled={busy}
        >
          <Text style={styles.rowText}>{t.myGroups}</Text>
        </Pressable>

        <Pressable
          style={styles.row}
          onPress={() => nav.navigate({ name: "profile" })}
          accessibilityRole="button"
          disabled={busy}
          testID="home-profile"
        >
          <Text style={styles.rowText}>{t.myProfile}</Text>
        </Pressable>

        <Pressable
          style={styles.row}
          onPress={() => nav.navigate({ name: "safePlaces" })}
          accessibilityRole="button"
          disabled={busy}
        >
          <Text style={styles.rowText}>{t.safePlaces}</Text>
        </Pressable>

        <Pressable
          style={styles.row}
          onPress={() => nav.navigate({ name: "discreetSosSettings" })}
          accessibilityRole="button"
          disabled={busy}
          testID="home-discreet-sos-settings"
        >
          <Text style={styles.rowText}>{t.discreetSos}</Text>
        </Pressable>

        <Pressable
          style={styles.row}
          onPress={() => nav.navigate({ name: "deviceStatusSettings" })}
          accessibilityRole="button"
          disabled={busy}
          testID="home-device-status-settings"
        >
          <Text style={styles.rowText}>{t.deviceStatus}</Text>
        </Pressable>

        <Pressable
          style={styles.row}
          onPress={() => nav.navigate({ name: "invitations" })}
          accessibilityRole="button"
          disabled={busy}
        >
          <Text style={styles.rowText}>{t.receivedInvitations}</Text>
          {pendingCount && pendingCount > 0 ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{pendingCount}</Text>
            </View>
          ) : null}
        </Pressable>

        {!sessionPersistent ? (
          <Text style={styles.webNote}>
            Ambiente web de demonstração: a sessão não persiste após recarregar a página.
          </Text>
        ) : null}

        <Pressable
          onPress={handleSignOut}
          disabled={signingOut || busy}
          accessibilityRole="button"
          testID="home-logout"
        >
          <Text style={styles.logout}>{signingOut ? "..." : t.logout}</Text>
        </Pressable>

        <Pressable
          onPress={() => nav.navigate({ name: "deleteAccount" })}
          disabled={busy}
          accessibilityRole="button"
          testID="home-delete-account"
        >
          <Text style={styles.deleteAccount}>{strings.accountDeletion.entry}</Text>
        </Pressable>

        <Text style={styles.disclaimer}>{strings.home.disclaimer}</Text>
        <Text style={styles.buildInfo} accessibilityLabel="Versão do aplicativo">
          {buildInfoLabel()}
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  // flexGrow (não flex) no conteúdo: centraliza quando cabe e rola quando não cabe.
  container: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: colors.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 28,
    gap: 14,
  },
  greeting: { color: colors.primaryText, fontSize: 22, fontWeight: "700" },
  greetingRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  greetingText: { flexShrink: 1 },
  sectionLabel: { color: colors.mutedText, fontSize: 13, fontWeight: "700", marginTop: 4 },
  groupRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  groupChip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  groupChipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  groupChipText: { color: colors.primaryText, fontSize: 15, fontWeight: "600" },
  groupChipTextSelected: { color: colors.primaryText },
  muted: { color: colors.mutedText, fontSize: 13 },
  centered: { alignItems: "center", gap: 8, paddingVertical: 24 },
  noticeCard: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  noticeText: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  sosArea: { alignItems: "center", paddingVertical: 12, gap: 12 },
  activeCard: {
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  activeText: { color: colors.primaryText, fontSize: 15, fontWeight: "700" },
  discreetArea: { alignSelf: "stretch" },
  neutralCard: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 16,
    gap: 8,
  },
  neutralText: { color: colors.primaryText, fontSize: 15 },
  neutralLink: {
    color: colors.primaryText,
    fontSize: 14,
    fontWeight: "700",
    textDecorationLine: "underline",
    paddingVertical: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  rowText: { color: colors.primaryText, fontSize: 16, fontWeight: "600" },
  badge: {
    backgroundColor: colors.accent,
    borderRadius: 999,
    minWidth: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  badgeText: { color: "#052e16", fontSize: 13, fontWeight: "800" },
  webNote: { color: colors.mutedText, fontSize: 12, fontStyle: "italic" },
  logout: {
    color: colors.danger,
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
    paddingVertical: 6,
  },
  error: { color: colors.danger, fontSize: 14, textAlign: "center" },
  disclaimer: { color: colors.mutedText, fontSize: 12, lineHeight: 18, marginTop: 6 },
  deleteAccount: {
    color: colors.mutedText,
    fontSize: 13,
    textAlign: "center",
    paddingVertical: 4,
    textDecorationLine: "underline",
  },
  buildInfo: { color: colors.mutedText, fontSize: 11, textAlign: "center" },
});
