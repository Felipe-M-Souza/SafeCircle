import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

/**
 * Preferência do SOS discreto (ADR 0018) — local ao aparelho, por usuário.
 *
 * - Não é segredo, mas o único armazenamento persistente do app é o
 *   expo-secure-store; a chave inclui o id do usuário para que, em um aparelho
 *   compartilhado, uma pessoa não herde a configuração da outra.
 * - Desligado por padrão: o recurso só aparece depois de ativado
 *   explicitamente na tela de configuração (consentimento).
 * - Nada é sincronizado com o servidor: o modo de acionamento já viaja em cada
 *   pedido de ajuda; a preferência em si não precisa sair do aparelho.
 * - Web (demonstração): somente em memória, como o refresh token.
 */
const memory = new Map<string, boolean>();

function keyFor(userId: string): string {
  // SecureStore aceita apenas [A-Za-z0-9._-].
  return `safecircle.discreetSos.${userId.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

export async function isDiscreetSosEnabled(userId: string): Promise<boolean> {
  if (Platform.OS === "web") {
    return memory.get(userId) ?? false;
  }
  try {
    return (await SecureStore.getItemAsync(keyFor(userId))) === "1";
  } catch {
    // Falha de leitura nunca liga o recurso sozinha.
    return false;
  }
}

export async function setDiscreetSosEnabled(userId: string, enabled: boolean): Promise<void> {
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
