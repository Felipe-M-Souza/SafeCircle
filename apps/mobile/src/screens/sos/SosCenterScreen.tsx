import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text } from "react-native";
import { ActiveAlertItem, useActiveAlerts } from "../../components/ActiveAlertsList";
import { SosPanel } from "../../components/SosPanel";
import { ErrorText, SectionHeader } from "../../components/ui/primitives";
import { TabScreen } from "../../components/ui/TabScreen";
import { strings } from "../../i18n/pt-BR";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { colors } from "../../theme/colors";
import { typography } from "../../theme/tokens";
import type { Nav } from "../../navigation/types";

/**
 * Central de SOS (aba SOS): acionamento — o MESMO painel da Início, com
 * pressionar e segurar — e os alertas ativos dos grupos. Abrir a aba nunca
 * cria alerta. Os estados do encaminhamento (avisado, falhou, não confirmado,
 * ninguém pôde receber) ficam no detalhe de cada alerta, sem mudança.
 */
export function SosCenterScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const t = strings.sosCenter;
  const realtime = useRealtime();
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
    <TabScreen
      title={t.title}
      subtitle={t.subtitle}
      onRefresh={() => void handleRefresh()}
      refreshing={refreshing}
      testID="sos-center"
    >
      <SosPanel nav={nav} />

      <SectionHeader title={t.activeAlerts} />
      {realtime?.state === "RECONNECTING" ? (
        <Text style={typography.caption}>{strings.realtime.reconnecting}</Text>
      ) : null}
      {alerts === null ? (
        <ActivityIndicator color={colors.primary} />
      ) : alerts.length === 0 ? (
        <Text style={typography.bodyMuted} testID="sos-center-no-alerts">
          {strings.alerts.empty}
        </Text>
      ) : (
        alerts.map((alert) => <ActiveAlertItem key={alert.id} alert={alert} nav={nav} />)
      )}
      <ErrorText message={error} />
      <Text style={styles.hint}>{t.states}</Text>
    </TabScreen>
  );
}

const styles = StyleSheet.create({
  hint: typography.caption,
});
