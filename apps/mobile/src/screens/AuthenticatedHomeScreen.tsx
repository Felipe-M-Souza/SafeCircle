import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Avatar } from "../components/Avatar";
import { BrandLogo } from "../components/BrandLogo";
import { useTabsLocked } from "../navigation/tab-lock";
import { useAuth } from "../auth/AuthContext";
import { CheckinsHomeSection } from "../components/CheckinsHomeSection";
import { JourneysHomeSection } from "../components/JourneysHomeSection";
import { NotificationsCard } from "../components/NotificationsCard";
import { SosPanel } from "../components/SosPanel";
import { Icon, type IconName } from "../components/ui/Icon";
import { SectionHeader } from "../components/ui/primitives";
import { TabScreen } from "../components/ui/TabScreen";
import { strings } from "../i18n/pt-BR";
import { colors } from "../theme/colors";
import { MIN_TOUCH, radius, spacing, typography } from "../theme/tokens";
import type { Nav } from "../navigation/types";

/**
 * Início (design system v2): saudação, prontidão das notificações, SOS em
 * destaque, atalhos de Trajeto Seguro e Check-in e o que está em andamento.
 *
 * Grupos, convites, perfil, preferências e conta saíram daqui para as abas
 * (Grupos, Perfil). O SOS é o MESMO painel da Central de SOS (`SosPanel`):
 * as regras de acionamento não mudaram.
 */
export function AuthenticatedHomeScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { user } = useAuth();
  const t = strings.homeV2;
  const firstName = (user?.name ?? "").trim().split(/\s+/)[0] ?? "";
  // `null` até a primeira leitura: o estado vazio só aparece com certeza.
  const [hasJourney, setHasJourney] = useState<boolean | null>(null);
  const [hasCheckin, setHasCheckin] = useState<boolean | null>(null);
  // Enquanto o SOS é enviado (ou o discreto conta), nada aqui navega: sair da
  // Início desmontaria o SosPanel e perderia o erro/nova tentativa do envio.
  const locked = useTabsLocked();

  const greeting = (
    <Pressable
      style={styles.greetingRow}
      onPress={() => nav.navigate({ name: "profile" })}
      disabled={locked}
      accessibilityState={{ disabled: locked }}
      accessibilityRole="button"
      accessibilityHint={strings.authenticatedHome.myProfile}
      testID="home-profile-avatar"
    >
      <Avatar userId={user?.id} name={user?.name ?? ""} size={48} />
      <View style={styles.greetingText}>
        <Text style={typography.title} numberOfLines={1}>
          {strings.authenticatedHome.greeting(firstName)}
        </Text>
        <Text style={typography.bodyMuted}>{strings.authenticatedHome.subtitle}</Text>
      </View>
    </Pressable>
  );

  const header = (
    <View style={styles.headerRow}>
      {greeting}
      <BrandLogo width={104} style={styles.brand} />
    </View>
  );

  return (
    <TabScreen title={strings.tabs.home} header={header} testID="home-scroll">
      <NotificationsCard compact />

      <SosPanel nav={nav} />

      <SectionHeader title={t.quickActions} />
      <View style={styles.quickRow}>
        <QuickAction
          icon="route"
          label={t.newJourney}
          hint={t.newJourneyHint}
          onPress={() => nav.navigate({ name: "newJourney" })}
          disabled={locked}
          testID="home-quick-journey"
        />
        <QuickAction
          icon="check"
          label={t.newCheckin}
          hint={t.newCheckinHint}
          onPress={() => nav.navigate({ name: "newCheckin" })}
          disabled={locked}
          testID="home-quick-checkin"
        />
      </View>

      <SectionHeader
        title={t.ongoing}
        action={
          <Pressable
            onPress={() => nav.navigate({ name: "activities" })}
            disabled={locked}
            accessibilityState={{ disabled: locked }}
            accessibilityRole="button"
            hitSlop={10}
            testID="home-see-activities"
          >
            <Text style={styles.link}>{t.seeAll}</Text>
          </Pressable>
        }
      />
      <View style={styles.ongoing}>
        <JourneysHomeSection nav={nav} variant="compact" onHasCurrentChange={setHasJourney} />
        <CheckinsHomeSection nav={nav} variant="compact" onHasCurrentChange={setHasCheckin} />
        {hasJourney === false && hasCheckin === false ? (
          <Text style={typography.bodyMuted} testID="home-nothing-ongoing">
            {t.nothingOngoing}
          </Text>
        ) : null}
      </View>

      <Text style={styles.disclaimer}>{strings.home.disclaimer}</Text>
    </TabScreen>
  );
}

function QuickAction({
  icon,
  label,
  hint,
  onPress,
  testID,
  disabled,
}: {
  icon: IconName;
  label: string;
  hint: string;
  onPress: () => void;
  testID: string;
  disabled: boolean;
}): React.JSX.Element {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityState={{ disabled }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      testID={testID}
      style={({ pressed }) => [styles.quick, pressed ? styles.quickPressed : null]}
    >
      <View style={styles.quickIcon}>
        <Icon name={icon} size={22} color={colors.info} />
      </View>
      <Text style={styles.quickLabel}>{label}</Text>
      <Text style={typography.caption}>{hint}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  brand: { alignSelf: "flex-start", marginTop: spacing.xs },
  greetingRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.md },
  greetingText: { flex: 1 },
  quickRow: { flexDirection: "row", gap: spacing.md },
  quick: {
    flex: 1,
    minHeight: MIN_TOUCH * 2,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  quickPressed: { backgroundColor: colors.surfaceRaised },
  quickIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.infoSoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.xs,
  },
  quickLabel: { color: colors.primaryText, fontSize: 16, fontWeight: "700" },
  ongoing: { gap: spacing.sm },
  link: { color: colors.primary, fontSize: 14, fontWeight: "700" },
  disclaimer: { ...typography.caption, marginTop: spacing.sm },
});
