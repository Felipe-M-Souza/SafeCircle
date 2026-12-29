import { useEffect, useState } from "react";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StyleSheet } from "react-native";
import { useHardwareBack } from "./src/navigation/useHardwareBack";
import { useDiscreetSosLinks } from "./src/discreet-sos/discreet-sos-link";
import { colors } from "./src/theme/colors";
import { AuthProvider, useAuth } from "./src/auth/AuthContext";
import { beforeSignOut } from "./src/auth/before-sign-out";
import { ErrorBoundary } from "./src/components/ErrorBoundary";
import { LiveLocationLifecycle } from "./src/live-location/LiveLocationLifecycle";
import { DeviceStatusLifecycle } from "./src/device-status/DeviceStatusLifecycle";
import { ProfilePhotoLifecycle } from "./src/profile-photo/ProfilePhotoLifecycle";
import { NotificationsProvider } from "./src/notifications/NotificationsProvider";
import { RealtimeProvider } from "./src/realtime/RealtimeProvider";
import { AuthenticatedApp } from "./src/screens/AuthenticatedApp";
import { LoginScreen } from "./src/screens/LoginScreen";
import { RegisterScreen } from "./src/screens/RegisterScreen";
import { SplashScreen } from "./src/screens/SplashScreen";

function Root(): React.JSX.Element {
  const { status } = useAuth();
  const [authScreen, setAuthScreen] = useState<"login" | "register">("login");
  // Atalhos do SOS discreto: escuta antes do login para não perder o link.
  useDiscreetSosLinks();

  // Voltar do Android no Cadastro leva ao Login (a raiz pré-login); no Login,
  // na Splash ou na área autenticada (que tem a própria pilha) não consome.
  useHardwareBack(() => {
    if (status !== "unauthenticated" || authScreen !== "register") return false;
    setAuthScreen("login");
    return true;
  });

  // Ao entrar no estado não autenticado (inclusive após logout), volta ao Login.
  useEffect(() => {
    if (status === "unauthenticated") {
      setAuthScreen("login");
    }
  }, [status]);

  if (status === "loading") {
    return <SplashScreen />;
  }

  if (status === "authenticated") {
    return <AuthenticatedApp />;
  }

  return authScreen === "login" ? (
    <LoginScreen onNavigateToRegister={() => setAuthScreen("register")} />
  ) : (
    <RegisterScreen onNavigateToLogin={() => setAuthScreen("login")} />
  );
}

export default function App(): React.JSX.Element {
  // O boundary envolve tudo: uma falha de render em qualquer tela cai na
  // mensagem segura, com código de suporte, em vez de tela branca (Phase 9).
  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <AuthProvider beforeSignOut={beforeSignOut}>
          <NotificationsProvider>
            <RealtimeProvider>
              <LiveLocationLifecycle />
              <DeviceStatusLifecycle />
              <ProfilePhotoLifecycle />
              <StatusBar style="light" />
              {/* Android edge-to-edge: status bar e barra de navegação não cobrem o conteúdo. */}
              <SafeAreaView style={styles.safeArea} edges={["top", "bottom", "left", "right"]}>
                <Root />
              </SafeAreaView>
            </RealtimeProvider>
          </NotificationsProvider>
        </AuthProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
});
