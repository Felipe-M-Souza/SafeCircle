/**
 * Parâmetros do status de bateria e conectividade (ADR 0020), num lugar só.
 *
 * O servidor é a fonte de verdade: o app recebe estes valores na ativação e
 * os usa para o intervalo de envio e para mostrar "Sem atualização recente".
 * Os limites são validados quando o módulo carrega — um valor incoerente
 * (crítico acima do baixo, prazo de desatualização menor que o intervalo)
 * derruba a inicialização em vez de virar comportamento estranho em produção.
 */
export interface DeviceStatusParams {
  /** Bateria baixa: nível ≤ este percentual. */
  lowBatteryPercent: number;
  /** Bateria crítica: nível ≤ este percentual. Nunca dispara SOS sozinha. */
  criticalBatteryPercent: number;
  /** Intervalo normal de envio do app, em segundos. */
  updateIntervalSeconds: number;
  /**
   * Menor intervalo aceito entre duas amostras do mesmo compartilhamento, em
   * segundos. Mudança relevante (carregador, faixa de bateria) pode antecipar
   * o envio, mas nunca abaixo disto.
   */
  minIntervalSeconds: number;
  /** Sem amostra nova há mais que isto (segundos): informação desatualizada. */
  staleAfterSeconds: number;
  /** Retenção máxima da última amostra sem renovação, em segundos. */
  retentionSeconds: number;
  /** Amostra capturada há mais que isto (segundos) não renova a validade. */
  maxSampleAgeSeconds: number;
  /** Tolerância para `capturedAt` no futuro (relógio do aparelho), em segundos. */
  maxFutureSkewSeconds: number;
  /** Teto de escritas por autor (todas as atividades), por janela. */
  authorWritesPerWindow: number;
  authorWindowSeconds: number;
  /** Retenção do registro do compartilhamento ENCERRADO (sem amostra), em dias. */
  stoppedRetentionDays: number;
}

export const DEVICE_STATUS_PARAMS: Readonly<DeviceStatusParams> = Object.freeze({
  lowBatteryPercent: 20,
  criticalBatteryPercent: 10,
  updateIntervalSeconds: 30,
  minIntervalSeconds: 10,
  staleAfterSeconds: 120,
  retentionSeconds: 24 * 60 * 60,
  maxSampleAgeSeconds: 60,
  maxFutureSkewSeconds: 120,
  authorWritesPerWindow: 20,
  authorWindowSeconds: 60,
  stoppedRetentionDays: 30,
});

/** Intervalo da varredura (retenção, desligamento, sessões encerradas). */
export const DEVICE_STATUS_SWEEP_INTERVAL_MS = 60_000;

/**
 * Valida a coerência dos parâmetros. Devolve a lista de problemas (vazia =
 * válido) para que os testes provem cada regra.
 */
export function validateDeviceStatusParams(params: DeviceStatusParams): string[] {
  const problems: string[] = [];
  const intIn = (name: keyof DeviceStatusParams, min: number, max: number) => {
    const value = params[name];
    if (!Number.isInteger(value) || value < min || value > max) {
      problems.push(`${name} deve ser inteiro entre ${min} e ${max}.`);
    }
  };
  intIn("lowBatteryPercent", 1, 99);
  intIn("criticalBatteryPercent", 1, 99);
  intIn("updateIntervalSeconds", 10, 600);
  intIn("minIntervalSeconds", 5, 600);
  intIn("staleAfterSeconds", 30, 3600);
  intIn("retentionSeconds", 3600, 7 * 24 * 60 * 60);
  intIn("maxSampleAgeSeconds", 10, 600);
  intIn("maxFutureSkewSeconds", 0, 600);
  intIn("authorWritesPerWindow", 2, 600);
  intIn("authorWindowSeconds", 10, 3600);
  intIn("stoppedRetentionDays", 1, 365);
  if (params.criticalBatteryPercent >= params.lowBatteryPercent) {
    problems.push("criticalBatteryPercent deve ser menor que lowBatteryPercent.");
  }
  if (params.minIntervalSeconds >= params.updateIntervalSeconds) {
    problems.push("minIntervalSeconds deve ser menor que updateIntervalSeconds.");
  }
  // Pelo menos três envios perdidos antes de marcar como desatualizado.
  if (params.staleAfterSeconds < params.updateIntervalSeconds * 3) {
    problems.push("staleAfterSeconds deve ser ao menos 3× updateIntervalSeconds.");
  }
  if (params.retentionSeconds <= params.staleAfterSeconds) {
    problems.push("retentionSeconds deve ser maior que staleAfterSeconds.");
  }
  if (params.maxSampleAgeSeconds > params.staleAfterSeconds) {
    problems.push("maxSampleAgeSeconds não pode passar de staleAfterSeconds.");
  }
  return problems;
}

const problems = validateDeviceStatusParams(DEVICE_STATUS_PARAMS);
if (problems.length > 0) {
  throw new Error(`Parâmetros de status do aparelho inválidos: ${problems.join(" ")}`);
}

export type BatteryBand = "NORMAL" | "LOW" | "CRITICAL";

/** Faixa do nível informado. Percentual baixo NÃO é falha do aparelho. */
export function batteryBand(
  level: number,
  params: DeviceStatusParams = DEVICE_STATUS_PARAMS,
): BatteryBand {
  if (level <= params.criticalBatteryPercent) return "CRITICAL";
  if (level <= params.lowBatteryPercent) return "LOW";
  return "NORMAL";
}
