import { useCallback, useEffect, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { PrimaryButton } from "../../components/PrimaryButton";
import { Card, SectionHeader, StatusPill } from "../../components/ui/primitives";
import {
  getEmergencyGroupId,
  isTrainingMode,
  setEmergencyGroupId,
  setTrainingMode,
} from "../../discreet-sos/discreet-sos-settings";
import { strings } from "../../i18n/pt-BR";
import type { GroupSummary } from "../../lib/api";
import { colors } from "../../theme/colors";
import { spacing, type Tone } from "../../theme/tokens";
import {
  getShortcutStatus,
  requestAddTile,
  requestPinShortcut,
  setShortcutsEnabled,
  setSideKeyEntryEnabled,
  type SosShortcutStatus,
} from "../../../modules/sos-shortcuts";

/**
 * Missão 05.02 — Perfil › Preferências de segurança › SOS discreto:
 * grupo de emergência, formas de abrir (dentro do app, configurações rápidas,
 * atalho do ícone, botão lateral), status de cada uma e modo de treinamento.
 *
 * Regra de ouro: atalhos só ABREM o fluxo. O envio é sempre o mesmo do app
 * (gesto + contagem cancelável + idempotência + confirmação do servidor).
 */
export function DiscreetSosShortcutsSection({
  discreetEnabled,
}: {
  /**
   * SOS discreto ligado (consentimento principal). `null` = preferência ainda
   * carregando: nada é desligado nesse intervalo.
   */
  discreetEnabled: boolean | null;
}): React.JSX.Element {
  const { user, api } = useAuth();
  const t = strings.discreetShortcuts;
  const [status, setStatus] = useState<SosShortcutStatus>(() => getShortcutStatus());
  const [groups, setGroups] = useState<GroupSummary[] | null>(null);
  const [groupsError, setGroupsError] = useState(false);
  const [emergencyGroup, setEmergencyGroup] = useState<string | null>(null);
  const [training, setTraining] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refreshStatus = useCallback(() => setStatus(getShortcutStatus()), []);

  useEffect(() => {
    // Voltar das configurações do sistema (bloco adicionado, botão lateral…) atualiza o status.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refreshStatus();
    });
    return () => subscription.remove();
  }, [refreshStatus]);

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    void Promise.all([getEmergencyGroupId(user.id), isTrainingMode(user.id)]).then(
      ([groupId, trainingOn]) => {
        if (cancelled) return;
        setEmergencyGroup(groupId);
        setTraining(trainingOn);
      },
      () => {
        if (!cancelled) setMessage(t.prefsReadError);
      },
    );
    api
      .listGroups()
      .then((list) => {
        if (!cancelled) setGroups(list);
      })
      .catch(() => {
        if (!cancelled) setGroupsError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [api, user?.id]);

  // Desligar o SOS discreto desliga junto todos os atalhos nativos.
  useEffect(() => {
    if (discreetEnabled === false && status.enabled) {
      setShortcutsEnabled(false);
      refreshStatus();
    }
  }, [discreetEnabled, status.enabled, refreshStatus]);

  async function chooseGroup(groupId: string | null) {
    if (!user?.id) return;
    // A tela só muda depois de salvar: nunca mostrar uma escolha que não vale.
    try {
      await setEmergencyGroupId(user.id, groupId);
      setEmergencyGroup(groupId);
    } catch {
      setMessage(t.saveError);
    }
  }

  function toggleShortcuts() {
    const next = !status.enabled;
    setShortcutsEnabled(next);
    refreshStatus();
    setMessage(next ? t.shortcutsEnabledMessage : t.shortcutsDisabledMessage);
  }

  async function addTile() {
    const result = await requestAddTile();
    refreshStatus();
    setMessage(t.tileResult[result]);
  }

  function pinShortcut() {
    setMessage(requestPinShortcut() ? t.iconPinRequested : t.iconPinUnsupported);
  }

  function toggleSideKey() {
    setSideKeyEntryEnabled(!status.sideKeyEntryEnabled);
    refreshStatus();
  }

  async function toggleTraining() {
    if (!user?.id) return;
    const next = !training;
    // Treino só aparece como ligado se ficou salvo; senão o atalho abriria o envio real.
    try {
      await setTrainingMode(user.id, next);
      setTraining(next);
    } catch {
      setMessage(t.saveError);
    }
  }

  const shortcutsOn = discreetEnabled === true && status.available && status.enabled;
  const tileStatus: { label: string; tone: Tone } = !status.available
    ? { label: t.statusUnsupported, tone: "neutral" }
    : !shortcutsOn
      ? { label: t.statusOff, tone: "neutral" }
      : status.tileAdded === true
        ? { label: t.statusAdded, tone: "success" }
        : status.tileAdded === false
          ? { label: t.statusNotAdded, tone: "warning" }
          : { label: t.statusUnknown, tone: "neutral" };

  return (
    <View style={styles.wrapper}>
      <SectionHeader title={t.groupTitle} />
      <Card>
        <Text style={styles.note}>{t.groupHint}</Text>
        {groupsError ? <Text style={styles.error}>{t.groupsLoadError}</Text> : null}
        <View style={styles.chips} accessibilityRole="radiogroup">
          {[{ id: null, name: t.groupFirst }, ...(groups ?? [])].map((group) => {
            const selected = emergencyGroup === group.id;
            return (
              <Pressable
                key={group.id ?? "first"}
                accessibilityRole="radio"
                accessibilityState={{ selected, checked: selected }}
                onPress={() => void chooseGroup(group.id)}
                style={[styles.chip, selected ? styles.chipSelected : null]}
                testID={`emergency-group-${group.id ?? "first"}`}
              >
                <Text style={[styles.chipText, selected ? styles.chipTextSelected : null]}>
                  {group.name}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <SectionHeader title={t.methodsTitle} />
      <Text style={styles.note}>{t.methodsIntro}</Text>

      <Method title={t.inAppTitle} status={{ label: t.statusAvailable, tone: "success" }}>
        <Text style={styles.body}>{t.inAppBody}</Text>
      </Method>

      <Card testID="shortcuts-master">
        {!discreetEnabled ? (
          <Text style={styles.body}>{t.shortcutsNeedDiscreet}</Text>
        ) : !status.available ? (
          <Text style={styles.body} testID="shortcuts-unavailable">
            {t.shortcutsUnavailable}
          </Text>
        ) : (
          <PrimaryButton
            label={status.enabled ? t.shortcutsToggleOn : t.shortcutsToggleOff}
            onPress={toggleShortcuts}
            testID="shortcuts-toggle"
          />
        )}
        {message ? (
          <Text style={styles.note} accessibilityLiveRegion="polite" testID="shortcuts-message">
            {message}
          </Text>
        ) : null}
      </Card>

      <Method title={t.tileTitle} status={tileStatus} testID="method-tile">
        <Text style={styles.body}>{t.tileBody}</Text>
        {shortcutsOn && status.canRequestAddTile && status.tileAdded !== true ? (
          <PrimaryButton label={t.tileAdd} onPress={() => void addTile()} testID="tile-add" />
        ) : null}
        <Text style={styles.note}>{t.tileManual}</Text>
      </Method>

      <Method
        title={t.iconTitle}
        status={
          !status.available
            ? { label: t.statusUnsupported, tone: "neutral" }
            : shortcutsOn
              ? { label: t.statusOn, tone: "success" }
              : { label: t.statusOff, tone: "neutral" }
        }
        testID="method-icon"
      >
        <Text style={styles.body}>{t.iconBody}</Text>
        {shortcutsOn && status.pinShortcutSupported ? (
          <PrimaryButton label={t.iconPin} onPress={pinShortcut} testID="icon-pin" />
        ) : null}
      </Method>

      <Method
        title={t.sideKeyTitle}
        status={
          !status.available
            ? { label: t.statusUnsupported, tone: "neutral" }
            : shortcutsOn && status.sideKeyEntryEnabled
              ? { label: t.statusOn, tone: "success" }
              : { label: t.statusOff, tone: "neutral" }
        }
        testID="method-side-key"
      >
        <Text style={styles.body}>{t.sideKeyBody}</Text>
        <Text style={styles.note}>{t.sideKeyLimits}</Text>
        {shortcutsOn ? (
          <PrimaryButton
            label={status.sideKeyEntryEnabled ? t.sideKeyDisable : t.sideKeyEnable}
            onPress={toggleSideKey}
            testID="side-key-toggle"
          />
        ) : null}
      </Method>

      <SectionHeader title={t.trainingTitle} />
      <Card testID="training-card">
        <Text style={styles.body}>{t.trainingBody}</Text>
        <StatusPill
          label={training ? t.statusOn : t.statusOff}
          tone={training ? "info" : "neutral"}
          testID="training-status"
        />
        <PrimaryButton
          label={training ? t.trainingOn : t.trainingOff}
          onPress={() => void toggleTraining()}
          testID="training-toggle"
        />
      </Card>
    </View>
  );
}

function Method({
  title,
  status,
  children,
  testID,
}: {
  title: string;
  status: { label: string; tone: Tone };
  children: React.ReactNode;
  testID?: string;
}): React.JSX.Element {
  return (
    <Card testID={testID}>
      <View style={styles.methodHeader}>
        <Text style={styles.methodTitle} accessibilityRole="header">
          {title}
        </Text>
        <StatusPill label={status.label} tone={status.tone} testID={testID && `${testID}-status`} />
      </View>
      {children}
    </Card>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.md },
  methodHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    flexWrap: "wrap",
  },
  methodTitle: { color: colors.primaryText, fontSize: 16, fontWeight: "700", flexShrink: 1 },
  body: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  note: { color: colors.mutedText, fontSize: 13, lineHeight: 19 },
  error: { color: colors.danger, fontSize: 14 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 44,
    justifyContent: "center",
  },
  chipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.primaryText, fontSize: 14, fontWeight: "600" },
  chipTextSelected: { color: colors.onAccent },
});
