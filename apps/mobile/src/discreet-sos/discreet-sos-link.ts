import { useEffect } from "react";
import { Linking } from "react-native";
import { openDiscreetSosFromShortcut } from "../notifications/pending-alert";

/**
 * Link interno usado pelos atalhos nativos (missão 05.02):
 * `safecircle://sos-discreto?origem=<configuracoes-rapidas|atalho-icone|botao-lateral>`.
 *
 * Qualquer app do aparelho pode abrir um link do SafeCircle, por isso ele
 * só ABRE a Central de SOS no fluxo discreto: não carrega grupo, não pula a
 * contagem, não envia nada. O pedido de ajuda continua exigindo o gesto.
 */
export const DISCREET_SOS_LINK_HOST = "sos-discreto";
const KNOWN_ORIGINS = new Set(["configuracoes-rapidas", "atalho-icone", "botao-lateral"]);

/** Devolve a origem (normalizada) se o link for do SOS discreto; senão `null`. */
export function parseDiscreetSosLink(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /^safecircle:\/\/([^/?#]+)\/?(?:\?([^#]*))?/i.exec(url.trim());
  if (!match || match[1]?.toLowerCase() !== DISCREET_SOS_LINK_HOST) return null;
  const origin = new URLSearchParams(match[2] ?? "").get("origem") ?? "";
  return KNOWN_ORIGINS.has(origin) ? origin : "desconhecida";
}

/**
 * Escuta o link no cold start (`getInitialURL`) e com o app aberto (`url`).
 * A intenção fica pendente até a área autenticada montar: sessão expirada →
 * login → Central de SOS, sem envio automático.
 */
export function useDiscreetSosLinks(): void {
  useEffect(() => {
    let cancelled = false;
    void Linking.getInitialURL()
      .then((url) => {
        const origin = parseDiscreetSosLink(url);
        if (!cancelled && origin) openDiscreetSosFromShortcut(origin);
      })
      .catch(() => undefined);
    const subscription = Linking.addEventListener("url", ({ url }) => {
      const origin = parseDiscreetSosLink(url);
      if (origin) openDiscreetSosFromShortcut(origin);
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);
}
