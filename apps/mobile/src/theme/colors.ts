/**
 * Paleta base do SafeCircle (tema escuro). Centralizada para consistência
 * visual e acessibilidade. As chaves originais continuam valendo; as
 * semânticas (sucesso, aviso, SOS…) vieram com o design system v2 (ver
 * `tokens.ts`). Contraste mínimo AA sobre `background`/`surface`.
 */
export const colors = {
  background: "#0B1220",
  surface: "#131C2E",
  /** Cartão em destaque / camada acima da `surface`. */
  surfaceRaised: "#1A2540",
  primary: "#3B82F6",
  primaryText: "#F8FAFC",
  mutedText: "#94A3B8",
  accent: "#22C55E",
  border: "#1E293B",
  danger: "#F87171",
  inputBackground: "#0B1220",
  disabled: "#1E293B",
  // --- semânticas (design system v2) ---
  success: "#22C55E",
  warning: "#FBBF24",
  info: "#60A5FA",
  /** Ação de emergência (botão SOS, aba SOS). */
  sos: "#EF4444",
  sosPressed: "#DC2626",
  /** Texto sobre `sos`/`primary`. */
  onAccent: "#FFFFFF",
  /** Fundos translúcidos para pílulas de estado. */
  successSoft: "rgba(34,197,94,0.14)",
  warningSoft: "rgba(251,191,36,0.14)",
  dangerSoft: "rgba(248,113,113,0.14)",
  infoSoft: "rgba(96,165,250,0.14)",
  neutralSoft: "rgba(148,163,184,0.12)",
} as const;
