import { useEffect, useState } from "react";

/**
 * Relógio do servidor, estimado pelo cabeçalho HTTP `Date` (RC bugfix).
 *
 * O backend é a autoridade de tempo: é ele que vence um trajeto. O contador
 * da interface, porém, roda no aparelho — e um relógio de celular adiantado ou
 * atrasado faria a tela "zerar" cedo demais ou tarde demais. Cada resposta da
 * API traz `Date`; guardamos a diferença em relação ao relógio local e o
 * contador passa a usar `Date.now() + offset`.
 *
 * Isto só corrige a EXIBIÇÃO. Nenhuma transição é decidida no aparelho: ao
 * zerar, o app apenas consulta o backend (ver `useDeadlineResync`).
 *
 * `Date` tem resolução de segundos e sai antes do corpo, então diferenças
 * pequenas são ruído de rede: abaixo de {@link MIN_SIGNIFICANT_SKEW_MS} o
 * offset fica em zero. Sem o cabeçalho (ex.: web com CORS), também zero.
 */
export const MIN_SIGNIFICANT_SKEW_MS = 2_000;
/** Acima disso o valor é tratado como inválido (cabeçalho corrompido). */
const MAX_PLAUSIBLE_SKEW_MS = 7 * 24 * 60 * 60 * 1000;

let offsetMs = 0;

/** Registra uma amostra do cabeçalho `Date` recebida em `receivedAt` (relógio local). */
export function noteServerDate(header: string | null | undefined, receivedAt = Date.now()): void {
  if (!header) return;
  const serverTime = Date.parse(header);
  if (Number.isNaN(serverTime)) return;
  const sample = serverTime - receivedAt;
  if (Math.abs(sample) > MAX_PLAUSIBLE_SKEW_MS) return;
  offsetMs = Math.abs(sample) < MIN_SIGNIFICANT_SKEW_MS ? 0 : sample;
}

/** Diferença estimada (servidor − aparelho) em ms. */
export function serverClockOffsetMs(): number {
  return offsetMs;
}

/** "Agora" no relógio do servidor, estimado. */
export function serverNow(localNow: number = Date.now()): number {
  return localNow + offsetMs;
}

/** Só para testes. */
export function resetServerClock(): void {
  offsetMs = 0;
}

/** Como `useNow`, mas no relógio estimado do servidor. */
export function useServerNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const timer = setInterval(() => setNow(serverNow()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
