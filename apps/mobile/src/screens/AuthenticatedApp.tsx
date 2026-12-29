import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { isTabRoot, type Nav, type Screen, type TabRoot } from "../navigation/types";
import { TabLockContext, TabLockStateContext } from "../navigation/tab-lock";
import { BottomTabBar } from "../components/BottomTabBar";
import { colors } from "../theme/colors";
import type { RealtimeEvent } from "../realtime/events";
import { useRealtimeEvents } from "../realtime/RealtimeProvider";
import { SosCenterScreen } from "./sos/SosCenterScreen";
import { ActivitiesScreen } from "./activities/ActivitiesScreen";
import { useHardwareBack } from "../navigation/useHardwareBack";
import {
  consumePendingTarget,
  subscribeNotificationOpen,
  type PendingTarget,
} from "../notifications/pending-alert";
import { AuthenticatedHomeScreen } from "./AuthenticatedHomeScreen";
import { GroupsListScreen } from "./groups/GroupsListScreen";
import { CreateGroupScreen } from "./groups/CreateGroupScreen";
import { GroupDetailsScreen } from "./groups/GroupDetailsScreen";
import { DeleteGroupScreen } from "./groups/DeleteGroupScreen";
import { InviteScreen } from "./groups/InviteScreen";
import { ReceivedInvitationsScreen } from "./groups/ReceivedInvitationsScreen";
import { ActiveAlertsScreen } from "./alerts/ActiveAlertsScreen";
import { AlertDetailsScreen } from "./alerts/AlertDetailsScreen";
import { NewCheckinScreen } from "./checkins/NewCheckinScreen";
import { CheckinDetailsScreen } from "./checkins/CheckinDetailsScreen";
import { GroupCheckinsScreen } from "./checkins/GroupCheckinsScreen";
import { NewJourneyScreen } from "./journeys/NewJourneyScreen";
import { JourneyDetailsScreen } from "./journeys/JourneyDetailsScreen";
import { GroupJourneysScreen } from "./journeys/GroupJourneysScreen";
import { DeleteAccountScreen } from "./account/DeleteAccountScreen";
import { SafePlacesScreen } from "./safe-places/SafePlacesScreen";
import { SafePlaceFormScreen } from "./safe-places/SafePlaceFormScreen";
import { DiscreetSosSettingsScreen } from "./discreet-sos/DiscreetSosSettingsScreen";
import { DeviceStatusSettingsScreen } from "./device-status/DeviceStatusSettingsScreen";
import { ProfileScreen } from "./profile/ProfileScreen";
import { ProfilePhotoOnboardingScreen } from "./profile/ProfilePhotoOnboardingScreen";
import { useAuth } from "../auth/AuthContext";
import { useProfilePhotoCapability } from "../profile-photo/useProfilePhoto";

function screenFor(target: PendingTarget): Screen {
  if (target.kind === "alert") return { name: "alertDetails", alertId: target.alertId };
  if (target.kind === "journey") return { name: "journeyDetails", journeyId: target.journeyId };
  if (target.kind === "invitations") return { name: "invitations" };
  if (target.kind === "discreetSos") return { name: "sos", shortcutAt: Date.now() };
  return { name: "checkinDetails", checkinId: target.checkinId };
}

/**
 * Aplica uma intenção externa à pilha. O atalho do SOS discreto abre a aba SOS
 * (raiz: Início embaixo, nada empilhado por cima); as demais empilham o detalhe.
 */
function stackWith(prev: Screen[], target: PendingTarget): Screen[] {
  if (target.kind === "discreetSos") return [{ name: "home" }, screenFor(target)];
  return [...prev, screenFor(target)];
}

/**
 * Navegação leve baseada em pilha para a área autenticada (Phases 2–7).
 * Mantém a solução simples, sem adicionar bibliotecas de navegação.
 *
 * Uma notificação tocada (alerta ou check-in vencido) abre a tela do
 * recurso — na montagem (app aberto pela notificação ou login após o toque)
 * ou imediatamente, se a área autenticada já estiver visível. A tela busca o
 * estado atual na API, que revalida a autorização. A Home fica sempre na base
 * da pilha (inclusive no cold start por push), então Voltar a partir do
 * recurso leva à Home, não para fora do app.
 *
 * Voltar do Android (botão/gesto): com tela anterior na pilha, volta uma tela
 * (mesmo efeito do "‹ Voltar" do cabeçalho); só na Home — a raiz real — o
 * sistema pode sair do app.
 *
 * Navegação inferior (design system v2): Início, Grupos, SOS, Atividades e
 * Perfil são raízes de aba. Trocar de aba deixa a pilha como [Início, aba] —
 * o Voltar de uma aba leva à Início e, de lá, o sistema pode sair. Navegar
 * para uma raiz de aba por `nav.navigate` equivale a tocar na aba. A barra só
 * aparece nas raízes; telas de detalhe continuam com "‹ Voltar".
 */
export function AuthenticatedApp(): React.JSX.Element {
  const { profileSetupPending, dismissProfileSetup, api } = useAuth();
  const [tabsLocked, setTabsLocked] = useState(false);
  const tabsLockedRef = useRef(false);
  tabsLockedRef.current = tabsLocked;
  // Push tocado durante a contagem/envio do SOS: abre só quando a trava sai
  // (navegar antes desmontaria o SosPanel e o envio se perderia).
  const deferredTargetRef = useRef<PendingTarget | null>(null);
  const [pendingInvitations, setPendingInvitations] = useState(0);
  const photoCapability = useProfilePhotoCapability();
  const [stack, setStack] = useState<Screen[]>(() => {
    const pending = consumePendingTarget();
    return pending ? stackWith([{ name: "home" }], pending) : [{ name: "home" }];
  });

  // Etapa OPCIONAL de foto logo após o cadastro (ADR 0022): só quando o
  // servidor confirma o recurso, e nunca por cima de uma notificação tocada.
  // Recurso desligado (ou API antiga) → a etapa simplesmente não existe.
  useEffect(() => {
    if (!profileSetupPending || photoCapability === "unknown") return;
    if (photoCapability === "enabled" && stackRef.current.length === 1) {
      setStack((prev) => [...prev, { name: "profilePhotoOnboarding" }]);
    } else {
      dismissProfileSetup();
    }
  }, [profileSetupPending, photoCapability, dismissProfileSetup]);

  const stackRef = useRef(stack);
  stackRef.current = stack;

  useEffect(
    () =>
      subscribeNotificationOpen((target) => {
        consumePendingTarget();
        if (tabsLockedRef.current) {
          deferredTargetRef.current = target;
          return;
        }
        setStack((prev) => stackWith(prev, target));
      }),
    [],
  );

  useEffect(() => {
    if (tabsLocked || !deferredTargetRef.current) return;
    const target = deferredTargetRef.current;
    deferredTargetRef.current = null;
    setStack((prev) => stackWith(prev, target));
  }, [tabsLocked]);

  const selectTab = useCallback((tab: TabRoot) => {
    setStack(tab === "home" ? [{ name: "home" }] : [{ name: "home" }, { name: tab }]);
  }, []);

  const nav = useMemo<Nav>(
    () => ({
      navigate: (screen) => {
        if (isTabRoot(screen.name)) selectTab(screen.name);
        else setStack((prev) => [...prev, screen]);
      },
      replace: (screen) => setStack((prev) => [...prev.slice(0, -1), screen]),
      goBack: () => setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev)),
      reset: (screen) => setStack([screen]),
    }),
    [selectTab],
  );

  useHardwareBack(() => {
    // SOS em contagem/envio: o Voltar não navega (desmontaria o SosPanel e a
    // contagem do discreto pararia sem enviar; o envio perderia erro e nova
    // tentativa). Consumido sem efeito, como as abas travadas.
    if (tabsLocked) return true;
    if (stackRef.current.length <= 1) return false; // raiz: o Android pode sair
    nav.goBack();
    return true;
  });

  const current = stack[stack.length - 1] ?? { name: "home" };
  const atTabRoot = isTabRoot(current.name);

  // Contador de convites da aba Grupos: recarrega ao chegar a uma raiz de aba
  // e a cada evento de grupo. Falha de rede só esconde o contador.
  const loadInvitations = useCallback(async () => {
    try {
      setPendingInvitations((await api.listMyInvitations()).length);
    } catch {
      setPendingInvitations(0);
    }
  }, [api]);
  useEffect(() => {
    if (atTabRoot) void loadInvitations();
  }, [atTabRoot, current.name, loadInvitations]);
  const onRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      // Só eventos de grupo: localização ao vivo e alertas chegam a cada
      // poucos segundos e não mudam convites.
      if (event.type === "GROUP_MEMBERSHIP_CHANGED") void loadInvitations();
    },
    [loadInvitations],
  );
  useRealtimeEvents(onRealtimeEvent, loadInvitations);

  const screen = renderScreen(current, nav);
  if (!atTabRoot) return screen;
  return (
    <TabLockContext.Provider value={setTabsLocked}>
      <TabLockStateContext.Provider value={tabsLocked}>
        <View style={styles.root}>
          <View style={styles.content}>{screen}</View>
          <BottomTabBar
            active={current.name as TabRoot}
            onSelect={selectTab}
            pendingInvitations={pendingInvitations}
            disabled={tabsLocked}
          />
        </View>
      </TabLockStateContext.Provider>
    </TabLockContext.Provider>
  );
}

function renderScreen(current: Screen, nav: Nav): React.JSX.Element {
  switch (current.name) {
    case "sos":
      return <SosCenterScreen nav={nav} shortcutAt={current.shortcutAt} />;
    case "activities":
      return <ActivitiesScreen nav={nav} />;
    case "groups":
      return <GroupsListScreen nav={nav} />;
    case "createGroup":
      return <CreateGroupScreen nav={nav} />;
    case "groupDetails":
      return <GroupDetailsScreen nav={nav} groupId={current.groupId} />;
    case "deleteGroup":
      return (
        <DeleteGroupScreen nav={nav} groupId={current.groupId} groupName={current.groupName} />
      );
    case "invite":
      return <InviteScreen nav={nav} groupId={current.groupId} groupName={current.groupName} />;
    case "invitations":
      return <ReceivedInvitationsScreen nav={nav} />;
    case "activeAlerts":
      return <ActiveAlertsScreen nav={nav} />;
    case "alertDetails":
      return (
        <AlertDetailsScreen
          nav={nav}
          alertId={current.alertId}
          justActivated={current.justActivated ?? false}
        />
      );
    case "newCheckin":
      return <NewCheckinScreen nav={nav} />;
    case "checkinDetails":
      return <CheckinDetailsScreen nav={nav} checkinId={current.checkinId} />;
    case "groupCheckins":
      return (
        <GroupCheckinsScreen nav={nav} groupId={current.groupId} groupName={current.groupName} />
      );
    case "newJourney":
      return <NewJourneyScreen nav={nav} />;
    case "journeyDetails":
      return <JourneyDetailsScreen nav={nav} journeyId={current.journeyId} />;
    case "groupJourneys":
      return (
        <GroupJourneysScreen nav={nav} groupId={current.groupId} groupName={current.groupName} />
      );
    case "safePlaces":
      return <SafePlacesScreen nav={nav} />;
    case "safePlaceForm":
      return <SafePlaceFormScreen nav={nav} safePlaceId={current.safePlaceId} />;
    case "deleteAccount":
      return <DeleteAccountScreen nav={nav} />;
    case "discreetSosSettings":
      return <DiscreetSosSettingsScreen nav={nav} />;
    case "deviceStatusSettings":
      return <DeviceStatusSettingsScreen nav={nav} />;
    case "profile":
      return <ProfileScreen nav={nav} />;
    case "profilePhotoOnboarding":
      return <ProfilePhotoOnboardingScreen nav={nav} />;
    case "home":
    default:
      return <AuthenticatedHomeScreen nav={nav} />;
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  content: { flex: 1 },
});
