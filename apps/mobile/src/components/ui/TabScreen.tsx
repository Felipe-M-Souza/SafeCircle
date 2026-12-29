import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { colors } from "../../theme/colors";
import { spacing, typography } from "../../theme/tokens";

interface TabScreenProps {
  title: string;
  subtitle?: string;
  /** Substitui o título padrão (ex.: saudação com avatar na Início). */
  header?: React.ReactNode;
  headerRight?: React.ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  testID?: string;
  children: React.ReactNode;
}

/**
 * Layout das telas-raiz das abas (design system v2): título grande, sem
 * "Voltar" (o Voltar do Android leva à Início) e conteúdo rolável com
 * espaçamento padrão. A área segura já é aplicada na raiz do app.
 */
export function TabScreen({
  title,
  subtitle,
  header,
  headerRight,
  onRefresh,
  refreshing = false,
  testID,
  children,
}: TabScreenProps): React.JSX.Element {
  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      testID={testID}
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
      {header ?? (
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text style={typography.display} accessibilityRole="header">
              {title}
            </Text>
            {subtitle ? <Text style={typography.bodyMuted}>{subtitle}</Text> : null}
          </View>
          {headerRight ?? null}
        </View>
      )}
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  content: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl,
    paddingBottom: spacing.xxxl,
    // Conteúdo cresce e rola (achado em aparelho 2026-09-16: sem rolagem,
    // o que ficava abaixo da dobra era cortado).
    flexGrow: 1,
    gap: spacing.lg,
    width: "100%",
    maxWidth: 560,
    alignSelf: "center",
  },
  header: { flexDirection: "row", alignItems: "flex-start", gap: spacing.md },
  headerText: { flex: 1, gap: spacing.xs },
});
