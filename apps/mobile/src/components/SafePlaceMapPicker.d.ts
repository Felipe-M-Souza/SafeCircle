export interface MapPoint {
  latitude: number;
  longitude: number;
}

export interface SafePlaceMapPickerProps {
  /** Ponto escolhido; `null` enquanto a pessoa não escolheu (nunca 0,0 inventado). */
  point: MapPoint | null;
  radiusMeters: number;
  onSelect: (point: MapPoint) => void;
  /** Incrementar para recentrar a câmera no ponto (ex.: "usar localização atual"). */
  focusRequest: number;
}

/**
 * Seletor do ponto de um Local Seguro. Implementações por plataforma:
 * `SafePlaceMapPicker.native.tsx` (react-native-maps) e
 * `SafePlaceMapPicker.web.tsx` (sem mapa: só "usar localização atual").
 */
export function SafePlaceMapPicker(props: SafePlaceMapPickerProps): React.JSX.Element;
