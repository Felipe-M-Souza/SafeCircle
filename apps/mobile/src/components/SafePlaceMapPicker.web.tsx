import { StyleSheet, Text, View } from "react-native";
import { strings } from "../i18n/pt-BR";
import { colors } from "../theme/colors";
import type { SafePlaceMapPickerProps } from "./SafePlaceMapPicker";

/** Web (demonstração): sem mapa nativo; o ponto vem de "usar localização atual". */
export function SafePlaceMapPicker(_props: SafePlaceMapPickerProps): React.JSX.Element {
  return (
    <View style={styles.placeholder} testID="safe-place-map-web">
      <Text style={styles.text}>{strings.safePlaces.mapUnavailable}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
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
  text: { color: colors.mutedText, fontSize: 14, textAlign: "center" },
});
