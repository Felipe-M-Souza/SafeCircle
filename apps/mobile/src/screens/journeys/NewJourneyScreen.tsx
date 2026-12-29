import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { PrimaryButton } from "../../components/PrimaryButton";
import { Screen } from "../../components/Screen";
import { TextField } from "../../components/TextField";
import { strings, translateApiError } from "../../i18n/pt-BR";
import {
  ApiError,
  JOURNEY_TRANSPORT_MODES,
  type GroupSummary,
  type JourneyCapabilities,
  type JourneyTransportMode,
  type SafePlaceSummary,
} from "../../lib/api";
import { generateIdempotencyKey } from "../../lib/idempotency";
import { useServerNow } from "../../lib/server-clock";
import { formatTime } from "../../lib/time";
import { colors } from "../../theme/colors";
import type { Nav } from "../../navigation/types";
import { autoStartDeviceStatus } from "../../device-status/auto-start";

const DURATION_OPTIONS = [30, 60, 120] as const;
const CUSTOM = "custom";
const MIN_MINUTES = 10;
const MAX_MINUTES = 24 * 60;
const DESTINATION_MAX = 120;
/** Locais Seguros v1: origem do destino. */
const DESTINATION_KINDS = ["NONE", "SAFE_PLACE", "TEXT"] as const;
type DestinationKind = (typeof DESTINATION_KINDS)[number];
/** Até a API anunciar o contrário (ou se ela não conhecer o recurso): um grupo. */
const SINGLE_GROUP: JourneyCapabilities = { multiGroup: false, maxGroups: 1 };

/**
 * Uma intenção de criação: a `Idempotency-Key` vale para um formulário
 * (`signature`). Retry após erro de rede reenvia o MESMO payload com a mesma
 * chave; mudar o formulário ou receber resposta do servidor encerra a intenção.
 */
interface CreateIntent {
  key: string;
  signature: string;
}

/**
 * Novo trajeto seguro (Phase 8): grupo(s), destino opcional (nenhum, Local Seguro
 * ou texto livre — Locais Seguros v1; só nomes, nunca coordenadas), prazo e opt-in de
 * localização. Antes de criar, uma confirmação explica exatamente o que
 * acontece se não houver confirmação — o grupo será avisado; nenhuma
 * emergência é acionada.
 *
 * Prazo (RC, 2026-12-16): o app envia `durationMinutes`; o SERVIDOR calcula
 * `expectedArrivalAt` com o próprio relógio. O horário mostrado na confirmação
 * é só uma estimativa visual; depois de criado, vale o `expectedArrivalAt`
 * devolvido pela API.
 *
 * Multigrupos (ADR 0021): quando a API anuncia o recurso
 * (`GET /journeys/capabilities`), a pessoa escolhe um ou mais grupos — sempre
 * pelo menos um — e todos acompanham o MESMO trajeto. Um grupo só é enviado no
 * formato de sempre (`groupId`), aceito por qualquer versão da API.
 */
export function NewJourneyScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { api, user } = useAuth();
  const t = strings.journeys;
  // Só para a ESTIMATIVA exibida; o prazo real é calculado pelo servidor.
  const now = useServerNow(1000);
  const [groups, setGroups] = useState<GroupSummary[] | null>(null);
  // Grupos escolhidos, na ordem da escolha (o primeiro é o principal).
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [capabilities, setCapabilities] = useState<JourneyCapabilities>(SINGLE_GROUP);
  const [destinationKind, setDestinationKind] = useState<DestinationKind>("NONE");
  const [destination, setDestination] = useState("");
  // `null` = ainda carregando; a lista não traz coordenadas.
  const [safePlaces, setSafePlaces] = useState<SafePlaceSummary[] | null>(null);
  const [safePlacesError, setSafePlacesError] = useState<string | null>(null);
  const [safePlaceId, setSafePlaceId] = useState<string | null>(null);
  const [duration, setDuration] = useState<number | typeof CUSTOM>(30);
  const [customMinutes, setCustomMinutes] = useState("");
  const [shareLocation, setShareLocation] = useState(false);
  // Trajeto Seguro 2.0: opcional; nenhum selecionado por padrão.
  const [transportMode, setTransportMode] = useState<JourneyTransportMode | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const intentRef = useRef<CreateIntent | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await api.listGroups();
      setGroups(list);
      setGroupIds((previous) => {
        const kept = previous.filter((id) => list.some((group) => group.id === id));
        if (kept.length > 0) return kept;
        return list[0] ? [list[0].id] : [];
      });
    } catch (e) {
      setError(translateApiError(e, strings.groups.loadError));
      setGroups([]);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let alive = true;
    api
      .getJourneyCapabilities()
      .then((value) => {
        if (alive && value?.multiGroup && value.maxGroups > 1) setCapabilities(value);
      })
      // API sem o recurso (404) ou offline: continua com um grupo só.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api]);

  const multiGroup = capabilities.multiGroup && capabilities.maxGroups > 1;

  function toggleGroup(id: string) {
    if (!multiGroup) {
      setGroupIds([id]);
      return;
    }
    setGroupIds((previous) => {
      if (previous.includes(id)) return previous.filter((value) => value !== id);
      if (previous.length >= capabilities.maxGroups) return previous;
      return [...previous, id];
    });
  }

  const loadSafePlaces = useCallback(async () => {
    try {
      setSafePlaces(await api.listSafePlaces());
      setSafePlacesError(null);
    } catch (e) {
      setSafePlaces([]);
      setSafePlacesError(translateApiError(e, t.safePlacesLoadError));
    }
  }, [api, t.safePlacesLoadError]);

  useEffect(() => {
    void loadSafePlaces();
  }, [loadSafePlaces]);

  const minutes = useMemo(() => {
    if (duration !== CUSTOM) return duration;
    const parsed = Number.parseInt(customMinutes, 10);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }, [duration, customMinutes]);
  const minutesValid = Number.isFinite(minutes) && minutes >= MIN_MINUTES && minutes <= MAX_MINUTES;
  const trimmedDestination = destinationKind === "TEXT" ? destination.trim() : "";
  const selectedSafePlace =
    destinationKind === "SAFE_PLACE"
      ? (safePlaces?.find((place) => place.id === safePlaceId) ?? null)
      : null;
  const destinationValid =
    destinationKind === "SAFE_PLACE"
      ? selectedSafePlace !== null
      : trimmedDestination.length <= DESTINATION_MAX;
  const selectedGroups = groupIds.flatMap((id) => {
    const group = groups?.find((candidate) => candidate.id === id);
    return group ? [group] : [];
  });
  // A intenção (Idempotency-Key) inclui grupos e Local Seguro: trocar qualquer
  // um é outro pedido, nunca o replay do anterior.
  const signature = JSON.stringify([
    selectedGroups.map((group) => group.id).sort(),
    destinationKind,
    trimmedDestination,
    selectedSafePlace?.id ?? null,
    minutes,
    shareLocation,
    transportMode,
  ]);
  const estimatedDueAt = minutesValid ? new Date(now + minutes * 60_000) : null;
  const canSubmit = selectedGroups.length > 0 && minutesValid && destinationValid;
  const many = selectedGroups.length > 1;
  const confirmDestinationLabel = selectedSafePlace
    ? selectedSafePlace.name
    : trimmedDestination.length > 0
      ? trimmedDestination
      : null;

  async function handleConfirm() {
    const [firstGroup] = selectedGroups;
    if (!firstGroup || !minutesValid) return;
    const intent =
      intentRef.current?.signature === signature
        ? intentRef.current
        : { key: generateIdempotencyKey(), signature };
    intentRef.current = intent;
    setSubmitting(true);
    setError(null);
    try {
      const journey = await api.createJourney(
        {
          ...(many
            ? { groupIds: selectedGroups.map((group) => group.id) }
            : { groupId: firstGroup.id }),
          ...(selectedSafePlace
            ? { destinationSafePlaceId: selectedSafePlace.id }
            : trimmedDestination.length > 0
              ? { destinationLabel: trimmedDestination }
              : {}),
          durationMinutes: minutes,
          liveLocationEnabled: shareLocation,
          ...(transportMode ? { transportMode } : {}),
        },
        intent.key,
      );
      intentRef.current = null;
      // ADR 0020: com o consentimento prévio, compartilha a bateria. Sem aguardar.
      // ADR 0021: o consentimento foi dado para "seu grupo". Com vários grupos
      // ele NÃO é ampliado sozinho: a pessoa ativa na tela do trajeto, que
      // nomeia os grupos que verão.
      if (!many) autoStartDeviceStatus(api, user?.id, "journey", journey.id);
      nav.replace({ name: "journeyDetails", journeyId: journey.id });
    } catch (e) {
      // Erro de rede (ou desconhecido): o pedido pode ter chegado — mantém a
      // chave para o retry. Resposta do servidor encerra a intenção.
      if (e instanceof ApiError && e.code !== "NETWORK") {
        intentRef.current = null;
      }
      // A API desligou o recurso: volta a um grupo (o primeiro escolhido).
      if (e instanceof ApiError && e.code === "MULTI_GROUP_JOURNEY_UNAVAILABLE") {
        setCapabilities(SINGLE_GROUP);
        setGroupIds((previous) => previous.slice(0, 1));
      }
      setConfirming(false);
      setError(translateApiError(e, strings.common.genericError));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Screen title={t.newTitle} onBack={() => nav.goBack()}>
      {groups === null ? (
        <ActivityIndicator color={colors.primary} />
      ) : groups.length === 0 ? (
        <Text style={styles.body}>{t.noGroups}</Text>
      ) : confirming && selectedGroups.length > 0 && estimatedDueAt ? (
        <View style={styles.confirmCard}>
          <Text style={styles.confirmTitle}>{t.confirmTitle}</Text>
          <Text style={styles.body}>
            {many
              ? t.confirmBodyMany(formatTime(estimatedDueAt.toISOString()))
              : t.confirmBody(formatTime(estimatedDueAt.toISOString()))}
          </Text>
          <Text style={styles.body} testID="journey-confirm-groups">
            {t.confirmGroups(selectedGroups.map((group) => group.name))}
          </Text>
          <Text style={styles.muted}>{t.estimateNote}</Text>
          {confirmDestinationLabel ? (
            <Text style={styles.body}>{t.confirmDestination(confirmDestinationLabel)}</Text>
          ) : null}
          {selectedSafePlace ? (
            <Text style={styles.body}>{t.confirmArea(selectedSafePlace.radiusMeters)}</Text>
          ) : null}
          <Text style={styles.muted}>
            {shareLocation ? t.confirmSharingOn : t.confirmSharingOff}
          </Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <PrimaryButton
            label={submitting ? t.creating : t.confirmStart}
            onPress={() => void handleConfirm()}
            loading={submitting}
          />
          <Pressable
            onPress={() => setConfirming(false)}
            disabled={submitting}
            accessibilityRole="button"
          >
            <Text style={styles.link}>{t.confirmCancelStart}</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Text style={styles.label}>{multiGroup ? t.groupsLabel : t.groupLabel}</Text>
          {multiGroup ? (
            <Text style={styles.muted}>{t.groupsHint(capabilities.maxGroups)}</Text>
          ) : null}
          <View
            style={styles.row}
            accessibilityRole={multiGroup ? undefined : "radiogroup"}
            testID="journey-group-picker"
          >
            {groups.map((group) => {
              const selected = groupIds.includes(group.id);
              const full = multiGroup && !selected && groupIds.length >= capabilities.maxGroups;
              return (
                <Pressable
                  key={group.id}
                  accessibilityRole={multiGroup ? "checkbox" : "radio"}
                  accessibilityState={{ selected, checked: selected, disabled: full }}
                  accessibilityLabel={group.name}
                  disabled={full}
                  onPress={() => toggleGroup(group.id)}
                  style={[styles.chip, selected ? styles.chipSelected : null]}
                >
                  <Text style={styles.chipText}>
                    {multiGroup && selected ? `✓ ${group.name}` : group.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {selectedGroups.length === 0 ? <Text style={styles.error}>{t.chooseGroup}</Text> : null}
          {multiGroup && groupIds.length >= capabilities.maxGroups ? (
            <Text style={styles.muted}>{t.groupsLimit(capabilities.maxGroups)}</Text>
          ) : null}

          <Text style={styles.label}>{t.destinationKindLabel}</Text>
          <View style={styles.row} accessibilityRole="radiogroup">
            {DESTINATION_KINDS.map((kind) => {
              const selected = destinationKind === kind;
              return (
                <Pressable
                  key={kind}
                  accessibilityRole="radio"
                  accessibilityState={{ selected, checked: selected }}
                  onPress={() => setDestinationKind(kind)}
                  style={[styles.chip, selected ? styles.chipSelected : null]}
                >
                  <Text style={styles.chipText}>{t.destinationKinds[kind]}</Text>
                </Pressable>
              );
            })}
          </View>

          {destinationKind === "TEXT" ? (
            <TextField
              label={t.destinationTextLabel}
              value={destination}
              onChangeText={setDestination}
              placeholder={t.destinationPlaceholder}
              maxLength={DESTINATION_MAX}
            />
          ) : null}

          {destinationKind === "SAFE_PLACE" ? (
            safePlaces === null ? (
              <Text style={styles.muted}>{t.safePlacesLoading}</Text>
            ) : safePlaces.length === 0 ? (
              <View style={styles.safePlacesEmpty}>
                <Text style={styles.muted}>{safePlacesError ?? t.safePlacesEmpty}</Text>
                <Pressable
                  onPress={() => nav.navigate({ name: "safePlaceForm" })}
                  accessibilityRole="button"
                >
                  <Text style={styles.link}>{t.createSafePlace}</Text>
                </Pressable>
              </View>
            ) : (
              <>
                <View style={styles.options} accessibilityRole="radiogroup">
                  {safePlaces.map((place) => {
                    const selected = place.id === safePlaceId;
                    return (
                      <Pressable
                        key={place.id}
                        accessibilityRole="radio"
                        accessibilityState={{ selected, checked: selected }}
                        accessibilityLabel={place.name}
                        onPress={() => setSafePlaceId(place.id)}
                        style={[styles.option, selected ? styles.optionSelected : null]}
                      >
                        <Text style={styles.optionText}>
                          {t.safePlaceOption(place.name, place.radiusMeters)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {selectedSafePlace ? null : <Text style={styles.muted}>{t.chooseSafePlace}</Text>}
                <Text style={styles.muted}>{t.safePlaceHint}</Text>
              </>
            )
          ) : null}

          <Text style={styles.label}>{t.arrivalLabel}</Text>
          <View style={styles.options} accessibilityRole="radiogroup">
            {DURATION_OPTIONS.map((option) => {
              const selected = duration === option;
              return (
                <Pressable
                  key={option}
                  accessibilityRole="radio"
                  accessibilityState={{ selected, checked: selected }}
                  onPress={() => setDuration(option)}
                  style={[styles.option, selected ? styles.optionSelected : null]}
                >
                  <Text style={styles.optionText}>{t.durations[option]}</Text>
                </Pressable>
              );
            })}
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected: duration === CUSTOM, checked: duration === CUSTOM }}
              onPress={() => setDuration(CUSTOM)}
              style={[styles.option, duration === CUSTOM ? styles.optionSelected : null]}
            >
              <Text style={styles.optionText}>{t.customDuration}</Text>
            </Pressable>
          </View>
          {duration === CUSTOM ? (
            <TextField
              label={t.customMinutesLabel}
              value={customMinutes}
              onChangeText={setCustomMinutes}
              keyboardType="number-pad"
              error={customMinutes && !minutesValid ? t.customMinutesInvalid : undefined}
            />
          ) : null}

          <Pressable
            style={styles.checkboxRow}
            onPress={() => setShareLocation((value) => !value)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: shareLocation }}
            accessibilityLabel={t.shareLocationLabel}
          >
            <View style={[styles.checkbox, shareLocation ? styles.checkboxOn : null]}>
              {shareLocation ? <Text style={styles.checkboxMark}>✓</Text> : null}
            </View>
            <Text style={styles.checkboxLabel}>{t.shareLocationLabel}</Text>
          </Pressable>
          <Text style={styles.muted}>{many ? t.shareLocationHintMany : t.shareLocationHint}</Text>
          {selectedSafePlace && !shareLocation ? (
            <Text style={styles.muted}>{t.safePlaceNeedsLocation}</Text>
          ) : null}

          <Text style={styles.label}>{t.transportTitle}</Text>
          <View style={styles.row} accessibilityRole="radiogroup" testID="journey-transport-picker">
            {JOURNEY_TRANSPORT_MODES.map((mode) => {
              const selected = transportMode === mode;
              const label = t.transportModes[mode] ?? mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="radio"
                  accessibilityState={{ selected, checked: selected }}
                  accessibilityLabel={label}
                  // Tocar de novo no escolhido desmarca: continua opcional.
                  onPress={() => setTransportMode(selected ? null : mode)}
                  style={[styles.chip, styles.transportChip, selected ? styles.chipSelected : null]}
                  testID={`journey-transport-${mode}`}
                >
                  <Text style={styles.transportIcon} importantForAccessibility="no">
                    {t.transportIcons[mode]}
                  </Text>
                  <Text style={styles.chipText}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.muted}>{t.transportHint}</Text>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <PrimaryButton
            label={t.start}
            onPress={() => setConfirming(true)}
            disabled={!canSubmit}
          />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  label: { color: colors.mutedText, fontSize: 13, fontWeight: "700" },
  body: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  muted: { color: colors.mutedText, fontSize: 14, lineHeight: 20 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  transportChip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
  transportIcon: { fontSize: 16 },
  chipText: { color: colors.primaryText, fontSize: 15, fontWeight: "600" },
  options: { gap: 8 },
  option: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  optionSelected: { borderColor: colors.primary, backgroundColor: colors.surface },
  optionText: { color: colors.primaryText, fontSize: 15, fontWeight: "600" },
  checkboxRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkboxMark: { color: colors.primaryText, fontWeight: "800" },
  checkboxLabel: { color: colors.primaryText, fontSize: 15, flexShrink: 1 },
  confirmCard: {
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  confirmTitle: { color: colors.primaryText, fontSize: 18, fontWeight: "800" },
  link: { color: colors.primary, fontWeight: "700", textAlign: "center" },
  safePlacesEmpty: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  error: { color: colors.danger, fontSize: 14 },
});
