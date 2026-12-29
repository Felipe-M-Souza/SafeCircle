import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text } from "react-native";
import { ActiveAlertItem, useActiveAlerts } from "../../components/ActiveAlertsList";
import { Screen } from "../../components/Screen";
import { strings } from "../../i18n/pt-BR";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { colors } from "../../theme/colors";
import type { Nav } from "../../navigation/types";

/**
 * Alertas ativos dos grupos do usuário (Phase 3/5).
 * A lista é atualizada ao abrir a tela, ao puxar para atualizar, ao voltar ao
 * primeiro plano, a cada evento realtime de alerta e a cada (re)conexão do
 * realtime — sempre recarregando pela API (fonte de verdade).
 */
export function ActiveAlertsScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const realtime = useRealtime();
  const t = strings.alerts;
  const { alerts, error, reload } = useActiveAlerts();
  const [refreshing, setRefreshing] = useState(false);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await reload();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Screen
      title={t.listTitle}
      onBack={() => nav.goBack()}
      onRefresh={() => void handleRefresh()}
      refreshing={refreshing}
    >
      {realtime?.state === "RECONNECTING" ? (
        <Text style={styles.hint}>{strings.realtime.reconnecting}</Text>
      ) : null}

      {alerts === null ? (
        <ActivityIndicator color={colors.primary} />
      ) : alerts.length === 0 ? (
        <Text style={styles.empty}>{t.empty}</Text>
      ) : (
        alerts.map((alert) => <ActiveAlertItem key={alert.id} alert={alert} nav={nav} />)
      )}

      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Text style={styles.hint}>{t.refreshHint}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  empty: { color: colors.mutedText, fontSize: 15, lineHeight: 22 },
  error: { color: colors.danger, fontSize: 14 },
  hint: { color: colors.mutedText, fontSize: 12, lineHeight: 18 },
});
