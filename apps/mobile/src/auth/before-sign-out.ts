import { stopAllDeviceStatus } from "../device-status/DeviceStatusController";
import type { ApiClient } from "../lib/api";
import { stopAllLiveLocation } from "../live-location/LiveLocationController";
import { unregisterCurrentDevice } from "../notifications/device-registration";

/**
 * Antes de encerrar a sessão (ainda autenticado), em best-effort:
 * para o compartilhamento de localização ao vivo (Phase 6) e desativa o push
 * device (Phase 4). Nenhuma falha impede o logout.
 */
export async function beforeSignOut(api: ApiClient): Promise<void> {
  // ADR 0020: a bateria para NA HORA (antes de qualquer rede, inclusive da
  // localização ao vivo) e revoga ainda autenticado; o servidor também
  // encerra ao revogar a sessão.
  const deviceStatus = stopAllDeviceStatus({ notifyBackend: true });
  await Promise.all([stopAllLiveLocation({ notifyBackend: true }), deviceStatus]);
  await unregisterCurrentDevice(api);
}
