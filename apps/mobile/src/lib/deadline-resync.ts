import { useEffect, useRef } from "react";

/**
 * Resync REST quando o prazo de um recurso chega a zero (RC bugfix).
 *
 * O backend vence o trajeto (`ACTIVE -> OVERDUE`) pelo scheduler, que roda a
 * cada ~15 s. Consultar uma única vez no instante zero quase sempre chega
 * ANTES do scheduler e devolve `ACTIVE` — e, sem um evento realtime (socket
 * caído, app em segundo plano), a tela ficava em "Trajeto em andamento" para
 * sempre. Aqui a consulta se repete com backoff curto e LIMITADO, até o
 * servidor confirmar outro estado (o chamador passa `key = null`) ou as
 * tentativas acabarem. Realtime, reconexão e volta ao primeiro plano seguem
 * como mecanismos normais.
 *
 * Não há polling contínuo: no máximo `DEADLINE_RESYNC_DELAYS_MS.length`
 * consultas por prazo vencido (≈2 min no total).
 */
export const DEADLINE_RESYNC_DELAYS_MS = [0, 2_000, 5_000, 10_000, 20_000, 30_000, 60_000];

export function useDeadlineResync(
  /**
   * Identifica o prazo vencido localmente e ainda não confirmado pelo
   * servidor (ex.: id do trajeto ACTIVE com contador ≤ 0). `null` encerra.
   */
  key: string | null,
  reload: () => Promise<unknown>,
  delaysMs: readonly number[] = DEADLINE_RESYNC_DELAYS_MS,
): void {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const delaysRef = useRef(delaysMs);
  delaysRef.current = delaysMs;
  /** Chave cujas tentativas já se esgotaram: não recomeça sozinha. */
  const exhaustedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!key || exhaustedRef.current === key) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;

    const schedule = (): void => {
      const delays = delaysRef.current;
      if (attempt >= delays.length) {
        exhaustedRef.current = key;
        return;
      }
      timer = setTimeout(() => {
        attempt += 1;
        void reloadRef
          .current()
          .catch(() => undefined)
          .then(() => {
            if (!cancelled) schedule();
          });
      }, delays[attempt]);
    };
    schedule();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [key]);
}
