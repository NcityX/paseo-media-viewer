import { HtmlFrame, Icon, Loading, Markdown } from "@getpaseo/plugin/client/ui";
import { type MutableRefObject, useMemo } from "react";
// The viewer is a native full-screen modal, outside the app's gesture root, so it scrolls with the
// plain React Native ScrollView.
import { ScrollView, Text, View } from "react-native";
import type { GalleryItem } from "../shared/contracts";
import { httpsOrigin } from "../shared/extract";
import { videoFrameHtml } from "../shared/video-html";
import { useDocumentPreview, useImageUri } from "./data";
import { MediaImage, useAspectRatio } from "./thumb";
import {
  ActionButton,
  Badge,
  type Layout,
  MONOSPACE,
  Notice,
  type Theme,
  fontSize,
  formatBytes,
  formatTime,
} from "./ui";
import { type ZoomApi, ZoomStage } from "./zoom";

export interface SlideProps {
  item: GalleryItem;
  theme: Theme;
  layout: Layout;
  width: number;
  height: number;
  /** This slide is the one on screen. */
  active: boolean;
  /** This slide is on screen or next to it. */
  near: boolean;
  /** The bars are hidden and the media has the whole screen. */
  immersive: boolean;
  /** Canvas colour behind photos and videos. */
  canvas: string;
  /** Zoom controls of the image on screen, for the top bar, the keyboard and the wheel. */
  zoomApiRef: MutableRefObject<ZoomApi | null>;
  onZoomLock(locked: boolean): void;
  onZoomScale(scale: number): void;
  onSingleTap(): void;
  openLabel: string;
  onOpen(item: GalleryItem): void;
  onCopy(item: GalleryItem): void;
}

export function sender(item: GalleryItem): string {
  const who = item.role === "user" ? "You" : item.agentTitle || "Agent";
  const when = formatTime(item.timestamp);
  return when ? `${who} · ${when}` : who;
}

function ImageSlide({
  item,
  theme,
  width,
  height,
  active,
  near,
  zoomApiRef,
  onZoomLock,
  onZoomScale,
  onSingleTap,
}: SlideProps) {
  const { uri } = useImageUri(item, near);
  const ratio = useAspectRatio(near ? uri : null);
  return (
    <ZoomStage
      width={width}
      height={height}
      ratio={ratio}
      active={active}
      apiRef={zoomApiRef}
      onLockChange={onZoomLock}
      onScaleChange={onZoomScale}
      onSingleTap={onSingleTap}
    >
      <MediaImage
        item={item}
        theme={theme}
        enabled={near}
        resizeMode="contain"
        style={{ width, height }}
      />
    </ZoomStage>
  );
}

function VideoSlide({ item, theme, active, immersive, canvas, openLabel, onOpen }: SlideProps) {
  const origin = item.local ? null : httpsOrigin(item.target);
  const html = useMemo(() => (origin ? videoFrameHtml(item.target) : ""), [origin, item.target]);
  const canFrame = typeof HtmlFrame === "function" || (typeof HtmlFrame === "object" && HtmlFrame);
  if (!origin || !canFrame) {
    return (
      <Notice
        theme={theme}
        icon="Film"
        title={item.title}
        detail={
          item.local
            ? "Local video files can't play inline. Open the file instead."
            : "This video can't play in the app."
        }
      >
        <ActionButton theme={theme} icon="ExternalLink" label={openLabel} primary onPress={() => onOpen(item)} />
      </Notice>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, minHeight: 0, backgroundColor: canvas }}>
        {active ? (
          <HtmlFrame html={html} csp={{ resourceDomains: [origin] }} fill active={active} scrollEnabled={false} />
        ) : (
          <Notice theme={theme} icon="CirclePlay" title={item.title} />
        )}
      </View>
      {immersive ? null : (
        <View style={{ padding: 10, alignItems: "center" }}>
          <ActionButton theme={theme} icon="ExternalLink" label={openLabel} onPress={() => onOpen(item)} />
        </View>
      )}
    </View>
  );
}

function DocumentSlide({ item, theme, layout, near, openLabel, onOpen, onCopy }: SlideProps) {
  const preview = useDocumentPreview(item, near);
  const pad = layout.compact ? 14 : 20;
  if (preview.isPending) {
    return near ? <Loading /> : <Notice theme={theme} icon="FileText" title={item.title} />;
  }
  const data = preview.data;
  if (data?.ok && data.content !== undefined && data.kind !== "binary") {
    return (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 12 }}>
        {data.kind === "markdown" ? (
          <Markdown>{data.content}</Markdown>
        ) : (
          <Text
            selectable
            style={{
              color: theme.colors.foreground,
              fontFamily: MONOSPACE,
              fontSize: fontSize(theme, "code"),
              lineHeight: Math.round(fontSize(theme, "code") * 1.5),
            }}
          >
            {data.content}
          </Text>
        )}
        {data.truncated ? (
          <Text style={{ color: theme.colors.statusWarning, fontSize: fontSize(theme, "sm") }}>
            {`Showing the first 256 KB of ${formatBytes(data.byteLength)}.`}
          </Text>
        ) : null}
      </ScrollView>
    );
  }
  const reason = preview.isError ? String(preview.error) : data?.error;
  const meta = [data?.mimeType, formatBytes(data?.byteLength)].filter(Boolean).join(" · ");
  return (
    <Notice
      theme={theme}
      icon="FileText"
      title={data?.title || item.fileName || item.title}
      detail={[meta, reason ?? "Preview isn't available for this file type."].filter(Boolean).join("\n")}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
        <ActionButton theme={theme} icon="ExternalLink" label={openLabel} primary onPress={() => onOpen(item)} />
        <ActionButton
          theme={theme}
          icon="Copy"
          label={item.local ? "Copy path" : "Copy link"}
          onPress={() => onCopy(item)}
        />
      </View>
    </Notice>
  );
}

function LinkSlide({ item, theme, layout, onOpen, onCopy }: SlideProps) {
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: "center",
        padding: layout.compact ? 16 : 28,
      }}
    >
      <View
        style={{
          alignSelf: "center",
          width: "100%",
          maxWidth: 560,
          gap: 12,
          padding: layout.compact ? 16 : 22,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="Link" size={18} color={theme.colors.foregroundMuted} />
          <Badge theme={theme} label={item.host || "Link"} />
        </View>
        <Text
          selectable
          style={{ color: theme.colors.foreground, fontSize: fontSize(theme, "lg"), fontWeight: "600" }}
        >
          {item.title}
        </Text>
        <Text
          selectable
          style={{
            color: theme.colors.foregroundMuted,
            fontFamily: MONOSPACE,
            fontSize: fontSize(theme, "sm"),
          }}
        >
          {item.target}
        </Text>
        {item.context && item.context !== item.title ? (
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: fontSize(theme, "base"),
              lineHeight: Math.round(fontSize(theme, "base") * 1.5),
            }}
          >
            {item.context}
          </Text>
        ) : null}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSize(theme, "sm") }}>
          {sender(item)}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
          <ActionButton theme={theme} icon="ExternalLink" label="Open link" primary onPress={() => onOpen(item)} />
          <ActionButton theme={theme} icon="Copy" label="Copy link" onPress={() => onCopy(item)} />
        </View>
      </View>
    </ScrollView>
  );
}

export function Slide(props: SlideProps) {
  switch (props.item.category) {
    case "image":
      return <ImageSlide {...props} />;
    case "video":
      return <VideoSlide {...props} />;
    case "document":
      return <DocumentSlide {...props} />;
    default:
      return <LinkSlide {...props} />;
  }
}
