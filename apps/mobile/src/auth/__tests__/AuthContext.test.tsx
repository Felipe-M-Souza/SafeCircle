import { Pressable, Text } from "react-native";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ApiClient } from "../../lib/api";
import { AuthProvider, useAuth } from "../AuthContext";
import { fakeJwt } from "../../test-utils/fakeJwt";

function Consumer(): React.JSX.Element {
  const { status, signOut } = useAuth();
  return (
    <>
      <Text testID="status">{status}</Text>
      <Pressable testID="sign-out" onPress={() => void signOut()}>
        <Text>Sair</Text>
      </Pressable>
    </>
  );
}

describe("AuthProvider — logout e push device", () => {
  it("executa beforeSignOut com o cliente da API antes de encerrar a sessão", async () => {
    const beforeSignOut = jest.fn<Promise<void>, [ApiClient]>(async () => undefined);
    await render(
      <AuthProvider beforeSignOut={beforeSignOut}>
        <Consumer />
      </AuthProvider>,
    );
    expect(await screen.findByText("unauthenticated")).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("sign-out"));

    await waitFor(() => expect(beforeSignOut).toHaveBeenCalledTimes(1));
    const api = beforeSignOut.mock.calls[0]?.[0];
    expect(typeof api?.unregisterPushDevice).toBe("function");
    expect(screen.getByText("unauthenticated")).toBeOnTheScreen();
  });

  it("falha ao desregistrar o push device não impede o logout", async () => {
    const beforeSignOut = jest.fn(async () => {
      throw new Error("push offline");
    });
    await render(
      <AuthProvider beforeSignOut={beforeSignOut}>
        <Consumer />
      </AuthProvider>,
    );
    expect(await screen.findByText("unauthenticated")).toBeOnTheScreen();

    await expect(fireEvent.press(screen.getByTestId("sign-out"))).resolves.not.toThrow();
    await waitFor(() => expect(beforeSignOut).toHaveBeenCalledTimes(1));
    expect(screen.getByText("unauthenticated")).toBeOnTheScreen();
  });
});

/**
 * Foto de perfil (ADR 0022): só uma conta recém-criada NESTE aparelho vê a
 * etapa opcional; login comum nunca. A etapa não interfere na sessão.
 */
describe("AuthProvider — etapa opcional de foto após o cadastro", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const SUB = "00000000-0000-4000-8000-0000000000aa";
  const token = fakeJwt(SUB);
  const session = {
    accessToken: token,
    refreshToken: "refresh-sintetico",
    user: { id: SUB, name: "Nova Pessoa", email: "nova@example.com" },
  };

  function mockServer() {
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(session),
      headers: { get: () => null },
    })) as unknown as typeof fetch;
  }

  function SetupProbe(): React.JSX.Element {
    const { status, profileSetupPending, signUp, signIn, dismissProfileSetup } = useAuth();
    return (
      <>
        <Text testID="status">{status}</Text>
        <Text testID="pending">{String(profileSetupPending)}</Text>
        <Pressable
          testID="sign-up"
          onPress={() => void signUp("Nova", "nova@example.com", "senha-forte-123")}
        >
          <Text>Cadastrar</Text>
        </Pressable>
        <Pressable
          testID="sign-in"
          onPress={() => void signIn("nova@example.com", "senha-forte-123")}
        >
          <Text>Entrar</Text>
        </Pressable>
        <Pressable testID="dismiss" onPress={dismissProfileSetup}>
          <Text>Depois</Text>
        </Pressable>
      </>
    );
  }

  it("cadastro liga a etapa; dispensar desliga", async () => {
    mockServer();
    await render(
      <AuthProvider beforeSignOut={async () => undefined}>
        <SetupProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText("unauthenticated")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("sign-up"));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent(/^authenticated$/));
    expect(screen.getByTestId("pending")).toHaveTextContent("true");
    await fireEvent.press(screen.getByTestId("dismiss"));
    expect(screen.getByTestId("pending")).toHaveTextContent("false");
  });

  it("login comum não liga a etapa", async () => {
    mockServer();
    await render(
      <AuthProvider beforeSignOut={async () => undefined}>
        <SetupProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText("unauthenticated")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("sign-in"));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent(/^authenticated$/));
    expect(screen.getByTestId("pending")).toHaveTextContent("false");
  });
});
