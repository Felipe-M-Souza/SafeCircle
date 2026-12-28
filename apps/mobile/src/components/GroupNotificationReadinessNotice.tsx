import { StyleSheet, Text, View } from "react-native";
import { strings } from "../i18n/pt-BR";
import type { NotificationReadiness } from "../lib/api";
import { colors } from "../theme/colors";

/**
 * Aviso preventivo (issue #82): ninguém do grupo pode receber notificações
 * agora. Só o agregado do grupo, nunca quem. Não aparece para `SOME`/`ALL` nem
 * quando a API é anterior ao recurso (campo ausente). Nunca bloqueia o SOS.
 */
export function GroupNotificationReadinessNotice({
  readiness,
}: {
  readiness: NotificationReadiness | undefined;
}): React.JSX.Element | null {
  if (readiness !== "NONE") return null;
  return (
    <View style={styles.card} testID="group-readiness-none" accessibilityRole="alert">
      <Text style={styles.text}>{strings.notificationReadiness.none}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
  },
  text: { color: colors.primaryText, fontSize: 14, lineHeight: 20 },
});
