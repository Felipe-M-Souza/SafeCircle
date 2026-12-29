import { memo, useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Marker } from "react-native-maps";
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
 * por este tempo. No Android, `onLoad` chega antes de a foto aparecer na tela;
 * com 50 ms o Google Maps guardava o marcador vazio (só o anel).
 */
export const RENDERED_GRACE_MS = 500;
const BORDER = 3;

/**
 * Marcador circular com a foto (ou iniciais) da pessoa (ADR 0022).
 *
 * - Desenhado no aparelho: o Google Maps recebe só um bitmap do marcador,
 *   nunca a URL/bytes da foto.
 * - Borda por estado: ativa (cor primária de alerta) ou desatualizada (cinza).
 * - `tracksViewChanges` fica ligado só até a imagem/iniciais desenharem (e de
 *   novo, por um instante, quando a foto ou o estado mudam). Pontos novos de
 *   GPS só mudam a coordenada do MESMO marcador: nada é recriado nem baixado.
 * - A foto chega quando chegar: até lá (ou se não vier) aparecem as iniciais,
 *   e o mapa nunca espera por ela.
 */
export const AvatarMarker = memo(function AvatarMarker({
  person,
  latitude,
  longitude,
  stale,
  testID = "live-location-marker",
}: AvatarMarkerProps): React.JSX.Element {
  const photo = useProfilePhoto(person.userId);
  const [tracking, setTracking] = useState(true);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Redesenha o bitmap por `ms` e PARA — sempre com prazo (Codex P2). */
  const redrawFor = useCallback((ms: number) => {
    if (stopTimer.current) clearTimeout(stopTimer.current);
    setTracking(true);
    stopTimer.current = setTimeout(() => {
      stopTimer.current = null;
      setTracking(false);
    }, ms);
  }, []);

  // Conteúdo visual mudou (foto ou borda de estado): redesenha com prazo
  // máximo. Só a borda mudar não dispara `onRendered`, por isso o prazo.
  useEffect(() => {
    redrawFor(MAX_REDRAW_MS);
  }, [photo, stale, redrawFor]);

  useEffect(
    () => () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
    },
    [],
  );

  // Imagem/iniciais desenhadas: alguns quadros extras para o bitmap capturar e para.
  // Se a imagem chegar depois do prazo, isto religa por um instante.
  const onRendered = useCallback(() => redrawFor(RENDERED_GRACE_MS), [redrawFor]);

  return (
    <Marker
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
