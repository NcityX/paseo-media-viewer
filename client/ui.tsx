import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { MediaCategory } from "../shared/extract";

export type Theme = PluginHostProps["theme"];
export type Layout = PluginHostProps["layout"];

type FontToken = "sm" | "base" | "lg" | "xl" | "content" | "code";
const FONT_FALLBACK: Record<FontToken, number> = {
  sm: 12,
  base: 14,
  lg: 16,
  xl: 18,
  content: 15,
  code: 13,
};

/** `theme.fontSize` exists only on newer apps, so every size has a numeric fallback. */
export function fontSize(theme: Theme, token: FontToken): number {
  const sizes = (theme as { fontSize?: Partial<Record<FontToken, number>> }).fontSize;
  const value = sizes?.[token];
  return typeof value === "number" && Number.isFinite(value) ? value : FONT_FALLBACK[token];
}

export const MONOSPACE = Platform.select({ ios: "Menlo", default: "monospace" });

export const CATEGORY_ICON: Record<MediaCategory, string> = {
  image: "Image",
  video: "Film",
  audio: "Music",
  document: "FileText",
  link: "Link",
};

export function formatTime(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function Badge({ theme, label, icon }: { theme: Theme; label: string; icon?: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: theme.colors.surface2,
      }}
    >
      {icon ? <Icon name={icon} size={12} color={theme.colors.foregroundMuted} /> : null}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSize(theme, "sm") }}>
        {label}
      </Text>
    </View>
  );
}

export function IconButton({
  theme,
  icon,
  label,
  onPress,
  disabled,
  showLabel,
  caption,
}: {
  theme: Theme;
  icon: string;
  label: string;
  onPress(): void;
  disabled?: boolean;
  showLabel?: boolean;
  /** Text shown beside the icon in place of the label, such as a zoom percentage. */
  caption?: string;
}) {
  const text = caption ?? (showLabel ? label : null);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      hitSlop={6}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 36,
        minWidth: 36,
        justifyContent: "center",
        paddingHorizontal: text ? 10 : 8,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Icon name={icon} size={16} color={theme.colors.foreground} />
      {text ? (
        <Text style={{ color: theme.colors.foreground, fontSize: fontSize(theme, "sm") }}>{text}</Text>
      ) : null}
    </Pressable>
  );
}

export function ActionButton({
  theme,
  icon,
  label,
  onPress,
  primary,
}: {
  theme: Theme;
  icon: string;
  label: string;
  onPress(): void;
  primary?: boolean;
}) {
  const color = primary ? theme.colors.accentForeground : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        minHeight: 40,
        paddingHorizontal: 16,
        borderRadius: 10,
        backgroundColor: primary ? theme.colors.accent : theme.colors.surface2,
        borderWidth: primary ? 0 : 1,
        borderColor: theme.colors.border,
      }}
    >
      <Icon name={icon} size={16} color={color} />
      <Text style={{ color, fontSize: fontSize(theme, "base"), fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

export function Notice({
  theme,
  icon,
  title,
  detail,
  children,
}: {
  theme: Theme;
  icon: string;
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 10 }}>
      <Icon name={icon} size={32} color={theme.colors.foregroundMuted} />
      <Text
        style={{
          color: theme.colors.foreground,
          fontSize: fontSize(theme, "base"),
          textAlign: "center",
        }}
      >
        {title}
      </Text>
      {detail ? (
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: fontSize(theme, "sm"),
            textAlign: "center",
          }}
        >
          {detail}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

export function FilterChip({
  theme,
  label,
  count,
  icon,
  selected,
  onPress,
}: {
  theme: Theme;
  label: string;
  count: number;
  icon?: string;
  selected: boolean;
  onPress(): void;
}) {
  const color = selected ? theme.colors.accentForeground : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} ${count}`}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        minHeight: 32,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: selected ? theme.colors.accent : theme.colors.border,
        backgroundColor: selected ? theme.colors.accent : theme.colors.surface1,
      }}
    >
      {icon ? <Icon name={icon} size={14} color={color} /> : null}
      <Text style={{ color, fontSize: fontSize(theme, "sm"), fontWeight: "600" }}>{label}</Text>
      <Text
        style={{
          color: selected ? theme.colors.accentForeground : theme.colors.foregroundMuted,
          fontSize: fontSize(theme, "sm"),
        }}
      >
        {count}
      </Text>
    </Pressable>
  );
}
