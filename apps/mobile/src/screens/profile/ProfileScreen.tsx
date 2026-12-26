import { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { ProfilePhotoEditor } from "../../components/ProfilePhotoEditor";
import { Screen } from "../../components/Screen";
import { strings } from "../../i18n/pt-BR";
import { useProfilePhotosEnabled } from "../../profile-photo/useProfilePhoto";
import { colors } from "../../theme/colors";
import type { Nav } from "../../navigation/types";

/**
 * Meu perfil (ADR 0022): nome, e-mail e "Editar foto de perfil". Vale para
 * todas as contas, inclusive as criadas antes do recurso. A versão da foto
 * vem de `/me`; sem rede, a tela mostra as iniciais e continua utilizável.
 */
export function ProfileScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { user, api } = useAuth();
  const t = strings.profilePhoto;
  const enabled = useProfilePhotosEnabled();
  const [version, setVersion] = useState<string | null | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const me = await api.me();
      setVersion(me.profilePhoto?.version ?? null);
    } catch {
      // Sem /me: segue com "sem foto conhecida"; remover/enviar recarregam.
      setVersion(null);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Screen title={t.profileTitle} onBack={nav.goBack}>
      <View style={styles.card}>
        <ProfilePhotoEditor
          currentVersion={version}
          uploadsEnabled={enabled}
          onChanged={(summary) => setVersion(summary?.version ?? null)}
          onStale={() => void load()}
        />
      </View>
      <View style={styles.card}>
        <Text style={styles.name}>{user?.name}</Text>
        <Text style={styles.email}>{user?.email}</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 6,
  },
  name: { color: colors.primaryText, fontSize: 18, fontWeight: "800" },
  email: { color: colors.mutedText, fontSize: 14 },
});
