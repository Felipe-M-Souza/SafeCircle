import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../auth/AuthContext";
import { strings, translateApiError } from "../i18n/pt-BR";
import { ApiError } from "../lib/api";
import { base64ToBytes } from "../profile-photo/photo-transport";
import { pickProfilePhoto, type PickSource } from "../profile-photo/pick-photo";
import { groupPhotoStore } from "../profile-photo/ProfilePhotoStore";
import { colors } from "../theme/colors";
import { GroupAvatar } from "./GroupAvatar";
import { PrimaryButton } from "./PrimaryButton";

type State =
  | { kind: "idle" }
  | { kind: "choosing" }
  | { kind: "preparing" }
  | { kind: "preview"; dataUri: string; base64: string }
  | { kind: "uploading"; dataUri: string; base64: string; progress: number }
  | { kind: "confirmRemove" }
  | { kind: "removing" };

export interface GroupPhotoEditorProps {
  groupId: string;
  groupName: string;
  /** Versão atual (`null` = sem foto). */
  currentVersion: string | null;
  /** OWNER/ADMIN: pode trocar e remover. */
  canEdit: boolean;
  /** O servidor aceita fotos agora? Desligado: só remover. */
  uploadsEnabled: boolean;
  /** A foto mudou ou foi removida (ou mudou em outro aparelho): recarregar. */
  onChanged: () => void;
}

/**
 * Foto do grupo (missão 05.03): mesmo fluxo da foto de perfil — galeria
 * (seletor do sistema, sem permissão de armazenamento) ou câmera (permissão
 * pedida só no toque), recorte 1:1 e redução no aparelho, pré-visualização e
 * confirmação. O servidor reprocessa e remove EXIF/GPS. Cancelar ou falhar
 * mantém a foto atual (ou o ícone genérico).
 */
export function GroupPhotoEditor({
  groupId,
  groupName,
  currentVersion,
  canEdit,
  uploadsEnabled,
  onChanged,
}: GroupPhotoEditorProps): React.JSX.Element {
  const { api } = useAuth();
  const t = strings.groupDetails;
  const [state, setState] = useState<State>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const versionRef = useRef(currentVersion);
  versionRef.current = currentVersion;
  // Versão VISTA quando a edição começou (Codex P2): se outra pessoa trocar a
  // foto enquanto esta prévia está aberta, o envio usa a versão antiga e o
  // servidor responde 412 — nunca sobrescreve sem querer a foto que esta
  // pessoa não viu. `undefined` = sem edição em curso.
  const editBaseRef = useRef<string | null | undefined>(undefined);
  function beginEdit(next: State) {
    editBaseRef.current = versionRef.current;
    setState(next);
  }
  function baseVersion(): string | null {
    if (editBaseRef.current === undefined) editBaseRef.current = versionRef.current;
    return editBaseRef.current;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  async function choose(source: PickSource) {
    setError(null);
    setNotice(null);
    setState({ kind: "preparing" });
    const result = await pickProfilePhoto(source);
    if (!mountedRef.current) return;
    if (result.kind === "picked") {
      setState({ kind: "preview", dataUri: result.dataUri, base64: result.base64 });
    } else if (result.kind === "denied") {
      setCameraBlocked(result.blocked);
      setError(
        result.blocked ? strings.profilePhoto.cameraBlocked : strings.profilePhoto.cameraDenied,
      );
      setState({ kind: "idle" });
    } else if (result.kind === "error") {
      setError(strings.profilePhoto.pickFailed);
      setState({ kind: "idle" });
    } else {
      setState({ kind: "idle" });
    }
  }

  function handleConflict(err: unknown) {
    if (err instanceof ApiError && err.code === "PROFILE_PHOTO_CONFLICT") {
      // A pessoa foi avisada de que a foto mudou: tentar de novo agora é uma
      // decisão explícita e usa a versão atual (recarregada por onChanged).
      editBaseRef.current = undefined;
      setError(t.photoStale);
      onChanged();
      return true;
    }
    return false;
  }

  async function upload(dataUri: string, base64: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setState({ kind: "uploading", dataUri, base64, progress: 0 });
    try {
      const version = baseVersion();
      const summary = await api.uploadGroupPhoto(
        groupId,
        base64ToBytes(base64),
        version ? { replace: version } : "create",
        {
          signal: controller.signal,
          onProgress: (fraction) => {
            if (mountedRef.current && abortRef.current === controller) {
              setState({
                kind: "uploading",
                dataUri,
                base64,
                progress: Math.round(fraction * 100),
              });
            }
          },
        },
      );
      if (!mountedRef.current || controller.signal.aborted) return;
      groupPhotoStore.setLocal(groupId, dataUri, summary.version);
      editBaseRef.current = undefined;
      setState({ kind: "idle" });
      setNotice(t.photoSaved);
      onChanged();
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setState({ kind: "preview", dataUri, base64 });
      if (!handleConflict(err)) setError(translateApiError(err, strings.common.genericError));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  async function remove() {
    setError(null);
    setNotice(null);
    setState({ kind: "removing" });
    try {
      await api.deleteGroupPhoto(groupId, baseVersion());
      if (!mountedRef.current) return;
      groupPhotoStore.removeLocal(groupId);
      editBaseRef.current = undefined;
      setState({ kind: "idle" });
      setNotice(t.photoRemoved);
      onChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setState({ kind: "idle" });
      if (!handleConflict(err)) setError(translateApiError(err, strings.common.genericError));
    }
  }

  function cancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    editBaseRef.current = undefined;
    setError(null);
    setState({ kind: "idle" });
  }

  const preview = state.kind === "preview" || state.kind === "uploading" ? state.dataUri : null;
  const busy =
    state.kind === "preparing" || state.kind === "uploading" || state.kind === "removing";

  return (
    <View style={styles.root} testID="group-photo-editor">
      <GroupAvatar
        groupId={groupId}
        name={groupName}
        photoVersion={currentVersion}
        previewUri={preview}
        size={88}
        testID="group-photo-avatar"
      />
      {preview ? <Text style={styles.hint}>{t.photoPreviewHint}</Text> : null}
      {state.kind === "uploading" ? (
        <Text style={styles.hint} testID="group-photo-progress">
          {t.photoUploading(state.progress)}
        </Text>
      ) : null}
      {error ? (
        <View style={styles.inline}>
          <Text style={styles.error} testID="group-photo-error">
            {error}
          </Text>
          {cameraBlocked ? (
            <Pressable onPress={() => void Linking.openSettings()} accessibilityRole="button">
              <Text style={styles.link}>{strings.profilePhoto.openSettings}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {notice ? (
        <Text style={styles.notice} testID="group-photo-notice">
          {notice}
        </Text>
      ) : null}

      {!canEdit ? null : state.kind === "preview" || state.kind === "uploading" ? (
        <View style={styles.actions}>
          <PrimaryButton
            label={t.photoSave}
            onPress={() => void upload(state.dataUri, state.base64)}
            loading={state.kind === "uploading"}
            testID="group-photo-save"
          />
          <Pressable onPress={cancel} accessibilityRole="button" testID="group-photo-cancel">
            <Text style={styles.link}>{t.cancel}</Text>
          </Pressable>
        </View>
      ) : state.kind === "choosing" ? (
        <View style={styles.actions}>
          <SmallButton
            label={t.photoFromGallery}
            onPress={() => void choose("gallery")}
            testID="group-photo-gallery"
          />
          <SmallButton
            label={t.photoFromCamera}
            onPress={() => void choose("camera")}
            testID="group-photo-camera"
          />
          <Pressable onPress={cancel} accessibilityRole="button">
            <Text style={styles.link}>{t.cancel}</Text>
          </Pressable>
        </View>
      ) : state.kind === "confirmRemove" ? (
        <View style={styles.confirm}>
          <Text style={styles.body}>{t.confirmRemovePhoto}</Text>
          <View style={styles.inline}>
            <SmallButton
              label={t.confirm}
              onPress={() => void remove()}
              danger
              testID="group-photo-remove-confirm"
            />
            <Pressable onPress={cancel} accessibilityRole="button">
              <Text style={styles.link}>{t.cancel}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          {uploadsEnabled ? (
            <SmallButton
              label={currentVersion ? t.changePhoto : t.addPhoto}
              onPress={() => beginEdit({ kind: "choosing" })}
              disabled={busy}
              testID="group-photo-change"
            />
          ) : null}
          {currentVersion ? (
            <SmallButton
              label={t.removePhoto}
              onPress={() => beginEdit({ kind: "confirmRemove" })}
              disabled={busy}
              danger
              testID="group-photo-remove"
            />
          ) : null}
        </View>
      )}
      {canEdit && uploadsEnabled ? <Text style={styles.hint}>{t.photoPrivacy}</Text> : null}
    </View>
  );
}

function SmallButton({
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
      style={[
        styles.button,
        danger ? styles.buttonDanger : null,
        disabled ? styles.disabled : null,
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      testID={testID}
    >
      <Text style={[styles.buttonText, danger ? styles.dangerText : null]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: "center", gap: 10 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, justifyContent: "center" },
  inline: { flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "center" },
  confirm: { gap: 10, alignItems: "center" },
  body: { color: colors.primaryText, fontSize: 15, textAlign: "center" },
  hint: { color: colors.mutedText, fontSize: 13, textAlign: "center" },
  notice: { color: colors.success, fontSize: 14 },
  error: { color: colors.danger, fontSize: 14 },
  link: { color: colors.primary, fontWeight: "700" },
  button: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 44,
    justifyContent: "center",
  },
  buttonDanger: { borderColor: colors.danger },
  buttonText: { color: colors.primaryText, fontWeight: "600" },
  dangerText: { color: colors.danger },
  disabled: { opacity: 0.5 },
});
