/**
 * Rota realmente percorrida em um trajeto (Trajeto Seguro 2.0, missão 05.03).
 *
 * Função PURA sobre os pontos que o próprio servidor já gravou: não chama
 * serviços de rotas, não usa mapas e não inventa caminho. Regras:
 *
 * - **Ordem:** pela hora da captura. Pontos atrasados ou fora de ordem
 *   entram no lugar certo; duplicados (mesma hora e mesma posição) contam
 *   uma vez.
 * - **Pontos ruins:** coordenada inválida ou precisão pior que
 *   {@link ROUTE_MAX_ACCURACY_M} ficam de fora. Um salto que exigiria mais de
 *   {@link ROUTE_MAX_SPEED_MPS} (~250 km/h) desde o último ponto aceito é
 *   erro de localização e é descartado.
 * - **Ruído parado:** a distância só soma quando a pessoa se afasta do
 *   último ponto contado mais que {@link ROUTE_MIN_STEP_M} (ou que a precisão
 *   dos dois pontos, até {@link ROUTE_MAX_STEP_NOISE_M}). GPS oscilando no
 *   lugar não vira quilômetros.
 * - **Descontinuidades:** outra sessão de compartilhamento ou mais de
 *   {@link ROUTE_GAP_MS} sem pontos abrem um trecho novo. A linha NÃO liga
 *   trechos. A distância soma a reta entre eles (mínimo comprovado, nunca
 *   mais que isso) e `gaps` avisa que o valor é aproximado.
 * - **Volume:** cada trecho é reduzido para desenho (passo mínimo de
 *   {@link ROUTE_RENDER_STEP_M}). No total, no máximo
 *   {@link ROUTE_MAX_RENDER_POINTS} pontos, sempre com o início e o fim de
 *   cada trecho.
 *
 * É a distância PERCORRIDA desde o início. Nada aqui é distância restante
 * até o destino.
 */

export const ROUTE_MAX_ACCURACY_M = 100;
export const ROUTE_MAX_SPEED_MPS = 70;
export const ROUTE_MIN_STEP_M = 10;
export const ROUTE_MAX_STEP_NOISE_M = 50;
export const ROUTE_GAP_MS = 2 * 60 * 1000;
export const ROUTE_RENDER_STEP_M = 15;
export const ROUTE_MAX_RENDER_POINTS = 500;
/**
 * Saltos "impossíveis" seguidos: se o último ponto aceito era o erro (e não os
 * novos), a rota recomeça a partir dos novos em vez de travar para sempre.
 */
export const ROUTE_MAX_REJECTED_RUN = 3;

const EARTH_RADIUS_M = 6_371_008.8;

export interface RouteSourcePoint {
  sessionId: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  capturedAt: Date;
}

export interface RoutePointView {
  latitude: number;
  longitude: number;
  capturedAt: string;
}

export interface JourneyRouteView {
  /** Trechos contínuos, simplificados para desenho. Nunca ligados entre si. */
  segments: RoutePointView[][];
  /** Primeiro ponto válido do trajeto (destaque de início). */
  start: RoutePointView | null;
  /** Distância percorrida desde o início, em metros (arredondada). */
  distanceMeters: number;
  /** Quantas interrupções (sem dados) houve: > 0 → distância aproximada. */
  gaps: number;
  /** Pontos válidos considerados (antes da simplificação). */
  pointCount: number;
  /** A fonte passou do limite lido e só o começo foi considerado. */
  truncated: boolean;
}

const toRad = (deg: number) => (deg * Math.PI) / 180;

export function distanceMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function validPoint(point: RouteSourcePoint): boolean {
  const { latitude, longitude, accuracy } = point;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return false;
  if (accuracy !== null && (!Number.isFinite(accuracy) || accuracy > ROUTE_MAX_ACCURACY_M)) {
    return false;
  }
  return !Number.isNaN(point.capturedAt.getTime());
}

function view(point: RouteSourcePoint): RoutePointView {
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    capturedAt: point.capturedAt.toISOString(),
  };
}

/** Reduz um trecho para desenho: passo mínimo, sempre com início e fim. */
function simplify(segment: RouteSourcePoint[], stepM: number): RouteSourcePoint[] {
  if (segment.length <= 2) return segment;
  const kept: RouteSourcePoint[] = [segment[0]!];
  for (let i = 1; i < segment.length - 1; i += 1) {
    const point = segment[i]!;
    if (distanceMeters(kept[kept.length - 1]!, point) >= stepM) kept.push(point);
  }
  kept.push(segment[segment.length - 1]!);
  return kept;
}

/**
 * Limite GLOBAL de pontos (Codex P2): um orçamento único para todos os trechos.
 * Cada trecho precisa de até 2 pontos (as pontas); se nem isso cabe, ficam só
 * os trechos MAIS RECENTES (os antigos saem inteiros — nunca se liga um trecho
 * a outro) e `dropped` avisa. O que sobra é repartido em proporção ao tamanho,
 * com amostragem uniforme que preserva as pontas. Garante soma ≤ `max`.
 */
export function capTotal(
  segments: RouteSourcePoint[][],
  max: number,
): { segments: RouteSourcePoint[][]; dropped: number } {
  const total = segments.reduce((sum, segment) => sum + segment.length, 0);
  if (total <= max) return { segments, dropped: 0 };

  let reserved = 0;
  let first = segments.length;
  while (first > 0) {
    const need = Math.min(2, segments[first - 1]!.length);
    if (reserved + need > max) break;
    reserved += need;
    first -= 1;
  }
  const kept = segments.slice(first);
  const extraWanted = kept.reduce((sum, s) => sum + s.length - Math.min(2, s.length), 0);
  const available = max - reserved;

  const out = kept.map((segment) => {
    const base = Math.min(2, segment.length);
    const extra =
      extraWanted === 0 ? 0 : Math.floor(((segment.length - base) / extraWanted) * available);
    const budget = base + extra;
    if (segment.length <= budget) return segment;
    if (budget <= 1) return segment.slice(-1);
    const stride = (segment.length - 1) / (budget - 1);
    const sampled: RouteSourcePoint[] = [];
    for (let i = 0; i < budget; i += 1) sampled.push(segment[Math.round(i * stride)]!);
    return sampled;
  });
  return { segments: out, dropped: first };
}

export function buildJourneyRoute(
  source: RouteSourcePoint[],
  options: { truncated?: boolean } = {},
): JourneyRouteView {
  const sorted = source
    .filter(validPoint)
    .sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());

  const segments: RouteSourcePoint[][] = [];
  let current: RouteSourcePoint[] = [];
  let lastAccepted: RouteSourcePoint | null = null;
  let anchor: RouteSourcePoint | null = null;
  let distance = 0;
  let gaps = 0;
  let pointCount = 0;
  let rejectedRun = 0;

  for (const point of sorted) {
    if (lastAccepted) {
      const dt = point.capturedAt.getTime() - lastAccepted.capturedAt.getTime();
      const sameSpot =
        dt === 0 &&
        point.latitude === lastAccepted.latitude &&
        point.longitude === lastAccepted.longitude;
      if (sameSpot) continue;
      const step = distanceMeters(lastAccepted, point);
      // Salto impossível (ou dois pontos no mesmo instante em lugares
      // diferentes): erro de localização → descarta o ponto novo.
      const impossible =
        dt <= 0 ? step > ROUTE_MIN_STEP_M : step / (dt / 1000) > ROUTE_MAX_SPEED_MPS;
      if (impossible && rejectedRun < ROUTE_MAX_REJECTED_RUN) {
        rejectedRun += 1;
        continue;
      }
      const brokenBySession = point.sessionId !== lastAccepted.sessionId;
      if (impossible || brokenBySession || dt > ROUTE_GAP_MS) {
        if (current.length > 0) segments.push(current);
        current = [];
        gaps += 1;
        // Depois de vários saltos seguidos, o ponto antigo é que estava errado:
        // recomeça daqui sem somar o salto.
        if (impossible) anchor = null;
      }
    }
    rejectedRun = 0;

    pointCount += 1;
    current.push(point);
    lastAccepted = point;

    if (!anchor) {
      anchor = point;
      continue;
    }
    const noise = Math.min(
      ROUTE_MAX_STEP_NOISE_M,
      Math.max(ROUTE_MIN_STEP_M, ((anchor.accuracy ?? 0) + (point.accuracy ?? 0)) / 2),
    );
    const moved = distanceMeters(anchor, point);
    if (moved > noise) {
      distance += moved;
      anchor = point;
    }
  }
  if (current.length > 0) segments.push(current);

  const capped = capTotal(
    segments.map((segment) => simplify(segment, ROUTE_RENDER_STEP_M)),
    ROUTE_MAX_RENDER_POINTS,
  );
  const sourceTruncated = options.truncated ?? false;

  return {
    segments: capped.segments.map((segment) => segment.map(view)),
    // Com a fonte cortada, o primeiro ponto lido NÃO é o início real: sem
    // marcador de início em vez de um início falso.
    start: !sourceTruncated && segments[0]?.[0] ? view(segments[0][0]) : null,
    distanceMeters: Math.round(distance),
    gaps,
    pointCount,
    // Avisa o app que o desenho (e talvez a distância) mostra só parte do caminho.
    truncated: sourceTruncated || capped.dropped > 0,
  };
}
