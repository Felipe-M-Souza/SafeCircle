import type { LiveLocationPoint } from "../lib/api";

export interface LiveLocationMapProps {
  latest: LiveLocationPoint | null;
  /** Trilha recente (limitada), em ordem cronológica. */
  trail: LiveLocationPoint[];
  stale: boolean;
  /**
   * Pessoa cuja posição a tela JÁ está autorizada a mostrar (quem disparou o
   * SOS / quem está no trajeto). Com ela, o marcador é o avatar circular
   * (foto ou iniciais, ADR 0022); sem ela, o alfinete padrão.
   */
  person?: { userId: string; name: string } | null;
  /**
   * Trajeto Seguro 2.0: rota realmente percorrida desde o início (trechos
   * contínuos, nunca ligados entre si) e o ponto de início em destaque.
   */
  route?: MapRoute | null;
}

export interface MapRoute {
  segments: Array<Array<{ latitude: number; longitude: number }>>;
  start: { latitude: number; longitude: number } | null;
}

/**
 * Mapa da localização ao vivo. Implementações por plataforma:
 * `LiveLocationMap.native.tsx` (react-native-maps) e `LiveLocationMap.web.tsx`
 * (placeholder). O domínio não depende do provedor de mapas.
 */
export function LiveLocationMap(props: LiveLocationMapProps): React.JSX.Element;
