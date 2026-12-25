import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

/**
 * Consentimento prévio do status de bateria e conectividade (ADR 0020) —
 * local ao aparelho, por usuário, DESLIGADO por padrão.
 *
 * Ligado, o app passa a compartilhar automaticamente ao acionar um SOS
 * (inclusive o discreto, sem nenhuma tela ou pergunta durante o gesto) ou ao
 * iniciar um Trajeto Seguro. Desligado, nada é coletado nem enviado; a pessoa
 * ainda pode ativar numa atividade específica, na tela de detalhes.
 *
 * Mesmo padrão do SOS discreto (ADR 0018): chave com o id do usuário no
 * expo-secure-store, para que um aparelho compartilhado não herde a escolha de
 * outra conta. Web (demonstração): só em memória.
 */
const memory = new Map<string, boolean>();

/**
 * Muda (neste processo) toda vez que a pessoa DESLIGA o consentimento: uma
 * leitura que começou antes e termina depois (com o valor antigo) não vale.
 */
let disabledRevision = 0;

export function deviceStatusConsentRevision(): number {
  return disabledRevision;
}

function keyFor(userId: string): string {
  return `safecircle.deviceStatus.${userId.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

export async function isDeviceStatusSharingEnabled(userId: string): Promise<boolean> {
  if (Platform.OS === "web") return memory.get(userId) ?? false;
  try {
    return (await SecureStore.getItemAsync(keyFor(userId))) === "1";
  } catch {
    // Falha de leitura nunca liga o compartilhamento sozinha.
    return false;
  }
}

export async function setDeviceStatusSharingEnabled(
  userId: string,
  enabled: boolean,
): Promise<void> {
  // Antes de qualquer espera: invalida na hora as leituras em curso.
  if (!enabled) disabledRevision += 1;
  if (Platform.OS === "web") {
    memory.set(userId, enabled);
    return;
  }
  if (enabled) {
    await SecureStore.setItemAsync(keyFor(userId), "1");
  } else {
    await SecureStore.deleteItemAsync(keyFor(userId));
  }
}
