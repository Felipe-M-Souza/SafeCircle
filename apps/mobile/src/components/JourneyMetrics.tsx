import { StyleSheet, Text, View } from "react-native";
import { strings } from "../i18n/pt-BR";
import type { LiveLocationPoint, SafeJourney } from "../lib/api";
import {
  estimateHeading,
  estimateSpeed,
  formatDistance,
  formatDuration,
  journeyElapsedMs,
  type SpeedEstimate,
} from "../journeys/journey-metrics";
import { colors } from "../theme/colors";
import { radius, spacing, typography } from "../theme/tokens";
import { Collapsible } from "./ui/primitives";

interface JourneyMetricsProps {
  journey: SafeJourney;
  latest: LiveLocationPoint | null;
  /** Leituras recentes (histórico de 15 min) para estabilizar a velocidade. */
  recent: LiveLocationPoint[];
  stale: boolean;
  /** Segundos desde a última comunicação com localização (`receivedAt`). */
  secondsSinceUpdate: number | null;
  /** Distância percorrida da rota (servidor); `null` = indisponível. */
  /** `partial`: trajeto muito longo, a rota mostra só a parte mais recente. */
  distance: { meters: number; approximate: boolean; partial?: boolean } | null;
  /** "Agora" no relógio do servidor (tempo de trajeto: `startedAt` é do servidor). */
  now: number;
  /**
   * "Agora" no MESMO relógio dos horários do último ponto (idade da leitura).
   * Ponto do próprio aparelho → relógio local; ponto vindo da API → servidor.
   */
  pointNow?: number;
  /** Último ponto gerado neste aparelho (horários no relógio local). */
  latestIsLocal?: boolean;
  /** Dono do trajeto (mostra o aviso para não usar o celular dirigindo). */
  isOwner: boolean;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function speedLabel(speed: SpeedEstimate): string {
  const m = strings.journeys.metrics;
  if (speed.kind === "moving") return m.kmh(speed.kmh);
  if (speed.kind === "stopped") return m.stopped;
  return m.unknown;
}

/**
 * Indicadores compactos do Trajeto Seguro 2.0 (missão 05.03), abaixo do mapa.
 *
 * - Sempre visíveis: velocidade estimada, distância percorrida, tempo de
 *   trajeto (com início e prazo) e última atualização.
 * - Em "Mais indicadores": precisão, direção e o aviso de que são estimativas.
 * - Desatualizado → velocidade e direção "—": nunca uma medida antiga como
 *   atual. Bateria e conectividade continuam no cartão de status do aparelho,
 *   logo abaixo (ADR 0020).
 */
export function JourneyMetrics({
  journey,
  latest,
  recent,
  stale,
  secondsSinceUpdate,
  distance,
  now,
  pointNow,
  latestIsLocal = false,
  isOwner,
}: JourneyMetricsProps): React.JSX.Element {
  const m = strings.journeys.metrics;
  const speed = estimateSpeed(latest, recent, stale, pointNow ?? now, {
    sameClock: latestIsLocal,
  });
  const heading = estimateHeading(latest, speed);
  const speedApprox = speed.kind !== "unknown" && speed.imprecise;
  const running = journey.status === "ACTIVE" || journey.status === "OVERDUE";

  return (
    <View style={styles.wrapper} testID="journey-metrics">
      <View style={styles.grid}>
        <Tile
          label={m.speed}
          value={speedLabel(speed)}
          note={speedApprox ? m.approx : null}
          testID="journey-metric-speed"
        />
        <Tile
          label={m.distance}
          value={distance ? formatDistance(distance.meters) : m.unknown}
          note={distance?.partial ? m.partial : distance?.approximate ? m.approx : null}
          testID="journey-metric-distance"
        />
        <Tile
          label={m.elapsed}
          value={formatDuration(journeyElapsedMs(journey, now))}
          note={`${m.since(formatClock(journey.startedAt))} · ${m.deadline(
            formatClock(journey.expectedArrivalAt),
          )}`}
          testID="journey-metric-elapsed"
        />
        <Tile
          label={m.lastUpdate}
          value={secondsSinceUpdate === null ? m.unknown : m.secondsAgo(secondsSinceUpdate)}
          danger={stale}
          testID="journey-metric-last-update"
        />
      </View>
      <Collapsible title={m.details} testID="journey-metrics-more">
        <View style={styles.more}>
          <View style={styles.grid}>
            <Tile
              label={m.accuracy}
              value={
                latest && latest.accuracy !== null ? m.accuracyValue(latest.accuracy) : m.unknown
              }
              testID="journey-metric-accuracy"
            />
            <Tile
              label={m.heading}
              value={heading ? (m.headingNames[heading.cardinal] ?? heading.cardinal) : m.unknown}
              icon={
                heading ? (
                  <Text
                    style={[styles.arrow, { transform: [{ rotate: `${heading.degrees}deg` }] }]}
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                  >
                    ↑
                  </Text>
                ) : null
              }
              testID="journey-metric-heading"
            />
          </View>
          {distance?.partial ? (
            <Text style={styles.caption} testID="journey-metrics-partial">
              {m.partialRoute}
            </Text>
          ) : null}
          {distance?.approximate ? <Text style={styles.caption}>{m.approxDistance}</Text> : null}
          <Text style={styles.caption}>{m.routeLegend}</Text>
          <Text style={styles.caption} testID="journey-metrics-disclaimer">
            {m.speedDisclaimer}
          </Text>
        </View>
      </Collapsible>
      {isOwner && running ? (
        <Text style={styles.caption} testID="journey-driver-note">
          {m.driverNote}
        </Text>
      ) : null}
    </View>
  );
}

function Tile({
  label,
  value,
  note = null,
  danger = false,
  icon = null,
  testID,
}: {
  label: string;
  value: string;
  note?: string | null;
  danger?: boolean;
  icon?: React.ReactNode;
  testID: string;
}): React.JSX.Element {
  return (
    <View
      style={styles.tile}
      testID={testID}
      accessible
      accessibilityLabel={`${label}: ${value}${note ? `, ${note}` : ""}`}
    >
      <Text style={styles.tileLabel}>{label}</Text>
      <View style={styles.valueRow}>
        {icon}
        <Text style={[styles.tileValue, danger ? styles.danger : null]} testID={`${testID}-value`}>
          {value}
        </Text>
      </View>
      {note ? <Text style={styles.tileNote}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: spacing.sm },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  more: { gap: spacing.sm },
  tile: {
    flexGrow: 1,
    flexBasis: "45%",
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xxs,
  },
  tileLabel: typography.caption,
  valueRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  tileValue: { color: colors.primaryText, fontSize: 17, fontWeight: "800" },
  tileNote: { color: colors.mutedText, fontSize: 11 },
  danger: { color: colors.danger },
  arrow: { color: colors.primary, fontSize: 16, fontWeight: "900" },
  caption: typography.caption,
});
