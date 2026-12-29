import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { strings } from "../i18n/pt-BR";
import { colors } from "../theme/colors";
import { DEFAULT_HOLD_DURATION_MS, useHoldGesture } from "./useHoldGesture";

/** Janela em que ainda dá para cancelar depois do gesto (≈ 3 s). */
export const DISCREET_COUNTDOWN_MS = 3000;

export type DiscreetSendResult = { ok: true } | { ok: false; message: string };

type Phase = "idle" | "countdown" | "sending" | "sent" | "failed" | "cancelled" | "practiceDone";

interface DiscreetSosTriggerProps {
  /**
   * `live`: depois da contagem chama `onSend` (cria o alerta de verdade).
   * `practice`: só treina o gesto — nunca chama a API nem avisa ninguém.
   */
  mode: "live" | "practice";
  /** Obrigatório em `live`. Só resolve `ok` depois da confirmação do servidor. */
  onSend?: () => Promise<DiscreetSendResult>;
  /**
   * Avisa quem contém o componente enquanto a contagem ou o envio estão em
   * andamento, para travar o que mudaria o destino (ex.: o grupo selecionado).
   */
  onActiveChange?: (active: boolean) => void;
  disabled?: boolean;
  holdDurationMs?: number;
  countdownMs?: number;
  testID?: string;
}

/**
 * Acionamento do SOS discreto (ADR 0018).
 *
 * Fluxo: segurar ~2 s → "Enviando..." com Cancelar por ~3 s → envio. Sem tela
 * vermelha, sem confirmação chamativa, mas também sem sucesso falso: "Solicitação
 * enviada." só aparece depois que o servidor confirmou; falha é dita com clareza
 * e oferece nova tentativa (que reaproveita a chave de idempotência no envio).
 */
export function DiscreetSosTrigger({
  mode,
  onSend,
  onActiveChange,
  disabled = false,
  holdDurationMs = DEFAULT_HOLD_DURATION_MS,
  countdownMs = DISCREET_COUNTDOWN_MS,
  testID = mode === "practice" ? "discreet-sos-practice" : "discreet-sos",
}: DiscreetSosTriggerProps): React.JSX.Element {
  const t = strings.discreetSos;
  const [phase, setPhase] = useState<Phase>("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const countdownRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Um único envio por vez, mesmo com toques repetidos em "Tentar novamente".
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (countdownRef.current) clearTimeout(countdownRef.current);
    };
  }, []);

  const send = useCallback(async () => {
    if (sendingRef.current || !onSend) return;
    sendingRef.current = true;
    setFailure(null);
    setPhase("sending");
    try {
      const result = await onSend();
      if (!mountedRef.current) return;
      if (result.ok) {
        setPhase("sent");
      } else {
        setFailure(result.message);
        setPhase("failed");
      }
    } catch {
      if (!mountedRef.current) return;
      setFailure(t.failed);
      setPhase("failed");
    } finally {
      sendingRef.current = false;
    }
  }, [onSend, t.failed]);

  const startCountdown = useCallback(() => {
    if (countdownRef.current) return;
    setFailure(null);
    setPhase("countdown");
    countdownRef.current = setTimeout(() => {
      countdownRef.current = null;
      if (mode === "practice") {
        setPhase("practiceDone");
      } else {
        void send();
      }
    }, countdownMs);
  }, [countdownMs, mode, send]);

  const cancelCountdown = useCallback(() => {
    if (countdownRef.current) {
      clearTimeout(countdownRef.current);
      countdownRef.current = null;
    }
    setPhase("cancelled");
  }, []);

  const busy = phase === "countdown" || phase === "sending";

  useEffect(() => {
    onActiveChange?.(busy);
  }, [busy, onActiveChange]);

  // Desmontar no meio da contagem cancela o envio; libera quem travou algo.
  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);
  const { progress, holding, startHold, cancelHold } = useHoldGesture({
    onComplete: startCountdown,
    holdDurationMs,
    inactive: disabled || busy || phase === "sent",
  });

  const statusText =
    phase === "countdown" || phase === "sending"
      ? t.sending
      : phase === "sent"
        ? t.sent
        : phase === "cancelled"
          ? t.cancelled
          : phase === "practiceDone"
            ? t.practiceDone
            : null;

  return (
    <View style={styles.wrapper}>
      {phase !== "sent" ? (
        <Pressable
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={
            mode === "practice" ? t.practiceAccessibilityLabel : t.triggerAccessibilityLabel
          }
          accessibilityHint={
            mode === "practice" ? t.practiceAccessibilityHint : t.triggerAccessibilityHint
          }
          accessibilityState={{ disabled: disabled || busy, busy }}
          disabled={disabled || busy}
          onPressIn={startHold}
          onPressOut={cancelHold}
          style={[styles.area, holding ? styles.areaHolding : null]}
        >
          <Text style={styles.label}>{mode === "practice" ? t.practiceStart : t.triggerLabel}</Text>
          <Text style={styles.hint}>{t.triggerHint}</Text>
          <View style={styles.track} accessible={false}>
            <View
              testID={`${testID}-progress`}
              style={[styles.fill, { width: `${Math.round(progress * 100)}%` }]}
            />
          </View>
        </Pressable>
      ) : null}

      {statusText ? (
        <View style={styles.statusRow}>
          <Text testID={`${testID}-status`} style={styles.status} accessibilityLiveRegion="polite">
            {statusText}
          </Text>
          {phase === "countdown" ? (
            <Pressable
              testID={`${testID}-cancel`}
              onPress={cancelCountdown}
              accessibilityRole="button"
              hitSlop={12}
            >
              <Text style={styles.link}>{t.cancel}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {phase === "failed" && failure ? (
        <View style={styles.statusRow}>
          <Text testID={`${testID}-error`} style={styles.error} accessibilityRole="alert">
            {failure}
          </Text>
          <Pressable
            testID={`${testID}-retry`}
            // Tentar de novo respeita `disabled` (ex.: preferências do atalho carregando).
            onPress={() => {
              if (!disabled) void send();
            }}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            hitSlop={12}
          >
            <Text style={styles.link}>{t.retry}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: 8 },
  // Visual neutro de propósito: parece uma opção comum da tela, não um botão de pânico.
  area: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 48,
    gap: 6,
  },
  areaHolding: { borderColor: colors.mutedText },
  label: { color: colors.primaryText, fontSize: 16, fontWeight: "600" },
  hint: { color: colors.mutedText, fontSize: 13 },
  track: { height: 3, borderRadius: 2, backgroundColor: colors.border, overflow: "hidden" },
  fill: { height: "100%", backgroundColor: colors.mutedText },
  statusRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 },
  status: { color: colors.mutedText, fontSize: 14 },
  error: { color: colors.danger, fontSize: 14, flexShrink: 1 },
  link: {
    color: colors.primaryText,
    fontSize: 14,
    fontWeight: "700",
    textDecorationLine: "underline",
    paddingVertical: 6,
  },
});
