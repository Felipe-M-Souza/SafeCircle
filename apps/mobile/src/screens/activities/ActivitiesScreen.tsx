import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { CheckinsHomeSection } from "../../components/CheckinsHomeSection";
import { JourneysHomeSection } from "../../components/JourneysHomeSection";
import { ErrorText, ListGroup, ListRow, SectionHeader } from "../../components/ui/primitives";
import { TabScreen } from "../../components/ui/TabScreen";
import { strings, translateApiError } from "../../i18n/pt-BR";
import type { GroupSummary } from "../../lib/api";
import { colors } from "../../theme/colors";
import { spacing, typography } from "../../theme/tokens";
import type { Nav } from "../../navigation/types";

/**
 * Atividades (aba): Trajeto Seguro e Check-in em andamento — os mesmos
 * cartões completos de antes, com as ações — e o histórico por grupo.
 */
export function ActivitiesScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { api } = useAuth();
  const t = strings.activities;
  const [groups, setGroups] = useState<GroupSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setGroups(await api.listGroups());
    } catch (e) {
      setError(translateApiError(e, strings.groups.loadError));
      setGroups([]);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <TabScreen title={t.title} subtitle={t.subtitle} testID="activities-screen">
      <JourneysHomeSection nav={nav} />
      <CheckinsHomeSection nav={nav} />

      <SectionHeader title={t.history} />
      {groups === null ? (
        <ActivityIndicator color={colors.primary} />
      ) : groups.length === 0 ? (
        <Text style={typography.bodyMuted}>{t.historyEmpty}</Text>
      ) : (
        <View style={styles.groups}>
          {groups.map((group) => (
            <View key={group.id} style={styles.group}>
              <Text style={styles.groupName}>{group.name}</Text>
              <ListGroup>
                <ListRow
                  icon="route"
                  label={t.groupJourneys}
                  onPress={() =>
                    nav.navigate({
                      name: "groupJourneys",
                      groupId: group.id,
                      groupName: group.name,
                    })
                  }
                  testID={`activities-journeys-${group.id}`}
                />
                <ListRow
                  icon="check"
                  label={t.groupCheckins}
                  onPress={() =>
                    nav.navigate({
                      name: "groupCheckins",
                      groupId: group.id,
                      groupName: group.name,
                    })
                  }
                  testID={`activities-checkins-${group.id}`}
                />
              </ListGroup>
            </View>
          ))}
        </View>
      )}
      <ErrorText message={error} />
    </TabScreen>
  );
}

const styles = StyleSheet.create({
  groups: { gap: spacing.lg },
  group: { gap: spacing.sm },
  groupName: { ...typography.heading, fontSize: 15 },
});
