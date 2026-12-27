import { itemTitle, useMessages, rpcError } from "./i18n";
import { useWorkspaceLayout } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
// The viewer is a native full-screen modal, outside the app's bottom sheets and gesture root, so the
// modal and the pager are the plain React Native ones.
import {
  FlatList,
  type LayoutChangeEvent,
  Modal,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  ScrollView,
  Text,
  View,
} from "react-native";
import { type GalleryItem, type MediaScope } from "../shared/contracts";
import { categoryGroups, viewerGroup, type MediaCategory } from "../shared/extract";
import { useItemActions, useMediaList } from "./data";
import { Slide, sender } from "./slides";
import { Badge, FilterChip, CATEGORY_ICON, IconButton, type Layout, Notice, type Theme, fontSize } from "./ui";
import { bindWheelZoom, subscribeViewerKeys } from "./web";
import type { ZoomApi } from "./zoom";

/** Canvas behind photos and videos while the bars are hidden. */
const IMMERSIVE_CANVAS = "#000000";
const KEY_ZOOM_STEP = 1.5;
const COPIED_MS = 1500;

// The plugin SDK reports no safe-area insets, so the bars keep a fixed clearance for the status bar
// and the home indicator on phones and tablets.
function safePadding(layout: Layout): { top: number; bottom: number } {
  if (Platform.OS === "web") return { top: 0, bottom: 0 };
  return layout.compact ? { top: 44, bottom: 16 } : { top: 24, bottom: 8 };
}

export interface ViewerRequest {
  category: MediaCategory;
  scope: MediaScope;
  agentId?: string;
  workspaceId?: string;
  selectedId: string;
  /** Items shown at once, until the full list of the scope has loaded. */
  seed: GalleryItem[];
}

interface ViewerProps {
  request: ViewerRequest;
  theme: Theme;
  layout: Layout;
  onClose(): void;
}

export function MediaViewer({ request, theme, layout, onClose }: ViewerProps) {
  const [immersive, setImmersive] = useState(false);
  // Back (Android) and Escape leave the immersive view first, then close the viewer.
  const onBack = useCallback(() => {
    if (immersive) setImmersive(false);
    else onClose();
  }, [immersive, onClose]);
  const body = { request, theme, layout, onClose, onBack, immersive, setImmersive };
  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={["portrait", "landscape"]}
      onRequestClose={onBack}
    >
      {request.workspaceId ? (
        <WorkspaceViewerBody {...body} workspaceId={request.workspaceId} />
      ) : (
        <ViewerBody {...body} openInWorkspace={neverOpen} />
      )}
    </Modal>
  );
}

interface BodyProps extends ViewerProps {
  onBack(): void;
  immersive: boolean;
  setImmersive(update: (previous: boolean) => boolean): void;
}

type OpenInWorkspace = (item: GalleryItem) => boolean;

const neverOpen: OpenInWorkspace = () => false;

/** Opens local files in a Paseo file tab. Mounted only when the workspace is known. */
function WorkspaceViewerBody(props: BodyProps & { workspaceId: string }) {
  const workspaceLayout = useWorkspaceLayout(props.workspaceId);
  const openInWorkspace = useCallback<OpenInWorkspace>(
    (item) => {
      if (!item.local) return false;
      try {
        workspaceLayout.open({
          panelId: "paseo/file",
          params: { path: item.key.replace(/^file:\/\//, "") },
        });
        return true;
      } catch {
        return false;
      }
    },
    [workspaceLayout],
  );
  return <ViewerBody {...props} openInWorkspace={openInWorkspace} />;
}

function ViewerBody({
  request,
  theme,
  layout,
  onClose,
  onBack,
  immersive,
  setImmersive,
  openInWorkspace,
}: BodyProps & { openInWorkspace: OpenInWorkspace }) {
  const t = useMessages();
  const { scope, agentId, workspaceId, seed } = request;
  const list = useMediaList({ scope, agentId, workspaceId });
  const [currentId, setCurrentId] = useState(request.selectedId);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Pinching or zoomed in: the pager must not swipe.
  const [locked, setLocked] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);
  const [copied, setCopied] = useState(false);
  const zoomApi = useRef<ZoomApi | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<FlatList<GalleryItem>>(null);
  const settled = useRef(false);
  // Page a button or key is scrolling to; scroll events on the way there are ignored.
  const pendingPage = useRef<number | null>(null);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refetched = useRef(false);
  useEffect(
    () => () => {
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );
  const { copy, openExternal } = useItemActions();

  // Newly posted media may be missing from a cached chat. Never reuse a shared
  // seed after a settings change disables sharing or changes the host directory.
  const full = list.data?.items;
  const source = scope === "shared" || full?.some(item => item.id === request.selectedId)
    ? "full" : "seed";
  const groups = useMemo(() => categoryGroups(source === "full" ? full ?? [] : seed), [source, full, seed]);
  const group = viewerGroup(groups, currentId, request.category);
  const category = group?.category ?? request.category;
  const items = group?.items ?? [];

  const index = Math.max(
    0,
    items.findIndex((item) => item.id === currentId),
  );
  const current = items[index];
  const width = size.width;
  // Remounting the pager on a new width or item set keeps the page offsets exact.
  const pagerKey = `${source}:${category}:${width}:${items.length}`;

  // A cached list that lacks a just-arrived item is refreshed once.
  useEffect(() => {
    if (source !== "seed" || !list.isSuccess || list.isFetching || refetched.current) return;
    refetched.current = true;
    void list.refetch();
  }, [source, list]);

  useEffect(() => {
    settled.current = false;
    pendingPage.current = null;
    // The slides are new and fitted, so no zoom of the old ones may keep the pager locked.
    setLocked(false);
    setZoomScale(1);
    if (width <= 0) return;
    const frame = requestAnimationFrame(() => {
      listRef.current?.scrollToOffset({ offset: index * width, animated: false });
      settled.current = true;
    });
    return () => cancelAnimationFrame(frame);
    // Only a remount needs this; `index` is read once per pager.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagerKey]);

  const step = useCallback(
    (delta: -1 | 1) => {
      const next = index + delta;
      const target = items[next];
      if (!target || width <= 0) return;
      setLocked(false);
      setCurrentId(target.id);
      pendingPage.current = next;
      // Wheel and trackpad scrolling on web never report a drag, so the guard also expires.
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      pendingTimer.current = setTimeout(() => {
        pendingPage.current = null;
      }, 700);
      listRef.current?.scrollToOffset({ offset: next * width, animated: true });
    },
    [index, items, width],
  );

  // Every slide starts fitted; the slide that left the screen resets itself.
  useEffect(() => {
    setLocked(false);
    setZoomScale(1);
    setCopied(false);
  }, [currentId]);

  const toggleImmersive = useCallback(() => setImmersive((previous) => !previous), [setImmersive]);

  const stepRef = useRef(step);
  stepRef.current = step;
  const backRef = useRef(onBack);
  backRef.current = onBack;
  useEffect(
    () =>
      subscribeViewerKeys({
        onStep: (delta) => stepRef.current(delta),
        onEscape: () => backRef.current(),
        onZoom: (key) => {
          if (key === "reset") zoomApi.current?.reset();
          else zoomApi.current?.zoomBy(key === "in" ? KEY_ZOOM_STEP : 1 / KEY_ZOOM_STEP);
        },
      }),
    [],
  );
  useEffect(() => {
    if (category !== "image") return;
    return bindWheelZoom((factor, pageX, pageY) => zoomApi.current?.zoomBy(factor, pageX, pageY));
  }, [category]);

  // Toasts of the app are drawn under a native modal, so a copy is also confirmed on the button.
  const copyItem = useCallback(
    async (item: GalleryItem) => {
      if (!(await copy(item))) return;
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
    },
    [copy],
  );

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!settled.current || width <= 0) return;
      const page = Math.round(event.nativeEvent.contentOffset.x / width);
      if (pendingPage.current !== null) {
        if (page !== pendingPage.current) return;
        pendingPage.current = null;
      }
      const target = items[Math.min(items.length - 1, Math.max(0, page))];
      if (target) setCurrentId((previous) => (previous === target.id ? previous : target.id));
    },
    [items, width],
  );

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width: w, height: h } = event.nativeEvent.layout;
    const next = { width: Math.round(w), height: Math.round(h) };
    setSize((previous) =>
      previous.width === next.width && previous.height === next.height ? previous : next,
    );
  }, []);

  const open = useCallback(
    (item: GalleryItem) => {
      if (openInWorkspace(item)) {
        onClose();
        return;
      }
      void openExternal(item);
    },
    [openInWorkspace, openExternal, onClose],
  );
  const openLabel = current?.local && workspaceId ? t("openTab") : t("external");

  const visual = category === "image" || category === "video" || category === "audio";
  const canvas = immersive && visual ? IMMERSIVE_CANVAS : theme.colors.surface0;
  const safe = safePadding(layout);
  const zoomed = zoomScale > 1.02;

  const renderItem = useCallback(
    ({ item, index: at }: { item: GalleryItem; index: number }) => (
      <View style={{ width, height: size.height }}>
        <Slide
          item={item}
          theme={theme}
          layout={layout}
          width={width}
          height={size.height}
          active={at === index}
          near={Math.abs(at - index) <= 1}
          immersive={immersive}
          canvas={canvas}
          zoomApiRef={zoomApi}
          onZoomLock={setLocked}
          onZoomScale={setZoomScale}
          onSingleTap={toggleImmersive}
          openLabel={item.local && workspaceId ? t("openTab") : t("external")}
          onOpen={open}
          onCopy={(target) => void copyItem(target)}
        />
      </View>
    ),
    [t, width, size.height, theme, layout, index, immersive, canvas, workspaceId, open, copyItem, toggleImmersive],
  );

  const small = fontSize(theme, "sm");
  const bar = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 8,
    paddingHorizontal: layout.compact ? 10 : 14,
    paddingVertical: 8,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  };

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: canvas }}>
      {immersive ? null : (
        <View style={[bar, { borderBottomWidth: 1, paddingTop: 8 + safe.top }]}>
          {layout.compact || groups.length > 1 ? null : (
            <Badge theme={theme} label={t(category)} icon={CATEGORY_ICON[category]} />
          )}
          <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>
            {items.length === 0 ? "0 / 0" : `${index + 1} / ${items.length}`}
          </Text>
          {scope === "workspace" && !layout.compact ? (
            <Badge theme={theme} label={t("wholeWorkspace")} />
          ) : null}
          <View style={{ flex: 1 }} />
          {current && category === "image" ? (
            <IconButton
              theme={theme}
              icon={zoomed ? "ZoomOut" : "ZoomIn"}
              label={zoomed ? t("fit") : t("zoom")}
              caption={!layout.compact ? `${Math.round(zoomScale * 100)}%` : undefined}
              onPress={() => zoomApi.current?.toggle()}
            />
          ) : null}
          {current ? (
            <>
              <IconButton
                theme={theme}
                icon={copied ? "Check" : "Copy"}
                label={copied ? t("copied") : current.local ? t("copyPath") : t("copyLink")}
                onPress={() => void copyItem(current)}
              />
              <IconButton theme={theme} icon="ExternalLink" label={openLabel} onPress={() => open(current)} />
            </>
          ) : null}
          <IconButton theme={theme} icon="Maximize2" label={t("fullscreen")} onPress={toggleImmersive} />
          <IconButton theme={theme} icon="X" label={t("close")} onPress={onClose} />
        </View>
      )}

      {!immersive && groups.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}
          contentContainerStyle={{ gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
          {groups.map(group => (
            <FilterChip
              key={group.category}
              theme={theme}
              label={t(group.category)}
              count={group.items.length}
              selected={group.category === category}
              onPress={() => {
                if (group.category !== category) setCurrentId(group.items[0].id);
              }}
            />
          ))}
        </ScrollView>
      ) : null}

      <View
        style={{
          flex: 1,
          minHeight: 0,
          // A photo takes the whole screen; other media keep clear of the status bar.
          paddingTop: immersive && category !== "image" ? safe.top : 0,
          paddingBottom: immersive && category !== "image" ? safe.bottom : 0,
        }}
      >
        <View style={{ flex: 1, minHeight: 0 }} onLayout={onLayout}>
          {items.length === 0 ? (
            <Notice
              theme={theme}
              icon={CATEGORY_ICON[category]}
              title={list.isPending ? t("loading") : list.isError || list.data?.error ? rpcError(t, list.data?.error, "loadFailed") : t("nothing")}
            />
          ) : width > 0 ? (
            <FlatList
              key={pagerKey}
              ref={listRef}
              style={{ flex: 1, minHeight: 0 }}
              data={items}
              horizontal
              pagingEnabled
              scrollEnabled={!locked}
              showsHorizontalScrollIndicator={false}
              keyExtractor={(item) => item.id}
              renderItem={renderItem}
              extraData={`${index}:${immersive}`}
              getItemLayout={(_data, at) => ({ length: width, offset: width * at, index: at })}
              initialScrollIndex={index}
              initialNumToRender={1}
              maxToRenderPerBatch={2}
              windowSize={3}
              onScroll={onScroll}
              scrollEventThrottle={32}
              onMomentumScrollEnd={onScroll}
              onScrollBeginDrag={() => {
                pendingPage.current = null;
              }}
            />
          ) : null}
        </View>
        {immersive ? (
          <View
            style={{
              position: "absolute",
              top: 8 + safe.top,
              right: layout.compact ? 10 : 14,
              flexDirection: "row",
              gap: 8,
              opacity: 0.85,
            }}
          >
            <IconButton theme={theme} icon="Minimize2" label={t("exitFullscreen")} onPress={toggleImmersive} />
            <IconButton theme={theme} icon="X" label={t("close")} onPress={onClose} />
          </View>
        ) : null}
      </View>

      {immersive ? null : (
        <View style={[bar, { borderTopWidth: 1, paddingBottom: 8 + safe.bottom }]}>
          <IconButton
            theme={theme}
            icon="ChevronLeft"
            label={t("previous")}
            showLabel={!layout.compact}
            disabled={index <= 0}
            onPress={() => step(-1)}
          />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            {current ? (
              <>
                <Text
                  numberOfLines={1}
                  style={{
                    color: theme.colors.foreground,
                    fontSize: fontSize(theme, "base"),
                    fontWeight: "600",
                    textAlign: "center",
                  }}
                >
                  {itemTitle(current, t)}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{ color: theme.colors.foregroundMuted, fontSize: small, textAlign: "center" }}
                >
                  {sender(current, t)}
                </Text>
                {category !== "link" && current.context && current.context !== current.title ? (
                  <Text
                    numberOfLines={2}
                    style={{ color: theme.colors.foregroundMuted, fontSize: small, textAlign: "center" }}
                  >
                    {current.context}
                  </Text>
                ) : null}
              </>
            ) : null}
          </View>
          <IconButton
            theme={theme}
            icon="ChevronRight"
            label={t("next")}
            showLabel={!layout.compact}
            disabled={index >= items.length - 1}
            onPress={() => step(1)}
          />
        </View>
      )}
    </View>
  );
}
