import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/**
 * Ponte para o desenho nativo do marcador do mapa (Android). Fora do Android,
 * em testes ou em um build sem o módulo, `isAvailable()` é falso e o app usa o
 * marcador desenhado por views (comportamento anterior).
 */
export interface AvatarMarkerOptions {
  /** `data:` URI da foto já autorizada, ou `null` (→ iniciais). */
  photo: string | null;
  initials: string;
  sizeDp: number;
  borderDp: number;
  paddingDp: number;
  /** Cores `#RRGGBB`. */
  borderColor: string;
  fillColor: string;
  textColor: string;
}

interface NativeAvatarMarker {
  density(): number;
  render(options: AvatarMarkerOptions): Promise<string>;
  evict(uris: string[]): Promise<number>;
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativeAvatarMarker>("AvatarMarker")
    : null;

export function isAvailable(): boolean {
  return native !== null;
}

export function density(): number {
  return native?.density() ?? 1;
}

export async function renderAvatarMarker(options: AvatarMarkerOptions): Promise<string> {
  if (!native) throw new Error("AvatarMarker indisponível.");
  return native.render(options);
}

export async function evictAvatarMarkers(uris: string[]): Promise<void> {
  if (!native || uris.length === 0) return;
  await native.evict(uris);
}
