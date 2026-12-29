import { memo, useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Marker, type MapMarker } from "react-native-maps";
import { colors } from "../theme/colors";
import { Avatar } from "./Avatar";
import { useProfilePhoto } from "../profile-photo/useProfilePhoto";

export interface MapPerson {
  userId: string;
  name: string;
}

interface AvatarMarkerProps {
  person: MapPerson;
  latitude: number;
  longitude: number;
  stale: boolean;
  testID?: string;
}

export const AVATAR_MARKER_SIZE = 44;
/** Prazo máximo de redesenho por mudança visual (nunca fica ligado para sempre). */
export const MAX_REDRAW_MS = 1_000;
/**
 * Depois que a imagem avisa que carregou, o bitmap continua sendo redesenhado
 * por este tempo. No Android, `onLoad` chega antes de a foto aparecer na tela.
 */
export const RENDERED_GRACE_MS = 500;
/**
 * Capturas EXPLÍCITAS (`Marker.redraw()`) depois que a foto/iniciais desenham
 * ou que a borda de estado muda. Poucas e com prazo: nunca em loop.
 */
export const EXPLICIT_REDRAW_DELAYS_MS = [0, 150, 400, 900] as const;
const BORDER = 3;

/**
 * Marcador circular com a foto (ou iniciais) da pessoa (ADR 0022).
 *
 * - Desenhado no aparelho: o Google Maps recebe só um bitmap do marcador,
 *   nunca a URL/bytes da foto.
 * - Borda por estado: ativa (cor de alerta) ou desatualizada (cinza).
 * - A foto chega quando chegar: até lá (ou se não vier) aparecem as iniciais,
 *   e o mapa nunca espera por ela. Pontos novos de GPS só mudam a coordenada
 *   do MESMO marcador: nada é recriado nem baixado.
 *
 * **Por que `redraw()` e não só `tracksViewChanges`** (react-native-maps
 * 1.27.2, Android/Fabric, `MapMarker.java`): o rastreador nativo só redesenha
 * enquanto o contador interno `updated` é maior que 0. Ele só sobe quando muda
 * uma prop do PRÓPRIO marcador (coordenada, título…) ou o layout, e cai 1 a
 * cada quadro (40 ms). A foto decodifica depois desses poucos quadros, dentro
 * de um filho: o contador já é 0, o rastreador desiste no 1º quadro e, ao
 * desligar `tracksViewChanges`, a "última captura" também não acontece (o
 * estado ativo já foi zerado). No aparelho: anel sem foto, mesmo com zoom,
 * sair e voltar ou reabrir o app. `redraw()` chama `updateMarkerIcon()` direto,
 * sem depender do contador.
 */
export const AvatarMarker = memo(function AvatarMarker({
  person,
  latitude,
  longitude,
  stale,
  testID = "live-location-marker",
}: AvatarMarkerProps): React.JSX.Element {
  const photo = useProfilePhoto(person.userId);
  const markerRef = useRef<MapMarker | null>(null);
  const [tracking, setTracking] = useState(true);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const redrawTimers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const firstVisualRun = useRef(true);

  /** Rastreia mudanças do bitmap por `ms` e PARA — sempre com prazo (Codex P2). */
  const trackFor = useCallback((ms: number) => {
    if (stopTimer.current) clearTimeout(stopTimer.current);
    setTracking(true);
    stopTimer.current = setTimeout(() => {
      stopTimer.current = null;
      setTracking(false);
    }, ms);
  }, []);

  /** Capturas explícitas do bitmap, independentes do contador nativo. */
  const scheduleRedraws = useCallback(() => {
    for (const timer of redrawTimers.current) clearTimeout(timer);
    redrawTimers.current = EXPLICIT_REDRAW_DELAYS_MS.map((delay) =>
      setTimeout(() => markerRef.current?.redraw(), delay),
    );
  }, []);

  // Conteúdo visual mudou (foto ou borda de estado). Só a borda mudar não
  // dispara `onRendered`, por isso as capturas explícitas também aqui.
  useEffect(() => {
    trackFor(MAX_REDRAW_MS);
    if (firstVisualRun.current) {
      firstVisualRun.current = false;
      return;
    }
    scheduleRedraws();
  }, [photo, stale, trackFor, scheduleRedraws]);

  useEffect(
    () => () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
      for (const timer of redrawTimers.current) clearTimeout(timer);
    },
    [],
  );

  // Imagem/iniciais desenhadas: capturas explícitas (com folga para o Android
  // terminar de desenhar) e alguns quadros extras de rastreamento.
  const onRendered = useCallback(() => {
    trackFor(RENDERED_GRACE_MS);
    scheduleRedraws();
  }, [trackFor, scheduleRedraws]);

  return (
    <Marker
      ref={markerRef}
      testID={testID}
      coordinate={{ latitude, longitude }}
      anchor={{ x: 0.5, y: 0.5 }}
      title={person.name}
      tracksViewChanges={tracking}
    >
      <View style={styles.wrapper} collapsable={false}>
        <Avatar
          userId={person.userId}
          name={person.name}
          size={AVATAR_MARKER_SIZE}
          borderColor={stale ? colors.mutedText : colors.danger}
          borderWidth={BORDER}
          instant
          onRendered={onRendered}
          testID={`${testID}-avatar`}
        />
      </View>
    </Marker>
  );
});

const styles = StyleSheet.create({
  wrapper: {
    width: AVATAR_MARKER_SIZE + 4,
    height: AVATAR_MARKER_SIZE + 4,
    alignItems: "center",
    justifyContent: "center",
  },
});
