import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { GroupAvatar } from "../../components/GroupAvatar";
import { PrimaryButton } from "../../components/PrimaryButton";
import { Icon } from "../../components/ui/Icon";
import { ErrorText, ListGroup, ListRow, SectionHeader } from "../../components/ui/primitives";
import { TabScreen } from "../../components/ui/TabScreen";
import { strings, translateApiError } from "../../i18n/pt-BR";
import { type GroupSummary } from "../../lib/api";
import { colors } from "../../theme/colors";
import { radius, spacing, typography } from "../../theme/tokens";
import type { Nav } from "../../navigation/types";
import { useRealtimeEvents } from "../../realtime/RealtimeProvider";
import type { RealtimeEvent } from "../../realtime/events";

/**
 * Grupos (aba): convites recebidos com contador, meus grupos (membros e
 * gerenciamento ficam no detalhe de cada grupo) e criar grupo.
 */
export function GroupsListScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { api } = useAuth();
  const t = strings.groups;
  const tg = strings.groupsTab;
  const [groups, setGroups] = useState<GroupSummary[] | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const [groupsResult, invitationsResult] = await Promise.allSettled([
      api.listGroups(),
      api.listMyInvitations(),
    ]);
    if (groupsResult.status === "fulfilled") {
      setGroups(groupsResult.value);
    } else {
      setError(translateApiError(groupsResult.reason, t.loadError));
      setGroups([]);
    }
    setPending(invitationsResult.status === "fulfilled" ? invitationsResult.value.length : null);
  }, [api, t.loadError]);

  useEffect(() => {
    void load();
  }, [load]);

  // Missão 05.03: grupo excluído (ou entrada/saída) por outra pessoa atualiza a lista.
  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.type === "GROUP_MEMBERSHIP_CHANGED" || event.type === "GROUP_UPDATED") void load();
    },
    [load],
  );
  const onResync = useCallback(() => void load(), [load]);
  useRealtimeEvents(onEvent, onResync);

  return (
    <TabScreen title={t.listTitle} testID="groups-screen">
      <ListGroup>
        <ListRow
          icon="mail"
          label={tg.invitations}
          description={pending === null ? undefined : tg.invitationsHint(pending)}
          badge={pending ?? 0}
          onPress={() => nav.navigate({ name: "invitations" })}
          testID="groups-invitations"
        />
      </ListGroup>

      <SectionHeader title={tg.myGroups} />
      {groups === null ? (
        <ActivityIndicator color={colors.primary} />
      ) : groups.length === 0 ? (
        <Text style={typography.bodyMuted}>{t.empty}</Text>
      ) : (
        <View style={styles.list}>
          {groups.map((group) => (
            <Pressable
              key={group.id}
              style={({ pressed }) => [styles.item, pressed ? styles.itemPressed : null]}
              onPress={() => nav.navigate({ name: "groupDetails", groupId: group.id })}
              accessibilityRole="button"
              accessibilityLabel={`${group.name}. ${t.memberCount(group.memberCount)}. ${t.youAre(group.role)}`}
            >
              {group.photoVersion ? (
                <GroupAvatar
                  groupId={group.id}
                  name={group.name}
                  photoVersion={group.photoVersion}
                  size={44}
                  testID={`group-avatar-${group.id}`}
                />
              ) : (
                <View style={styles.groupIcon}>
                  <Icon name="groups" size={22} color={colors.info} />
                </View>
              )}
              <View style={styles.itemText}>
                <Text style={styles.name}>{group.name}</Text>
                <Text style={styles.meta}>{t.memberCount(group.memberCount)}</Text>
                <Text style={styles.role}>{t.youAre(group.role)}</Text>
              </View>
              <Icon name="chevron" size={16} color={colors.mutedText} />
            </Pressable>
          ))}
        </View>
      )}

      <ErrorText message={error} />

      <PrimaryButton label={t.createCta} onPress={() => nav.navigate({ name: "createGroup" })} />
    </TabScreen>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
  },
  itemPressed: { backgroundColor: colors.surfaceRaised },
  groupIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.infoSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  itemText: { flex: 1, gap: 2 },
  name: { color: colors.primaryText, fontSize: 17, fontWeight: "700" },
  meta: { color: colors.mutedText, fontSize: 14 },
  role: { color: colors.accent, fontSize: 13, fontWeight: "600" },
});
