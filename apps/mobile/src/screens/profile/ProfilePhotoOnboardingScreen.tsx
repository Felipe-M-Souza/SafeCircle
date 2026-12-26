import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { ProfilePhotoEditor } from "../../components/ProfilePhotoEditor";
import { Screen } from "../../components/Screen";
import { strings } from "../../i18n/pt-BR";
import { useProfilePhotosEnabled } from "../../profile-photo/useProfilePhoto";
import { colors } from "../../theme/colors";
import type { Nav } from "../../navigation/types";

/**
 * Etapa OPCIONAL logo depois de criar a conta (ADR 0022). A conta e a sessão
 * já existem: pular, falhar ou ficar sem internet aqui não muda nada no
 * cadastro, no login nem nos recursos de emergência. "Adicionar depois" leva à
 * Home; a foto pode ser enviada a qualquer momento em "Meu perfil".
 */
export function ProfilePhotoOnboardingScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { dismissProfileSetup, api } = useAuth();
  // Normalmente null (conta nova). Se um envio chegou ao servidor mas a
  // resposta se perdeu, o 412 recarrega a versão real e o retry se recupera.
  const [version, setVersion] = useState<string | null>(null);
  const t = strings.profilePhoto;
  const enabled = useProfilePhotosEnabled();

  // Saiu da etapa por qualquer caminho (inclusive Voltar): não aparece de novo.
  useEffect(() => () => dismissProfileSetup(), [dismissProfileSetup]);

  const finish = () => {
    dismissProfileSetup();
    nav.reset({ name: "home" });
  };

  return (
    <Screen title={t.onboardingTitle}>
      <Text style={styles.body}>{t.onboardingBody}</Text>
      <View style={styles.card}>
        <ProfilePhotoEditor
          currentVersion={version}
          uploadsEnabled={enabled}
          onChanged={(summary) => {
            if (summary) finish();
            else setVersion(null);
          }}
          onStale={() => {
            api.me().then(
              (me) => setVersion(me.profilePhoto?.version ?? null),
              () => undefined,
            );
          }}
        />
      </View>
      <Pressable
        onPress={finish}
        accessibilityRole="button"
        style={styles.later}
        testID="profile-photo-add-later"
      >
        <Text style={styles.laterText}>{t.addLater}</Text>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { color: colors.mutedText, fontSize: 15, lineHeight: 22 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
  },
  later: { paddingVertical: 14, alignItems: "center" },
  laterText: { color: colors.primary, fontSize: 16, fontWeight: "700" },
});
