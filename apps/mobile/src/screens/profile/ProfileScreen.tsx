import { useCallback, useEffect, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../../auth/AuthContext";
import { NotificationsCard } from "../../components/NotificationsCard";
import { ProfilePhotoEditor } from "../../components/ProfilePhotoEditor";
import { Card, ListGroup, ListRow, SectionHeader } from "../../components/ui/primitives";
import { TabScreen } from "../../components/ui/TabScreen";
import { PRIVACY_CONTACT_EMAIL, PRIVACY_POLICY_URL } from "../../config";
import { strings } from "../../i18n/pt-BR";
import { buildInfoLabel } from "../../lib/build-info";
import { useProfilePhotosEnabled } from "../../profile-photo/useProfilePhoto";
import { colors } from "../../theme/colors";
import { spacing, typography } from "../../theme/tokens";
import type { Nav } from "../../navigation/types";

/**
 * Perfil (aba), em três seções:
 *
 * - **Minha conta** — foto de perfil (ADR 0022) e dados da conta.
 * - **Preferências de segurança** — SOS discreto, bateria e conexão,
 *   notificações e Locais Seguros. São preferências e consentimentos DESTA
 *   conta; não confundir com as flags globais do servidor (um recurso ainda
 *   em homologação simplesmente não aparece ou avisa que está indisponível).
 * - **Privacidade e conta** — permissões do aparelho, política, pedido de
 *   cópia dos dados (por e-mail, como a política descreve), sair, excluir a
 *   conta e a versão do app.
 */
export function ProfileScreen({ nav }: { nav: Nav }): React.JSX.Element {
  const { user, api, signOut, sessionPersistent } = useAuth();
  const t = strings.profileV2;
  const enabled = useProfilePhotosEnabled();
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  const [signingOut, setSigningOut] = useState(false);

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

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  }

  function requestDataCopy() {
    // Só o assunto: nenhum dado pessoal vai na URL.
    const subject = encodeURIComponent(t.dataCopySubject);
    void Linking.openURL(`mailto:${PRIVACY_CONTACT_EMAIL}?subject=${subject}`);
  }

  return (
    <TabScreen title={t.title} testID="profile-screen">
      <SectionHeader title={t.account} />
      <Card>
        <ProfilePhotoEditor
          currentVersion={version}
          uploadsEnabled={enabled}
          onChanged={(summary) => setVersion(summary?.version ?? null)}
          onStale={() => void load()}
        />
        <View style={styles.divider} />
        <View style={styles.identity}>
          <Text style={styles.name}>{user?.name}</Text>
          <Text style={typography.bodyMuted}>{user?.email}</Text>
        </View>
      </Card>

      <SectionHeader title={t.safety} />
      <ListGroup>
        <ListRow
          icon="shield"
          label={t.discreetSos}
          description={t.discreetSosDescription}
          onPress={() => nav.navigate({ name: "discreetSosSettings" })}
          testID="home-discreet-sos-settings"
        />
        <ListRow
          icon="battery"
          label={t.deviceStatus}
          description={t.deviceStatusDescription}
          onPress={() => nav.navigate({ name: "deviceStatusSettings" })}
          testID="home-device-status-settings"
        />
        <ListRow
          icon="pin"
          label={t.safePlaces}
          description={t.safePlacesDescription}
          onPress={() => nav.navigate({ name: "safePlaces" })}
          testID="profile-safe-places"
        />
      </ListGroup>
      <NotificationsCard />
      <Text style={typography.caption}>{t.safetyNote}</Text>

      <SectionHeader title={t.privacy} />
      <ListGroup>
        <ListRow
          icon="lock"
          label={t.permissions}
          description={t.permissionsDescription}
          onPress={() => void Linking.openSettings()}
          testID="profile-permissions"
        />
        <ListRow
          icon="doc"
          label={t.privacyPolicy}
          onPress={() => void Linking.openURL(PRIVACY_POLICY_URL)}
          testID="profile-privacy-policy"
        />
        <ListRow
          icon="mail"
          label={t.dataCopy}
          description={t.dataCopyDescription}
          onPress={requestDataCopy}
          testID="profile-data-copy"
        />
      </ListGroup>
      <ListGroup>
        <ListRow
          icon="logout"
          label={t.signOut}
          onPress={() => void handleSignOut()}
          loading={signingOut}
          destructive
          hideChevron
          testID="home-logout"
        />
        <ListRow
          icon="trash"
          label={t.deleteAccount}
          onPress={() => nav.navigate({ name: "deleteAccount" })}
          destructive
          testID="home-delete-account"
        />
      </ListGroup>

      {!sessionPersistent ? (
        <Text style={styles.webNote}>
          Ambiente web de demonstração: a sessão não persiste após recarregar a página.
        </Text>
      ) : null}
      <Text style={typography.caption}>{strings.home.disclaimer}</Text>
      <Text style={styles.buildInfo} accessibilityLabel={t.version}>
        {buildInfoLabel()}
      </Text>
    </TabScreen>
  );
}

const styles = StyleSheet.create({
  divider: { height: 1, backgroundColor: colors.border },
  identity: { gap: spacing.xxs },
  name: { color: colors.primaryText, fontSize: 18, fontWeight: "800" },
  webNote: { color: colors.mutedText, fontSize: 12, fontStyle: "italic" },
  buildInfo: { color: colors.mutedText, fontSize: 11, textAlign: "center" },
});
