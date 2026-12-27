import { itemTitle, useMessages } from "./i18n";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { ActivityIndicator, Image, type ImageStyle, type StyleProp, Text, View } from "react-native";
import type { MediaItem } from "../shared/extract";
import { useImageUri } from "./data";
import { type Theme, fontSize } from "./ui";

/** Width / height of an image, or null until it is known. */
export function useAspectRatio(uri: string | null): number | null {
  const [ratio, setRatio] = useState<number | null>(null);
  useEffect(() => {
    setRatio(null);
    if (!uri) return;
    let live = true;
    Image.getSize(
      uri,
      (width, height) => {
        if (live && width > 0 && height > 0) setRatio(width / height);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [uri]);
  return ratio;
}

/** An image that loads remote URLs directly and local files through the daemon. */
export function MediaImage({
  item,
  theme,
  style,
  resizeMode,
  enabled = true,
  compactFallback,
}: {
  item: MediaItem & { agentId: string };
  theme: Theme;
  style: StyleProp<ImageStyle>;
  resizeMode: "contain" | "cover";
  enabled?: boolean;
  compactFallback?: boolean;
}) {
  const t = useMessages();
  const { uri, loading, error } = useImageUri(item, enabled);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);

  if (uri && !failed) {
    return (
      <Image
        accessibilityLabel={itemTitle(item, t)}
        source={{ uri }}
        style={style}
        resizeMode={resizeMode}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <View
      style={[
        style as object,
        { alignItems: "center", justifyContent: "center", gap: 6, padding: 8 },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={theme.colors.foregroundMuted} />
      ) : (
        <>
          <Icon name="ImageOff" size={compactFallback ? 20 : 32} color={theme.colors.foregroundMuted} />
          {compactFallback ? null : (
            <Text
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: fontSize(theme, "sm"),
                textAlign: "center",
              }}
            >
              {error ?? t("imageFailed")}
            </Text>
          )}
        </>
      )}
    </View>
  );
}
