import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { colors } from "../theme/colors";
import { strings } from "../i18n/pt-BR";
import { KeyboardAwareScrollView } from "./KeyboardAwareScrollView";

interface ScreenProps {
  title: string;
  onBack?: () => void;
  headerRight?: React.ReactNode;
  /** Quando informado, habilita "puxar para atualizar". */
  onRefresh?: () => void;
  refreshing?: boolean;
  /**
   * Telas com campos perto do fim: reserva o espaço do teclado e mantém o
   * campo focado visível. Opcional, para não mudar as outras telas.
   */
  avoidKeyboard?: boolean;
  children: React.ReactNode;
}

export function Screen({
  title,
  onBack,
  headerRight,
  onRefresh,
  refreshing = false,
  avoidKeyboard = false,
  children,
}: ScreenProps): React.JSX.Element {
  const Scroll = avoidKeyboard ? KeyboardAwareScrollView : ScrollView;
  return (
    <View style={styles.root}>
      <View style={styles.header}>
        {onBack ? (
          <Pressable onPress={onBack} accessibilityRole="button" hitSlop={8}>
            <Text style={styles.back}>‹ {strings.groups.back}</Text>
          </Pressable>
        ) : (
          <View />
        )}
        {headerRight ?? <View />}
      </View>
      <Scroll
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={colors.primary}
            />
          ) : undefined
        }
      >
        <Text style={styles.title}>{title}</Text>
        {children}
      </Scroll>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 8,
    minHeight: 40,
  },
  back: { color: colors.primary, fontSize: 16, fontWeight: "600" },
  scroll: { padding: 20, gap: 16 },
  title: { color: colors.primaryText, fontSize: 26, fontWeight: "800" },
});
