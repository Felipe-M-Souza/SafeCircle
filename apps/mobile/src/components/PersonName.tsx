import { StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { Avatar } from "./Avatar";

/**
 * Avatar + nome numa linha (ADR 0022). Só para telas que JÁ mostram essa
 * pessoa: o avatar não amplia o que a tela revela, e quem decide se a foto
 * pode ser vista é o servidor a cada leitura (sem acesso → iniciais).
 */
export function PersonName({
  userId,
  name,
  versionHint,
  size = 28,
  textStyle,
  children,
  testID,
}: {
  userId: string | null | undefined;
  name: string;
  versionHint?: string | null;
  size?: number;
  textStyle?: StyleProp<TextStyle>;
  /** Conteúdo do texto (padrão: o nome). */
  children?: React.ReactNode;
  testID?: string;
}): React.JSX.Element {
  return (
    <View style={styles.row} testID={testID}>
      <Avatar userId={userId} name={name} size={size} versionHint={versionHint} />
      <Text style={[styles.text, textStyle]}>{children ?? name}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  text: { flexShrink: 1 },
});
