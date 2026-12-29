import {
  density as nativeDensity,
  evictAvatarMarkers,
  renderAvatarMarker,
  type AvatarMarkerOptions,
} from "../../modules/avatar-marker";

/**
 * Cache dos bitmaps do marcador do mapa (missão 05.03, Frente A) — SÓ em
 * memória, como o cache de fotos (ADR 0022).
 *
 * - Um desenho por combinação (pessoa, foto, borda, densidade): pontos novos
 *   de GPS e re-renderizações não desenham de novo.
 * - Pedidos iguais em paralelo compartilham a mesma promessa.
 * - Trocou ou perdeu a foto → os PNGs antigos daquela pessoa saem do cache e
 *   do cache de memória do Fresco ({@link MarkerBitmapCache.retainPhoto}).
 * - Logout/troca de conta → tudo sai, e desenhos que chegarem atrasados são
 *   descartados ({@link MarkerBitmapCache.clear}).
 * - No máximo {@link MARKER_CACHE_LIMIT} entradas (a menos usada sai).
 */
export const MARKER_CACHE_LIMIT = 24;

interface Entry {
  userId: string;
  photoKey: string;
  promise: Promise<string>;
  uri: string | null;
}

export interface MarkerBitmapDeps {
  render: (options: AvatarMarkerOptions) => Promise<string>;
  evict: (uris: string[]) => Promise<void>;
  density: () => number;
}

const nativeDeps: MarkerBitmapDeps = {
  render: renderAvatarMarker,
  evict: evictAvatarMarkers,
  density: nativeDensity,
};

/**
 * Impressão digital barata de um `data:` URI (tamanho + amostras + final).
 * Evita usar a string inteira (dezenas de KB) como chave a cada render. A
 * chave sempre inclui a pessoa: duas fotos só se confundiriam se fossem da
 * MESMA pessoa, com o mesmo tamanho e as mesmas amostras.
 */
export function photoFingerprint(photo: string | null): string {
  if (!photo) return "none";
  let hash = 0x811c9dc5;
  const step = Math.max(1, Math.floor(photo.length / 512));
  for (let i = 0; i < photo.length; i += step) {
    hash ^= photo.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${photo.length}:${(hash >>> 0).toString(36)}:${photo.slice(-24)}`;
}

export class MarkerBitmapCache {
  private readonly entries = new Map<string, Entry>();
  private epoch = 0;

  constructor(private readonly deps: MarkerBitmapDeps = nativeDeps) {}

  /** PNG do marcador (`data:` URI). Rejeita se o desenho falhar ou for descartado. */
  get(userId: string, options: AvatarMarkerOptions): Promise<string> {
    const photoKey = photoFingerprint(options.photo);
    const key = [
      userId,
      this.deps.density(),
      options.sizeDp,
      options.borderDp,
      options.paddingDp,
      options.borderColor,
      options.fillColor,
      options.textColor,
      options.initials,
      photoKey,
    ].join("|");
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit.promise;
    }
    const epoch = this.epoch;
    const entry: Entry = { userId, photoKey, uri: null, promise: Promise.resolve("") };
    entry.promise = this.deps.render(options).then(
      (uri) => {
        // Logout ou troca de foto enquanto desenhava: o PNG não vale mais.
        if (epoch !== this.epoch || this.entries.get(key) !== entry) {
          void this.deps.evict([uri]).catch(() => undefined);
          throw new Error("Marcador descartado.");
        }
        entry.uri = uri;
        return uri;
      },
      (error: unknown) => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
        throw error;
      },
    );
    // Descartes são esperados (logout, troca de foto, limite): nunca viram
    // "unhandled rejection" quando ninguém mais espera por este desenho.
    entry.promise.catch(() => undefined);
    this.entries.set(key, entry);
    this.trim();
    return entry.promise;
  }

  /**
   * A foto atual da pessoa é `photo`: PNGs de fotos anteriores (trocada,
   * removida, acesso revogado → iniciais) saem da memória.
   */
  retainPhoto(userId: string, photo: string | null): void {
    const keep = photoFingerprint(photo);
    const dropped: string[] = [];
    for (const [key, entry] of this.entries) {
      if (entry.userId === userId && entry.photoKey !== keep) {
        this.entries.delete(key);
        if (entry.uri) dropped.push(entry.uri);
      }
    }
    this.release(dropped);
  }

  /** Logout/troca de conta: nada desenhado para a conta anterior continua. */
  clear(): void {
    this.epoch += 1;
    const dropped = [...this.entries.values()].flatMap((entry) => (entry.uri ? [entry.uri] : []));
    this.entries.clear();
    this.release(dropped);
  }

  /** Diagnóstico/testes: quantidade, sem conteúdo. */
  size(): number {
    return this.entries.size;
  }

  private trim(): void {
    const dropped: string[] = [];
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= MARKER_CACHE_LIMIT) break;
      this.entries.delete(key);
      if (entry.uri) dropped.push(entry.uri);
    }
    this.release(dropped);
  }

  private release(uris: string[]): void {
    if (uris.length > 0) void this.deps.evict(uris).catch(() => undefined);
  }
}

export const markerBitmapCache = new MarkerBitmapCache();
