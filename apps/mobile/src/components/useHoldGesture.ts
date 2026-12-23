import { useCallback, useEffect, useRef, useState } from "react";

/** Duração padrão do "pressionar e segurar" (≈ 2 segundos). */
export const DEFAULT_HOLD_DURATION_MS = 2000;
const PROGRESS_TICK_MS = 50;

interface UseHoldGestureOptions {
  /** Chamado UMA única vez quando o toque é mantido pela duração completa. */
  onComplete: () => void;
  holdDurationMs?: number;
  /** Inativo não inicia hold; ficar inativo no meio do toque cancela. */
  inactive?: boolean;
}

/**
 * Gesto de pressionar-e-segurar compartilhado pelo SOS (Phase 3) e pelo SOS
 * discreto (ADR 0018).
 *
 * - Soltar antes do tempo cancela sem efeito.
 * - A mesma interação nunca chama `onComplete` mais de uma vez.
 * - Expõe o progresso (0..1) para o feedback visual.
 */
export function useHoldGesture({
  onComplete,
  holdDurationMs = DEFAULT_HOLD_DURATION_MS,
  inactive = false,
}: UseHoldGestureOptions) {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const firedRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const cancelHold = useCallback(() => {
    clearTimers();
    setHolding(false);
    setProgress(0);
  }, [clearTimers]);

  const startHold = useCallback(() => {
    if (inactive || timeoutRef.current) {
      return;
    }
    firedRef.current = false;
    const startedAt = Date.now();
    setHolding(true);
    setProgress(0);

    intervalRef.current = setInterval(() => {
      setProgress(Math.min(1, (Date.now() - startedAt) / holdDurationMs));
    }, PROGRESS_TICK_MS);

    timeoutRef.current = setTimeout(() => {
      clearTimers();
      setHolding(false);
      setProgress(1);
      if (!firedRef.current) {
        firedRef.current = true;
        onComplete();
      }
    }, holdDurationMs);
  }, [clearTimers, holdDurationMs, inactive, onComplete]);

  // Limpa timers ao desmontar (ex.: navegação após o acionamento).
  useEffect(() => clearTimers, [clearTimers]);

  // Se ficar ocupado/desabilitado no meio do toque, cancela o hold.
  useEffect(() => {
    if (inactive) {
      cancelHold();
    }
  }, [inactive, cancelHold]);

  return { progress, holding, startHold, cancelHold };
}
