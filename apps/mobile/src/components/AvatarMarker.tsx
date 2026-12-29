import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Marker, type MapMarker } from "react-native-maps";
import { colors } from "../theme/colors";
import { Avatar } from "./Avatar";
import { useProfilePhoto } from "../profile-photo/useProfilePhoto";
import { isAvailable as nativeMarkerAvailable } from "../../modules/avatar-marker";
import { AVATAR_TEXT_COLOR, avatarColorFor, initialsOf } from "../profile-photo/initials";
import {
  markerBitmapCache,
  photoFingerprint,
  type MarkerBitmapCache,
} from "../profile-photo/marker-bitmap-cache";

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
/** Margem transparente em volta do círculo (largura do antigo `wrapper`). */
const PADDING = 2;

/**
 * Marcador circular com a foto (ou iniciais) da pessoa (ADR 0022).
 *
 * **Android com o módulo nativo** (missão 05.03): o marcador é um PNG desenhado
 * direto em bitmap ({@link BitmapAvatarMarker}). **Sem o módulo** (iOS, web,
 * testes, build antigo) ou se o desenho nativo falhar: o marcador desenhado
 * por views ({@link ViewAvatarMarker}), como antes.
 */
export const AvatarMarker = memo(function AvatarMarker(
  props: AvatarMarkerProps & { cache?: MarkerBitmapCache },
): React.JSX.Element {
  const [nativeFailed, setNativeFailed] = useState(false);
  if (nativeMarkerAvailable() && !nativeFailed) {
    return <BitmapAvatarMarker {...props} onFailure={() => setNativeFailed(true)} />;
  }
  return <ViewAvatarMarker {...props} />;
});

/**
 * Marcador como BITMAP pronto (prop `image` do `Marker`, sem filhos).
 *
 * Por que (react-native-maps 1.27.2, `MapMarker.java`): com filhos, o ícone é
 * uma CAPTURA da view (`createDrawable`), refeita só enquanto um contador de
 * quadros está ativo — a foto decodifica depois e o S26 continuava mostrando
 * só o anel, mesmo com `redraw()` (PRs #89 e #90). Com `image`, a biblioteca
 * decodifica o PNG e chama `BitmapDescriptorFactory.fromBitmap` direto: não
 * existe captura nem corrida com o desenho da foto.
 *
 * - O PNG é desenhado no tamanho em PIXELS da tela (dp × densidade), com
 *   fundo transparente, borda de estado e a foto em corte central — ou as
 *   iniciais sobre a cor da pessoa.
 * - Pontos novos de GPS só mudam a coordenada do MESMO marcador; o desenho
 *   sai do cache (nada é baixado nem redesenhado).
 * - Foto trocada/removida/revogada: o PNG antigo some da tela NA HORA (o
 *   marcador fica invisível até o novo ficar pronto, nunca mostra a foto
 *   antiga) e sai da memória.
 */
function BitmapAvatarMarker({
  person,
  latitude,
  longitude,
  stale,
  testID = "live-location-marker",
  cache = markerBitmapCache,
  onFailure,
}: AvatarMarkerProps & {
  cache?: MarkerBitmapCache;
  onFailure: () => void;
}): React.JSX.Element {
  const photo = useProfilePhoto(person.userId);
  const borderColor = stale ? colors.mutedText : colors.danger;
  const photoKey = photoFingerprint(photo);
  const options = useMemo(
    () => ({
      photo,
      initials: initialsOf(person.name),
      sizeDp: AVATAR_MARKER_SIZE,
      borderDp: BORDER,
      paddingDp: PADDING,
      borderColor,
      fillColor: avatarColorFor(person.userId),
      textColor: AVATAR_TEXT_COLOR,
    }),
    [photo, person.name, person.userId, borderColor],
  );
  const [shown, setShown] = useState<{ uri: string; photoKey: string } | null>(null);
  const onFailureRef = useRef(onFailure);
  onFailureRef.current = onFailure;

  // Nunca mostrar um PNG de outra foto (trocada, removida ou sem acesso).
  const visible = shown !== null && shown.photoKey === photoKey ? shown : null;

  useEffect(() => {
    let active = true;
    cache.retainPhoto(person.userId, photo);
    cache.get(person.userId, options).then(
      (uri) => {
        if (active) setShown({ uri, photoKey });
      },
      () => {
        if (active) onFailureRef.current();
      },
    );
    return () => {
      active = false;
    };
  }, [cache, options, person.userId, photo, photoKey]);

  return (
    <Marker
      testID={testID}
      coordinate={{ latitude, longitude }}
      anchor={{ x: 0.5, y: 0.5 }}
      title={person.name}
      image={visible ? { uri: visible.uri } : undefined}
      opacity={visible ? 1 : 0}
      tracksViewChanges={false}
    />
  );
}

/**
 * Marcador desenhado por VIEWS (fallback sem o módulo nativo).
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
function ViewAvatarMarker({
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
}

const styles = StyleSheet.create({
  wrapper: {
    width: AVATAR_MARKER_SIZE + 4,
    height: AVATAR_MARKER_SIZE + 4,
    alignItems: "center",
    justifyContent: "center",
  },
});
