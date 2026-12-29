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
  const [state, setState] = useState<RouteState>({ status: "loading" });
  const lastFetchRef = useRef(0);
  const pendingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unsupportedRef = useRef(false);
  const activeRef = useRef(true);

  const load = useCallback(async () => {
    if (unsupportedRef.current) return;
    lastFetchRef.current = Date.now();
    try {
      const route = await api.getJourneyRoute(journeyId);
      if (activeRef.current) setState({ status: "ready", route });
    } catch (error) {
      if (!activeRef.current) return;
      if (error instanceof ApiError && error.status === 404) {
        unsupportedRef.current = true;
        setState({ status: "unsupported" });
        return;
      }
      setState((previous) => (previous.status === "ready" ? previous : { status: "error" }));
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

  return state;
}
