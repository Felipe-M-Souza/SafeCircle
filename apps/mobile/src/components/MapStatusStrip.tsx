import { StyleSheet, View } from "react-native";
import { spacing, type Tone } from "../theme/tokens";
import { StatusPill } from "./ui/primitives";

interface MapStatusStripProps {
  /** Estado do compartilhamento (ao vivo, desatualizado, encerrado…). */
  status?: { label: string; tone: Tone } | null;
  /** "Última atualização há …" — em vermelho quando desatualizada. */
  lastUpdate?: string | null;
  stale?: boolean;
  /** "Precisão aproximada: … m". */
  accuracy?: string | null;
}

/**
 * Indicadores compactos do mapa (design system v2): estado, última
 * atualização e precisão como pílulas, logo abaixo do mapa. Mesmos textos de
 * antes — só a apresentação mudou; nada é calculado aqui.
 */
export function MapStatusStrip({
  status,
  lastUpdate,
  stale = false,
  accuracy,
}: MapStatusStripProps): React.JSX.Element | null {
  if (!status && !lastUpdate && !accuracy) return null;
  return (
    <View style={styles.strip} testID="map-status-strip">
      {status ? <StatusPill label={status.label} tone={status.tone} testID="map-status" /> : null}
      {lastUpdate ? (
        <StatusPill
          label={lastUpdate}
          tone={stale ? "danger" : "neutral"}
          testID="map-last-update"
        />
      ) : null}
      {accuracy ? <StatusPill label={accuracy} tone="info" testID="map-accuracy" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
});
