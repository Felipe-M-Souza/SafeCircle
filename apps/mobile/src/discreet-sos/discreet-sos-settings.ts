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

/*
 * Missão 05.02 — preferências dos atalhos, no mesmo armazenamento e com as
 * mesmas regras (por usuário, locais, nada sai do aparelho).
 */
const memoryValues = new Map<string, string>();

function valueKey(userId: string, name: string): string {
  return `${keyFor(userId)}.${name}`;
}

/**
 * Falha de leitura PROPAGA (não vira `null`): quem chama decide. Para o
 * treinamento, “não consegui ler” nunca pode ser tratado como “desligado”.
 */
async function readValue(userId: string, name: string): Promise<string | null> {
  const key = valueKey(userId, name);
  if (Platform.OS === "web") return memoryValues.get(key) ?? null;
  return SecureStore.getItemAsync(key);
}

async function writeValue(userId: string, name: string, value: string | null): Promise<void> {
  const key = valueKey(userId, name);
  if (Platform.OS === "web") {
    if (value === null) memoryValues.delete(key);
    else memoryValues.set(key, value);
    return;
  }
  if (value === null) await SecureStore.deleteItemAsync(key);
  else await SecureStore.setItemAsync(key, value);
}

/** Grupo usado quando o SOS discreto é aberto por um atalho (`null` = primeiro da lista). */
export function getEmergencyGroupId(userId: string): Promise<string | null> {
  return readValue(userId, "emergencyGroup");
}

export function setEmergencyGroupId(userId: string, groupId: string | null): Promise<void> {
  return writeValue(userId, "emergencyGroup", groupId);
}

/**
 * Treinamento: atalhos abrem o gesto em modo de teste — nunca chamam a API.
 * Rejeita se a preferência não puder ser lida.
 */
export async function isTrainingMode(userId: string): Promise<boolean> {
  return (await readValue(userId, "training")) === "1";
}

export function setTrainingMode(userId: string, on: boolean): Promise<void> {
  return writeValue(userId, "training", on ? "1" : null);
}
