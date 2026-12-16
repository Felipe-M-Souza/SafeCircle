import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { PrimaryButton } from "../../components/PrimaryButton";
import { Screen } from "../../components/Screen";
import { strings, translateApiError } from "../../i18n/pt-BR";
import type { SafePlaceSummary } from "../../lib/api";
import { colors } from "../../theme/colors";
import type { Nav } from "../../navigation/types";

/** Mesmo limite do servidor (que é quem garante); aqui só evita o pedido inútil. */
export const SAFE_PLACES_LIMIT = 20;

/**
 * Locais Seguros (v1): lista do PRÓPRIO usuário — nome e raio, sem
 * coordenadas (a lista da API nem as devolve). Editar, excluir (com
 * confirmação) e adicionar. Excluir não afeta trajetos já iniciados: eles
 * guardam uma cópia do destino.
 */
export function SafePlacesScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { api } = useAuth();
  const t = strings.safePlaces;
  const [places, setPlaces] = useState<SafePlaceSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPlaces(await api.listSafePlaces());
      setError(null);
    } catch (e) {
      setError(translateApiError(e, t.loadError));
      setPlaces((previous) => previous ?? []);
    }
  }, [api, t.loadError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function remove(place: SafePlaceSummary) {
    setBusyId(place.id);
    setError(null);
    setFeedback(null);
    try {
      await api.deleteSafePlace(place.id);
      setPlaces((previous) => previous?.filter((item) => item.id !== place.id) ?? null);
      setFeedback(t.removed);
    } catch (e) {
      setError(translateApiError(e, strings.common.genericError));
      await load();
    } finally {
      setBusyId(null);
      setConfirmingId(null);
    }
  }

  const atLimit = (places?.length ?? 0) >= SAFE_PLACES_LIMIT;

  return (
    <Screen title={t.title} onBack={() => nav.goBack()}>
      <Text style={styles.body}>{t.intro}</Text>
      <Text style={styles.muted}>{t.privacyNote}</Text>

      {feedback ? (
        <View style={styles.feedback} accessibilityRole="alert">
          <Text style={styles.body}>{feedback}</Text>
        </View>
      ) : null}

      {places === null ? (
        <ActivityIndicator color={colors.primary} />
      ) : places.length === 0 ? (
        <View style={styles.empty} testID="safe-places-empty">
          <Text style={styles.emptyTitle}>{t.empty}</Text>
          <Text style={styles.muted}>{t.emptyHint}</Text>
        </View>
      ) : (
        <View style={styles.list}>
          {places.map((place) => (
            <View key={place.id} style={styles.item} testID={`safe-place-${place.id}`}>
              <Text style={styles.name}>{place.name}</Text>
              <Text style={styles.muted}>{t.radius(place.radiusMeters)}</Text>
              {confirmingId === place.id ? (
                <View style={styles.confirmBar}>
                  <Text style={styles.body}>{t.confirmRemove(place.name)}</Text>
                  <View style={styles.actions}>
                    <Pressable
                      style={[styles.action, styles.danger]}
                      onPress={() => void remove(place)}
                      disabled={busyId === place.id}
                      accessibilityRole="button"
                    >
                      <Text style={styles.dangerText}>{t.confirmRemoveYes}</Text>
                    </Pressable>
                    <Pressable
                      style={styles.action}
                      onPress={() => setConfirmingId(null)}
                      disabled={busyId === place.id}
                      accessibilityRole="button"
                    >
                      <Text style={styles.actionText}>{t.keep}</Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <View style={styles.actions}>
                  <Pressable
                    style={styles.action}
                    onPress={() => nav.navigate({ name: "safePlaceForm", safePlaceId: place.id })}
                    accessibilityRole="button"
                    accessibilityLabel={`${t.edit} ${place.name}`}
                  >
                    <Text style={styles.actionText}>{t.edit}</Text>
                  </Pressable>
                  <Pressable
                    style={styles.action}
                    onPress={() => {
                      setFeedback(null);
                      setConfirmingId(place.id);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`${t.remove} ${place.name}`}
                  >
                    <Text style={styles.removeText}>{t.remove}</Text>
                  </Pressable>
                </View>
              )}
            </View>
          ))}
        </View>
      )}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      {atLimit ? <Text style={styles.muted}>{t.limitReached(SAFE_PLACES_LIMIT)}</Text> : null}
      <PrimaryButton
        label={t.add}
        onPress={() => nav.navigate({ name: "safePlaceForm" })}
        disabled={places === null || atLimit}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  muted: { color: colors.mutedText, fontSize: 14, lineHeight: 20 },
  feedback: {
    backgroundColor: colors.surface,
    borderColor: colors.accent,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
  },
  empty: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 16,
    gap: 6,
  },
  emptyTitle: { color: colors.primaryText, fontSize: 16, fontWeight: "700" },
  list: { gap: 12 },
  item: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 6,
  },
  name: { color: colors.primaryText, fontSize: 17, fontWeight: "700" },
  actions: { flexDirection: "row", gap: 12, flexWrap: "wrap" },
  action: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionText: { color: colors.primary, fontWeight: "700" },
  removeText: { color: colors.danger, fontWeight: "700" },
  confirmBar: { gap: 10 },
  danger: { backgroundColor: colors.danger, borderColor: colors.danger },
  dangerText: { color: "#450a0a", fontWeight: "800" },
  error: { color: colors.danger, fontSize: 14 },
});
