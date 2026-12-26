import { useRef } from "react";
import { StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { colors } from "../theme/colors";
import { useKeyboardAware, type Measurable } from "./KeyboardAwareScrollView";

export interface TextFieldProps extends TextInputProps {
  label: string;
  error?: string;
  /** Referência ao campo (ex.: para o "Próximo" do teclado focar o seguinte). */
  ref?: React.Ref<TextInput>;
  /** Elemento à direita, dentro do campo (ex.: mostrar/ocultar senha). */
  accessory?: React.ReactNode;
  /** Texto discreto abaixo do campo, quando não há erro. */
  hint?: React.ReactNode;
}

export function TextField({
  label,
  error,
  style,
  ref,
  accessory,
  hint,
  onFocus,
  onBlur,
  testID,
  ...inputProps
}: TextFieldProps): React.JSX.Element {
  const containerRef = useRef<View>(null);
  const keyboardAware = useKeyboardAware();
  const target = () => containerRef.current as unknown as Measurable | null;

  return (
    // O contêiner inteiro (rótulo, campo e erro) é o que precisa ficar visível.
    <View
      ref={containerRef}
      style={styles.container}
      testID={testID ? `${testID}-field` : undefined}
    >
      <Text style={styles.label}>{label}</Text>
      <View style={styles.inputRow}>
        <TextInput
          ref={ref}
          style={[
            styles.input,
            accessory ? styles.inputWithAccessory : null,
            error ? styles.inputError : null,
            style,
          ]}
          placeholderTextColor={colors.mutedText}
          accessibilityLabel={label}
          testID={testID}
          onFocus={(event) => {
            keyboardAware?.focused(target());
            onFocus?.(event);
          }}
          onBlur={(event) => {
            keyboardAware?.blurred(target());
            onBlur?.(event);
          }}
          {...inputProps}
        />
        {accessory ? <View style={styles.accessory}>{accessory}</View> : null}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : hint}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 6 },
  label: { color: colors.primaryText, fontSize: 14, fontWeight: "600" },
  inputRow: { justifyContent: "center" },
  input: {
    backgroundColor: colors.inputBackground,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.primaryText,
    fontSize: 16,
  },
  // Espaço para o botão à direita: o texto nunca passa por baixo dele.
  inputWithAccessory: { paddingRight: 52 },
  inputError: { borderColor: colors.danger },
  accessory: { position: "absolute", right: 2, top: 0, bottom: 0, justifyContent: "center" },
  error: { color: colors.danger, fontSize: 13 },
});
