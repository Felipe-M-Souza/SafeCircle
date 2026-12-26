import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../auth/AuthContext";
import { strings, translateApiError } from "../i18n/pt-BR";
import { ApiError, type ProfilePhotoSummary } from "../lib/api";
import { base64ToBytes } from "../profile-photo/photo-transport";
import { pickProfilePhoto, type PickSource } from "../profile-photo/pick-photo";
import { profilePhotoStore } from "../profile-photo/ProfilePhotoStore";
import { colors } from "../theme/colors";
import { Avatar } from "./Avatar";
import { PrimaryButton } from "./PrimaryButton";

type State =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "preview"; dataUri: string; base64: string }
  | { kind: "uploading"; dataUri: string; base64: string; progress: number }
  | { kind: "confirmRemove" }
  | { kind: "removing" };

export interface ProfilePhotoEditorProps {
  /** Versão atual da própria foto (`null` = sem foto; `undefined` = carregando). */
  currentVersion: string | null | undefined;
  /** O servidor aceita fotos novas agora? Desligado: só remover. */
  uploadsEnabled: boolean;
  /** A foto mudou (nova versão) ou foi removida (`null`). */
  onChanged?: (summary: ProfilePhotoSummary | null) => void;
  /** A foto mudou em outro aparelho (412): recarregar a versão atual. */
  onStale?: () => void;
  /** Tamanho do avatar exibido. */
  avatarSize?: number;
}

/**
 * Adicionar, trocar, remover e cancelar a foto de perfil (ADR 0022).
 *
 * Nada aqui é pré-requisito de outra coisa: falhar, cancelar ou ficar sem
 * internet só mantém a foto atual (ou as iniciais). A permissão de câmera é
 * pedida apenas no toque em "Tirar foto". O envio é cancelado ao sair da tela
 * ou da conta, e uma resposta que chega depois disso não altera nada.
 */
export function ProfilePhotoEditor({
  currentVersion,
  uploadsEnabled,
  onChanged,
  onStale,
  avatarSize = 112,
}: ProfilePhotoEditorProps): React.JSX.Element {
  const { user, api } = useAuth();
  const t = strings.profilePhoto;
  const [state, setState] = useState<State>({ kind: "idle" });
  const [error, setError] = useState<{ message: string; retry?: () => void } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const accountId = user?.id ?? null;
  const hasPhoto = typeof currentVersion === "string";
  // Versão mais recente, lida no MOMENTO do pedido: um "Tentar novamente"
  // guardado antes de recarregar a versão (412) usa a nova, não a do erro.
  const versionRef = useRef(currentVersion);
  versionRef.current = currentVersion;
  const busy =
    state.kind === "preparing" || state.kind === "uploading" || state.kind === "removing";

  /** Ainda é a mesma conta e a mesma tela? Senão a resposta é ignorada. */
  const stillCurrent = (startedFor: string | null) =>
    mountedRef.current && startedFor !== null && profilePhotoStore.currentAccount() === startedFor;

  async function choose(source: PickSource) {
    setError(null);
    setNotice(null);
    setCameraBlocked(false);
    setState({ kind: "preparing" });
    const startedFor = accountId;
    const result = await pickProfilePhoto(source);
    if (!stillCurrent(startedFor)) return;
    if (result.kind === "picked") {
      setState({ kind: "preview", dataUri: result.dataUri, base64: result.base64 });
      return;
    }
    setState({ kind: "idle" });
    if (result.kind === "denied") {
      setCameraBlocked(result.blocked);
      setError({ message: result.blocked ? t.cameraBlocked : t.cameraDenied });
    } else if (result.kind === "error") {
      setError({ message: t.pickFailed });
    }
    // "cancelled": nada muda, sem mensagem.
  }

  function errorMessage(err: unknown): string {
    if (err instanceof ApiError && err.code === "NETWORK") return t.offline;
    return translateApiError(err, t.uploadFailed);
  }

  async function upload(dataUri: string, base64: string) {
    if (!accountId) return;
    setError(null);
    setState({ kind: "uploading", dataUri, base64, progress: 0 });
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const startedFor = accountId;
    try {
      const summary = await api.uploadProfilePhoto(
        base64ToBytes(base64),
        typeof versionRef.current === "string" ? { replace: versionRef.current } : "create",
        {
          signal: controller.signal,
          onProgress: (fraction) => {
            if (!stillCurrent(startedFor)) return;
            setState((prev) =>
              prev.kind === "uploading"
                ? { ...prev, progress: Math.min(99, Math.round(fraction * 100)) }
                : prev,
            );
          },
        },
      );
      if (!stillCurrent(startedFor)) return;
      profilePhotoStore.setOwn(startedFor, dataUri, summary.version);
      setState({ kind: "idle" });
      setNotice(t.saved);
      onChanged?.(summary);
    } catch (err) {
      if (!stillCurrent(startedFor) || controller.signal.aborted) return;
      setState({ kind: "preview", dataUri, base64 });
      setError({ message: errorMessage(err), retry: () => void upload(dataUri, base64) });
      if (err instanceof ApiError && err.code === "PROFILE_PHOTO_CONFLICT") {
        // Mudou em outro aparelho: a tela recarrega a versão atual.
        onStale?.();
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  async function remove() {
    if (!accountId) return;
    setError(null);
    setNotice(null);
    setState({ kind: "removing" });
    const startedFor = accountId;
    try {
      await api.deleteProfilePhoto(versionRef.current ?? null);
      if (!stillCurrent(startedFor)) return;
      profilePhotoStore.removeOwn(startedFor);
      setState({ kind: "idle" });
      setNotice(t.removed);
      onChanged?.(null);
    } catch (err) {
      if (!stillCurrent(startedFor)) return;
      setState({ kind: "idle" });
      setError({ message: errorMessage(err), retry: () => void remove() });
      if (err instanceof ApiError && err.code === "PROFILE_PHOTO_CONFLICT") onStale?.();
    }
  }

  function cancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    setError(null);
    setState({ kind: "idle" });
  }

  const preview = state.kind === "preview" || state.kind === "uploading" ? state.dataUri : null;

  return (
    <View style={styles.root} testID="profile-photo-editor">
      <View style={styles.avatarRow}>
        <Avatar
          userId={accountId}
          name={user?.name ?? ""}
          size={avatarSize}
          versionHint={currentVersion}
          previewUri={preview}
          testID="profile-photo-avatar"
        />
      </View>

      {preview ? <Text style={styles.hint}>{t.previewHint}</Text> : null}

      {state.kind === "preparing" ? <Text style={styles.status}>{t.preparing}</Text> : null}
      {state.kind === "uploading" ? (
        <View style={styles.progressBlock} accessibilityLiveRegion="polite">
          <Text style={styles.status} testID="profile-photo-progress">
            {t.uploading(state.progress)}
          </Text>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${state.progress}%` }]} />
          </View>
        </View>
      ) : null}
      {state.kind === "removing" ? <Text style={styles.status}>{t.removing}</Text> : null}

      {error ? (
        <View style={styles.errorBlock}>
          <Text style={styles.error} testID="profile-photo-error">
            {error.message}
          </Text>
          {error.retry ? (
            <Pressable
              onPress={error.retry}
              accessibilityRole="button"
              testID="profile-photo-retry"
            >
              <Text style={styles.link}>{t.retry}</Text>
            </Pressable>
          ) : null}
          {cameraBlocked ? (
            <Pressable onPress={() => void Linking.openSettings()} accessibilityRole="button">
              <Text style={styles.link}>{t.openSettings}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {notice ? (
        <Text style={styles.notice} testID="profile-photo-notice">
          {notice}
        </Text>
      ) : null}

      {state.kind === "preview" || state.kind === "uploading" ? (
        <View style={styles.actions}>
          <PrimaryButton
            label={t.confirm}
            onPress={() => void upload(state.dataUri, state.base64)}
            loading={state.kind === "uploading"}
            testID="profile-photo-confirm"
          />
          <SecondaryButton
            label={t.chooseAnother}
            onPress={() => void choose("gallery")}
            disabled={state.kind === "uploading"}
            testID="profile-photo-choose-another"
          />
          <SecondaryButton label={t.cancel} onPress={cancel} testID="profile-photo-cancel" />
        </View>
      ) : state.kind === "confirmRemove" ? (
        <View style={styles.confirmBar}>
          <Text style={styles.body}>{t.confirmRemove}</Text>
          <View style={styles.inline}>
            <SecondaryButton
              label={t.confirmRemoveYes}
              onPress={() => void remove()}
              danger
              testID="profile-photo-remove-confirm"
            />
            <SecondaryButton
              label={t.cancel}
              onPress={() => setState({ kind: "idle" })}
              testID="profile-photo-remove-cancel"
            />
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          {uploadsEnabled ? (
            <>
              <PrimaryButton
                label={t.pickGallery}
                onPress={() => void choose("gallery")}
                disabled={busy}
                testID="profile-photo-gallery"
              />
              <SecondaryButton
                label={t.takePhoto}
                onPress={() => void choose("camera")}
                disabled={busy}
                testID="profile-photo-camera"
              />
            </>
          ) : (
            <Text style={styles.muted} testID="profile-photo-unavailable">
              {hasPhoto ? t.unavailableWithPhoto : t.unavailable}
            </Text>
          )}
          {hasPhoto ? (
            <SecondaryButton
              label={t.remove}
              onPress={() => setState({ kind: "confirmRemove" })}
              disabled={busy}
              danger
              testID="profile-photo-remove"
            />
          ) : null}
        </View>
      )}

      <Text style={styles.note}>{t.visibility}</Text>
    </View>
  );
}

function SecondaryButton({
  label,
  onPress,
  disabled = false,
  danger = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
  testID?: string;
}): React.JSX.Element {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      testID={testID}
      style={[
        styles.secondary,
        danger ? styles.secondaryDanger : null,
        disabled ? styles.dim : null,
      ]}
    >
      <Text style={[styles.secondaryText, danger ? styles.dangerText : null]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { gap: 14 },
  avatarRow: { alignItems: "center", paddingVertical: 4 },
  hint: { color: colors.mutedText, fontSize: 13, textAlign: "center" },
  status: { color: colors.primaryText, fontSize: 14, textAlign: "center", fontWeight: "600" },
  progressBlock: { gap: 6 },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border,
    overflow: "hidden",
  },
  progressFill: { height: 6, backgroundColor: colors.primary },
  errorBlock: { gap: 8, alignItems: "center" },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20, textAlign: "center" },
  notice: { color: colors.accent, fontSize: 14, textAlign: "center", fontWeight: "700" },
  link: { color: colors.primary, fontWeight: "700", textAlign: "center" },
  actions: { gap: 10 },
  confirmBar: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.danger,
    padding: 12,
    gap: 10,
  },
  inline: { flexDirection: "row", gap: 10, flexWrap: "wrap" },
  body: { color: colors.primaryText, fontSize: 14, lineHeight: 20 },
  muted: { color: colors.mutedText, fontSize: 14, lineHeight: 20, textAlign: "center" },
  note: { color: colors.mutedText, fontSize: 12, lineHeight: 18 },
  secondary: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: "center",
  },
  secondaryDanger: { borderColor: colors.danger },
  secondaryText: { color: colors.primaryText, fontSize: 15, fontWeight: "700" },
  dangerText: { color: colors.danger },
  dim: { opacity: 0.5 },
});
