import { useCallback, useEffect } from "react";
import { AppState } from "react-native";
import { useAuth } from "../auth/AuthContext";
import type { RealtimeEvent } from "../realtime/events";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import {
  findDeviceStatusController,
  resyncAllDeviceStatus,
  stopAllDeviceStatus,
} from "./DeviceStatusController";

/**
 * Liga os compartilhamentos de bateria ao ciclo de vida do app (ADR 0020).
 *
 * - Logout ou sessão expirada: para tudo localmente, na hora (o servidor
 *   encerra pelo lado dele ao revogar a sessão).
 * - Volta ao primeiro plano e reconexão do realtime: reconcilia revogações
 *   pendentes e envia uma amostra NOVA (nunca as que falharam antes).
 * - Fim da atividade ou mudança de grupo: ressincroniza; o servidor recusa e o
 *   controller para sozinho.
 */
export function DeviceStatusLifecycle(): null {
  const { status } = useAuth();

  useEffect(() => {
    if (status === "unauthenticated") {
      void stopAllDeviceStatus({ notifyBackend: false });
    }
  }, [status]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void resyncAllDeviceStatus();
    });
    return () => subscription.remove();
  }, []);

  const onEvent = useCallback((event: RealtimeEvent) => {
    const ended =
      event.type === "ALERT_RESOLVED" || event.type === "ALERT_CANCELLED"
        ? findDeviceStatusController("alert", event.data.alertId ?? "")
        : event.type === "JOURNEY_ARRIVED" || event.type === "JOURNEY_CANCELLED"
          ? findDeviceStatusController("journey", event.data.journeyId ?? "")
          : null;
    if (ended) {
      void ended.stop({ notifyBackend: false });
    } else if (event.type === "GROUP_MEMBERSHIP_CHANGED") {
      void resyncAllDeviceStatus();
    }
  }, []);
  const onResync = useCallback(() => {
    void resyncAllDeviceStatus();
  }, []);
  useRealtimeEvents(onEvent, onResync);

  return null;
}
