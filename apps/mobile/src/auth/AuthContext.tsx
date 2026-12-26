import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ApiError, createApiClient, type ApiClient, type AuthUser } from "../lib/api";
import { secureStorage } from "../lib/storage";

type AuthStatus = "loading" | "authenticated" | "unauthenticated";

export interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  /** Falso na web (sessão apenas em memória, não persiste após reload). */
  sessionPersistent: boolean;
  /** Cliente HTTP autenticado (com auto-refresh) para chamadas protegidas. */
  api: ApiClient;
  /** Access token atual (para o handshake do WebSocket). Nunca logar. */
  getAccessToken: () => string | null;
  /** Renova o access token (single-flight); null se a sessão acabou. */
  refreshAccessToken: () => Promise<string | null>;
  /** Incrementa sempre que o access token muda (login, refresh, logout). */
  accessTokenVersion: number;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /**
   * Conta recém-criada neste aparelho: mostrar a etapa OPCIONAL de foto de
   * perfil (ADR 0022). Nunca bloqueia nada; some ao pular, concluir ou sair.
   */
  profileSetupPending: boolean;
  dismissProfileSetup: () => void;
}

/** Exportado para permitir injetar um valor de teste nas telas. */
export const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: React.ReactNode;
  /**
   * Executado antes de encerrar a sessão (ex.: desativar o push device no
   * backend). Best-effort: qualquer falha é ignorada e o logout prossegue.
   */
  beforeSignOut?: (api: ApiClient) => Promise<void>;
}

export function AuthProvider({ children, beforeSignOut }: AuthProviderProps): React.JSX.Element {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessTokenVersion, setAccessTokenVersion] = useState(0);
  const [profileSetupPending, setProfileSetupPending] = useState(false);
  const dismissProfileSetup = useCallback(() => setProfileSetupPending(false), []);

  const accessTokenRef = useRef<string | null>(null);
  const refreshingRef = useRef<Promise<string | null> | null>(null);
  const clientRef = useRef<ApiClient | null>(null);
  /**
   * Muda a cada login e logout. Uma renovação começada antes (de outra conta
   * ou de uma sessão encerrada) nunca aplica o resultado depois da troca.
   */
  const sessionEpochRef = useRef(0);

  const clearSession = useCallback(async () => {
    sessionEpochRef.current += 1;
    refreshingRef.current = null;
    accessTokenRef.current = null;
    setAccessTokenVersion((version) => version + 1);
    await secureStorage.clearRefreshToken();
    setProfileSetupPending(false);
    setUser(null);
    setStatus("unauthenticated");
  }, []);

  // Renovação single-flight do access token usando o refresh token seguro.
  const doRefresh = useCallback(async (): Promise<string | null> => {
    if (refreshingRef.current) {
      return refreshingRef.current;
    }
    const epoch = sessionEpochRef.current;
    const stale = () => epoch !== sessionEpochRef.current;
    let promise: Promise<string | null> | null = null;
    promise = (async () => {
      const client = clientRef.current!;
      const refreshToken = await secureStorage.getRefreshToken();
      if (stale()) return null;
      if (!refreshToken) {
        await clearSession();
        return null;
      }
      try {
        const tokens = await client.refresh(refreshToken);
        // Outra conta entrou (ou houve logout) durante a renovação: o
        // resultado é da sessão anterior e não substitui nada da atual.
        if (stale()) return null;
        accessTokenRef.current = tokens.accessToken;
        setAccessTokenVersion((version) => version + 1);
        await secureStorage.setRefreshToken(tokens.refreshToken);
        return tokens.accessToken;
      } catch {
        // Falha da sessão anterior nunca desconecta a conta que entrou depois.
        if (!stale()) await clearSession();
        return null;
      } finally {
        if (refreshingRef.current === promise) refreshingRef.current = null;
      }
    })();
    refreshingRef.current = promise;
    return promise;
  }, [clearSession]);

  if (!clientRef.current) {
    clientRef.current = createApiClient({
      getAccessToken: () => accessTokenRef.current,
      refreshAccessToken: () => doRefresh(),
    });
  }
  const api = clientRef.current;

  const applySession = useCallback(
    async (accessToken: string, refreshToken: string, nextUser: AuthUser) => {
      sessionEpochRef.current += 1;
      refreshingRef.current = null;
      accessTokenRef.current = accessToken;
      setAccessTokenVersion((version) => version + 1);
      await secureStorage.setRefreshToken(refreshToken);
      setUser(nextUser);
      setStatus("authenticated");
    },
    [],
  );

  const signIn = useCallback(
    async (email: string, password: string) => {
      const result = await clientRef.current!.login({ email, password });
      setProfileSetupPending(false);
      await applySession(result.accessToken, result.refreshToken, result.user);
    },
    [applySession],
  );

  const signUp = useCallback(
    async (name: string, email: string, password: string) => {
      const result = await clientRef.current!.register({ name, email, password });
      // Antes de aplicar a sessão: a 1ª tela autenticada já nasce com a etapa.
      setProfileSetupPending(true);
      await applySession(result.accessToken, result.refreshToken, result.user);
    },
    [applySession],
  );

  const signOut = useCallback(async () => {
    if (beforeSignOut) {
      try {
        // Ainda autenticado: desassocia o dispositivo de push, se houver.
        await beforeSignOut(clientRef.current!);
      } catch {
        // Falha de push nunca impede o logout.
      }
    }
    const refreshToken = await secureStorage.getRefreshToken();
    if (refreshToken) {
      try {
        await clientRef.current!.logout(refreshToken);
      } catch {
        // Logout é best-effort no cliente; a sessão local é sempre limpa.
      }
    }
    await clearSession();
  }, [beforeSignOut, clearSession]);

  // Restauração de sessão ao abrir o app (README §16).
  useEffect(() => {
    let active = true;
    (async () => {
      const refreshToken = await secureStorage.getRefreshToken();
      if (!refreshToken) {
        if (active) setStatus("unauthenticated");
        return;
      }
      const accessToken = await doRefresh();
      if (!accessToken) {
        return; // doRefresh já limpou a sessão.
      }
      try {
        const me = await clientRef.current!.me();
        if (active) {
          setUser({ id: me.id, name: me.name, email: me.email });
          setStatus("authenticated");
        }
      } catch (error) {
        if (error instanceof ApiError) {
          await clearSession();
        } else {
          await clearSession();
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [doRefresh, clearSession]);

  return (
    <AuthContext.Provider
      value={{
        status,
        user,
        sessionPersistent: secureStorage.persistent,
        api,
        getAccessToken: () => accessTokenRef.current,
        refreshAccessToken: doRefresh,
        accessTokenVersion,
        signIn,
        signUp,
        signOut,
        profileSetupPending,
        dismissProfileSetup,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth deve ser usado dentro de <AuthProvider>.");
  }
  return context;
}
