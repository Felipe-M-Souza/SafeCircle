import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors } from "../theme/colors";
import { MIN_TOUCH, radius, spacing, toneColors, type Tone } from "../theme/tokens";
import { useTabsLocked } from "../navigation/tab-lock";
import { Icon, type IconName } from "./ui/Icon";

interface OngoingRowProps {
  icon: IconName;
  kind: string;
  status: string;
  tone: Tone;
  detail: string;
  onPress: () => void;
  testID?: string;
}

/**
 * Linha compacta de algo em andamento (trajeto, check-in) na Início: tipo,
 * estado colorido, um detalhe e toque para abrir. As ações (cheguei, estou
 * bem, cancelar) ficam na tela do item e na aba Atividades.
 */
export function OngoingRow({
  icon,
  kind,
  status,
  tone,
  detail,
  onPress,
  testID,
}: OngoingRowProps): React.JSX.Element {
  const { fg, bg } = toneColors[tone];
  // SOS em andamento: navegar desmontaria o painel que acompanha o envio.
  const locked = useTabsLocked();
  return (
    <Pressable
      onPress={onPress}
      disabled={locked}
      accessibilityState={{ disabled: locked }}
      accessibilityRole="button"
      accessibilityLabel={`${kind}: ${status}. ${detail}`}
      testID={testID}
      style={({ pressed }) => [styles.row, { borderColor: fg }, pressed ? styles.pressed : null]}
    >
      <View style={[styles.icon, { backgroundColor: bg }]}>
        <Icon name={icon} size={20} color={fg} />
      </View>
      <View style={styles.text}>
        <Text style={styles.kind}>{kind}</Text>
        <Text style={[styles.status, { color: fg }]}>{status}</Text>
        <Text style={styles.detail} numberOfLines={1}>
          {detail}
        </Text>
      </View>
      <Icon name="chevron" size={16} color={colors.mutedText} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: MIN_TOUCH + 16,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderLeftWidth: 4,
    padding: spacing.md,
  },
  pressed: { backgroundColor: colors.surfaceRaised },
  icon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { flex: 1, gap: 1 },
  kind: { color: colors.mutedText, fontSize: 12, fontWeight: "700", letterSpacing: 0.3 },
  status: { fontSize: 15, fontWeight: "800" },
  detail: { color: colors.primaryText, fontSize: 14 },
});
