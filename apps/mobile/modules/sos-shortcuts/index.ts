import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/**
 * Ponte para os atalhos nativos do SOS discreto (Android). Em qualquer outro
 * ambiente — iOS, web, testes, build sem o módulo — tudo responde
 * "indisponível" e nada quebra: o acionamento dentro do app continua valendo.
 */
export interface SosShortcutStatus {
  /** Módulo nativo presente (só Android com o build que inclui os atalhos). */
  available: boolean;
  enabled: boolean;
  sdkInt: number | null;
  manufacturer: string | null;
  tileSupported: boolean;
  /** `null`: o sistema ainda não informou se o bloco foi adicionado. */
  tileAdded: boolean | null;
  canRequestAddTile: boolean;
  pinShortcutSupported: boolean;
  sideKeyEntryEnabled: boolean;
}

export type AddTileResult = "added" | "already" | "declined" | "unsupported" | "error";

interface NativeSosShortcuts {
  getStatus(): Omit<SosShortcutStatus, "available">;
  setEnabled(enabled: boolean): void;
  requestAddTile(): Promise<AddTileResult>;
  requestPinShortcut(): boolean;
  setSideKeyEntryEnabled(enabled: boolean): boolean;
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativeSosShortcuts>("SosShortcuts")
    : null;

export const UNAVAILABLE_STATUS: SosShortcutStatus = {
  available: false,
  enabled: false,
  sdkInt: null,
  manufacturer: null,
  tileSupported: false,
  tileAdded: null,
  canRequestAddTile: false,
  pinShortcutSupported: false,
  sideKeyEntryEnabled: false,
};

export function getShortcutStatus(): SosShortcutStatus {
  if (!native) return UNAVAILABLE_STATUS;
  try {
    return { available: true, ...native.getStatus() };
  } catch {
    return UNAVAILABLE_STATUS;
  }
}

export function setShortcutsEnabled(enabled: boolean): void {
  native?.setEnabled(enabled);
}

export async function requestAddTile(): Promise<AddTileResult> {
  if (!native) return "unsupported";
  try {
    return await native.requestAddTile();
  } catch {
    return "error";
  }
}

export function requestPinShortcut(): boolean {
  if (!native) return false;
  try {
    return native.requestPinShortcut();
  } catch {
    return false;
  }
}

export function setSideKeyEntryEnabled(enabled: boolean): boolean {
  if (!native) return false;
  try {
    return native.setSideKeyEntryEnabled(enabled);
  } catch {
    return false;
  }
}
