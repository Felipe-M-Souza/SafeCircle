import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { PrimaryButton } from "../../components/PrimaryButton";
import { Screen } from "../../components/Screen";
import {
  hasPendingDeviceRevocation,
  revokeAllDeviceStatusForThisDevice,
} from "../../device-status/DeviceStatusController";
import {
  isDeviceStatusSharingEnabled,
  setDeviceStatusSharingEnabled,
} from "../../device-status/device-status-settings";
import { strings } from "../../i18n/pt-BR";
import { colors } from "../../theme/colors";
import type { Nav } from "../../navigation/types";

/**
 * Consentimento prévio do status de bateria e conectividade (ADR 0020).
 *
 * Explica O QUE é enviado, QUEM vê, QUANDO e o que NÃO é enviado, antes de
 * qualquer ativação. Começa desativado; só um toque em ATIVAR liga. Desativar
 * interrompe na hora os compartilhamentos deste aparelho.
 */
export function DeviceStatusSettingsScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { user, api } = useAuth();
  const t = strings.deviceStatus;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    void isDeviceStatusSharingEnabled(user.id).then((value) => {
      if (!cancelled) setEnabled(value);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  async function toggle() {
    if (!user?.id || enabled === null) return;
    if (enabled) {
      disable(user.id);
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await setDeviceStatusSharingEnabled(user.id, true);
      setEnabled(true);
      setMessage(t.enabledMessage);
    } catch {
      setError(t.saveError);
    } finally {
      setSaving(false);
    }
  }

  /**
   * Desligar nunca espera armazenamento nem rede para parar a coleta. Na mesma
   * volta do toque: a decisão passa a valer (invalida inícios automáticos
   * pendentes) e todos os controllers param. Depois, em paralelo e com
   * desfechos separados: a revogação (registrada e gravada antes de chamar o
   * servidor) e a gravação da preferência — uma falha não impede a outra.
   */
  function disable(userId: string) {
    const persisting = setDeviceStatusSharingEnabled(userId, false);
    const revoking = revokeAllDeviceStatusForThisDevice(api);
    setEnabled(false);
    setError(null);
    setMessage(t.disabledMessage);
    void persisting.catch(() => {
      // Armazenamento: a coleta já parou e a revogação segue; só não há como
      // garantir que a escolha sobreviva ao app ser encerrado.
      if (mounted.current) setError(t.disableNotSavedError);
    });
    void revoking
      .catch(() => undefined)
      .then(() => {
        // Rede: a revogação ficou registrada e será confirmada depois.
        if (mounted.current && hasPendingDeviceRevocation()) {
          setMessage(t.disabledPendingMessage);
        }
      });
  }

  return (
    <Screen title={t.settingsTitle} onBack={() => nav.goBack()}>
      <View style={styles.card}>
        <Text style={styles.body}>{t.settingsIntro}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>{t.whatIsSentTitle}</Text>
        {t.whatIsSent.map((line) => (
          <Text key={line} style={styles.bullet}>
            {`• ${line}`}
          </Text>
        ))}
        <Text style={styles.note}>{t.whatIsNotSent}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>{t.whoSeesTitle}</Text>
        <Text style={styles.body}>{t.whoSees}</Text>
        <Text style={styles.sectionTitle}>{t.whenTitle}</Text>
        <Text style={styles.body}>{t.when}</Text>
        <Text style={styles.note}>{t.discreetNote}</Text>
        <Text style={styles.note}>{t.trainingNote}</Text>
      </View>

      <View style={styles.card}>
        {enabled === null ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <>
            <Text style={styles.body} testID="device-status-setting">
              {`${t.statusLabel}: ${enabled ? t.statusOn : t.statusOff}`}
            </Text>
            <PrimaryButton
              label={enabled ? t.disable : t.enable}
              onPress={() => void toggle()}
              loading={saving}
              testID="device-status-toggle"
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
