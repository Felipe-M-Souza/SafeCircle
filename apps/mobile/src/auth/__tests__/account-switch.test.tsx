import { Pressable, Text } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { createApiClient } from "../../lib/api";
import { AuthProvider, useAuth } from "../AuthContext";

/**
 * Troca de conta × renovação de token. Uma operação começada pela conta A
 * nunca termina com a identidade da conta B: nem o pedido repetido depois de
 * renovar o token, nem a renovação atrasada de A depois de B entrar.
 */

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** Token com o formato do servidor (`sub` = conta, `sid` = sessão); sem assinatura real. */
function jwt(sub: string, sid: string): string {
  const part = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub, sid })}.assinatura`;
}

function response(status: number, body?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
    headers: { get: () => null },
  } as unknown as Response;
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("Cliente HTTP: repetição depois de renovar o token", () => {
  function setup(refreshedFor: string) {
    let token: string | null = jwt(A, "5a5a5a5a-0000-4000-8000-00000000000a");
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      const authorization = (init?.headers as Record<string, string>).Authorization;
      return authorization === `Bearer ${jwt(A, "5a5a5a5a-0000-4000-8000-00000000000a")}`
        ? response(401, { code: "UNAUTHORIZED", message: "Token expirado." })
        : response(200, { stopped: 1 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const api = createApiClient({
      getAccessToken: () => token,
      refreshAccessToken: async () => {
        token = jwt(refreshedFor, "5b5b5b5b-0000-4000-8000-00000000000b");
        return token;
      },
    });
    return { api, fetchMock };
  }

  it("o token renovado é de OUTRA conta: o pedido de A não é repetido com a conta B", async () => {
    const { api, fetchMock } = setup(B);
    await expect(api.stopDeviceStatusForThisDevice({ ownerUserId: A })).rejects.toMatchObject({
      status: 401,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("mesma conta (renovação normal): repete uma vez com o token novo", async () => {
    const { api, fetchMock } = setup(A);
    await expect(api.stopDeviceStatusForThisDevice({ ownerUserId: A })).resolves.toEqual({
      stopped: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retried = fetchMock.mock.calls[1]![1]!.headers as Record<string, string>;
    expect(retried.Authorization).toBe(`Bearer ${jwt(A, "5b5b5b5b-0000-4000-8000-00000000000b")}`);
  });
});

describe("AuthProvider: renovação atrasada da conta anterior", () => {
  const tokens = {
    A: { accessToken: jwt(A, "5a5a5a5a-0000-4000-8000-00000000000a"), refreshToken: "refresh-a" },
    A2: { accessToken: jwt(A, "5a5a5a5a-0000-4000-8000-00000000000a"), refreshToken: "refresh-a2" },
    B: { accessToken: jwt(B, "5b5b5b5b-0000-4000-8000-00000000000b"), refreshToken: "refresh-b" },
  };
  const disk = new Map<string, string>();
  let answerRefresh: ((ok: boolean) => void) | null = null;

  beforeEach(() => {
    disk.clear();
    answerRefresh = null;
    jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => disk.get(key) ?? null);
    jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
      disk.set(key, value);
    });
    jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => {
      disk.delete(key);
    });
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(init.body as string) as Record<string, string>) : {};
      if (url.endsWith("/auth/login")) {
        const which = body.email === "a@example.com" ? "A" : "B";
        return response(200, {
          ...tokens[which],
          user: { id: which === "A" ? A : B, name: which, email: body.email },
        });
      }
      if (url.endsWith("/auth/logout")) return response(204);
      if (url.endsWith("/auth/refresh")) {
        // A renovação de A fica em voo até o teste responder.
        return new Promise<Response>((resolve) => {
          answerRefresh = (ok) =>
            resolve(ok ? response(200, tokens.A2) : response(401, { code: "UNAUTHORIZED" }));
        });
      }
      return response(404);
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    jest.mocked(SecureStore.getItemAsync).mockReset().mockResolvedValue(null);
    jest.mocked(SecureStore.setItemAsync).mockReset().mockResolvedValue(undefined);
    jest.mocked(SecureStore.deleteItemAsync).mockReset().mockResolvedValue(undefined);
  });

  let refreshing: Promise<string | null> | null = null;
  function Consumer(): React.JSX.Element {
    const { status, user, signIn, signOut, refreshAccessToken, getAccessToken } = useAuth();
    return (
      <>
        <Text testID="status">{status}</Text>
        <Text testID="user">{user?.id ?? "-"}</Text>
        <Text testID="token">{getAccessToken() ?? "-"}</Text>
        <Pressable testID="in-a" onPress={() => void signIn("a@example.com", "x")} />
        <Pressable testID="in-b" onPress={() => void signIn("b@example.com", "x")} />
        <Pressable testID="out" onPress={() => void signOut()} />
        <Pressable
          testID="refresh"
          onPress={() => {
            refreshing = refreshAccessToken();
          }}
        />
      </>
    );
  }

  async function switchAccountsDuringRefresh() {
    await render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    );
    expect(await screen.findByText("unauthenticated")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("in-a"));
    expect(await screen.findByText(A)).toBeOnTheScreen();
    // Renovação de A em voo; A sai e B entra.
    await fireEvent.press(screen.getByTestId("refresh"));
    await fireEvent.press(screen.getByTestId("out"));
    expect(await screen.findByText("unauthenticated")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("in-b"));
    expect(await screen.findByText(B)).toBeOnTheScreen();
  }

  it("resposta atrasada de A não substitui o token nem o refresh token de B", async () => {
    await switchAccountsDuringRefresh();
    await act(async () => {
      answerRefresh!(true);
      await refreshing;
    });
    expect(await refreshing).toBeNull();
    expect(screen.getByTestId("user")).toHaveTextContent(B);
    expect(screen.getByTestId("token")).toHaveTextContent(tokens.B.accessToken);
    expect(disk.get("safecircle.refreshToken")).toBe("refresh-b");
  });

  it("falha atrasada da renovação de A não desconecta B", async () => {
    await switchAccountsDuringRefresh();
    await act(async () => {
      answerRefresh!(false);
      await refreshing;
    });
    expect(screen.getByTestId("status")).toHaveTextContent("authenticated");
    expect(screen.getByTestId("user")).toHaveTextContent(B);
    expect(disk.get("safecircle.refreshToken")).toBe("refresh-b");
  });
});
