import { Keyboard, Linking } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { AuthContext } from "../../auth/AuthContext";
import { createAuthValue, createMockApi } from "../../test-utils/renderWithAuth";
import { LoginScreen } from "../LoginScreen";
import { RegisterScreen } from "../RegisterScreen";

/**
 * O renderizador de testes não tem foco real: o campo é trocado por um que
 * registra os pedidos de foco por testID (o resto do campo é o verdadeiro).
 */
const focusCalls: string[] = [];
jest.mock("../../components/TextField", () => {
  const actual = jest.requireActual("../../components/TextField");
  const React = jest.requireActual("react");
  return {
    ...actual,
    TextField: ({ ref, ...props }: { ref?: React.Ref<unknown>; testID?: string }) => {
      React.useImperativeHandle(ref, () => ({
        focus: () => focusCalls.push(props.testID ?? "?"),
        isFocused: () => false,
      }));
      return React.createElement(actual.TextField, props);
    },
  };
});

const field = (id: string) => screen.getByTestId(id);

async function renderRegister() {
  const signUp = jest.fn(async () => undefined);
  const value = createAuthValue(createMockApi(), { status: "unauthenticated", user: null, signUp });
  await render(
    <AuthContext.Provider value={value}>
      <RegisterScreen onNavigateToLogin={jest.fn()} />
    </AuthContext.Provider>,
  );
  return { signUp };
}

async function renderLogin() {
  const signIn = jest.fn(async () => undefined);
  const value = createAuthValue(createMockApi(), { status: "unauthenticated", user: null, signIn });
  await render(
    <AuthContext.Provider value={value}>
      <LoginScreen onNavigateToRegister={jest.fn()} />
    </AuthContext.Provider>,
  );
  return { signIn };
}

beforeEach(() => {
  focusCalls.length = 0;
});
afterEach(() => jest.restoreAllMocks());

describe("Criar conta: teclado", () => {
  it("Nome → E-mail → Senha → Confirmar senha com 'Próximo', sem fechar o teclado", async () => {
    await renderRegister();
    for (const id of ["register-name", "register-email", "register-password"]) {
      expect(field(id).props.returnKeyType).toBe("next");
      // "submit" mantém o teclado aberto entre os campos.
      expect(field(id).props.submitBehavior).toBe("submit");
    }
    await fireEvent(field("register-name"), "submitEditing");
    await fireEvent(field("register-email"), "submitEditing");
    await fireEvent(field("register-password"), "submitEditing");
    expect(focusCalls).toEqual([
      "register-email",
      "register-password",
      "register-confirm-password",
    ]);
  });

  it("'Concluir' no último campo fecha o teclado e NÃO cria a conta", async () => {
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    const { signUp } = await renderRegister();
    expect(field("register-confirm-password").props.returnKeyType).toBe("done");
    await fireEvent(field("register-confirm-password"), "submitEditing");
    expect(dismiss).toHaveBeenCalled();
    expect(signUp).not.toHaveBeenCalled();
  });

  it("qualquer campo continua selecionável diretamente", async () => {
    await renderRegister();
    for (const id of [
      "register-name",
      "register-email",
      "register-password",
      "register-confirm-password",
    ]) {
      expect(field(id).props.editable).not.toBe(false);
    }
  });
});

describe("Criar conta: senhas", () => {
  it("senhas ocultas por padrão; mostrar a confirmação não mostra a senha", async () => {
    await renderRegister();
    expect(field("register-password").props.secureTextEntry).toBe(true);
    expect(field("register-confirm-password").props.secureTextEntry).toBe(true);
    await fireEvent.press(field("register-confirm-password-toggle"));
    expect(field("register-confirm-password").props.secureTextEntry).toBe(false);
    expect(field("register-password").props.secureTextEntry).toBe(true);
  });

  it("retorno discreto: coincidem / ainda não coincidem", async () => {
    await renderRegister();
    expect(screen.queryByTestId("register-password-match")).toBeNull();
    await fireEvent.changeText(field("register-password"), "frase longa de teste");
    await fireEvent.changeText(field("register-confirm-password"), "frase longa");
    expect(field("register-password-match")).toHaveTextContent("As senhas ainda não coincidem.");
    expect(field("register-password-match").props.accessibilityLiveRegion).toBe("polite");
    await fireEvent.changeText(field("register-confirm-password"), "frase longa de teste");
    expect(field("register-password-match")).toHaveTextContent("As senhas coincidem.");
  });

  it("envio inválido: mantém as regras (não coincidem, mínimo de 12) e não cria a conta", async () => {
    const { signUp } = await renderRegister();
    await fireEvent.changeText(field("register-name"), "Bia");
    await fireEvent.changeText(field("register-email"), "bia@example.com");
    await fireEvent.changeText(field("register-password"), "curta");
    await fireEvent.changeText(field("register-confirm-password"), "outra");
    await fireEvent.press(field("register-submit"));
    expect(screen.getByText("As senhas não coincidem.")).toBeTruthy();
    expect(screen.getByText(/ao menos 12 caracteres/)).toBeTruthy();
    expect(signUp).not.toHaveBeenCalled();
    // Corrigir a confirmação tira o aviso antigo e mostra o retorno ao vivo.
    await fireEvent.changeText(field("register-confirm-password"), "curta");
    expect(screen.queryByText("As senhas não coincidem.")).toBeNull();
    expect(field("register-password-match")).toHaveTextContent("As senhas coincidem.");
  });

  it("envio válido cria a conta com o texto digitado (inclusive após mostrar/ocultar)", async () => {
    const { signUp } = await renderRegister();
    await fireEvent.changeText(field("register-name"), "Bia");
    await fireEvent.changeText(field("register-email"), "bia@example.com");
    await fireEvent.changeText(field("register-password"), "uma frase bem longa");
    await fireEvent.press(field("register-password-toggle"));
    await fireEvent.press(field("register-password-toggle"));
    await fireEvent.changeText(field("register-confirm-password"), "uma frase bem longa");
    await fireEvent.press(field("register-submit"));
    expect(signUp).toHaveBeenCalledWith("Bia", "bia@example.com", "uma frase bem longa");
  });

  it("autopreenchimento: nova senha continua marcada para o gerenciador", async () => {
    await renderRegister();
    expect(field("register-password").props.autoComplete).toBe("password-new");
    expect(field("register-email").props.autoComplete).toBe("email");
  });
});

describe("Criar conta: maioridade e termos", () => {
  it("informa 18+ e o aceite dos termos, sem campo de data de nascimento", async () => {
    await renderRegister();
    const notice = screen.getByTestId("register-legal-notice");
    expect(notice).toHaveTextContent(/maiores de 18 anos/);
    expect(notice).toHaveTextContent(/declara ter 18 anos ou mais/);
    expect(screen.queryByText(/nascimento/i)).toBeNull();
  });

  it("os links abrem os termos e a política no site", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    await renderRegister();
    await fireEvent.press(screen.getByTestId("register-terms-link"));
    await fireEvent.press(screen.getByTestId("register-privacy-link"));
    expect(open).toHaveBeenNthCalledWith(1, "https://safecircle.softechconsulting.com.br/termos");
    expect(open).toHaveBeenNthCalledWith(
      2,
      "https://safecircle.softechconsulting.com.br/privacidade",
    );
  });
});

describe("Entrar", () => {
  it("E-mail → Senha com 'Próximo'; 'Concluir' não entra sozinho", async () => {
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    const { signIn } = await renderLogin();
    expect(field("login-email").props.returnKeyType).toBe("next");
    await fireEvent(field("login-email"), "submitEditing");
    expect(focusCalls).toEqual(["login-password"]);
    expect(field("login-password").props.returnKeyType).toBe("done");
    await fireEvent(field("login-password"), "submitEditing");
    expect(dismiss).toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("senha oculta por padrão, alternável, e o login usa o texto digitado", async () => {
    const { signIn } = await renderLogin();
    expect(field("login-password").props.secureTextEntry).toBe(true);
    expect(field("login-password-toggle").props.accessibilityLabel).toBe("Mostrar senha");
    await fireEvent.changeText(field("login-email"), "bia@example.com");
    await fireEvent.changeText(field("login-password"), "segredo");
    await fireEvent.press(field("login-password-toggle"));
    expect(field("login-password").props.secureTextEntry).toBe(false);
    expect(field("login-password-toggle").props.accessibilityLabel).toBe("Ocultar senha");
    await fireEvent.press(field("login-submit"));
    expect(signIn).toHaveBeenCalledWith("bia@example.com", "segredo");
  });

  it("login inválido continua validando como antes", async () => {
    const { signIn } = await renderLogin();
    await fireEvent.press(field("login-submit"));
    expect(signIn).not.toHaveBeenCalled();
    expect(screen.getAllByText(/obrigat|Informe/i).length).toBeGreaterThan(0);
  });
});
