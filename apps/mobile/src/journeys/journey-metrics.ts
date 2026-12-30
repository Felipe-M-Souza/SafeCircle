import type { LiveLocationPoint, SafeJourney } from "../lib/api";
import { distanceMeters } from "../lib/geo";

/**
 * Indicadores do Trajeto Seguro 2.0 (missão 05.03), calculados no aparelho a
 * partir dos pontos que o servidor JÁ gravou. Nada novo é coletado nem
 * guardado: velocidade e direção não viram histórico próprio.
 *
 * Princípios:
 * - Posição desatualizada → velocidade DESCONHECIDA (nunca uma medida antiga
 *   apresentada como atual).
 * - Desconhecido ≠ parado: "Parado" só com medição recente e confiável.
 * - Estimativa, não instrumento: mediana das últimas leituras (menos
 *   oscilação), descarta leituras imprecisas, negativas ou impossíveis.
 * - Direção só com a pessoa em movimento e o GPS informando o rumo; parada ou
 *   sem dado → sem direção (nunca inventada).
 */

/** Leituras usadas para a velocidade: até este tempo antes do último ponto. */
export const SPEED_WINDOW_MS = 30_000;
/** Precisão pior que isso não entra na velocidade. */
export const SPEED_MAX_ACCURACY_M = 50;
/** ~250 km/h: acima disso é erro de GPS. */
export const SPEED_MAX_MPS = 70;
/** Abaixo de ~1,8 km/h: parado. */
export const STOPPED_BELOW_MPS = 0.5;
/** Direção só acima de ~5 km/h (parado, o rumo do GPS é ruído). */
export const HEADING_MIN_SPEED_MPS = 1.5;
/**
 * Leitura com idade (ver {@link readingAgeMs}) maior que isso não vale como
 * "agora" (Codex P2): um ponto antigo que só chegou agora (reenvio após falta
 * de sinal) tem `receivedAt` recente, mas velocidade e rumo do passado.
 * Mesmo limite do "sem atualização recente" (30 s).
 */
export const CAPTURE_MAX_AGE_MS = 30_000;
/** Precisão pior que isso: indicadores marcados como aproximados. */
export const IMPRECISE_ACCURACY_M = 30;

export type SpeedEstimate =
  | { kind: "unknown" }
  | { kind: "stopped"; imprecise: boolean }
  | { kind: "moving"; kmh: number; mps: number; imprecise: boolean };

const ms = (iso: string) => new Date(iso).getTime();

function usableAccuracy(point: LiveLocationPoint): boolean {
  return point.accuracy === null || point.accuracy <= SPEED_MAX_ACCURACY_M;
}

function validSpeed(value: number | null | undefined): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= SPEED_MAX_MPS
  );
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Últimos pontos (até 3), do mais novo para o mais velho, dentro da janela. */
function recentWindow(latest: LiveLocationPoint, recent: LiveLocationPoint[]): LiveLocationPoint[] {
  const latestAt = ms(latest.capturedAt);
  const seen = new Set<string>();
  return [latest, ...recent]
    .filter((point) => {
      const at = ms(point.capturedAt);
      if (!Number.isFinite(at) || at > latestAt || latestAt - at > SPEED_WINDOW_MS) return false;
      if (seen.has(point.capturedAt)) return false;
      seen.add(point.capturedAt);
      return true;
    })
    .sort((a, b) => ms(b.capturedAt) - ms(a.capturedAt))
    .slice(0, 3);
}

/**
 * Idade estimada da LEITURA do último ponto (Codex P2), sem misturar relógios:
 * - `capturedAt` vem do relógio do aparelho de quem compartilha;
 * - `receivedAt` vem do servidor (ou do relógio local, no ponto do próprio
 *   aparelho) — `now` precisa estar no mesmo relógio que ele.
 *
 * Idade = tempo desde a recepção + atraso de envio "a mais" deste ponto. O
 * atraso a mais é (recebido − capturado) deste ponto menos o menor valor da
 * sessão: a diferença entre os relógios se cancela e sobra só a demora real
 * (ex.: um reenvio depois de falta de sinal). Sem histórico não dá para
 * separar atraso de diferença de relógio: vale só o tempo desde a recepção.
 *
 * `sameClock`: ponto gerado NESTE aparelho (captura e envio no relógio local,
 * igual ao `now`): a idade é exata, `now − capturedAt`, e o histórico da API
 * (outro relógio) não entra na conta (Codex P2).
 */
export function readingAgeMs(
  latest: LiveLocationPoint,
  recent: LiveLocationPoint[],
  now: number,
  sameClock = false,
): number | null {
  const received = ms(latest.receivedAt);
  const captured = ms(latest.capturedAt);
  if (!Number.isFinite(received) || !Number.isFinite(captured)) return null;
  if (sameClock) return Math.max(0, now - captured);
  const lag = received - captured;
  let baseline = lag;
  for (const point of recent) {
    const other = ms(point.receivedAt) - ms(point.capturedAt);
    if (Number.isFinite(other) && other < baseline) baseline = other;
  }
  return Math.max(0, now - received) + Math.max(0, lag - baseline);
}

export function estimateSpeed(
  latest: LiveLocationPoint | null,
  recent: LiveLocationPoint[],
  stale: boolean,
  now: number,
  options: { sameClock?: boolean } = {},
): SpeedEstimate {
  if (!latest || stale) return { kind: "unknown" };
  const age = readingAgeMs(latest, recent, now, options.sameClock ?? false);
  if (age === null || age > CAPTURE_MAX_AGE_MS) return { kind: "unknown" };
  const window = recentWindow(latest, recent);
  const imprecise = latest.accuracy === null || latest.accuracy > IMPRECISE_ACCURACY_M;

  const reported = window
    .filter((point) => usableAccuracy(point) && validSpeed(point.speed))
    .map((point) => point.speed as number);
  let mps: number | null = reported.length > 0 ? median(reported) : null;

  if (mps === null && window.length >= 2) {
    // Sem velocidade do GPS: deslocamento entre as duas leituras mais novas.
    const [a, b] = window as [LiveLocationPoint, LiveLocationPoint];
    const dt = (ms(a.capturedAt) - ms(b.capturedAt)) / 1000;
    if (dt >= 3 && usableAccuracy(a) && usableAccuracy(b)) {
      const moved = distanceMeters(a, b);
      const noise = Math.max(5, a.accuracy ?? 0, b.accuracy ?? 0);
      const derived = moved <= noise ? 0 : moved / dt;
      if (derived <= SPEED_MAX_MPS) mps = derived;
    }
  }

  if (mps === null) return { kind: "unknown" };
  if (mps < STOPPED_BELOW_MPS) return { kind: "stopped", imprecise };
  return { kind: "moving", mps, kmh: Math.round(mps * 3.6), imprecise };
}

export type Cardinal = "N" | "NE" | "L" | "SE" | "S" | "SO" | "O" | "NO";
const CARDINALS: Cardinal[] = ["N", "NE", "L", "SE", "S", "SO", "O", "NO"];

export interface HeadingEstimate {
  degrees: number;
  cardinal: Cardinal;
}

export function cardinalOf(degrees: number): Cardinal {
  const normalized = ((degrees % 360) + 360) % 360;
  return CARDINALS[Math.round(normalized / 45) % 8]!;
}

/** Direção só em movimento e com rumo informado pelo GPS. */
export function estimateHeading(
  latest: LiveLocationPoint | null,
  speed: SpeedEstimate,
): HeadingEstimate | null {
  if (!latest || speed.kind !== "moving" || speed.mps < HEADING_MIN_SPEED_MPS) return null;
  const heading = latest.heading;
  if (typeof heading !== "number" || !Number.isFinite(heading) || heading < 0 || heading > 360) {
    return null;
  }
  return { degrees: heading % 360, cardinal: cardinalOf(heading) };
}

/** "850 m", "3,2 km", "12 km". */
export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  const km = meters / 1000;
  const text = km < 10 ? km.toFixed(1) : String(Math.round(km));
  return `${text.replace(".", ",")} km`;
}

/** "< 1 min", "12 min", "1 h 05 min". */
export function formatDuration(totalMs: number): string {
  if (!Number.isFinite(totalMs) || totalMs < 60_000) return "< 1 min";
  const minutes = Math.floor(totalMs / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/**
 * Tempo de trajeto pelos horários da API (início e encerramento). Em andamento
 * (ativo ou atrasado), conta até agora; encerrado, até a chegada/cancelamento.
 */
export function journeyElapsedMs(journey: SafeJourney, now: number): number {
  const start = ms(journey.startedAt);
  const end =
    journey.arrivedAt !== null
      ? ms(journey.arrivedAt)
      : journey.cancelledAt !== null
        ? ms(journey.cancelledAt)
        : now;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
}
