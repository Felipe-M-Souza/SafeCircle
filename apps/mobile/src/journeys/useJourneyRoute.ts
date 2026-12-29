import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { ApiError, type JourneyRoute } from "../lib/api";

/** Rota é recalculada no máximo a cada 30 s enquanto chegam pontos novos. */
export const ROUTE_REFRESH_MS = 30_000;

export type RouteState =
  | { status: "loading" }
  | { status: "ready"; route: JourneyRoute }
  /** API anterior ao recurso (404 em trajeto visível): usa a trilha recente. */
  | { status: "unsupported" }
  | { status: "error" };

/**
 * Rota percorrida do trajeto (Trajeto Seguro 2.0). Busca ao abrir, depois a
 * cada ponto novo com no máximo uma consulta a cada {@link ROUTE_REFRESH_MS}
 * (o servidor recalcula sobre os pontos gravados; nada é guardado aqui além
 * da última resposta em memória). Erro temporário mantém a última rota.
 */
export function useJourneyRoute(
  journeyId: string,
  enabled: boolean,
  latestReceivedAt: string | null,
  refreshMs: number = ROUTE_REFRESH_MS,
): RouteState {
  const { api } = useAuth();
  // O estado guarda de QUAL trajeto ele é: a tela de detalhes pode ser
  // reaproveitada para outro trajeto (ex.: toque numa notificação) e a rota
  // de A nunca pode aparecer em B (Codex P2).
  const [state, setState] = useState<{ journeyId: string; value: RouteState }>({
    journeyId,
    value: { status: "loading" },
  });
  const lastFetchRef = useRef(0);
  const pendingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unsupportedRef = useRef(false);
  const activeRef = useRef(true);
  const journeyRef = useRef(journeyId);

  // Trocou de trajeto: zera limite de frequência, cancela o agendado e o
  // "API sem suporte" (vale por trajeto/resposta, não para sempre).
  if (journeyRef.current !== journeyId) {
    journeyRef.current = journeyId;
    lastFetchRef.current = 0;
    unsupportedRef.current = false;
    if (pendingRef.current) {
      clearTimeout(pendingRef.current);
      pendingRef.current = null;
    }
  }

  const load = useCallback(async () => {
    if (unsupportedRef.current) return;
    lastFetchRef.current = Date.now();
    const requested = journeyId;
    const current = () => activeRef.current && journeyRef.current === requested;
    try {
      const route = await api.getJourneyRoute(requested);
      if (current()) setState({ journeyId: requested, value: { status: "ready", route } });
    } catch (error) {
      if (!current()) return;
      if (error instanceof ApiError && error.status === 404) {
        unsupportedRef.current = true;
        setState({ journeyId: requested, value: { status: "unsupported" } });
        return;
      }
      setState((previous) =>
        previous.journeyId === requested && previous.value.status === "ready"
          ? previous
          : { journeyId: requested, value: { status: "error" } },
      );
    }
  }, [api, journeyId]);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      if (pendingRef.current) clearTimeout(pendingRef.current);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const since = Date.now() - lastFetchRef.current;
    if (since >= refreshMs) {
      void load();
      return;
    }
    if (pendingRef.current) return;
    pendingRef.current = setTimeout(() => {
      pendingRef.current = null;
      void load();
    }, refreshMs - since);
  }, [enabled, latestReceivedAt, load, refreshMs]);

  return state.journeyId === journeyId ? state.value : { status: "loading" };
}
