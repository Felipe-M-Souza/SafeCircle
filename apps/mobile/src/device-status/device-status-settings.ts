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
 *
 * Desligar prevalece (revisão Codex P1):
 * - a decisão vale NESTE processo na hora do toque, antes de qualquer
 *   gravação; gravações antigas nunca sobrescrevem uma decisão mais nova
 *   (fila por conta e gravação superada é pulada);
 * - além de apagar a preferência, grava uma MARCA de desligado: basta uma das
 *   duas gravações dar certo para o reinício continuar desligado. Ligado só
 *   com a preferência "1" e sem marca; qualquer dúvida (falha de leitura)
 *   é desligado;
 * - ligar só vale depois de gravado (preferência e remoção da marca).
 * Sem nenhuma gravação possível (armazenamento inteiro indisponível), o
 * desligado vale até o app ser encerrado — a tela avisa (ADR 0020).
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

/** Última decisão de cada conta neste processo (`saved`: já gravada). */
const decisions = new Map<string, { seq: number; enabled: boolean; saved: boolean }>();
const queues = new Map<string, Promise<void>>();
let decisionSeq = 0;

/** Nenhuma gravação da desativação deu certo: só vale até o app ser encerrado. */
export class ConsentNotPersistedError extends Error {
  constructor() {
    super("Não foi possível salvar a preferência de bateria e conexão.");
    this.name = "ConsentNotPersistedError";
  }
}

function safeUser(userId: string): string {
  return userId.replace(/[^A-Za-z0-9._-]/g, "_");
}

function keyFor(userId: string): string {
  return `safecircle.deviceStatus.${safeUser(userId)}`;
}

/** Indicação durável de desativação: prevalece sobre uma preferência antiga. */
function disabledKeyFor(userId: string): string {
  return `safecircle.deviceStatusOff.${safeUser(userId)}`;
}

export async function isDeviceStatusSharingEnabled(userId: string): Promise<boolean> {
  const decided = () => decisions.get(userId);
  const before = decided();
  if (before) return before.enabled && before.saved;
  if (Platform.OS === "web") return memory.get(userId) ?? false;
  try {
    const [value, disabled] = await Promise.all([
      SecureStore.getItemAsync(keyFor(userId)),
      SecureStore.getItemAsync(disabledKeyFor(userId)),
    ]);
    // Decisão tomada durante a leitura vale mais que o armazenado.
    const after = decided();
    if (after) return after.enabled && after.saved;
    return value === "1" && disabled === null;
  } catch {
    // Falha de leitura nunca liga o compartilhamento sozinha.
    return false;
  }
}

export function setDeviceStatusSharingEnabled(userId: string, enabled: boolean): Promise<void> {
  // Antes de qualquer espera: a decisão vale e invalida as leituras em curso.
  const seq = ++decisionSeq;
  if (!enabled) disabledRevision += 1;
  decisions.set(userId, { seq, enabled, saved: false });
  const isLatest = () => decisions.get(userId)?.seq === seq;
  const write = async () => {
    // Superada por uma decisão mais nova: quem grava é ela.
    if (!isLatest()) return;
    try {
      await persist(userId, enabled);
    } catch (error) {
      // Ligar que não foi gravado não vale: fica desligado (na dúvida, não).
      if (enabled && isLatest()) decisions.set(userId, { seq, enabled: false, saved: false });
      throw error;
    }
    if (isLatest()) decisions.set(userId, { seq, enabled, saved: true });
  };
  const previous = queues.get(userId) ?? Promise.resolve();
  const run = previous.then(write, write);
  queues.set(
    userId,
    run.catch(() => undefined),
  );
  return run;
}

async function persist(userId: string, enabled: boolean): Promise<void> {
  if (Platform.OS === "web") {
    memory.set(userId, enabled);
    return;
  }
  if (enabled) {
    await SecureStore.setItemAsync(keyFor(userId), "1");
    try {
      await SecureStore.deleteItemAsync(disabledKeyFor(userId));
    } catch (error) {
      // Ligado pela metade: desfaz o que der (na dúvida, desligado).
      await SecureStore.deleteItemAsync(keyFor(userId)).catch(() => undefined);
      throw error;
    }
    return;
  }
  // Independentes: basta uma dar certo para o reinício continuar desligado.
  const results = await Promise.allSettled([
    SecureStore.setItemAsync(disabledKeyFor(userId), "1"),
    SecureStore.deleteItemAsync(keyFor(userId)),
  ]);
  if (results.every((result) => result.status === "rejected")) {
    throw new ConsentNotPersistedError();
  }
}

/** Só para testes: esquece as decisões deste processo (como um reinício). */
export function resetDeviceStatusConsentState(): void {
  decisions.clear();
  queues.clear();
  memory.clear();
}
