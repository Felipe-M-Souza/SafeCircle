import { useRef, useState } from "react";
import { Keyboard, Linking, Pressable, StyleSheet, Text, View, type TextInput } from "react-native";
import { BrandLogo } from "../components/BrandLogo";
import { useAuth } from "../auth/AuthContext";
import { PRIVACY_POLICY_URL, TERMS_URL } from "../config";
import { KeyboardAwareScrollView } from "../components/KeyboardAwareScrollView";
import { PasswordField } from "../components/PasswordField";
import { PrimaryButton } from "../components/PrimaryButton";
import { TextField } from "../components/TextField";
import { strings, translateApiError } from "../i18n/pt-BR";
import { validateRegister } from "../lib/validation";
import { colors } from "../theme/colors";

export function RegisterScreen({
  onNavigateToLogin,
}: {
  onNavigateToLogin: () => void;
}): React.JSX.Element {
  const { signUp } = useAuth();
  const t = strings.register;

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Nome → E-mail → Senha → Confirmar senha ("Próximo" no teclado).
  const emailRef = useRef<TextInput>(null);
  const passwordRef = useRef<TextInput>(null);
  const confirmRef = useRef<TextInput>(null);

  // Ao editar uma das senhas, o aviso antigo de "não coincidem" sai e o
  // retorno ao vivo abaixo assume (as regras de validação não mudam).
  function clearConfirmError() {
    if (errors.confirmPassword) {
      setErrors(({ confirmPassword: _removed, ...rest }) => rest);
    }
  }

  const matchHint =
    confirmPassword.length > 0 ? (
      <Text
        style={confirmPassword === password ? styles.match : styles.mismatch}
        accessibilityLiveRegion="polite"
        testID="register-password-match"
      >
        {confirmPassword === password ? t.passwordsMatch : t.passwordsDiffer}
      </Text>
    ) : null;

  async function handleSubmit() {
    setFormError(null);
    const validation = validateRegister(name, email, password, confirmPassword);
    setErrors(validation);
    if (Object.keys(validation).length > 0) return;

    setSubmitting(true);
    try {
      await signUp(name, email, password);
    } catch (error) {
      setFormError(translateApiError(error, strings.common.genericError));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <KeyboardAwareScrollView style={styles.flex} contentContainerStyle={styles.scroll}>
      <View style={styles.card}>
        <BrandLogo />
        <Text style={styles.title}>{t.title}</Text>

        <TextField
          label={t.name}
          value={name}
          onChangeText={setName}
          error={errors.name}
          autoCapitalize="words"
          autoComplete="name"
          editable={!submitting}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => emailRef.current?.focus()}
          testID="register-name"
        />
        <TextField
          label={t.email}
          value={email}
          ref={emailRef}
          onChangeText={setEmail}
          error={errors.email}
          autoCapitalize="none"
          keyboardType="email-address"
          autoComplete="email"
          editable={!submitting}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => passwordRef.current?.focus()}
          testID="register-email"
        />
        <PasswordField
          label={t.password}
          value={password}
          ref={passwordRef}
          onChangeText={(value) => {
            setPassword(value);
            clearConfirmError();
          }}
          error={errors.password}
          autoComplete="password-new"
          editable={!submitting}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => confirmRef.current?.focus()}
          testID="register-password"
        />
        <PasswordField
          label={t.confirmPassword}
          value={confirmPassword}
          ref={confirmRef}
          onChangeText={(value) => {
            setConfirmPassword(value);
            clearConfirmError();
          }}
          error={errors.confirmPassword}
          hint={matchHint}
          editable={!submitting}
          // Último campo: "Concluir" só fecha o teclado. Criar a conta é
          // sempre um toque deliberado no botão.
          returnKeyType="done"
          onSubmitEditing={() => Keyboard.dismiss()}
          testID="register-confirm-password"
        />

        {formError ? <Text style={styles.formError}>{formError}</Text> : null}

        <Text style={styles.legal} testID="register-legal-notice">
          {t.legalNotice}{" "}
          <Text
            style={styles.legalLink}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(TERMS_URL)}
            testID="register-terms-link"
          >
            {t.termsLink}
          </Text>{" "}
          {t.legalAnd}{" "}
          <Text
            style={styles.legalLink}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(PRIVACY_POLICY_URL)}
            testID="register-privacy-link"
          >
            {t.privacyLink}
          </Text>
          .
        </Text>

        <PrimaryButton
          label={submitting ? t.submitting : t.submit}
          onPress={handleSubmit}
          loading={submitting}
          testID="register-submit"
        />

        <View style={styles.footer}>
          <Text style={styles.footerText}>{t.hasAccountQuestion}</Text>
          <Pressable onPress={onNavigateToLogin} disabled={submitting}>
            <Text style={styles.link}>{t.goToLogin}</Text>
          </Pressable>
        </View>
      </View>
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  scroll: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  card: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: colors.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 28,
    gap: 16,
  },
  title: { color: colors.mutedText, fontSize: 16, textAlign: "center", marginBottom: 4 },
  match: { color: colors.accent, fontSize: 13 },
  mismatch: { color: colors.mutedText, fontSize: 13 },
  formError: { color: colors.danger, fontSize: 14, textAlign: "center" },
  legal: { color: colors.mutedText, fontSize: 13, lineHeight: 19, textAlign: "center" },
  legalLink: { color: colors.primary, fontWeight: "700", textDecorationLine: "underline" },
  footer: { flexDirection: "row", justifyContent: "center", gap: 6, marginTop: 4 },
  footerText: { color: colors.mutedText, fontSize: 14 },
  link: { color: colors.primary, fontSize: 14, fontWeight: "700" },
});
