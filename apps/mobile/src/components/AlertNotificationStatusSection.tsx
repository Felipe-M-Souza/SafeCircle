import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { strings } from "../i18n/pt-BR";
import type { AlertNotificationStatus } from "../lib/api";
import { colors } from "../theme/colors";

/** Número do atalho: Polícia Militar, o serviço de emergência geral no Brasil. */
export const EMERGENCY_PHONE_URL = "tel:190";

/**
 * Encaminhamento das notificações do SOS (issue #82), só para quem pediu ajuda.
 *
 * - Nunca diz "entregue", "recebido" ou "grupo avisado": o aceite do serviço
 *   de push não prova que alguém viu.
 * - Sem ninguém para avisar, ou com as tentativas esgotadas, oferece o atalho
 *   para ligar. O aviso nunca bloqueia nem atrasa o SOS: ele já existe.
 * - SOS discreto (ADR 0018): mesmo texto, sem cor de emergência nem destaque, e
 *   sem anúncio automático do leitor de tela (a mudança não é verbalizada
 *   sozinha; o texto continua acessível ao navegar até ele).
 * - `UNCONFIRMED`: o envio foi interrompido e não dá para afirmar nem negar que
 *   o grupo foi avisado. Mostra a incerteza e o atalho, nunca "ninguém".
 */
export function AlertNotificationStatusSection({
  status,
  discreet,
}: {
  status: AlertNotificationStatus;
  discreet: boolean;
}): React.JSX.Element {
  const t = strings.notificationStatus;
  const needsCall =
    status === "NO_ELIGIBLE_RECIPIENTS" || status === "FAILED" || status === "UNCONFIRMED";
  const message =
    status === "PENDING"
      ? t.PENDING
      : status === "NO_ELIGIBLE_RECIPIENTS"
        ? t.NO_ELIGIBLE_RECIPIENTS
        : status === "FORWARDED"
          ? t.FORWARDED
          : status === "UNCONFIRMED"
            ? t.UNCONFIRMED
            : t.FAILED;

  return (
    <View
      style={[styles.card, needsCall && !discreet ? styles.cardWarning : null]}
      testID="alert-notification-status"
    >
      <Text
        style={[styles.text, needsCall && !discreet ? styles.textWarning : null]}
        accessibilityLiveRegion={discreet ? "none" : needsCall ? "assertive" : "polite"}
        testID="alert-notification-status-text"
      >
        {message}
      </Text>
      {needsCall ? (
        <Pressable
          onPress={() => void Linking.openURL(EMERGENCY_PHONE_URL).catch(() => undefined)}
          accessibilityRole="button"
          accessibilityHint={t.callEmergencyHint}
          style={[styles.callButton, discreet ? styles.callButtonDiscreet : null]}
          testID="alert-notification-call"
        >
          <Text style={[styles.callText, discreet ? styles.callTextDiscreet : null]}>
            {t.callEmergency}
          </Text>
        </Pressable>
      ) : null}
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
    gap: 10,
  },
  cardWarning: { borderColor: colors.danger, borderWidth: 2 },
  text: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  textWarning: { fontWeight: "700" },
  callButton: {
    backgroundColor: colors.danger,
    borderRadius: 12,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  callButtonDiscreet: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  callText: { color: colors.background, fontSize: 16, fontWeight: "700" },
  callTextDiscreet: { color: colors.primaryText },
});
