import { useEffect, useSyncExternalStore } from "react";
import { profilePhotoStore, SOFT_TTL_MS, type ProfilePhotoStore } from "./ProfilePhotoStore";

/**
 * Foto de uma pessoa que a tela JÁ está autorizada a mostrar (ADR 0022).
 *
 * Devolve o `data:` URI ou `null` (→ iniciais) imediatamente: a tela nunca
 * espera pela foto. Re-renderizações (ex.: um ponto novo de GPS no mapa) não
 * disparam download — só a montagem, a troca de pessoa, uma dica de versão
 * nova e a revalidação periódica ({@link SOFT_TTL_MS}).
 */
export function useProfilePhoto(
  userId: string | null | undefined,
  versionHint?: string | null,
  store: ProfilePhotoStore = profilePhotoStore,
): string | null {
  const id = userId ?? "";
  const dataUri = useSyncExternalStore(
    (listener) => (id ? store.subscribe(id, listener) : () => undefined),
    () => (id ? store.get(id) : null),
  );
  const enabled = useSyncExternalStore(
    (listener) => store.subscribeCapabilities(listener),
    () => store.isEnabled(),
  );

  useEffect(() => {
    if (!id || !enabled) return undefined;
    store.hint(id, versionHint);
    store.ensure(id);
    const timer = setInterval(() => store.ensure(id), SOFT_TTL_MS);
    return () => clearInterval(timer);
  }, [id, versionHint, enabled, store]);

  return dataUri;
}

/** `unknown` até o servidor responder; depois `enabled`/`disabled`. */
export function useProfilePhotoCapability(
  store: ProfilePhotoStore = profilePhotoStore,
): "unknown" | "enabled" | "disabled" {
  return useSyncExternalStore(
    (listener) => store.subscribeCapabilities(listener),
    () => store.capabilityState(),
  );
}

/** O servidor oferece fotos de perfil para a conta atual? */
export function useProfilePhotosEnabled(store: ProfilePhotoStore = profilePhotoStore): boolean {
  return useSyncExternalStore(
    (listener) => store.subscribeCapabilities(listener),
    () => store.isEnabled(),
  );
}
