import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { PrimaryButton } from "../../components/PrimaryButton";
import type { MapPoint } from "../../components/SafePlaceMapPicker";
import { SafePlaceMapPicker } from "../../components/SafePlaceMapPicker";
import { Screen } from "../../components/Screen";
import { TextField } from "../../components/TextField";
import { strings, translateApiError } from "../../i18n/pt-BR";
import { captureInitialLocation } from "../../lib/location";
import { colors } from "../../theme/colors";
import type { Nav } from "../../navigation/types";

export const RADIUS_OPTIONS = [50, 100, 150, 250, 500] as const;
export const DEFAULT_RADIUS = 150;
export const MIN_RADIUS = 50;
export const MAX_RADIUS = 1000;
export const NAME_MAX = 60;
const CUSTOM = "custom";

/** Mesma normalização do servidor: espaços repetidos viram um, sem bordas. */
export function normalizeSafePlaceName(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Criar/editar um Local Seguro: nome, ponto no mapa (toque ou localização
 * atual) e raio da área de chegada (50..1000 m, padrão 150 m).
 *
 * "Usar localização atual" pede só a permissão de localização EM PRIMEIRO
 * PLANO, uma leitura pontual (ADR 0015/0017): nada de background location nem
 * geofence permanente. As coordenadas nunca aparecem como texto.
 */
export function SafePlaceFormScreen({
  nav,
  safePlaceId,
}: {
  nav: Nav;
  safePlaceId?: string;
}): React.JSX.Element {
  const { api } = useAuth();
  const t = strings.safePlaces;
  const editing = Boolean(safePlaceId);
  const [loading, setLoading] = useState(editing);
  const [name, setName] = useState("");
  const [point, setPoint] = useState<MapPoint | null>(null);
  const [radius, setRadius] = useState<number | typeof CUSTOM>(DEFAULT_RADIUS);
  const [customRadius, setCustomRadius] = useState("");
  const [focusRequest, setFocusRequest] = useState(0);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);

  useEffect(() => {
    if (!safePlaceId) return;
    let active = true;
    api
      .getSafePlace(safePlaceId)
      .then((place) => {
        if (!active) return;
        setName(place.name);
        setPoint({ latitude: place.latitude, longitude: place.longitude });
        if ((RADIUS_OPTIONS as readonly number[]).includes(place.radiusMeters)) {
          setRadius(place.radiusMeters);
        } else {
          setRadius(CUSTOM);
          setCustomRadius(String(place.radiusMeters));
        }
        setFocusRequest((value) => value + 1);
      })
      .catch((e: unknown) => {
        if (active) setError(translateApiError(e, t.loadError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, safePlaceId, t.loadError]);

  const radiusMeters = useMemo(() => {
    if (radius !== CUSTOM) return radius;
    const trimmed = customRadius.trim();
    return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : Number.NaN;
  }, [radius, customRadius]);
  const radiusValid =
    Number.isInteger(radiusMeters) && radiusMeters >= MIN_RADIUS && radiusMeters <= MAX_RADIUS;
  const normalizedName = normalizeSafePlaceName(name);
  const nameError =
    normalizedName.length === 0
      ? t.nameRequired
      : normalizedName.length > NAME_MAX
        ? t.nameTooLong
        : null;
  const canSave = !nameError && point !== null && radiusValid && !saving;

  async function fillFromCurrentLocation() {
    setLocating(true);
    setLocationError(null);
    const snapshot = await captureInitialLocation();
    setLocating(false);
    if (!snapshot) {
      setLocationError(t.locationUnavailable);
      return;
    }
    setPoint({ latitude: snapshot.latitude, longitude: snapshot.longitude });
    setFocusRequest((value) => value + 1);
  }

  async function save() {
    if (!canSave || !point) return;
    setSaving(true);
    setError(null);
    const input = {
      name: normalizedName,
      latitude: point.latitude,
      longitude: point.longitude,
      radiusMeters,
    };
    try {
      if (safePlaceId) {
        await api.updateSafePlace(safePlaceId, input);
      } else {
        await api.createSafePlace(input);
      }
      nav.goBack();
    } catch (e) {
      setError(translateApiError(e, strings.common.genericError));
      setSaving(false);
    }
  }

  const title = editing ? t.editTitle : t.newTitle;

  if (loading) {
    return (
      <Screen title={title} onBack={() => nav.goBack()}>
        <ActivityIndicator color={colors.primary} />
      </Screen>
    );
  }

  return (
    <Screen title={title} onBack={() => nav.goBack()}>
      <TextField
        label={t.nameLabel}
        value={name}
        onChangeText={(value) => {
          setName(value);
          setNameTouched(true);
        }}
        placeholder={t.namePlaceholder}
        maxLength={NAME_MAX + 20}
        error={nameTouched && nameError ? nameError : undefined}
      />

      <Text style={styles.label}>{t.pointLabel}</Text>
      <Text style={styles.muted}>{t.pointHint}</Text>
      <SafePlaceMapPicker
        point={point}
        radiusMeters={radiusValid ? radiusMeters : DEFAULT_RADIUS}
        onSelect={(selected) => {
          setPoint(selected);
          setLocationError(null);
        }}
        focusRequest={focusRequest}
      />
      <Text style={styles.muted} testID="safe-place-point-status">
        {point ? t.pointSelected : t.pointMissing}
      </Text>
      <Pressable
        style={styles.secondary}
        onPress={() => void fillFromCurrentLocation()}
        disabled={locating}
        accessibilityRole="button"
      >
        <Text style={styles.secondaryText}>{locating ? t.locating : t.useCurrentLocation}</Text>
      </Pressable>
      {locationError ? <Text style={styles.error}>{locationError}</Text> : null}

      <Text style={styles.label}>{t.radiusLabel}</Text>
      <View style={styles.options} accessibilityRole="radiogroup">
        {RADIUS_OPTIONS.map((option) => {
          const selected = radius === option;
          return (
            <Pressable
              key={option}
              accessibilityRole="radio"
              accessibilityState={{ selected, checked: selected }}
              onPress={() => setRadius(option)}
              style={[styles.chip, selected ? styles.chipSelected : null]}
            >
              <Text style={styles.chipText}>{t.radiusOption(option)}</Text>
            </Pressable>
          );
        })}
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{ selected: radius === CUSTOM, checked: radius === CUSTOM }}
          onPress={() => setRadius(CUSTOM)}
          style={[styles.chip, radius === CUSTOM ? styles.chipSelected : null]}
        >
          <Text style={styles.chipText}>{t.radiusCustom}</Text>
        </Pressable>
      </View>
      {radius === CUSTOM ? (
        <TextField
          label={t.radiusCustomLabel}
          value={customRadius}
          onChangeText={setCustomRadius}
          keyboardType="number-pad"
          maxLength={4}
          error={customRadius && !radiusValid ? t.radiusInvalid : undefined}
        />
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <PrimaryButton
        label={saving ? t.saving : t.save}
        onPress={() => void save()}
        loading={saving}
        disabled={!canSave}
      />
      <Text style={styles.muted}>{strings.safePlaces.privacyNote}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  label: { color: colors.mutedText, fontSize: 13, fontWeight: "700" },
  muted: { color: colors.mutedText, fontSize: 14, lineHeight: 20 },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.primaryText, fontSize: 15, fontWeight: "600" },
  secondary: {
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
  },
  secondaryText: { color: colors.primary, fontSize: 15, fontWeight: "800" },
  error: { color: colors.danger, fontSize: 14 },
});
