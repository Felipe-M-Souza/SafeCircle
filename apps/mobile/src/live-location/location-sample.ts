import type * as Location from "expo-location";

/**
 * Amostra de posição e sua conversão a partir do `expo-location`.
 *
 * Fica em módulo próprio porque é usada tanto pelo serviço de permissão quanto
 * pela task de localização em segundo plano (Phase 13) — separar evita import
 * circular entre os dois.
 *
 * Coordenadas nunca são registradas em log.
 */

/**
 * Frequência do stream: no máximo uma amostra a cada 5 s.
 *
 * **Sem distância mínima** (missão 05.03, Frente E). Com `distanceInterval`
 * de 10 m, o Android (`setMinUpdateDistanceMeters`) NÃO entrega nenhuma
 * amostra enquanto a pessoa está parada — semáforo, trânsito, fila, ponto de
 * ônibus. Quem acompanhava via "sem atualização recente" depois de 30 s, como
 * se o compartilhamento tivesse falhado (observado na homologação da versão
 * 9). O GPS já ficava ligado no mesmo intervalo; o que economiza rede quando
 * a pessoa está parada é o envio espaçado do uploader
 * ({@link STATIONARY_HEARTBEAT_MS}).
 */
export const WATCH_TIME_INTERVAL_MS = 5000;
export const WATCH_DISTANCE_INTERVAL_M = 0;

/**
 * Parada: amostras dentro deste raio (ou da precisão informada, até
 * {@link STATIONARY_MAX_RADIUS_M}) do último ponto ENVIADO não são enviadas
 * de novo antes de {@link STATIONARY_HEARTBEAT_MS}. Assim quem acompanha
 * recebe uma medição NOVA (com o horário real da captura) a cada 15 s, bem
 * antes do limite de "desatualizado" (30 s), sem gravar um ponto a cada 5 s.
 */
export const STATIONARY_RADIUS_M = 15;
export const STATIONARY_MAX_RADIUS_M = 50;
export const STATIONARY_HEARTBEAT_MS = 15_000;

export interface LocationSample {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  altitude?: number | null;
  heading?: number | null;
  speed?: number | null;
  capturedAt: string;
}

export interface WatchHandle {
  remove: () => void;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function toLocationSample(position: Location.LocationObject): LocationSample | null {
  const { latitude, longitude, accuracy, altitude, heading, speed } = position.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    latitude,
    longitude,
    accuracy: finiteOrNull(accuracy),
    altitude: typeof altitude === "number" && Number.isFinite(altitude) ? altitude : null,
    // expo-location devolve -1 quando direção/velocidade não estão disponíveis.
    heading: finiteOrNull(heading),
    speed: finiteOrNull(speed),
    capturedAt: new Date(position.timestamp || Date.now()).toISOString(),
  };
}
