import { memo, useState } from "react";
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { strings } from "../i18n/pt-BR";
import { groupPhotoStore } from "../profile-photo/ProfilePhotoStore";
import { useProfilePhoto } from "../profile-photo/useProfilePhoto";
import { colors } from "../theme/colors";
import { Icon } from "./ui/Icon";

export interface GroupAvatarProps {
  groupId: string;
  name: string;
  /** Versão da foto vinda da lista/detalhe do grupo (`null` = sem foto). */
  photoVersion?: string | null;
  size?: number;
  /** Pré-visualização antes de enviar. */
  previewUri?: string | null;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Foto do grupo (missão 05.03): a imagem quando existe e a conta pode vê-la
 * (só membros); senão — sem foto, recurso desligado, erro ou sem acesso — um
 * ícone genérico de grupo. Nunca bloqueia a tela.
 */
export const GroupAvatar = memo(function GroupAvatar({
  groupId,
  name,
  photoVersion,
  size = 44,
  previewUri,
  style,
  testID = "group-avatar",
}: GroupAvatarProps): React.JSX.Element {
  const t = strings.groupDetails;
  // Sem versão conhecida (null) não há o que baixar; ausente (API antiga) também não.
  const cached = useProfilePhoto(
    previewUri || !photoVersion ? null : groupId,
    photoVersion,
    groupPhotoStore,
  );
  const uri = previewUri ?? (photoVersion ? cached : null);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const frame = { width: size, height: size, borderRadius: size / 2 };

  if (uri && uri !== failedUri) {
    return (
      <View style={[styles.base, frame, style]} testID={testID}>
        <Image
          source={{ uri }}
          style={styles.image}
          resizeMode="cover"
          accessibilityLabel={t.groupPhotoLabel(name)}
          testID={`${testID}-image`}
          onError={() => setFailedUri(uri)}
        />
      </View>
    );
  }
  return (
    <View
      style={[styles.base, styles.generic, frame, style]}
      testID={testID}
      accessible
      accessibilityLabel={t.genericGroupIcon(name)}
    >
      <View testID={`${testID}-generic`}>
        <Icon name="groups" size={Math.round(size * 0.5)} color={colors.info} />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  base: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
  generic: {
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  image: { width: "100%", height: "100%" },
});
