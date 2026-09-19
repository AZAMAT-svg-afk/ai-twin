import React, { type ReactNode, useId, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Check,
  ChevronRight,
  CircleHelp,
  Download,
  Eye,
  Fingerprint,
  Globe2,
  History,
  House,
  Info,
  Layers3,
  Leaf,
  LockKeyhole,
  LogOut,
  MessageCircle,
  Mic,
  Moon,
  Pencil,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Target,
  Trash2,
  Users,
  X,
  type LucideIcon,
} from "lucide-react-native";

/** Shared palette. The accent belongs to actions and the Twin itself. */
export const C = {
  bg: "#080A0A",
  surface: "#111514",
  surfaceRaised: "#191F1C",
  border: "#27312D",
  text: "#F0F3EF",
  muted: "#98A49D",
  accent: "#CAEDAB",
  accentDim: "#243123",
  danger: "#F2A8A0",
} as const;

const icons: Record<string, LucideIcon> = {
  home: House,
  chat: MessageCircle,
  sparkles: Sparkles,
  memory: Layers3,
  mirror: Fingerprint,
  settings: Settings2,
  arrow: ArrowRight,
  back: ArrowLeft,
  close: X,
  plus: Plus,
  check: Check,
  chevron: ChevronRight,
  shield: ShieldCheck,
  mic: Mic,
  send: Send,
  search: Search,
  edit: Pencil,
  trash: Trash2,
  download: Download,
  volume: AudioLines,
  eye: Eye,
  leaf: Leaf,
  globe: Globe2,
  logout: LogOut,
  target: Target,
  people: Users,
  info: Info,
  moon: Moon,
  help: CircleHelp,
  history: History,
  lock: LockKeyhole,
};

export function Icon({
  name,
  size = 20,
  color = C.muted,
}: {
  name: string;
  size?: number;
  color?: string;
}) {
  const Component = icons[name] ?? Sparkles;
  return (
    <Component size={size} color={color} strokeWidth={1.6}
      {...(Platform.OS === "web" ? { "aria-hidden": true } : { accessible: false })} />
  );
}

export function T({
  children,
  style,
  muted = false,
  ...props
}: TextProps & {
  children?: ReactNode;
  style?: StyleProp<TextStyle>;
  muted?: boolean;
}) {
  return (
    <Text {...props} style={[s.text, muted && s.muted, style]}>
      {children}
    </Text>
  );
}

type ButtonProps = {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
};

export function Button({
  title,
  onPress,
  variant = "primary",
  disabled = false,
  loading = false,
  icon,
  style,
  accessibilityLabel,
}: ButtonProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const inactive = disabled || loading;
  const foreground =
    variant === "primary" ? C.bg : variant === "danger" ? C.danger : C.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: inactive, busy: loading }}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        s.button,
        variant === "primary" && s.primary,
        variant === "secondary" && s.secondary,
        variant === "ghost" && s.ghost,
        variant === "danger" && s.danger,
        hovered && !inactive && { opacity: 0.88 },
        focused && s.focused,
        pressed &&
          !inactive && { opacity: 0.72, transform: [{ scale: 0.985 }] },
        inactive && { opacity: 0.45 },
        style,
      ]}
    >
      {loading ? <Icon name="sparkles" color={foreground} size={17} /> : icon}
      <T style={[s.buttonText, { color: foreground }]}>{title}</T>
    </Pressable>
  );
}

export function Card({
  children,
  style,
  onPress,
  accessibilityLabel,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  if (!onPress) return <View style={[s.card, style]}>{children}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        s.card,
        hovered && { backgroundColor: C.surfaceRaised },
        focused && s.focused,
        pressed && { opacity: 0.78 },
        style,
      ]}
    >
      {children}
    </Pressable>
  );
}

export function Field({
  label,
  style,
  onFocus,
  onBlur,
  ...props
}: TextInputProps & { label?: string }) {
  const [focused, setFocused] = useState(false);
  const fieldId = useId();
  return (
    <View style={s.fieldGroup}>
      {!!label && (
        <T nativeID={fieldId} style={s.fieldLabel}>
          {label}
        </T>
      )}
      <TextInput
        placeholderTextColor="#7F8C84"
        selectionColor={C.accent}
        cursorColor={C.accent}
        autoCapitalize="sentences"
        {...props}
        accessibilityLabel={props.accessibilityLabel ?? label}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        style={[
          s.field,
          props.multiline && s.fieldMultiline,
          focused && s.fieldFocused,
          style,
        ]}
      />
    </View>
  );
}

export function Badge({
  children,
  accent = false,
}: {
  children: ReactNode;
  accent?: boolean;
}) {
  return (
    <View style={[s.badge, accent && s.badgeAccent]}>
      {accent && <View style={s.badgeDot} />}
      <T style={[s.badgeText, accent && { color: C.accent }]}>{children}</T>
    </View>
  );
}

export function EmptyState({
  title,
  body,
  action,
  onAction,
}: {
  title: string;
  body: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <View style={s.empty}>
      <View style={s.emptyMark}>
        <Icon name="sparkles" size={27} color={C.accent} />
      </View>
      <T accessibilityRole="header" style={s.emptyTitle}>
        {title}
      </T>
      <T muted style={s.emptyBody}>
        {body}
      </T>
      {!!action && !!onAction && (
        <Button
          title={action}
          onPress={onAction}
          variant="secondary"
          style={s.emptyAction}
        />
      )}
    </View>
  );
}

export function SectionTitle({
  title,
  subtitle,
  action,
  onAction,
}: {
  title: string;
  subtitle?: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <View style={s.section}>
      <View style={s.sectionCopy}>
        <T accessibilityRole="header" style={s.sectionTitle}>
          {title}
        </T>
        {!!subtitle && (
          <T muted style={s.sectionSubtitle}>
            {subtitle}
          </T>
        )}
      </View>
      {!!action && !!onAction && (
        <Button
          title={action}
          onPress={onAction}
          variant="ghost"
          style={s.sectionAction}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  text: {
    color: C.text,
    fontSize: 15,
    lineHeight: 23,
    fontFamily: Platform.select({
      ios: "System",
      android: "sans-serif",
      default:
        'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    }),
    letterSpacing: -0.1,
  },
  muted: { color: C.muted },
  button: {
    minHeight: 52,
    paddingVertical: 13,
    paddingHorizontal: 22,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "transparent",
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 9,
  },
  primary: { backgroundColor: C.accent, borderColor: C.accent },
  secondary: { backgroundColor: C.surfaceRaised, borderColor: C.border },
  ghost: { backgroundColor: "transparent" },
  danger: { backgroundColor: "#2B1C1C", borderColor: "#51312E" },
  focused: { borderColor: C.accent },
  buttonText: {
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 22,
    textAlign: "center",
    flexShrink: 1,
  },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 24,
    padding: 24,
    minHeight: 44,
  },
  fieldGroup: { gap: 9 },
  fieldLabel: {
    fontSize: 13,
    lineHeight: 19,
    color: "#BCC6BF",
    fontWeight: "500",
  },
  field: {
    backgroundColor: "#0D110F",
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 14,
    color: C.text,
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 15,
    lineHeight: 22,
    fontFamily: Platform.select({
      ios: "System",
      android: "sans-serif",
      default: "inherit",
    }),
  },
  fieldMultiline: { minHeight: 114, textAlignVertical: "top" },
  fieldFocused: { borderColor: "#8FAB7B", backgroundColor: "#111813" },
  badge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 100,
    backgroundColor: "#1C2320",
    borderWidth: 1,
    borderColor: "#2A342F",
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  badgeAccent: { backgroundColor: "#1C271B", borderColor: "#34422C" },
  badgeDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: C.accent },
  badgeText: {
    fontSize: 11,
    lineHeight: 17,
    fontWeight: "500",
    color: "#B1BDB5",
    letterSpacing: 0.25,
  },
  empty: {
    paddingVertical: 44,
    paddingHorizontal: 24,
    alignItems: "center",
    gap: 12,
  },
  emptyMark: {
    width: 66,
    height: 66,
    borderRadius: 23,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#182018",
    borderWidth: 1,
    borderColor: "#2D3A28",
    marginBottom: 8,
  },
  emptyTitle: {
    fontSize: 22,
    lineHeight: 29,
    letterSpacing: -0.6,
    fontWeight: "500",
    textAlign: "center",
  },
  emptyBody: {
    fontSize: 14,
    lineHeight: 23,
    textAlign: "center",
    maxWidth: 340,
  },
  emptyAction: { marginTop: 10 },
  section: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 16,
  },
  sectionCopy: { flex: 1, gap: 4 },
  sectionTitle: {
    fontSize: 19,
    lineHeight: 26,
    fontWeight: "500",
    letterSpacing: -0.5,
  },
  sectionSubtitle: { fontSize: 13, lineHeight: 20 },
  sectionAction: {
    minHeight: 44,
    paddingHorizontal: 8,
    paddingVertical: 8,
    flexShrink: 1,
  },
});
