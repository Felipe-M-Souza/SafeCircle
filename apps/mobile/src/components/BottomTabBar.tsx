import { Pressable, StyleSheet, Text, View } from "react-native";
import { strings } from "../i18n/pt-BR";
import { TAB_ROOTS, type TabRoot } from "../navigation/types";
import { colors } from "../theme/colors";
import { MIN_TOUCH, radius } from "../theme/tokens";
import { Icon, type IconName } from "./ui/Icon";
import { Badge } from "./ui/primitives";

const ICONS: Record<TabRoot, IconName> = {
  home: "home",
  groups: "groups",
  sos: "sos",
  activities: "activity",
  profile: "profile",
};

interface BottomTabBarProps {
  active: TabRoot;
  onSelect: (tab: TabRoot) => void;
  /** Convites pendentes (contador na aba Grupos). */
  pendingInvitations?: number;
  /** Trava a troca de aba (ex.: alerta sendo enviado). */
  disabled?: boolean;
}

/**
 * Barra de navegação inferior fixa com cinco destinos (design system v2).
 *
 * A aba SOS tem destaque visual central, mas é só NAVEGAÇÃO: tocar nela abre
 * a Central de SOS e nunca cria um alerta — o pedido de ajuda continua
 * exigindo pressionar e segurar o botão (proteção contra toque acidental).
 */
export function BottomTabBar({
  active,
  onSelect,
  pendingInvitations = 0,
  disabled = false,
}: BottomTabBarProps): React.JSX.Element {
  const t = strings.tabs;
  return (
    <View style={styles.bar} accessibilityRole="tablist" accessibilityLabel={t.navigationLabel}>
      {TAB_ROOTS.map((tab) => {
        const selected = tab === active;
        const isSos = tab === "sos";
        const color = selected ? colors.primaryText : colors.mutedText;
        const badge = tab === "groups" ? pendingInvitations : 0;
        return (
          <Pressable
            key={tab}
            testID={`tab-${tab}`}
            accessibilityRole="tab"
            accessibilityLabel={badge > 0 ? `${t[tab]}, ${badge}` : t[tab]}
            accessibilityHint={isSos ? t.sosHint : undefined}
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onSelect(tab)}
            style={styles.item}
            hitSlop={4}
          >
            {isSos ? (
              <View style={[styles.sosCircle, selected ? styles.sosCircleSelected : null]}>
                <Icon name="sos" size={30} color={colors.onAccent} />
              </View>
            ) : (
              <View style={styles.iconWrap}>
                <Icon name={ICONS[tab]} size={24} color={selected ? colors.primary : color} />
                {badge > 0 ? (
                  <View style={styles.badge}>
                    <Badge count={badge} testID="tab-groups-badge" />
                  </View>
                ) : null}
              </View>
            )}
            <Text
              style={[styles.label, { color }, selected ? styles.labelSelected : null]}
              numberOfLines={1}
            >
              {t[tab]}
            </Text>
            {selected && !isSos ? <View style={styles.indicator} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "flex-end",
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 6,
    paddingBottom: 6,
  },
  item: {
    flex: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    minHeight: MIN_TOUCH + 6,
    gap: 3,
  },
  iconWrap: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: -6, right: -12 },
  label: { fontSize: 11, fontWeight: "600" },
  labelSelected: { fontWeight: "800" },
  indicator: {
    position: "absolute",
    top: -6,
    width: 24,
    height: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  sosCircle: {
    width: 56,
    height: 56,
    marginTop: -22,
    borderRadius: 28,
    backgroundColor: colors.sos,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 4,
    borderColor: colors.background,
    elevation: 6,
    shadowColor: colors.sos,
    shadowOpacity: 0.4,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  sosCircleSelected: { backgroundColor: colors.sosPressed },
});
