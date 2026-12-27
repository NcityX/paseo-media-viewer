import { useMessages, rpcError, type Translate } from "./i18n";
import { HtmlFrame, Icon, Loading, Markdown } from "@getpaseo/plugin/client/ui";
import { type MutableRefObject, useMemo, useState } from "react";
// The viewer is a native full-screen modal, outside the app's gesture root, so it scrolls with the
// plain React Native ScrollView.
import { ScrollView, Text, View } from "react-native";
import type { GalleryItem } from "../shared/contracts";
import { httpsOrigin } from "../shared/extract";
import { audioFrameHtml, videoFrameHtml } from "../shared/video-html";
import { useDocumentPreview, useImageUri, useMediaUri } from "./data";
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

export function sender(item: GalleryItem, t: Translate): string {
  const who = item.role === "user" ? t("me") : item.agentTitle || t(item.agentId ? "assistant" : "shared");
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

function AudioSlide(props: SlideProps) {
  return <PlaybackSlide {...props} kind="audio" />;
}

function VideoSlide(props: SlideProps) {
  return <PlaybackSlide {...props} kind="video" />;
}

function PlaybackSlide({ item, theme, active, canvas, openLabel, onOpen, kind }:
  SlideProps & { kind: "video" | "audio" }) {
  const t = useMessages();
  const { uri, loading, error } = useMediaUri(item, active, kind);
  const [failed, setFailed] = useState<string | null>(null);
  const origin = uri ? httpsOrigin(uri) : null;
  const html = useMemo(() => {
    if (!origin || !uri) return "";
    return kind === "audio" ? audioFrameHtml(uri, item.title) : videoFrameHtml(uri);
  }, [origin, uri, kind, item.title]);
  if (loading) return <Loading />;
  const canFrame = typeof HtmlFrame === "function" || (typeof HtmlFrame === "object" && HtmlFrame);
  if (!origin || !canFrame || failed === uri) {
    const shared = uri && origin && item.local ? { ...item, target: uri, local: false } : null;
    const detail = error ?? (failed && failed === uri
      ? t("playFailed")
      : item.local && !shared
        ? t("localPlayback")
        : t("noPlayback"));
    return (
      <Notice theme={theme} icon={kind === "audio" ? "Music" : "Film"} title={item.title} detail={detail}>
        <ActionButton
          theme={theme}
          icon="ExternalLink"
          label={shared ? t("external") : openLabel}
          primary
          onPress={() => onOpen(shared ?? item)}
        />
      </Notice>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, minHeight: 0, backgroundColor: canvas }}>
        {active ? (
          <HtmlFrame
            html={html}
            csp={{ resourceDomains: [origin] }}
            fill active={active} scrollEnabled={false}
            onError={() => setFailed(uri)}
            onMessage={message => { if (message === "media-error") setFailed(uri); }}
          />
        ) : (
          <Notice theme={theme} icon="CirclePlay" title={item.title} />
        )}
      </View>
    </View>
  );
}

function DocumentSlide({ item, theme, layout, near, openLabel, onOpen, onCopy }: SlideProps) {
  const t = useMessages();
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
            {t("truncated", { size: formatBytes(data.byteLength) })}
          </Text>
        ) : null}
      </ScrollView>
    );
  }
  const reason = preview.isError || data?.error ? rpcError(t, data?.error, "documentFailed") : undefined;
  const meta = [data?.mimeType, formatBytes(data?.byteLength)].filter(Boolean).join(" · ");
  return (
    <Notice
      theme={theme}
      icon="FileText"
      title={data?.title || item.fileName || item.title}
      detail={[meta, reason ?? t("noPreview")].filter(Boolean).join("\n")}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
        <ActionButton theme={theme} icon="ExternalLink" label={openLabel} primary onPress={() => onOpen(item)} />
        <ActionButton
          theme={theme}
          icon="Copy"
          label={item.local ? t("copyPath") : t("copyLink")}
          onPress={() => onCopy(item)}
        />
      </View>
    </Notice>
  );
}

function LinkSlide({ item, theme, layout, onOpen, onCopy }: SlideProps) {
  const t = useMessages();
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
          <Badge theme={theme} label={item.host || t("link")} />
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
          {sender(item, t)}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
          <ActionButton theme={theme} icon="ExternalLink" label={t("openLink")} primary onPress={() => onOpen(item)} />
          <ActionButton theme={theme} icon="Copy" label={t("copyLink")} onPress={() => onCopy(item)} />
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
    case "audio":
      return <AudioSlide {...props} />;
    case "document":
      return <DocumentSlide {...props} />;
    default:
      return <LinkSlide {...props} />;
  }
}
