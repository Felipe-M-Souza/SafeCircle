import { useCallback, useEffect, useMemo } from "react";
import { useAuth } from "../auth/AuthContext";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import type { RealtimeEvent } from "../realtime/events";
import { markerBitmapCache, type MarkerBitmapCache } from "./marker-bitmap-cache";
import { groupPhotoStore, profilePhotoStore, type ProfilePhotoStore } from "./ProfilePhotoStore";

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
  groupStore = groupPhotoStore,
  markers = markerBitmapCache,
}: {
  store?: ProfilePhotoStore;
  /** Fotos de grupo (missão 05.03): mesmo ciclo de vida e mesmo interruptor. */
  groupStore?: ProfilePhotoStore;
  markers?: MarkerBitmapCache;
}): null {
  const { user, api } = useAuth();
  const accountId = user?.id ?? null;
  // A loja chama `downloadProfilePhoto(id, …)`; para grupos, o id é o do grupo.
  const groupDownloader = useMemo(
    () => ({
      downloadProfilePhoto: (groupId: string, known: string | null, signal?: AbortSignal) =>
        api.downloadGroupPhoto(groupId, known, signal),
    }),
    [api],
  );

  // Foto mudou/saiu (inclusive por expiração ou perda de acesso): PNGs antigos saem.
  useEffect(
    () => store.subscribeAll((userId) => markers.retainPhoto(userId, store.get(userId))),
    [store, markers],
  );

  useEffect(() => {
    markers.clear();
    store.configure(accountId, accountId ? api : null);
    groupStore.configure(accountId, accountId ? groupDownloader : null);
    if (!accountId) return undefined;
    let active = true;
    api.getProfilePhotoCapabilities().then(
      (caps) => {
        if (!active) return;
        store.setEnabled(accountId, caps.enabled === true);
        groupStore.setEnabled(accountId, caps.enabled === true);
      },
      () => {
        if (!active) return;
        store.setEnabled(accountId, false);
        groupStore.setEnabled(accountId, false);
      },
    );
    return () => {
      active = false;
    };
  }, [accountId, api, store, groupStore, groupDownloader, markers]);

  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.type === "GROUP_MEMBERSHIP_CHANGED") {
        store.invalidateAll();
        groupStore.invalidateAll();
      }
    },
    [store, groupStore],
  );
  // Reconexão do realtime: eventos podem ter sido perdidos.
  const onResync = useCallback(() => {
    store.invalidateAll();
    groupStore.invalidateAll();
  }, [store, groupStore]);
  useRealtimeEvents(onEvent, onResync);

  return null;
}
