/**
 * Iniciais e cor do avatar sem foto (ADR 0022).
 *
 * Cores escuras com texto branco: todas passam de 4,5:1 de contraste (WCAG
 * AA para texto normal), calculado na paleta abaixo e conferido em teste.
 */

export const AVATAR_PALETTE = [
  "#1D4ED8", // azul
  "#047857", // verde
  "#B91C1C", // vermelho
  "#6D28D9", // violeta
  "#B45309", // âmbar
  "#0E7490", // ciano
  "#BE185D", // rosa
  "#4338CA", // índigo
] as const;

export const AVATAR_TEXT_COLOR = "#FFFFFF";

/** "Ana Maria Souza" → "AS"; "ana" → "A"; vazio/símbolos → "?". */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? "")
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter((word) => word.length > 0);
  if (words.length === 0) return "?";
  const first = Array.from(words[0]!)[0] ?? "";
  const last = words.length > 1 ? (Array.from(words[words.length - 1]!)[0] ?? "") : "";
  return (first + last).toLocaleUpperCase("pt-BR");
}

/** Cor estável por pessoa (id quando houver; senão o nome). */
export function avatarColorFor(key: string | null | undefined): string {
  const text = key ?? "";
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length]!;
}

/** Razão de contraste WCAG entre duas cores `#RRGGBB`. */
export function contrastRatio(a: string, b: string): number {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, bl] = channels.map((c) =>
      c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
    ) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
