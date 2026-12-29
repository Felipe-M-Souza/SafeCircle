import { StyleSheet, Text, View } from "react-native";
import { colors } from "../../theme/colors";

export type IconName =
  | "home"
  | "groups"
  | "sos"
  | "activity"
  | "profile"
  | "chevron"
  | "route"
  | "check"
  | "bell"
  | "shield"
  | "pin"
  | "battery"
  | "lock"
  | "doc"
  | "logout"
  | "mail"
  | "info"
  | "trash";

interface IconProps {
  name: IconName;
  size?: number;
  color?: string;
}

/**
 * Ícones geométricos desenhados com Views (sem biblioteca nem fonte extra).
 * Traço uniforme; puramente decorativos — o rótulo acessível fica no controle
 * que os contém (`accessibilityElementsHidden`).
 */
export function Icon({
  name,
  size = 24,
  color = colors.primaryText,
}: IconProps): React.JSX.Element {
  const s = size;
  const stroke = Math.max(1.5, Math.round(s / 12));
  const box = { width: s, height: s };
  const line = { borderColor: color, borderWidth: stroke };

  const content = (() => {
    switch (name) {
      case "home":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.56,
                  height: s * 0.56,
                  top: s * 0.12,
                  left: s * 0.22,
                  borderBottomWidth: 0,
                  borderRightWidth: 0,
                  transform: [{ rotate: "45deg" }],
                  borderTopLeftRadius: 2,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.6,
                  height: s * 0.42,
                  bottom: s * 0.1,
                  left: s * 0.2,
                  borderTopWidth: 0,
                  borderBottomLeftRadius: 3,
                  borderBottomRightRadius: 3,
                },
              ]}
            />
          </>
        );
      case "groups":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.36,
                  height: s * 0.36,
                  borderRadius: s,
                  top: s * 0.12,
                  left: s * 0.1,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.36,
                  height: s * 0.36,
                  borderRadius: s,
                  top: s * 0.12,
                  right: s * 0.1,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.84,
                  height: s * 0.3,
                  bottom: s * 0.1,
                  left: s * 0.08,
                  borderTopLeftRadius: s,
                  borderTopRightRadius: s,
                  borderBottomWidth: 0,
                },
              ]}
            />
          </>
        );
      case "profile":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.42,
                  height: s * 0.42,
                  borderRadius: s,
                  top: s * 0.06,
                  left: s * 0.29,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.76,
                  height: s * 0.34,
                  bottom: s * 0.08,
                  left: s * 0.12,
                  borderTopLeftRadius: s,
                  borderTopRightRadius: s,
                  borderBottomWidth: 0,
                },
              ]}
            />
          </>
        );
      case "activity":
      case "route":
        return (
          <>
            <View
              style={[
                styles.abs,
                {
                  width: s * 0.26,
                  height: s * 0.26,
                  borderRadius: s,
                  top: s * 0.08,
                  left: s * 0.08,
                  backgroundColor: color,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.56,
                  height: s * 0.5,
                  top: s * 0.2,
                  left: s * 0.2,
                  borderLeftWidth: 0,
                  borderBottomWidth: 0,
                  borderTopRightRadius: s * 0.3,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.26,
                  height: s * 0.26,
                  borderRadius: s,
                  bottom: s * 0.06,
                  right: s * 0.06,
                },
              ]}
            />
          </>
        );
      case "check":
        return (
          <View
            style={[
              styles.abs,
              line,
              {
                width: s * 0.32,
                height: s * 0.6,
                top: s * 0.1,
                left: s * 0.36,
                borderTopWidth: 0,
                borderLeftWidth: 0,
                transform: [{ rotate: "45deg" }],
              },
            ]}
          />
        );
      case "chevron":
        return (
          <View
            style={[
              styles.abs,
              line,
              {
                width: s * 0.38,
                height: s * 0.38,
                top: s * 0.31,
                left: s * 0.22,
                borderLeftWidth: 0,
                borderBottomWidth: 0,
                transform: [{ rotate: "45deg" }],
              },
            ]}
          />
        );
      case "bell":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.6,
                  height: s * 0.6,
                  top: s * 0.1,
                  left: s * 0.2,
                  borderTopLeftRadius: s,
                  borderTopRightRadius: s,
                  borderBottomWidth: 0,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                {
                  width: s * 0.8,
                  height: stroke,
                  top: s * 0.68,
                  left: s * 0.1,
                  backgroundColor: color,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                {
                  width: s * 0.2,
                  height: s * 0.14,
                  bottom: s * 0.06,
                  left: s * 0.4,
                  borderRadius: s,
                  backgroundColor: color,
                },
              ]}
            />
          </>
        );
      case "shield":
        return (
          <View
            style={[
              styles.abs,
              line,
              {
                width: s * 0.66,
                height: s * 0.8,
                top: s * 0.08,
                left: s * 0.17,
                borderTopLeftRadius: s * 0.12,
                borderTopRightRadius: s * 0.12,
                borderBottomLeftRadius: s * 0.4,
                borderBottomRightRadius: s * 0.4,
              },
            ]}
          />
        );
      case "pin":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.6,
                  height: s * 0.6,
                  top: s * 0.06,
                  left: s * 0.2,
                  borderRadius: s,
                  borderBottomRightRadius: 0,
                  transform: [{ rotate: "45deg" }],
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                {
                  width: s * 0.18,
                  height: s * 0.18,
                  top: s * 0.27,
                  left: s * 0.41,
                  borderRadius: s,
                  backgroundColor: color,
                },
              ]}
            />
          </>
        );
      case "battery":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.8,
                  height: s * 0.44,
                  top: s * 0.28,
                  left: s * 0.04,
                  borderRadius: 3,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                {
                  width: s * 0.1,
                  height: s * 0.2,
                  top: s * 0.4,
                  right: s * 0.04,
                  backgroundColor: color,
                  borderRadius: 1,
                },
              ]}
            />
          </>
        );
      case "lock":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.44,
                  height: s * 0.42,
                  top: s * 0.08,
                  left: s * 0.28,
                  borderTopLeftRadius: s,
                  borderTopRightRadius: s,
                  borderBottomWidth: 0,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                {
                  width: s * 0.7,
                  height: s * 0.44,
                  bottom: s * 0.08,
                  left: s * 0.15,
                  borderRadius: 3,
                  backgroundColor: color,
                },
              ]}
            />
          </>
        );
      case "doc":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                { width: s * 0.62, height: s * 0.8, top: s * 0.1, left: s * 0.19, borderRadius: 3 },
              ]}
            />
            {[0.34, 0.5, 0.66].map((top) => (
              <View
                key={top}
                style={[
                  styles.abs,
                  {
                    width: s * 0.34,
                    height: stroke,
                    top: s * top,
                    left: s * 0.33,
                    backgroundColor: color,
                  },
                ]}
              />
            ))}
          </>
        );
      case "mail":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                { width: s * 0.84, height: s * 0.6, top: s * 0.2, left: s * 0.08, borderRadius: 3 },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.44,
                  height: s * 0.44,
                  top: s * 0.04,
                  left: s * 0.28,
                  borderTopWidth: 0,
                  borderLeftWidth: 0,
                  transform: [{ rotate: "45deg" }],
                },
              ]}
            />
          </>
        );
      case "logout":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.5,
                  height: s * 0.76,
                  top: s * 0.12,
                  left: s * 0.1,
                  borderRightWidth: 0,
                  borderRadius: 3,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                {
                  width: s * 0.5,
                  height: stroke,
                  top: s * 0.5 - stroke / 2,
                  left: s * 0.36,
                  backgroundColor: color,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.24,
                  height: s * 0.24,
                  top: s * 0.38,
                  right: s * 0.12,
                  borderLeftWidth: 0,
                  borderBottomWidth: 0,
                  transform: [{ rotate: "45deg" }],
                },
              ]}
            />
          </>
        );
      case "trash":
        return (
          <>
            <View
              style={[
                styles.abs,
                {
                  width: s * 0.76,
                  height: stroke,
                  top: s * 0.2,
                  left: s * 0.12,
                  backgroundColor: color,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                line,
                {
                  width: s * 0.56,
                  height: s * 0.64,
                  top: s * 0.26,
                  left: s * 0.22,
                  borderTopWidth: 0,
                  borderBottomLeftRadius: 3,
                  borderBottomRightRadius: 3,
                },
              ]}
            />
          </>
        );
      case "info":
        return (
          <>
            <View
              style={[
                styles.abs,
                line,
                { width: s * 0.9, height: s * 0.9, top: s * 0.05, left: s * 0.05, borderRadius: s },
              ]}
            />
            <View
              style={[
                styles.abs,
                {
                  width: stroke,
                  height: s * 0.32,
                  top: s * 0.42,
                  left: s * 0.5 - stroke / 2,
                  backgroundColor: color,
                },
              ]}
            />
            <View
              style={[
                styles.abs,
                {
                  width: stroke + 1,
                  height: stroke + 1,
                  top: s * 0.26,
                  left: s * 0.5 - (stroke + 1) / 2,
                  backgroundColor: color,
                  borderRadius: s,
                },
              ]}
            />
          </>
        );
      case "sos":
        return (
          <Text
            style={[styles.sosText, { color, fontSize: Math.round(s * 0.42) }]}
            allowFontScaling={false}
          >
            SOS
          </Text>
        );
      default:
        return null;
    }
  })();

  return (
    <View
      style={[box, styles.center]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
    >
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  abs: { position: "absolute" },
  center: { alignItems: "center", justifyContent: "center" },
  sosText: { fontWeight: "900", letterSpacing: 0.5 },
});
