import type { ApiClient, DeviceStatusActivityKind } from "../lib/api";
import { getDeviceStatusController, isDeviceStatusSupportedHint } from "./DeviceStatusController";
import {
  deviceStatusConsentRevision,
  isDeviceStatusSharingEnabled,
} from "./device-status-settings";

/**
 * Início automático depois que o SERVIDOR confirmou a atividade (ADR 0020).
 *
 * Só com o consentimento prévio ligado. Dispara e segue: não devolve promessa
 * para ninguém aguardar, nunca lança e nunca toca na criação do SOS — que já
 * terminou quando isto roda. No SOS discreto, nada aparece na tela.
 *
 * A intenção é registrada ANTES de ler a preferência (controller criado agora,
 * geração e consentimento capturados): parada, revogação, ativação manual, fim
 * da atividade, troca de conta ou desligar o consentimento durante a leitura a
 * invalidam — uma leitura atrasada nunca cria compartilhamento.
 */
export function autoStartDeviceStatus(
  api: ApiClient,
  userId: string | undefined,
  kind: DeviceStatusActivityKind,
  activityId: string,
): void {
  if (!userId || !isDeviceStatusSupportedHint()) return;
  const consentRevision = deviceStatusConsentRevision();
  void getDeviceStatusController(kind, activityId, api)
    .startAutomatically(
      userId,
      async () =>
        (await isDeviceStatusSharingEnabled(userId)) &&
        deviceStatusConsentRevision() === consentRevision,
    )
    .catch(() => undefined);
}
