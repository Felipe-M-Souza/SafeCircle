import { StyleSheet, Text, View } from "react-native";
import { strings } from "../i18n/pt-BR";
import type { AlertEscalation } from "../lib/api";
import { formatTime } from "../lib/time";
import { colors } from "../theme/colors";

/**
 * Acompanhamento do escalonamento de SOS (ADR 0019).
 *
 * Mostra SÓ o que o servidor confirmou, sem temporizador local, e mantém três
 * níveis separados:
 * - na fila de envio (registrado, ainda não saiu);
 * - repassado ao serviço de notificações (aceito pelo provedor — não é
 *   entrega, visualização nem atendimento comprovados);
 * - confirmação humana (resposta de um membro).
 * Não menciona o modo de acionamento (o SOS discreto continua neutro).
 */
export function AlertEscalationSection({
  escalation,
}: {
  escalation: AlertEscalation;
}): React.JSX.Element {
  const t = strings.escalation;

  let statusText: string;
  switch (escalation.status) {
    case "CONFIRMED":
      statusText = escalation.confirmation
        ? t.confirmed(
            escalation.confirmation.user.name,
            formatTime(escalation.confirmation.confirmedAt),
          )
        : t.stopped;
      break;
    case "REINFORCEMENT_DISPATCHED":
      statusText = t.dispatched(escalation.reinforcementsDispatched);
      break;
    case "REINFORCEMENT_QUEUED":
      statusText = t.queued;
      break;
    case "WAITING_CONFIRMATION":
      statusText = t.waiting;
      break;
    case "CLOSED":
      statusText = t.closed;
      break;
    default:
      statusText = t.stopped;
  }

  const showQueuedExtra =
    escalation.status === "REINFORCEMENT_DISPATCHED" && escalation.reinforcementsQueued > 0;

  return (
    <View style={styles.card} testID="alert-escalation">
      <Text style={styles.title}>{t.sectionTitle}</Text>
      <Text style={styles.status} testID="alert-escalation-status" accessibilityLiveRegion="polite">
        {statusText}
      </Text>
      {showQueuedExtra ? <Text style={styles.meta}>{t.queuedExtra}</Text> : null}
      {escalation.lastDispatchedAt ? (
        <Text style={styles.meta} testID="alert-escalation-last">
          {t.lastDispatched(formatTime(escalation.lastDispatchedAt))}
        </Text>
      ) : null}
      {escalation.reinforcementsDispatched > 0 || escalation.reinforcementsQueued > 0 ? (
        <Text style={styles.note}>{t.note}</Text>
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
    gap: 6,
  },
  title: { color: colors.primaryText, fontSize: 16, fontWeight: "700" },
  status: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  meta: { color: colors.mutedText, fontSize: 13 },
  note: { color: colors.mutedText, fontSize: 12, lineHeight: 18 },
});
