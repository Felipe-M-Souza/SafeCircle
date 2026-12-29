import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { DiscreetSosTrigger } from "../../components/DiscreetSosTrigger";
import { PrimaryButton } from "../../components/PrimaryButton";
import { Screen } from "../../components/Screen";
import {
  isDiscreetSosEnabled,
  setDiscreetSosEnabled,
} from "../../discreet-sos/discreet-sos-settings";
import { strings } from "../../i18n/pt-BR";
import { colors } from "../../theme/colors";
import { DiscreetSosShortcutsSection } from "./DiscreetSosShortcutsSection";
import type { Nav } from "../../navigation/types";

/**
 * Configuração do SOS discreto (ADR 0018).
 *
 * Explica o que acontece antes de qualquer ativação, exige um toque explícito
 * em ATIVAR (nada liga sozinho) e oferece um teste do gesto que NUNCA chama a
 * API: não cria alerta, não envia push, não publica realtime.
 */
export function DiscreetSosSettingsScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { user } = useAuth();
  const t = strings.discreetSos;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    void isDiscreetSosEnabled(user.id).then((value) => {
      if (!cancelled) setEnabled(value);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  async function toggle() {
    if (!user?.id || enabled === null) return;
    const next = !enabled;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await setDiscreetSosEnabled(user.id, next);
      setEnabled(next);
      setMessage(next ? t.enabledMessage : t.disabledMessage);
    } catch {
      setError(t.saveError);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Screen title={t.title} onBack={() => nav.goBack()}>
      <View style={styles.card}>
        <Text style={styles.body}>{t.intro}</Text>
        <Text style={styles.body}>{t.whenTriggered}</Text>
        {[t.bulletGroup, t.bulletLocation, t.bulletScreen].map((line) => (
          <Text key={line} style={styles.bullet}>
            {`• ${line}`}
          </Text>
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>{t.howItWorksTitle}</Text>
        <Text style={styles.body}>{t.howItWorks}</Text>
        <Text style={styles.note}>{t.limitsNote}</Text>
      </View>

      <View style={styles.card}>
        {enabled === null ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <>
            <Text style={styles.body} testID="discreet-sos-status">
              {`${t.statusLabel}: ${enabled ? t.statusOn : t.statusOff}`}
            </Text>
            <PrimaryButton
              label={enabled ? t.disable : t.enable}
              onPress={() => void toggle()}
              loading={saving}
              testID="discreet-sos-toggle"
            />
          </>
        )}
        {message ? (
          <Text style={styles.note} accessibilityLiveRegion="polite">
            {message}
          </Text>
        ) : null}
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </View>

      {/* Missão 05.02: grupo de emergência, atalhos, status e treinamento. */}
      <DiscreetSosShortcutsSection discreetEnabled={enabled === true} />

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>{t.practiceTitle}</Text>
        <Text style={styles.body}>{t.practiceIntro}</Text>
        {/* Sem onSend: o modo de teste não tem como criar alerta. */}
        <DiscreetSosTrigger mode="practice" />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 10,
  },
  sectionTitle: { color: colors.primaryText, fontSize: 17, fontWeight: "700" },
  body: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  bullet: { color: colors.primaryText, fontSize: 15, lineHeight: 22, paddingLeft: 8 },
  note: { color: colors.mutedText, fontSize: 13, lineHeight: 19 },
  error: { color: colors.danger, fontSize: 14 },
});
