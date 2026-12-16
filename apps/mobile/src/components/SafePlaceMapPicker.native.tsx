import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import MapView, { Circle, Marker, type MapPressEvent, type Region } from "react-native-maps";
import { strings } from "../i18n/pt-BR";
import { isNativeMapAvailable } from "../lib/maps";
import { colors } from "../theme/colors";
import type { MapPoint, SafePlaceMapPickerProps } from "./SafePlaceMapPicker";

/** ~111 km por grau de latitude: enquadra o círculo com folga. */
const METERS_PER_DEGREE = 111_000;
const MIN_DELTA = 0.004;

export function regionForArea(point: MapPoint, radiusMeters: number): Region {
  const delta = Math.max(MIN_DELTA, (radiusMeters * 4) / METERS_PER_DEGREE);
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    latitudeDelta: delta,
    longitudeDelta: delta,
  };
}

function isValidPoint(point: MapPoint | undefined): point is MapPoint {
  return (
    !!point &&
    Number.isFinite(point.latitude) &&
    Number.isFinite(point.longitude) &&
    Math.abs(point.latitude) <= 90 &&
    Math.abs(point.longitude) <= 180
  );
}

/**
 * Mapa para escolher o ponto de um Local Seguro: toque define o ponto; o
 * círculo mostra o raio da área de chegada. Sem geocoding, POIs ou serviço
 * externo; as coordenadas nunca são exibidas como texto.
 *
 * Mesmos cuidados do mapa ao vivo (RC 2026-12-16): o MapView só nasce com o
 * contêiner já medido (no Fabric, um mapa criado com tamanho 0 perde a
 * região inicial) e a câmera só é movida depois de `onMapReady` (no Android,
 * comando antes disso é descartado). Sem chave do Google Maps no Android o
 * MapView derrubaria o app: mostra um aviso e a pessoa usa a localização atual.
 */
export function SafePlaceMapPicker({
  point,
  radiusMeters,
  onSelect,
  focusRequest,
}: SafePlaceMapPickerProps): React.JSX.Element {
  const [hasSize, setHasSize] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const mapRef = useRef<MapView | null>(null);
  const pointRef = useRef(point);
  pointRef.current = point;
  const radiusRef = useRef(radiusMeters);
  radiusRef.current = radiusMeters;

  // Recentraliza só quando pedido (localização atual / carga do local), nunca
  // a cada toque: a pessoa pode estar explorando o mapa.
  useEffect(() => {
    const target = pointRef.current;
    if (!mapReady || !target) return;
    mapRef.current?.animateToRegion(regionForArea(target, radiusRef.current), 0);
  }, [focusRequest, mapReady]);

  if (!isNativeMapAvailable()) {
    return (
      <View style={styles.placeholder} testID="safe-place-map-unavailable">
        <Text style={styles.placeholderText}>{strings.safePlaces.mapUnavailable}</Text>
      </View>
    );
  }

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0 && !hasSize) setHasSize(true);
  };

  const onPress = (event: MapPressEvent) => {
    const coordinate = event.nativeEvent?.coordinate;
    if (isValidPoint(coordinate)) {
      onSelect({ latitude: coordinate.latitude, longitude: coordinate.longitude });
    }
  };

  return (
    <View style={styles.container} onLayout={onLayout} testID="safe-place-map-container">
      {hasSize ? (
        <MapView
          ref={mapRef}
          style={styles.map}
          testID="safe-place-map"
          initialRegion={point ? regionForArea(point, radiusMeters) : undefined}
          onMapReady={() => setMapReady(true)}
          onPress={onPress}
          showsPointsOfInterests={false}
          showsBuildings={false}
          toolbarEnabled={false}
        >
          {point ? (
            <>
              <Circle
                testID="safe-place-radius-circle"
                center={point}
                radius={radiusMeters}
                strokeColor={colors.primary}
                fillColor="rgba(59,130,246,0.15)"
              />
              <Marker testID="safe-place-marker" coordinate={point} />
            </>
          ) : null}
        </MapView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    height: 260,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.border,
  },
  map: { flex: 1 },
  placeholder: {
    minHeight: 120,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  placeholderText: { color: colors.mutedText, fontSize: 14, textAlign: "center" },
});
