import { memo, useEffect, useState } from "react";
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { strings } from "../i18n/pt-BR";
import { AVATAR_TEXT_COLOR, avatarColorFor, initialsOf } from "../profile-photo/initials";
import { useProfilePhoto } from "../profile-photo/useProfilePhoto";

export interface AvatarProps {
  /** Pessoa que a tela JÁ pode mostrar. Sem id → só iniciais. */
  userId?: string | null;
  name: string;
  size?: number;
  /** Versão da foto quando a resposta da API a trouxe (lista de membros, /me). */
  versionHint?: string | null;
  /** Mostra este URI em vez do cache (pré-visualização antes de enviar). */
  previewUri?: string | null;
  /** Borda de estado (ex.: marcador ativo/desatualizado no mapa). */
  borderColor?: string;
  borderWidth?: number;
  /**
   * Mostra a foto sem a transição de entrada do Android (300 ms). O marcador
   * do mapa vira um bitmap: com a transição, a captura pegava a foto ainda
   * transparente e o marcador ficava só com o anel.
   */
  instant?: boolean;
  /** A imagem (ou as iniciais) terminou de desenhar — usado pelo marcador do mapa. */
  onRendered?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Avatar circular reutilizável (ADR 0022): foto quando existe e pode ser
 * vista; senão — ausente, lenta, com erro ou sem autorização — as iniciais da
 * pessoa, com contraste AA. Nunca bloqueia a tela nem lança erro.
 */
export const Avatar = memo(function Avatar({
  userId,
  name,
  size = 40,
  versionHint,
  previewUri,
  borderColor,
  borderWidth = 0,
  instant = false,
  onRendered,
  style,
  testID,
}: AvatarProps): React.JSX.Element {
  const cached = useProfilePhoto(previewUri ? null : userId, versionHint);
  const uri = previewUri ?? cached;
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showPhoto = uri !== null && uri !== failedUri;

  // Iniciais desenham na hora: avisa no próximo ciclo.
  useEffect(() => {
    if (showPhoto || !onRendered) return undefined;
    const timer = setTimeout(onRendered, 0);
    return () => clearTimeout(timer);
  }, [showPhoto, onRendered]);

  const frame = {
    width: size,
    height: size,
    borderRadius: size / 2,
    borderWidth,
    borderColor: borderColor ?? "transparent",
  };

  if (showPhoto) {
    return (
      <View style={[styles.base, frame, style]} testID={testID} accessible>
        <Image
          source={{ uri }}
          style={styles.image}
          accessibilityLabel={strings.profilePhoto.avatarLabel(name)}
          testID={testID ? `${testID}-image` : "avatar-image"}
          onLoad={onRendered}
          onError={() => setFailedUri(uri)}
          // Android: sem cache em disco do Fresco para `data:` (só memória).
          resizeMode="cover"
          fadeDuration={instant ? 0 : undefined}
        />
      </View>
    );
  }

  return (
    <View
      style={[styles.base, frame, { backgroundColor: avatarColorFor(userId ?? name) }, style]}
      testID={testID}
      accessible
      accessibilityLabel={strings.profilePhoto.initialsLabel(name)}
    >
      <Text
        style={[styles.initials, { fontSize: Math.max(10, Math.round(size * 0.4)) }]}
        testID={testID ? `${testID}-initials` : "avatar-initials"}
        allowFontScaling={false}
      >
        {initialsOf(name)}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create({
  base: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
  image: { width: "100%", height: "100%" },
  initials: { color: AVATAR_TEXT_COLOR, fontWeight: "800" },
});
