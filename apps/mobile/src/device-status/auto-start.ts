import type { ApiClient, DeviceStatusActivityKind } from "../lib/api";
import { getDeviceStatusController, isDeviceStatusSupportedHint } from "./DeviceStatusController";
import { isDeviceStatusSharingEnabled } from "./device-status-settings";

/**
 * Início automático depois que o SERVIDOR confirmou a atividade (ADR 0020).
 *
 * Só com o consentimento prévio ligado. Dispara e segue: não devolve promessa
 * para ninguém aguardar, nunca lança e nunca toca na criação do SOS — que já
 * terminou quando isto roda. No SOS discreto, nada aparece na tela.
 */
export function autoStartDeviceStatus(
  api: ApiClient,
  userId: string | undefined,
  kind: DeviceStatusActivityKind,
  activityId: string,
): void {
  if (!userId || !isDeviceStatusSupportedHint()) return;
  void (async () => {
    if (!(await isDeviceStatusSharingEnabled(userId))) return;
    await getDeviceStatusController(kind, activityId, api).start();
  })().catch(() => undefined);
}
