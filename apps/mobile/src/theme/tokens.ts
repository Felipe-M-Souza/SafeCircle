import type { TextStyle } from "react-native";
import { colors } from "./colors";

/**
 * Design system v2 do SafeCircle: espaçamentos, raios e tipografia em um só
 * lugar. Telas novas usam estes tokens; as antigas migram aos poucos, sem
 * mudar regras de negócio.
 */
export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  pill: 999,
} as const;

/** Alvo mínimo de toque (Android: 48 dp). */
export const MIN_TOUCH = 48;

export const typography = {
  display: { fontSize: 28, fontWeight: "800", color: colors.primaryText, letterSpacing: -0.3 },
  title: { fontSize: 22, fontWeight: "800", color: colors.primaryText },
  heading: { fontSize: 17, fontWeight: "700", color: colors.primaryText },
  body: { fontSize: 15, lineHeight: 22, color: colors.primaryText },
  bodyMuted: { fontSize: 14, lineHeight: 20, color: colors.mutedText },
  label: { fontSize: 13, fontWeight: "700", color: colors.mutedText, letterSpacing: 0.4 },
  caption: { fontSize: 12, lineHeight: 17, color: colors.mutedText },
} as const satisfies Record<string, TextStyle>;

export type Tone = "neutral" | "success" | "warning" | "danger" | "info";

/** Cor de texto e fundo de cada tom semântico (pílulas, ícones de estado). */
export const toneColors: Record<Tone, { fg: string; bg: string }> = {
  neutral: { fg: colors.mutedText, bg: colors.neutralSoft },
  success: { fg: colors.success, bg: colors.successSoft },
  warning: { fg: colors.warning, bg: colors.warningSoft },
  danger: { fg: colors.danger, bg: colors.dangerSoft },
  info: { fg: colors.info, bg: colors.infoSoft },
};
