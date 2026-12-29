import { useCallback, useEffect } from "react";
import { useAuth } from "../auth/AuthContext";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import type { RealtimeEvent } from "../realtime/events";
import { markerBitmapCache, type MarkerBitmapCache } from "./marker-bitmap-cache";
import { profilePhotoStore, type ProfilePhotoStore } from "./ProfilePhotoStore";

/**
 * Liga o cache de fotos à conta autenticada (ADR 0022):
 *
 * - entrou → cache da conta + pergunta ao servidor se o recurso está ligado
 *   (API antiga ou erro → desligado: só iniciais);
 * - saiu ou trocou de conta → cache descartado e downloads abortados;
 * - participação em grupos mudou (entrou/saiu/removido) → toda foto em
 *   memória é reconfirmada com o servidor antes de continuar valendo;
 * - marcadores do mapa (PNG derivado da foto, missão 05.03): saem da memória
 *   no logout/troca de conta e quando a foto da pessoa muda ou deixa de valer.
 *
 * Não renderiza nada e não participa de nenhum fluxo de segurança.
 */
export function ProfilePhotoLifecycle({
  store = profilePhotoStore,
  markers = markerBitmapCache,
}: {
  store?: ProfilePhotoStore;
  markers?: MarkerBitmapCache;
}): null {
  const { user, api } = useAuth();
  const accountId = user?.id ?? null;

  // Foto mudou/saiu (inclusive por expiração ou perda de acesso): PNGs antigos saem.
  useEffect(
    () => store.subscribeAll((userId) => markers.retainPhoto(userId, store.get(userId))),
    [store, markers],
  );

  useEffect(() => {
    markers.clear();
    store.configure(accountId, accountId ? api : null);
    if (!accountId) return undefined;
    let active = true;
    api.getProfilePhotoCapabilities().then(
      (caps) => {
        if (active) store.setEnabled(accountId, caps.enabled === true);
      },
      () => {
        if (active) store.setEnabled(accountId, false);
      },
    );
    return () => {
      active = false;
    };
  }, [accountId, api, store, markers]);

  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.type === "GROUP_MEMBERSHIP_CHANGED") store.invalidateAll();
    },
    [store],
  );
  // Reconexão do realtime: eventos podem ter sido perdidos.
  const onResync = useCallback(() => store.invalidateAll(), [store]);
  useRealtimeEvents(onEvent, onResync);

  return null;
}
