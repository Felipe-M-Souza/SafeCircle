import * as Battery from "expo-battery";
import type { DeviceChargingState } from "../lib/api";

/**
 * Leitura de bateria (ADR 0020) pelo módulo oficial `expo-battery`.
 *
 * - Nenhuma permissão: no Android o módulo lê o broadcast fixo
 *   `ACTION_BATTERY_CHANGED`; não há wake lock, serviço nem tarefa nova.
 * - Nada de rede, operadora, IMEI, MAC ou número de série — só nível e estado
 *   de carregamento.
 * - Nunca lança: falha de leitura vira "não informado" e nunca derruba o
 *   envio, muito menos o SOS.
 */
export interface BatterySnapshot {
  /** 0–100, ou `null` quando o sistema não informa. */
  batteryLevel: number | null;
  chargingState: DeviceChargingState;
}

export function toChargingState(
  state: Battery.BatteryState | null | undefined,
): DeviceChargingState {
  switch (state) {
    case Battery.BatteryState.CHARGING:
      return "CHARGING";
    case Battery.BatteryState.FULL:
      return "FULL";
    case Battery.BatteryState.UNPLUGGED:
    case Battery.BatteryState.NOT_CHARGING:
      return "NOT_CHARGING";
    default:
      return "UNKNOWN";
  }
}

/** `expo-battery` devolve 0–1 e -1 quando desconhecido. */
export function toBatteryPercent(level: number | null | undefined): number | null {
  if (typeof level !== "number" || !Number.isFinite(level) || level < 0) return null;
  return Math.min(100, Math.max(0, Math.round(level * 100)));
}

export async function readBatterySnapshot(): Promise<BatterySnapshot> {
  const [level, state] = await Promise.all([
    Battery.getBatteryLevelAsync().catch(() => null),
    Battery.getBatteryStateAsync().catch(() => null),
  ]);
  return { batteryLevel: toBatteryPercent(level), chargingState: toChargingState(state) };
}

/**
 * Avisa quando o estado de carregamento muda (carregador ligado/desligado).
 * O receiver nativo só existe enquanto houver assinante.
 */
export function watchChargingState(onChange: (state: DeviceChargingState) => void): {
  remove: () => void;
} {
  try {
    const subscription = Battery.addBatteryStateListener(({ batteryState }) =>
      onChange(toChargingState(batteryState)),
    );
    return { remove: () => subscription.remove() };
  } catch {
    return { remove: () => undefined };
  }
}
