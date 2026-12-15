import { type PluginTimelineItemProps, useAgent } from "@getpaseo/plugin/client";
import { Icon, Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { ITEM_LABEL } from "../shared/contracts";
import { type MediaItem, splitMessageMedia } from "../shared/extract";
import { toGalleryItem, useImageUri } from "./data";
import { MediaImage, useAspectRatio } from "./thumb";
import { CATEGORY_ICON, type Theme, fontSize } from "./ui";
import { MediaViewer, type ViewerRequest } from "./viewer";

export const MESSAGE_KIND = "media-message";
export const MESSAGE_VERSION = 1;

export const messageSchema = z.object({
  text: z.string(),
  role: z.enum(["assistant", "user"]),
});
type MessageData = z.infer<typeof messageSchema>;

const THUMB_HEIGHT = 200;
const THUMB_MAX_WIDTH = 320;
const THUMB_MIN_WIDTH = 120;

function PhotoCard({ item, theme, onPress }: { item: MediaItem & { agentId: string }; theme: Theme; onPress(): void }) {
  const { uri } = useImageUri(item, true);
  const ratio = useAspectRatio(uri);
  const width = Math.round(
    Math.min(THUMB_MAX_WIDTH, Math.max(THUMB_MIN_WIDTH, THUMB_HEIGHT * (ratio ?? 4 / 3))),
  );
  const height = ratio ? Math.round(Math.min(THUMB_HEIGHT, width / ratio)) : THUMB_HEIGHT;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={`Photo ${item.title}`}
      onPress={onPress}
      style={{
        borderRadius: 12,
        overflow: "hidden",
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        maxWidth: "100%",
      }}
    >
      <MediaImage
        item={item}
        theme={theme}
        resizeMode="cover"
        style={{ width, height, maxWidth: "100%", backgroundColor: theme.colors.surface2 }}
      />
    </Pressable>
  );
}

function VideoCard({ item, theme, onPress }: { item: MediaItem; theme: Theme; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Video ${item.title}`}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minWidth: 200,
        maxWidth: THUMB_MAX_WIDTH,
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 999,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.colors.accent,
        }}
      >
        <Icon name="Play" size={20} color={theme.colors.accentForeground} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          numberOfLines={2}
          style={{ color: theme.colors.foreground, fontSize: fontSize(theme, "base"), fontWeight: "600" }}
        >
          {item.title}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSize(theme, "sm") }}>
          {`Video${item.ext ? ` · ${item.ext.toUpperCase()}` : ""}`}
        </Text>
      </View>
    </Pressable>
  );
}

function Chip({ item, theme, onPress }: { item: MediaItem; theme: Theme; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${ITEM_LABEL[item.category]} ${item.title}`}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        maxWidth: 220,
        minHeight: 30,
        paddingHorizontal: 10,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Icon name={CATEGORY_ICON[item.category]} size={13} color={theme.colors.foregroundMuted} />
      <Text
        numberOfLines={1}
        style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: fontSize(theme, "sm") }}
      >
        {item.title}
      </Text>
    </Pressable>
  );
}

export function MediaMessage({
  agentId,
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<MessageData>) {
  const { text, role } = item.data;
  const split = useMemo(() => splitMessageMedia(text), [text]);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const [viewer, setViewer] = useState<ViewerRequest | null>(null);

  const open = (target: MediaItem) => {
    const iso = Number.isNaN(timestamp?.getTime?.()) ? "" : (timestamp?.toISOString?.() ?? "");
    setViewer({
      category: target.category,
      scope: "agent",
      agentId,
      workspaceId: workspaceId ?? undefined,
      selectedId: target.id,
      seed: split.items.map((entry) => toGalleryItem(entry, { agentId, timestamp: iso, role })),
    });
  };

  const isUser = role === "user";
  return (
    <View
      style={[
        { gap: 10, paddingVertical: 4, maxWidth: "100%" },
        isUser
          ? {
              alignSelf: "flex-end",
              maxWidth: "88%",
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderRadius: 16,
              backgroundColor: theme.colors.surface2,
            }
          : null,
      ]}
    >
      {split.segments.map((segment, index) =>
        segment.type === "markdown" ? (
          <Markdown key={`m${index}`}>{segment.text}</Markdown>
        ) : (
          <View key={`v${index}`} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {segment.items.map((media) =>
              media.category === "video" ? (
                <VideoCard key={media.id} item={media} theme={theme} onPress={() => open(media)} />
              ) : (
                <PhotoCard key={media.id} item={{ ...media, agentId }} theme={theme} onPress={() => open(media)} />
              ),
            )}
          </View>
        ),
      )}
      {split.chips.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerStyle={{ gap: 6, paddingVertical: 2 }}
        >
          {split.chips.map((chip) => (
            <Chip key={chip.id} item={chip} theme={theme} onPress={() => open(chip)} />
          ))}
        </ScrollView>
      ) : null}
      {viewer ? (
        <MediaViewer request={viewer} theme={theme} layout={layout} onClose={() => setViewer(null)} />
      ) : null}
    </View>
  );
}
