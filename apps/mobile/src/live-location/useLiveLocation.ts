import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import type { LiveLocationHistory, LiveLocationPoint, LiveLocationState } from "../lib/api";
import type { RealtimeEvent } from "../realtime/events";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import {
  getJourneyLiveLocationController,
  getLiveLocationController,
  type SharingSnapshot,
} from "./LiveLocationController";

/** Sem update há mais de 30 s a posição é considerada desatualizada. */
export const STALE_AFTER_MS = 30_000;

/**
 * Reconciliação REST da própria tela de quem compartilha: imediata no primeiro
 * ponto gravado e, depois, no máximo a cada 15 s — metade do limite de
 * desatualização, para a tela nunca parecer parada mesmo sem realtime.
 */
export const OWN_RECONCILE_MIN_INTERVAL_MS = 15_000;

/**
 * Posição desatualizada com a sessão ainda ativa: a tela confere via REST
 * neste intervalo, sem depender só do realtime (missão 05.03, Frente E).
 */
export const STALE_RECHECK_MS = 20_000;

/**
 * Quem acompanha recebia pontos novos SÓ por eventos realtime (e pela
 * ressincronização ao reconectar). Uma conexão "meio aberta" — troca de rede,
 * Wi-Fi → 4G — não fecha o socket por minutos: a tela ficava parada em
 * "sem atualização recente" mesmo com a outra pessoa enviando. Enquanto a
 * posição estiver desatualizada e a sessão ativa, confere a cada
 * {@link STALE_RECHECK_MS}. Nada é inventado: só o que o servidor gravou.
 */
export function useStaleRecheck(
  active: boolean,
  reload: () => Promise<void>,
  intervalMs: number = STALE_RECHECK_MS,
): void {
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => void reload(), intervalMs);
    return () => clearInterval(timer);
  }, [active, reload, intervalMs]);
}

/** Sem nenhum ponto depois disso, a tela avisa que o GPS ainda não respondeu. */
export const FIRST_FIX_HINT_AFTER_MS = 30_000;

/**
 * RC bugfix (LIVE-LOCATION-FIRST-RENDER-ANDROID-01): a tela de quem compartilha
 * fazia uma única consulta logo após ativar — antes de existir o primeiro ponto
 * — e dependia só do evento realtime para descobrir a posição. Sem o evento, o
 * mapa só aparecia saindo e voltando. Aqui ela recarrega via REST assim que o
 * controller confirma o primeiro envio.
 */
export function useReconcileOnOwnUpdate(
  lastSentAt: number | null | undefined,
  reload: () => Promise<void>,
): void {
  const lastReloadRef = useRef<number | null>(null);
  useEffect(() => {
    if (!lastSentAt) {
      lastReloadRef.current = null;
      return;
    }
    const previous = lastReloadRef.current;
    if (previous === null || lastSentAt - previous >= OWN_RECONCILE_MIN_INTERVAL_MS) {
      lastReloadRef.current = lastSentAt;
      void reload();
    }
  }, [lastSentAt, reload]);
}

/**
 * Posição a exibir: a mais recente entre a do servidor e a que o próprio
 * aparelho acabou de gravar. Nunca inventa coordenada — sem nenhuma, `null`.
 */
export function pickLatestPoint(
  server: LiveLocationPoint | null,
  own: LiveLocationPoint | null | undefined,
): LiveLocationPoint | null {
  if (!own) return server;
  if (!server) return own;
  return new Date(own.capturedAt).getTime() > new Date(server.capturedAt).getTime() ? own : server;
}

/**
 * Estado da localização ao vivo de um alerta, para quem visualiza (membros e
 * criador): recarrega via REST a cada evento realtime do alerta e a cada
 * (re)conexão. O WebSocket nunca traz coordenadas.
 */
export function useLiveLocationView(alertId: string, enabled: boolean) {
  const { api } = useAuth();
  const [state, setState] = useState<LiveLocationState | null>(null);
  const [history, setHistory] = useState<LiveLocationHistory | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const [nextState, nextHistory] = await Promise.all([
        api.getLiveLocation(alertId),
        api.getLiveLocationHistory(alertId),
      ]);
      setState(nextState);
      setHistory(nextHistory);
    } catch {
      // Complementar ao alerta: falha aqui não esconde o restante da tela.
    }
  }, [api, alertId, enabled]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.data.alertId === alertId && event.type.startsWith("ALERT_LIVE_LOCATION_")) {
        void reload();
      }
    },
    [alertId, reload],
  );
  useRealtimeEvents(onEvent, reload);

  return { state, history, reload };
}

/** Compartilhamento do próprio criador (controller fora da tela). */
export function useLiveLocationSharing(alertId: string, enabled: boolean) {
  const { api } = useAuth();
  const controller = useMemo(
    () => (enabled ? getLiveLocationController(alertId, api) : null),
    [alertId, api, enabled],
  );
  const [snapshot, setSnapshot] = useState<SharingSnapshot | null>(
    controller?.getSnapshot() ?? null,
  );

  useEffect(() => {
    if (!controller) return undefined;
    setSnapshot(controller.getSnapshot());
    return controller.subscribe(setSnapshot);
  }, [controller]);

  return {
    snapshot,
    start: useCallback(() => controller?.start() ?? Promise.resolve(false), [controller]),
    stop: useCallback(
      (options?: { notifyBackend?: boolean }) => controller?.stop(options) ?? Promise.resolve(),
      [controller],
    ),
  };
}

/**
 * Estado da localização ao vivo de um trajeto, para quem visualiza (Phase 8).
 * Recarrega via REST a cada JOURNEY_LOCATION_UPDATED do trajeto e a cada
 * (re)conexão. O WebSocket nunca traz coordenadas.
 */
export function useJourneyLiveLocationView(journeyId: string, enabled: boolean) {
  const { api } = useAuth();
  const [state, setState] = useState<LiveLocationState | null>(null);
  const [history, setHistory] = useState<LiveLocationHistory | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const [nextState, nextHistory] = await Promise.all([
        api.getJourneyLiveLocation(journeyId),
        api.getJourneyLiveLocationHistory(journeyId),
      ]);
      setState(nextState);
      setHistory(nextHistory);
    } catch {
      // Complementar ao trajeto: falha aqui não esconde o restante da tela.
    }
  }, [api, journeyId, enabled]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.data.journeyId === journeyId && event.type === "JOURNEY_LOCATION_UPDATED") {
        void reload();
      }
    },
    [journeyId, reload],
  );
  useRealtimeEvents(onEvent, reload);

  return { state, history, reload };
}

/** Compartilhamento do próprio dono de um trajeto (controller fora da tela). */
export function useJourneyLiveLocationSharing(journeyId: string, enabled: boolean) {
  const { api } = useAuth();
  const controller = useMemo(
    () => (enabled ? getJourneyLiveLocationController(journeyId, api) : null),
    [journeyId, api, enabled],
  );
  const [snapshot, setSnapshot] = useState<SharingSnapshot | null>(
    controller?.getSnapshot() ?? null,
  );

  useEffect(() => {
    if (!controller) return undefined;
    setSnapshot(controller.getSnapshot());
    return controller.subscribe(setSnapshot);
  }, [controller]);

  return {
    snapshot,
    start: useCallback(() => controller?.start() ?? Promise.resolve(false), [controller]),
    stop: useCallback(
      (options?: { notifyBackend?: boolean }) => controller?.stop(options) ?? Promise.resolve(),
      [controller],
    ),
  };
}

/** Relógio de baixa frequência para calcular "há X s" sem depender de eventos. */
export function useNow(intervalMs = 5000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function secondsSince(iso: string, now: number): number {
  return Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
}

export function isStale(receivedAt: string, now: number): boolean {
  return now - new Date(receivedAt).getTime() > STALE_AFTER_MS;
}
