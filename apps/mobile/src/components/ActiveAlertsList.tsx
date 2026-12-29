import { useCallback, useEffect, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../auth/AuthContext";
import { strings, translateApiError } from "../i18n/pt-BR";
import { type EmergencyAlert } from "../lib/api";
import { minutesSince } from "../lib/time";
import { isAlertEvent, type RealtimeEvent } from "../realtime/events";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import { colors } from "../theme/colors";
import { useTabsLocked } from "../navigation/tab-lock";
import type { Nav } from "../navigation/types";
import { PersonName } from "./PersonName";

/**
 * Alertas ativos dos grupos do usuário (Phase 3/5), sempre pela API (fonte de
 * verdade): ao montar, ao voltar ao primeiro plano, a cada evento realtime de
 * alerta e a cada (re)conexão. Usado pela tela "Alertas ativos" e pela
 * Central de SOS.
 */
export function useActiveAlerts(): {
  alerts: EmergencyAlert[] | null;
  error: string | null;
  reload: () => Promise<void>;
} {
  const { api } = useAuth();
  const [alerts, setAlerts] = useState<EmergencyAlert[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    try {
      setAlerts(await api.listAlerts("ACTIVE"));
    } catch (e) {
      setError(translateApiError(e, strings.alerts.loadError));
      setAlerts((previous) => previous ?? []);
    }
  }, [api]);

  useEffect(() => {
    void reload();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void reload();
      }
    });
    return () => subscription.remove();
  }, [reload]);

  const onRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      if (isAlertEvent(event)) {
        void reload();
      }
    },
    [reload],
  );
  useRealtimeEvents(onRealtimeEvent, reload);

  return { alerts, error, reload };
}

/** Cartão de um alerta ativo (quem, grupo, há quanto tempo, modo discreto). */
export function ActiveAlertItem({
  alert,
  nav,
}: {
  alert: EmergencyAlert;
  nav: Nav;
}): React.JSX.Element {
  const t = strings.alerts;
  // Na Central de SOS: durante a contagem/envio do próprio SOS, abrir outro
  // alerta desmontaria o SosPanel (contagem perdida, nova tentativa perdida).
  const locked = useTabsLocked();
  return (
    <View style={styles.item}>
      <PersonName
        userId={alert.createdBy.id}
        name={alert.createdBy.name}
        size={32}
        textStyle={styles.name}
      >
        🚨 {alert.createdBy.name}
      </PersonName>
      <Text style={styles.meta}>{alert.groupName}</Text>
      <Text style={styles.meta}>{t.activatedAgo(minutesSince(alert.activatedAt))}</Text>
      {alert.activationMode === "DISCREET" ? (
        <Text style={styles.meta} testID={`alert-discreet-tag-${alert.id}`}>
          {strings.discreetSos.listBadge}
        </Text>
      ) : null}
      <Pressable
        style={styles.button}
        onPress={() => nav.navigate({ name: "alertDetails", alertId: alert.id })}
        disabled={locked}
        accessibilityRole="button"
        accessibilityState={{ disabled: locked }}
        testID={`active-alert-open-${alert.id}`}
      >
        <Text style={styles.buttonText}>{t.viewAlert}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  item: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.danger,
    padding: 16,
    gap: 4,
  },
  name: { color: colors.primaryText, fontSize: 18, fontWeight: "700" },
  meta: { color: colors.mutedText, fontSize: 14 },
  button: {
    marginTop: 8,
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: "center",
    backgroundColor: colors.primary,
  },
  buttonText: { color: colors.primaryText, fontWeight: "700" },
});
