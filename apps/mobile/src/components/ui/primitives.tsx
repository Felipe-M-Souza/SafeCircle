import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { colors } from "../../theme/colors";
import { MIN_TOUCH, radius, spacing, toneColors, typography, type Tone } from "../../theme/tokens";
import { Icon, type IconName } from "./Icon";

/** Cartão padrão (design system v2). */
export function Card({
  children,
  style,
  testID,
  tone,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** Borda colorida para estados críticos (ex.: alerta ativo). */
  tone?: Tone;
}): React.JSX.Element {
  return (
    <View
      style={[styles.card, tone ? { borderColor: toneColors[tone].fg } : null, style]}
      testID={testID}
    >
      {children}
    </View>
  );
}

/** Título de seção em caixa alta discreta. */
export function SectionHeader({
  title,
  action,
}: {
  title: string;
  action?: React.ReactNode;
}): React.JSX.Element {
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title.toUpperCase()}
      </Text>
      {action ?? null}
    </View>
  );
}

/** Contador numérico (convites pendentes etc.). */
export function Badge({
  count,
  testID,
}: {
  count: number;
  testID?: string;
}): React.JSX.Element | null {
  if (count <= 0) return null;
  return (
    <View style={styles.badge} testID={testID}>
      <Text style={styles.badgeText} allowFontScaling={false}>
        {count > 99 ? "99+" : count}
      </Text>
    </View>
  );
}

/** Pílula de estado compacta (ícone de cor + texto curto). */
export function StatusPill({
  label,
  tone = "neutral",
  testID,
}: {
  label: string;
  tone?: Tone;
  testID?: string;
}): React.JSX.Element {
  const { fg, bg } = toneColors[tone];
  return (
    <View style={[styles.pill, { backgroundColor: bg }]} testID={testID}>
      <View style={[styles.dot, { backgroundColor: fg }]} />
      <Text style={[styles.pillText, { color: fg }]}>{label}</Text>
    </View>
  );
}

interface ListRowProps {
  label: string;
  description?: string;
  icon?: IconName;
  onPress: () => void;
  badge?: number;
  destructive?: boolean;
  disabled?: boolean;
  loading?: boolean;
  testID?: string;
  accessibilityHint?: string;
  /** Sem seta (ações como "Sair"). */
  hideChevron?: boolean;
}

/** Linha de lista tocável: ícone, rótulo, descrição opcional, contador e seta. */
export function ListRow({
  label,
  description,
  icon,
  onPress,
  badge = 0,
  destructive = false,
  disabled = false,
  loading = false,
  testID,
  accessibilityHint,
  hideChevron = false,
}: ListRowProps): React.JSX.Element {
  const fg = destructive ? colors.danger : colors.primaryText;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={badge > 0 ? `${label}, ${badge}` : label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || loading }}
      testID={testID}
      style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
    >
      {icon ? (
        <View style={[styles.rowIcon, destructive ? styles.rowIconDanger : null]}>
          <Icon name={icon} size={20} color={destructive ? colors.danger : colors.info} />
        </View>
      ) : null}
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, { color: fg }]}>{label}</Text>
        {description ? <Text style={styles.rowDescription}>{description}</Text> : null}
      </View>
      <Badge count={badge} />
      {loading ? (
        <ActivityIndicator color={colors.mutedText} />
      ) : hideChevron ? null : (
        <Icon name="chevron" size={16} color={colors.mutedText} />
      )}
    </Pressable>
  );
}

/** Grupo de linhas dentro de um cartão, com separadores. */
export function ListGroup({ children }: { children: React.ReactNode }): React.JSX.Element {
  const items = (Array.isArray(children) ? children : [children]).filter(Boolean);
  return (
    <View style={styles.listGroup}>
      {items.map((child, index) => (
        <View key={index}>
          {index > 0 ? <View style={styles.separator} /> : null}
          {child}
        </View>
      ))}
    </View>
  );
}

/** Estado vazio padrão: texto curto e uma ação opcional. */
export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: React.ReactNode;
}): React.JSX.Element {
  return (
    <View style={styles.empty}>
      <Text style={typography.heading}>{title}</Text>
      {body ? <Text style={[typography.bodyMuted, styles.emptyBody]}>{body}</Text> : null}
      {action ?? null}
    </View>
  );
}

/** Mensagem de erro padrão (anunciada pelo leitor de tela). */
export function ErrorText({ message }: { message: string | null }): React.JSX.Element | null {
  if (!message) return null;
  return (
    <Text style={styles.error} accessibilityRole="alert">
      {message}
    </Text>
  );
}

/**
 * Seção expansível para informações complementares. Fechada por padrão; o
 * leitor de tela ouve "expandido/recolhido". Nunca use para avisos de
 * segurança — esses ficam sempre visíveis.
 */
export function Collapsible({
  title,
  children,
  testID,
  initiallyOpen = false,
}: {
  title: string;
  children: React.ReactNode;
  testID?: string;
  initiallyOpen?: boolean;
}): React.JSX.Element {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <View>
      <Pressable
        onPress={() => setOpen((value) => !value)}
        style={styles.collapsibleHeader}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={title}
        testID={testID}
      >
        <Text style={styles.collapsibleTitle}>{title}</Text>
        <View style={open ? styles.chevronOpen : styles.chevronClosed}>
          <Icon name="chevron" size={16} color={colors.mutedText} />
        </View>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

const styles = StyleSheet.create({
  collapsibleHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: MIN_TOUCH,
  },
  collapsibleTitle: { color: colors.primary, fontSize: 14, fontWeight: "700" },
  chevronClosed: { transform: [{ rotate: "90deg" }] },
  chevronOpen: { transform: [{ rotate: "-90deg" }] },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.md,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: spacing.sm,
  },
  sectionTitle: typography.label,
  badge: {
    backgroundColor: colors.sos,
    borderRadius: radius.pill,
    minWidth: 20,
    height: 20,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { color: colors.onAccent, fontSize: 12, fontWeight: "800" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  pillText: { fontSize: 13, fontWeight: "700" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: MIN_TOUCH + 8,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  rowPressed: { backgroundColor: colors.surfaceRaised },
  rowIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: colors.infoSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  rowIconDanger: { backgroundColor: colors.dangerSoft },
  rowText: { flex: 1, gap: 2 },
  rowLabel: { fontSize: 16, fontWeight: "600" },
  rowDescription: typography.caption,
  listGroup: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
  },
  separator: { height: 1, backgroundColor: colors.border, marginLeft: 64 },
  empty: { alignItems: "flex-start", gap: spacing.sm, paddingVertical: spacing.md },
  emptyBody: { marginBottom: spacing.xs },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
});
