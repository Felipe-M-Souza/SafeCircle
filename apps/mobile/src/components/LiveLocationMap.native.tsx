import { useEffect, useRef, useState } from "react";
import {
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import MapView, { Circle, Marker, Polyline, type Region } from "react-native-maps";
import { strings } from "../i18n/pt-BR";
import type { LiveLocationPoint } from "../lib/api";
import { logMapEvent } from "../lib/map-diagnostics";
import { externalMapUrl, isNativeMapAvailable } from "../lib/maps";
import { colors } from "../theme/colors";
import { AvatarMarker, type MapPerson } from "./AvatarMarker";

interface LiveLocationMapProps {
  latest: LiveLocationPoint | null;
  trail: LiveLocationPoint[];
  stale: boolean;
  /** Pessoa já autorizada nesta tela: marcador com avatar (ADR 0022). */
  person?: MapPerson | null;
  /** Trajeto Seguro 2.0: rota percorrida e início (ver `LiveLocationMap.d.ts`). */
  route?: MapRoute | null;
}

export interface MapRoute {
  segments: Array<Array<{ latitude: number; longitude: number }>>;
  start: { latitude: number; longitude: number } | null;
}

const DEFAULT_DELTA = 0.005;

function regionFor(point: LiveLocationPoint): Region {
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    latitudeDelta: DEFAULT_DELTA,
    longitudeDelta: DEFAULT_DELTA,
  };
}

/** Duração da animação de câmera quando a pessoa está "seguindo" a posição. */
const FOLLOW_ANIMATION_MS = 300;

/**
 * Mapa (react-native-maps) com a posição mais recente, círculo de precisão e
 * trilha recente limitada. Centraliza no primeiro ponto; depois só recentra
 * quando o usuário toca em CENTRALIZAR (não força reposicionamento enquanto
 * ele explora). Sem geocoding reverso, POIs ou dados externos.
 *
 * No Android sem chave do Google Maps o MapView derruba o app (achado em
 * aparelho, 2026-09-16); nesse caso mostra um cartão com a opção de abrir a
 * posição no app de mapas do sistema, sem montar o MapView.
 */
export function LiveLocationMap({
  latest,
  trail,
  stale,
  person = null,
  route = null,
}: LiveLocationMapProps): React.JSX.Element {
  if (!latest) {
    return (
      <View style={styles.placeholder} testID="live-location-map-empty">
        <Text style={styles.placeholderText}>{strings.liveLocation.waitingFirstPoint}</Text>
      </View>
    );
  }

  if (!isNativeMapAvailable()) {
    const url = externalMapUrl(latest.latitude, latest.longitude);
    return (
      <View style={styles.placeholder} testID="live-location-map-unavailable">
        <Text style={styles.placeholderText}>{strings.liveLocation.mapNotConfigured}</Text>
        <Pressable
          style={styles.openButton}
          onPress={() => void Linking.openURL(url)}
          accessibilityRole="button"
          testID="live-location-open-maps"
        >
          <Text style={styles.centerText}>{strings.liveLocation.openInMaps}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <NativeMapHost latest={latest} trail={trail} stale={stale} person={person} route={route} />
  );
}

/** Sem `onMapLoaded` (tiles desenhados) nesse prazo, o mapa é considerado vazio. */
export const MAP_LOAD_TIMEOUT_MS = 8_000;
/** Remontagens automáticas por tentativa (depois disso: cartão de fallback). */
export const MAX_AUTO_REMOUNTS = 1;

interface NativeMapProps {
  latest: LiveLocationPoint;
  trail: LiveLocationPoint[];
  stale: boolean;
  person: MapPerson | null;
  route: MapRoute | null;
}

/**
 * Hospeda o MapView nativo com um ciclo de vida verificável (RC, 2026-12-16).
 *
 * Achado em aparelho: com o 1º ponto já na tela ("Última atualização",
 * "Precisão"), a área do mapa fica vazia; sair e voltar (= criar o MapView de
 * novo) faz o mapa aparecer. O PR #52 garantiu a câmera depois do
 * `onMapReady`, e não bastou: `onMapReady` só diz que o objeto GoogleMap
 * existe, não que algo foi desenhado. Por isso:
 *
 * 1. **Gate de layout** — o MapView só nasce quando o contêiner já tem largura
 *    e altura reais (`onLayout`). No Fabric, um mapa criado com tamanho 0 guarda
 *    a região para "quando houver layout" (`boundsToMove`), mas esse ajuste só é
 *    aplicado por `updateExtraData`, que o Fabric nunca chama.
 * 2. **Prova de desenho** — espera `onMapLoaded` (tiles renderizados). Se não
 *    vier em {@link MAP_LOAD_TIMEOUT_MS}, faz UMA remontagem controlada — o
 *    mesmo que "sair e voltar" fazia, sem a pessoa precisar navegar.
 * 3. **Fallback honesto** — se ainda assim não desenhar, mostra "Não foi
 *    possível carregar o mapa." com "Abrir no app de mapas" e "Tentar
 *    novamente". Nada de loop: novas tentativas só por toque.
 *
 * A remontagem nunca depende da coordenada (sem `key` por posição) e pontos
 * novos só movem a câmera do mesmo MapView.
 */
/**
 * `onMapLoaded` (tiles desenhados) só existe com o provedor Google: Android
 * sempre; no iOS o app usa Apple Maps, que nunca dispara esse evento
 * (react-native-maps 1.27.2, `MapView.tsx`: "iOS: Google Maps only"). Sem o
 * sinal, o watchdog transformaria um mapa bom em falha — no iOS ele fica
 * desligado e vale o `onMapReady`.
 */
export function supportsTileLoadedSignal(): boolean {
  return Platform.OS === "android";
}

function NativeMapHost({ latest, trail, stale, person, route }: NativeMapProps): React.JSX.Element {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const autoRemountsRef = useRef(0);
  const mountedAtRef = useRef(0);
  const hasSize = size !== null;
  const watchdogEnabled = supportsTileLoadedSignal();

  // Watchdog: sem `onMapLoaded` no prazo → 1 remontagem; depois, fallback.
  useEffect(() => {
    if (!watchdogEnabled || !hasSize || loaded || failed) return;
    const timer = setTimeout(() => {
      if (autoRemountsRef.current < MAX_AUTO_REMOUNTS) {
        autoRemountsRef.current += 1;
        logMapEvent("map_remount", { generation: generation + 1, reason: "load_timeout" });
        setGeneration((value) => value + 1);
      } else {
        logMapEvent("map_fallback", { generation, reason: "load_timeout" });
        setFailed(true);
      }
    }, MAP_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [watchdogEnabled, hasSize, loaded, failed, generation]);

  const onContainerLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) {
      if (!size || size.width !== width || size.height !== height) {
        logMapEvent("map_layout", {
          generation,
          width: Math.round(width),
          height: Math.round(height),
        });
        setSize({ width, height });
      }
    }
  };

  const retry = () => {
    logMapEvent("map_retry", { generation: generation + 1, reason: "user_retry" });
    autoRemountsRef.current = 0;
    setLoaded(false);
    setFailed(false);
    setGeneration((value) => value + 1);
  };

  if (failed) {
    const url = externalMapUrl(latest.latitude, latest.longitude);
    return (
      <View style={styles.placeholder} testID="live-location-map-failed">
        <Text style={styles.placeholderText}>{strings.liveLocation.mapLoadFailed}</Text>
        <Pressable
          style={styles.openButton}
          onPress={() => void Linking.openURL(url)}
          accessibilityRole="button"
          testID="live-location-open-maps"
        >
          <Text style={styles.centerText}>{strings.liveLocation.openInMaps}</Text>
        </Pressable>
        <Pressable
          style={styles.openButton}
          onPress={retry}
          accessibilityRole="button"
          testID="live-location-map-retry"
        >
          <Text style={styles.centerText}>{strings.liveLocation.mapRetry}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View
      style={styles.container}
      onLayout={onContainerLayout}
      testID="live-location-map-container"
    >
      {hasSize ? (
        <NativeMap
          key={generation}
          latest={latest}
          trail={trail}
          stale={stale}
          person={person}
          route={route}
          onMounted={() => {
            mountedAtRef.current = Date.now();
            logMapEvent("map_mounted", { generation });
          }}
          onReady={() =>
            logMapEvent("map_ready", { generation, elapsedMs: Date.now() - mountedAtRef.current })
          }
          onLoaded={() => {
            logMapEvent("map_loaded", { generation, elapsedMs: Date.now() - mountedAtRef.current });
            setLoaded(true);
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * O MapView em si (uma instância por "geração"). A câmera só é aplicada depois
 * de `onMapReady` (no Android, comando antes disso é descartado); pontos novos
 * movem a câmera sem remontar.
 */
function NativeMap({
  latest,
  trail,
  stale,
  person,
  route,
  onMounted,
  onReady,
  onLoaded,
}: NativeMapProps & {
  onMounted: () => void;
  onReady: () => void;
  onLoaded: () => void;
}): React.JSX.Element {
  const mapRef = useRef<MapView | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [following, setFollowing] = useState(true);
  const centeredOnceRef = useRef(false);
  const onMountedRef = useRef(onMounted);

  useEffect(() => {
    onMountedRef.current();
  }, []);

  useEffect(() => {
    // Antes do onMapReady qualquer comando de câmera seria perdido no Android.
    if (!mapReady) return;
    if (!centeredOnceRef.current) {
      // 1ª centralização: imediata, sem animação.
      centeredOnceRef.current = true;
      mapRef.current?.animateToRegion(regionFor(latest), 0);
      return;
    }
    if (following) {
      mapRef.current?.animateToRegion(regionFor(latest), FOLLOW_ANIMATION_MS);
    }
  }, [latest, following, mapReady]);

  return (
    <>
      <MapView
        ref={mapRef}
        style={styles.map}
        testID="live-location-map"
        initialRegion={regionFor(latest)}
        onMapReady={() => {
          setMapReady(true);
          onReady();
        }}
        onMapLoaded={() => onLoaded()}
        onPanDrag={() => setFollowing(false)}
        showsPointsOfInterests={false}
        showsBuildings={false}
        toolbarEnabled={false}
      >
        {route
          ? route.segments.map((segment, index) =>
              segment.length > 1 ? (
                <Polyline
                  // Trechos sem dados entre si NUNCA são ligados (sem caminho inventado).
                  key={`route-${index}`}
                  testID={`live-location-route-${index}`}
                  coordinates={segment}
                  strokeColor={colors.primary}
                  strokeWidth={4}
                  lineCap="round"
                  lineJoin="round"
                />
              ) : null,
            )
          : null}
        {route?.start ? (
          <Circle
            testID="live-location-route-start"
            center={route.start}
            radius={12}
            strokeColor={colors.onAccent}
            strokeWidth={2}
            fillColor={colors.success}
            zIndex={2}
          />
        ) : null}
        {/* Com a rota do servidor (filtrada e em trechos), a trilha crua dos
            últimos 15 min NÃO é desenhada: ela religaria saltos e interrupções
            que a rota removeu (Codex P2). Só aparece como alternativa. */}
        {trail.length > 1 && !(route && route.segments.length > 0) ? (
          <Polyline
            testID="live-location-trail"
            coordinates={trail.map((point) => ({
              latitude: point.latitude,
              longitude: point.longitude,
            }))}
            strokeColor={colors.primary}
            strokeWidth={3}
          />
        ) : null}
        {latest.accuracy !== null && latest.accuracy > 0 ? (
          <Circle
            center={{ latitude: latest.latitude, longitude: latest.longitude }}
            radius={latest.accuracy}
            strokeColor={stale ? colors.mutedText : colors.primary}
            fillColor={stale ? "rgba(148,163,184,0.15)" : "rgba(59,130,246,0.15)"}
          />
        ) : null}
        {person ? (
          // Mesmo `key` a cada ponto novo: o marcador só se move (ADR 0022).
          <AvatarMarker
            key={person.userId}
            person={person}
            latitude={latest.latitude}
            longitude={latest.longitude}
            stale={stale}
          />
        ) : (
          <Marker
            testID="live-location-marker"
            coordinate={{ latitude: latest.latitude, longitude: latest.longitude }}
            pinColor={stale ? "gray" : "red"}
          />
        )}
      </MapView>
      {!following ? (
        <Pressable
          style={styles.centerButton}
          onPress={() => setFollowing(true)}
          accessibilityRole="button"
          testID="live-location-center"
        >
          <Text style={styles.centerText}>{strings.liveLocation.center}</Text>
        </Pressable>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  container: { height: 320, borderRadius: 16, overflow: "hidden" },
  map: { flex: 1 },
  placeholder: {
    height: 120,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  placeholderText: { color: colors.mutedText, fontSize: 14, textAlign: "center" },
  openButton: {
    marginTop: 12,
    backgroundColor: colors.surface,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  centerButton: {
    position: "absolute",
    right: 12,
    bottom: 12,
    backgroundColor: colors.surface,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  centerText: { color: colors.primaryText, fontWeight: "800", fontSize: 12 },
});
