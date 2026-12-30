import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { PrimaryButton } from "../../components/PrimaryButton";
import { Screen } from "../../components/Screen";
import { TextField } from "../../components/TextField";
import { strings, translateApiError } from "../../i18n/pt-BR";
import { ApiError, type GroupDeletionPreview } from "../../lib/api";
import type { Nav } from "../../navigation/types";
import type { RealtimeEvent } from "../../realtime/events";
import { useRealtimeEvents } from "../../realtime/RealtimeProvider";
import { groupPhotoStore } from "../../profile-photo/ProfilePhotoStore";
import { colors } from "../../theme/colors";

/** Mesma regra do servidor: ignora espaços extras e maiúsculas, nunca outro nome. */
export function confirmationMatches(groupName: string, typed: string): boolean {
  const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
  return typed.trim().length > 0 && normalize(groupName) === normalize(typed);
}

/**
 * Exclusão do grupo (missão 05.03), só para o OWNER. Sem dark patterns: as
 * consequências aparecem antes, o botão só habilita com o nome digitado e um
 * SOS, check-in ou trajeto em andamento bloqueia (o servidor confere tudo de
 * novo). Depois de excluir, volta para a lista de grupos.
 */
export function DeleteGroupScreen({
  nav,
  groupId,
  groupName,
}: {
  nav: Nav;
  groupId: string;
  groupName: string;
}): React.JSX.Element {
  const { api } = useAuth();
  const t = strings.deleteGroup;
  const [preview, setPreview] = useState<GroupDeletionPreview | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [rechecking, setRechecking] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setPreview(await api.getGroupDeletionPreview(groupId));
    } catch (e) {
      if (e instanceof ApiError && e.code === "INSUFFICIENT_GROUP_ROLE") setForbidden(true);
      else setError(translateApiError(e, strings.common.genericError));
    }
  }, [api, groupId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Codex P2: o bloqueio acaba quando o SOS, o check-in ou o trajeto do grupo
  // encerra. Eventos do grupo (só IDs) e a reconexão revalidam o resumo; o
  // botão "Verificar de novo" cobre o resto. O servidor confere tudo de novo.
  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.data.groupId === groupId) void load();
    },
    [groupId, load],
  );
  const onResync = useCallback(() => void load(), [load]);
  useRealtimeEvents(onEvent, onResync);

  async function recheck() {
    setRechecking(true);
    try {
      await load();
    } finally {
      setRechecking(false);
    }
  }

  // Codex P2: o grupo pode ser renomeado com a tela aberta. Vale o nome ATUAL
  // vindo do resumo (recarregado por GROUP_UPDATED e após recusa do nome).
  const currentName = preview?.name || groupName;

  async function submit() {
    if (deleting || !confirmationMatches(currentName, typed)) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteGroup(groupId, typed);
      groupPhotoStore.removeLocal(groupId);
      nav.reset({ name: "groups" });
    } catch (e) {
      setDeleting(false);
      setError(translateApiError(e, strings.common.genericError));
      // Bloqueio surgiu agora (ex.: SOS acabou de começar) ou o grupo foi
      // renomeado: atualiza o resumo (e o nome a digitar).
      if (
        e instanceof ApiError &&
        (e.code === "GROUP_DELETION_BLOCKED_BY_ACTIVE_RESOURCES" ||
          e.code === "GROUP_DELETE_CONFIRMATION_MISMATCH")
      ) {
        void load();
      }
    }
  }

  const blocked = preview !== null && !preview.canDelete;
  const matches = confirmationMatches(currentName, typed);

  return (
    <Screen title={t.title} onBack={() => nav.goBack()}>
      {forbidden ? (
        <Text style={styles.body}>{t.onlyOwner}</Text>
      ) : !preview ? (
        error ? (
          <Text style={styles.error}>{error}</Text>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )
      ) : (
        <>
          <Text style={styles.title}>{t.intro(currentName)}</Text>
          <Text style={styles.danger}>{t.permanent}</Text>
          <Text style={styles.subtitle}>{t.consequencesTitle}</Text>
          <View style={styles.list} testID="delete-group-consequences">
            {t.consequences(preview.memberCount, preview.pendingInvitations).map((line) => (
              <Text key={line} style={styles.body}>
                • {line}
              </Text>
            ))}
          </View>
          {blocked ? (
            <View style={styles.blocked} testID="delete-group-blocked">
              <Text style={styles.subtitle}>{t.blockedTitle}</Text>
              <Text style={styles.body}>
                {t.blocked(preview.active.alerts, preview.active.checkins, preview.active.journeys)}
              </Text>
              <PrimaryButton
                label={rechecking ? t.rechecking : t.recheck}
                onPress={() => void recheck()}
                loading={rechecking}
                disabled={rechecking}
                testID="delete-group-recheck"
              />
            </View>
          ) : (
            <>
              <TextField
                label={t.typeNameLabel}
                value={typed}
                onChangeText={setTyped}
                editable={!deleting}
                autoCapitalize="none"
                autoCorrect={false}
                testID="delete-group-name"
              />
              <PrimaryButton
                label={deleting ? t.deleting : t.submit}
                onPress={() => void submit()}
                disabled={!matches || deleting}
                loading={deleting}
                testID="delete-group-submit"
              />
            </>
          )}
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { color: colors.primaryText, fontSize: 17, fontWeight: "700" },
  subtitle: { color: colors.primaryText, fontSize: 15, fontWeight: "700", marginTop: 6 },
  body: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  danger: { color: colors.danger, fontSize: 15, fontWeight: "700" },
  list: { gap: 6 },
  blocked: {
    gap: 6,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 12,
    padding: 14,
  },
  error: { color: colors.danger, fontSize: 14 },
});
