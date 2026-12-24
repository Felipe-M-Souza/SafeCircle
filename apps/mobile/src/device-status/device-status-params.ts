import type { DeviceStatusStart } from "../lib/api";

/**
 * Parâmetros do status de bateria e conectividade no app (ADR 0020).
 *
 * O servidor é a fonte de verdade: os intervalos chegam na resposta da
 * ativação. Os valores daqui são o padrão (iguais aos do servidor) e os
 * limites de segurança — um valor fora da faixa vindo da rede nunca faz o app
 * enviar mais vezes que o previsto.
 */
export const DEVICE_STATUS_DEFAULTS = {
  lowBatteryPercent: 20,
  criticalBatteryPercent: 10,
  updateIntervalSeconds: 30,
  minIntervalSeconds: 10,
  staleAfterSeconds: 120,
  maxSampleAgeSeconds: 60,
} as const;

/**
 * Mudança relevante (carregador ligado/desligado, faixa de bateria) antecipa o
 * envio, mas nunca mais de uma vez a cada 15 s.
 */
export const RELEVANT_CHANGE_MIN_INTERVAL_SECONDS = 15;

/** API sem suporte (ou recurso desligado): nova tentativa só depois disto. */
export const UNSUPPORTED_BACKOFF_MS = 10 * 60 * 1000;

export interface ClientDeviceStatusParams {
  updateIntervalSeconds: number;
  minIntervalSeconds: number;
  staleAfterSeconds: number;
  maxSampleAgeSeconds: number;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Aceita os parâmetros do servidor só dentro de faixas seguras. */
export function resolveParams(
  params: DeviceStatusStart["params"] | undefined,
): ClientDeviceStatusParams {
  const d = DEVICE_STATUS_DEFAULTS;
  const minIntervalSeconds = clamp(params?.minIntervalSeconds, 5, 600, d.minIntervalSeconds);
  return {
    // Nunca abaixo do intervalo mínimo aceito pelo servidor nem de 10 s.
    updateIntervalSeconds: clamp(
      params?.updateIntervalSeconds,
      Math.max(10, minIntervalSeconds),
      600,
      d.updateIntervalSeconds,
    ),
    minIntervalSeconds,
    staleAfterSeconds: clamp(params?.staleAfterSeconds, 30, 3600, d.staleAfterSeconds),
    maxSampleAgeSeconds: clamp(params?.maxSampleAgeSeconds, 10, 600, d.maxSampleAgeSeconds),
  };
}

export type BatteryBand = "NORMAL" | "LOW" | "CRITICAL";

/** Faixa do nível. Bateria baixa é informação, não falha do aparelho nem SOS. */
export function batteryBandOf(
  level: number,
  low: number = DEVICE_STATUS_DEFAULTS.lowBatteryPercent,
  critical: number = DEVICE_STATUS_DEFAULTS.criticalBatteryPercent,
): BatteryBand {
  if (level <= critical) return "CRITICAL";
  if (level <= low) return "LOW";
  return "NORMAL";
}
