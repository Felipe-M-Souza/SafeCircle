import { createRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { PasswordField } from "../PasswordField";

function Two({ pwRef }: { pwRef?: React.Ref<TextInput> }) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  return (
    <View>
      <PasswordField label="Senha" value={a} onChangeText={setA} testID="pw" ref={pwRef} />
      <PasswordField label="Confirmar senha" value={b} onChangeText={setB} testID="confirm" />
    </View>
  );
}

const input = (id: string) => screen.getByTestId(id);

describe("PasswordField", () => {
  it("começa oculto, com botão acessível 'Mostrar senha' de 48×48", async () => {
    await render(<Two />);
    expect(input("pw").props.secureTextEntry).toBe(true);
    const toggle = screen.getByTestId("pw-toggle");
    expect(toggle.props.accessibilityRole).toBe("button");
    expect(toggle.props.accessibilityLabel).toBe("Mostrar senha");
    expect(toggle.props.accessibilityHint).toBe("Campo Senha");
    expect(screen.getAllByLabelText("Mostrar senha")).toHaveLength(2);
    expect(
      screen.getAllByTestId("password-eye-crossed", { includeHiddenElements: true }),
    ).toHaveLength(2);
  });

  it("alterna mostrar/ocultar preservando o texto digitado", async () => {
    await render(<Two />);
    await fireEvent.changeText(input("pw"), "uma frase longa de teste");
    await fireEvent.press(screen.getByTestId("pw-toggle"));
    expect(input("pw").props.secureTextEntry).toBe(false);
    expect(input("pw").props.value).toBe("uma frase longa de teste");
    expect(screen.getByTestId("pw-toggle").props.accessibilityLabel).toBe("Ocultar senha");
    await fireEvent.press(screen.getByTestId("pw-toggle"));
    expect(input("pw").props.secureTextEntry).toBe(true);
    expect(input("pw").props.value).toBe("uma frase longa de teste");
  });

  it("cada campo tem controle independente", async () => {
    await render(<Two />);
    await fireEvent.press(screen.getByTestId("confirm-toggle"));
    expect(input("confirm").props.secureTextEntry).toBe(false);
    expect(input("pw").props.secureTextEntry).toBe(true);
  });

  it("não tira o foco do campo e devolve o cursor para onde estava", async () => {
    const pwRef = createRef<TextInput>();
    await render(<Two pwRef={pwRef} />);
    // O ref de quem usa o campo continua funcionando (ex.: "Próximo").
    const instance = pwRef.current as unknown as Record<string, unknown>;
    expect(instance).toBeTruthy();
    const setSelection = jest.fn();
    instance.setSelection = setSelection;
    instance.isFocused = () => true;
    await fireEvent.changeText(input("pw"), "abcdefgh");
    await fireEvent(input("pw"), "selectionChange", {
      nativeEvent: { selection: { start: 3, end: 3 } },
    });
    await fireEvent.press(screen.getByTestId("pw-toggle"));
    await act(async () => undefined);
    expect(setSelection).toHaveBeenCalledWith(3, 3);
    expect(instance.blur).not.toHaveBeenCalled();
    // O botão não é focável: tocar nele não move o foco do teclado.
    expect(screen.getByTestId("pw-toggle").props.focusable).toBe(false);
  });

  it("mantém autoComplete/textContentType do gerenciador de senhas ao alternar", async () => {
    await render(
      <PasswordField
        label="Senha"
        value=""
        autoComplete="password"
        textContentType="password"
        testID="pw"
      />,
    );
    await fireEvent.press(screen.getByTestId("pw-toggle"));
    expect(input("pw").props.autoComplete).toBe("password");
    expect(input("pw").props.textContentType).toBe("password");
  });
});
