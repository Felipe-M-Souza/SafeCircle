import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../auth/AuthContext";
import { findDeviceStatusController } from "../device-status/DeviceStatusController";
import { findJourneyLiveLocationController } from "../live-location/LiveLocationController";
import { strings, translateApiError } from "../i18n/pt-BR";
import { ApiError, type ApiClient, type SafeJourney } from "../lib/api";
import { useDeadlineResync } from "../lib/deadline-resync";
import { useServerNow } from "../lib/server-clock";
import { formatTime, secondsUntil } from "../lib/time";
import { isJourneyEvent, type RealtimeEvent } from "../realtime/events";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import { colors } from "../theme/colors";
import type { Nav } from "../navigation/types";
import { PrimaryButton } from "./PrimaryButton";
import { OngoingRow } from "./OngoingRow";

/**
 * Seção "Trajeto seguro" da Home (Phase 8).
 *
 * O contador é apenas visual (no relógio estimado do servidor): ao chegar a
 * zero o card deixa de dizer "em andamento", mostra o estado intermediário e
 * consulta o backend com backoff curto e limitado até ele confirmar OVERDUE —
 * nunca marca OVERDUE (nem ARRIVED) por conta própria. Recarrega também a
 * cada evento realtime de trajeto, a cada (re)conexão e ao voltar ao primeiro
 * plano.
 */
/**
 * Para GPS e bateria locais de um trajeto só se o servidor confirmar que ele
 * terminou (ARRIVED/CANCELLED) ou que não é mais acessível (404). Erro de rede
 * ou qualquer outra dúvida: mantém — parar um trajeto ainda aberto seria pior.
 */
async function stopIfFinished(api: ApiClient, journeyId: string): Promise<void> {
  try {
    const current = await api.getJourney(journeyId);
    if (current.status === "ACTIVE" || current.status === "OVERDUE") return;
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "JOURNEY_NOT_FOUND")) return;
  }
  void findJourneyLiveLocationController(journeyId)?.stop({ notifyBackend: false });
  void findDeviceStatusController("journey", journeyId)?.stop({ notifyBackend: false });
}

export function JourneysHomeSection({
  nav,
  variant = "full",
  onHasCurrentChange,
}: {
  nav: Nav;
  /** Avisa se há trajeto em andamento (estado vazio da Início). */
  /** `null` = estado desconhecido (falha ao carregar): a Início não pode afirmar "nada em andamento". */
  onHasCurrentChange?: (hasCurrent: boolean | null) => void;
  /**
   * `compact` (Início): só uma linha quando há trajeto em andamento, sem
   * ações. A carga continua igual — inclusive a parada local de GPS/bateria
   * de trajetos encerrados em outro aparelho.
   */
  variant?: "full" | "compact";
}): React.JSX.Element | null {
  const { api } = useAuth();
  const t = strings.journeys;
  const now = useServerNow(1000);
  const [journeys, setJourneys] = useState<SafeJourney[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  // Trajetos em andamento vistos na última leitura bem-sucedida.
  const openIdsRef = useRef<Set<string>>(new Set());

  // Geração da leitura (Codex P2): só a resposta mais recente vale — uma lista
  // antiga nunca devolve como em andamento um trajeto já encerrado.
  const generationRef = useRef(0);

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    try {
      const [active, overdue] = await Promise.all([
        api.listMyJourneys("ACTIVE"),
        api.listMyJourneys("OVERDUE"),
      ]);
      if (generation !== generationRef.current) return;
      const next = [...active, ...overdue];
      // Encerrado no servidor sem passar por este aparelho (outro aparelho, ou
      // cancelado por ficar sem grupos — ADR 0021): GPS e bateria locais param
      // sem esperar o próximo envio ser recusado. Sumir das duas listas NÃO
      // basta (Codex P2): a passagem ACTIVE→OVERDUE entre as duas consultas
      // também some. Só para depois de o servidor confirmar o fim.
      for (const id of openIdsRef.current) {
        if (next.some((journey) => journey.id === id)) continue;
        void stopIfFinished(api, id);
      }
      openIdsRef.current = new Set(next.map((journey) => journey.id));
      setJourneys(next);
      setError(null);
    } catch (e) {
      if (generation !== generationRef.current) return;
      setError(translateApiError(e, t.loadError));
      setJourneys((previous) => previous ?? []);
    }
  }, [api, t.loadError]);

  useEffect(() => {
    void load();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void load();
    });
    return () => subscription.remove();
  }, [load]);

  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      if (isJourneyEvent(event)) void load();
    },
    [load],
  );
  useRealtimeEvents(onEvent, load);

  const current = journeys?.[0] ?? null;
  const remaining = current ? secondsUntil(current.expectedArrivalAt, now) : 0;

  // Prazo zerado localmente e servidor ainda em ACTIVE: resync limitado.
  const deadlineReached = current?.status === "ACTIVE" && remaining <= 0;
  useDeadlineResync(deadlineReached && current ? current.id : null, load);
  const hasCurrent = current !== null;
  useEffect(() => {
    if (journeys === null) return;
    // Falha sem nada carregado: estado desconhecido, nunca "vazio" autoritativo.
    onHasCurrentChange?.(!hasCurrent && error ? null : hasCurrent);
  }, [journeys, hasCurrent, error, onHasCurrentChange]);

  // ADR 0020: trajeto encerrado no servidor — a bateria para na hora, sem
  // esperar o evento do realtime.
  function stopDeviceStatus(journey: { id: string }) {
    void findDeviceStatusController("journey", journey.id)?.stop({ notifyBackend: false });
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (e) {
      await load();
      setError(translateApiError(e, strings.common.genericError));
    } finally {
      setBusy(false);
      setConfirmingCancel(false);
    }
  }

  if (variant === "compact") {
    if (!current) {
      return error ? (
        <Text style={styles.error} accessibilityRole="alert" testID="journeys-ongoing-error">
          {error}
        </Text>
      ) : null;
    }
    const late = current.status === "OVERDUE" || deadlineReached;
    const destination = current.destinationLabel
      ? t.destination(current.destinationLabel)
      : t.noDestination;
    return (
      <OngoingRow
        icon="route"
        kind={t.sectionTitle}
        status={
          current.status === "OVERDUE"
            ? t.overdueTitle
            : deadlineReached
              ? t.deadlineReachedTitle
              : t.activeTitle
        }
        tone={late ? "danger" : "success"}
        detail={
          current.status === "ACTIVE" ? `${destination} · ${t.remaining(remaining)}` : destination
        }
        onPress={() => nav.navigate({ name: "journeyDetails", journeyId: current.id })}
        testID="journeys-ongoing-row"
      />
    );
  }

  return (
    <View style={styles.card} testID="journeys-home-section">
      <Text style={styles.title}>{t.sectionTitle}</Text>

      {current ? (
        <View style={styles.block}>
          <Text
            style={
              current.status === "OVERDUE" || deadlineReached ? styles.overdue : styles.statusOn
            }
            accessibilityRole="header"
          >
            {current.status === "OVERDUE"
              ? t.overdueTitle
              : deadlineReached
                ? t.deadlineReachedTitle
                : t.activeTitle}
          </Text>
          <Text style={styles.body}>
            {current.destinationLabel ? t.destination(current.destinationLabel) : t.noDestination}
          </Text>
          {current.status === "ACTIVE" ? (
            <>
              <Text style={styles.body}>
                {t.expectedArrival(formatTime(current.expectedArrivalAt))}
              </Text>
              <Text style={styles.muted}>{t.remaining(remaining)}</Text>
            </>
          ) : (
            <>
              <Text style={styles.muted}>{t.ownerOverdue}</Text>
              <Text style={styles.body}>{t.ownerOverdueAction}</Text>
            </>
          )}

          <PrimaryButton
            label={t.arrived}
            onPress={() => void run(() => api.arriveJourney(current.id).then(stopDeviceStatus))}
            loading={busy}
          />
          {confirmingCancel ? (
            <View style={styles.inlineActions}>
              <Pressable
                style={[styles.confirmButton, styles.confirmDanger]}
                onPress={() => void run(() => api.cancelJourney(current.id).then(stopDeviceStatus))}
                disabled={busy}
                accessibilityRole="button"
              >
                <Text style={styles.confirmDangerText}>{t.confirmCancel}</Text>
              </Pressable>
              <Pressable
                style={styles.confirmButton}
                onPress={() => setConfirmingCancel(false)}
                disabled={busy}
                accessibilityRole="button"
              >
                <Text style={styles.secondaryText}>{t.keep}</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={() => setConfirmingCancel(true)}
              disabled={busy}
              accessibilityRole="button"
            >
              <Text style={styles.cancelText}>{t.cancel}</Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => nav.navigate({ name: "journeyDetails", journeyId: current.id })}
            accessibilityRole="button"
          >
            <Text style={styles.link}>{t.viewDetails}</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.block}>
          <Text style={styles.body}>{t.intro}</Text>
          <PrimaryButton
            label={t.start}
            onPress={() => nav.navigate({ name: "newJourney" })}
            disabled={journeys === null}
          />
        </View>
      )}

      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  block: { gap: 10 },
  title: { color: colors.primaryText, fontSize: 16, fontWeight: "700" },
  body: { color: colors.primaryText, fontSize: 15, lineHeight: 22 },
  muted: { color: colors.mutedText, fontSize: 14, lineHeight: 20 },
  statusOn: { color: colors.accent, fontSize: 15, fontWeight: "800" },
  overdue: { color: colors.danger, fontSize: 15, fontWeight: "800" },
  link: { color: colors.primary, fontWeight: "700", textAlign: "center" },
  cancelText: { color: colors.danger, fontWeight: "800", textAlign: "center", paddingVertical: 8 },
  inlineActions: { flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" },
  confirmButton: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  confirmDanger: { backgroundColor: colors.danger, borderColor: colors.danger },
  confirmDangerText: { color: "#450a0a", fontWeight: "800" },
  secondaryText: { color: colors.primaryText, fontWeight: "600" },
  error: { color: colors.danger, fontSize: 14 },
});
