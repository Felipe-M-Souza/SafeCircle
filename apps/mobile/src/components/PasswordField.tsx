import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View, type TextInput } from "react-native";
import { strings } from "../i18n/pt-BR";
import { colors } from "../theme/colors";
import { TextField, type TextFieldProps } from "./TextField";

type PasswordFieldProps = Omit<TextFieldProps, "secureTextEntry" | "accessory">;

/**
 * Campo de senha com mostrar/ocultar. Começa oculto; cada campo tem o seu
 * próprio controle. Alterna só `secureTextEntry`: o texto digitado, o foco e
 * (quando o sistema permite) a posição do cursor são preservados, e o
 * `autoComplete`/`textContentType` do gerenciador de senhas não mudam.
 *
 * O valor nunca é registrado em log, métrica ou mensagem.
 */
export function PasswordField({
  ref,
  testID,
  onSelectionChange,
  ...props
}: PasswordFieldProps): React.JSX.Element {
  const [visible, setVisible] = useState(false);
  const inputRef = useRef<TextInput | null>(null);
  const selectionRef = useRef<{ start: number; end: number } | null>(null);
  const t = strings.passwordField;

  const setRefs = useCallback(
    (node: TextInput | null) => {
      inputRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as React.RefObject<TextInput | null>).current = node;
    },
    [ref],
  );

  // Alguns teclados Android movem o cursor para o início ao trocar o modo do
  // campo: devolve-o para onde a pessoa estava.
  useEffect(() => {
    const input = inputRef.current;
    const selection = selectionRef.current;
    if (!input || !selection || !input.isFocused?.()) return;
    input.setSelection?.(selection.start, selection.end);
  }, [visible]);

  const label = visible ? t.hide : t.show;

  return (
    <TextField
      {...props}
      ref={setRefs}
      testID={testID}
      secureTextEntry={!visible}
      onSelectionChange={(event) => {
        selectionRef.current = event.nativeEvent.selection;
        onSelectionChange?.(event);
      }}
      accessory={
        <Pressable
          onPress={() => setVisible((value) => !value)}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={t.hint(props.label)}
          accessibilityState={{ checked: visible }}
          // Não rouba o foco do campo: o teclado continua aberto.
          focusable={false}
          hitSlop={4}
          style={({ pressed }) => [styles.toggle, pressed ? styles.pressed : null]}
          testID={testID ? `${testID}-toggle` : undefined}
        >
          <EyeIcon crossed={!visible} />
        </Pressable>
      }
    />
  );
}

/**
 * Olho desenhado com Views (sem biblioteca de ícones nova), na cor dos textos
 * secundários do app. Riscado = senha oculta (toque para mostrar).
 */
function EyeIcon({ crossed }: { crossed: boolean }): React.JSX.Element {
  return (
    <View style={styles.icon} accessible={false} importantForAccessibility="no-hide-descendants">
      <View style={styles.eye}>
        <View style={styles.pupil} />
      </View>
      {crossed ? <View style={styles.slash} testID="password-eye-crossed" /> : null}
    </View>
  );
}

const ICON = 24;

const styles = StyleSheet.create({
  // 48×48: área de toque recomendada (Android/WCAG).
  toggle: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
  },
  pressed: { opacity: 0.6 },
  icon: { width: ICON, height: ICON, alignItems: "center", justifyContent: "center" },
  eye: {
    width: 22,
    height: 14,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: colors.mutedText,
    alignItems: "center",
    justifyContent: "center",
  },
  pupil: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.mutedText },
  slash: {
    position: "absolute",
    width: 2,
    height: 26,
    borderRadius: 1,
    backgroundColor: colors.mutedText,
    transform: [{ rotate: "45deg" }],
  },
});
