import { itemTitle, useMessages, rpcError } from "./i18n";
import {
  type PluginWorkspacePanelProps,
  useAgent,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { FlatList, Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { type LayoutChangeEvent, Pressable, Text, View } from "react-native";
import { z } from "zod";
import { type GalleryItem, type MediaScope } from "../shared/contracts";
import { CATEGORIES, type MediaCategory } from "../shared/extract";
import { useMediaList } from "./data";
import { MediaImage } from "./thumb";
import {
  FilterChip,
  ActionButton,
  CATEGORY_ICON,
  IconButton,
  type Layout,
  Notice,
  type Theme,
  fontSize,
  formatTime,
} from "./ui";
import { MediaViewer, type ViewerRequest } from "./viewer";

export const GALLERY_PANEL_ID = "media-gallery";

export const galleryParams = z.object({
  scope: z.enum(["agent", "workspace", "shared"]).optional(),
  agentId: z.string().optional(),
  category: z.enum(["all", ...CATEGORIES]).optional(),
  selectedId: z.string().optional(),
});
type GalleryParams = z.infer<typeof galleryParams>;
type Filter = NonNullable<GalleryParams["category"]>;

const FILTERS: Filter[] = ["all", ...CATEGORIES];
const GAP = 8;

type Row =
  | { type: "header"; key: string; category: MediaCategory; count: number }
  | { type: "grid"; key: string; items: GalleryItem[] }
  | { type: "card"; key: string; item: GalleryItem };

function buildRows(items: GalleryItem[], filter: Filter, columns: number): Row[] {
  const rows: Row[] = [];
  for (const category of CATEGORIES) {
    if (filter !== "all" && filter !== category) continue;
    // Newest first for browsing; the viewer itself runs oldest to newest.
    const group = items.filter((item) => item.category === category).reverse();
    if (group.length === 0) continue;
    if (filter === "all") {
      rows.push({ type: "header", key: `h:${category}`, category, count: group.length });
    }
    if (category === "image" || category === "video") {
      for (let at = 0; at < group.length; at += columns) {
        const slice = group.slice(at, at + columns);
        rows.push({ type: "grid", key: `g:${slice[0]?.id ?? at}`, items: slice });
      }
    } else {
      for (const item of group) rows.push({ type: "card", key: `c:${item.id}`, item });
    }
  }
  return rows;
}

function Segment({
  theme,
  label,
  selected,
  disabled,
  onPress,
}: {
  theme: Theme;
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 8,
        minHeight: 32,
        justifyContent: "center",
        borderRadius: 8,
        backgroundColor: selected ? theme.colors.accent : "transparent",
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text
        style={{
          color: selected ? theme.colors.accentForeground : theme.colors.foreground,
          fontSize: fontSize(theme, "sm"),
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function Tile({
  item,
  theme,
  size,
  onPress,
}: {
  item: GalleryItem;
  theme: Theme;
  size: number;
  onPress(): void;
}) {
  const t = useMessages();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t(item.category)} ${itemTitle(item, t)}`}
      onPress={onPress}
      style={{
        width: size,
        borderRadius: 10,
        overflow: "hidden",
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {item.category === "image" ? (
        <MediaImage
          item={item}
          theme={theme}
          resizeMode="cover"
          compactFallback
          style={{ width: size, height: size, backgroundColor: theme.colors.surface2 }}
        />
      ) : (
        <View
          style={{
            width: size,
            height: size,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: theme.colors.surface2,
          }}
        >
          <Icon name="Film" size={28} color={theme.colors.foregroundMuted} />
          <View
            style={{
              position: "absolute",
              right: 6,
              bottom: 6,
              padding: 4,
              borderRadius: 999,
              backgroundColor: theme.colors.surface0,
            }}
          >
            <Icon name="Play" size={12} color={theme.colors.foreground} />
          </View>
        </View>
      )}
      <Text
        numberOfLines={1}
        style={{
          color: theme.colors.foreground,
          fontSize: fontSize(theme, "sm"),
          paddingHorizontal: 8,
          paddingVertical: 6,
        }}
      >
        {itemTitle(item, t)}
      </Text>
    </Pressable>
  );
}

function Card({
  item,
  theme,
  showAgent,
  onPress,
}: {
  item: GalleryItem;
  theme: Theme;
  showAgent: boolean;
  onPress(): void;
}) {
  const t = useMessages();
  const origin = item.category === "link" ? item.host : item.fileName || item.host;
  const meta = [showAgent ? item.agentTitle : "", formatTime(item.timestamp)]
    .filter(Boolean)
    .join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t(item.category)} ${itemTitle(item, t)}`}
      onPress={onPress}
      style={{
        flexDirection: "row",
        gap: 10,
        padding: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Icon name={CATEGORY_ICON[item.category]} size={18} color={theme.colors.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text
          numberOfLines={2}
          style={{ color: theme.colors.foreground, fontSize: fontSize(theme, "base"), fontWeight: "600" }}
        >
          {itemTitle(item, t)}
        </Text>
        {origin && origin !== item.title ? (
          <Text
            numberOfLines={1}
            style={{ color: theme.colors.foregroundMuted, fontSize: fontSize(theme, "sm") }}
          >
            {origin}
          </Text>
        ) : null}
        {item.context && item.context !== item.title ? (
          <Text
            numberOfLines={2}
            style={{ color: theme.colors.foregroundMuted, fontSize: fontSize(theme, "sm") }}
          >
            {item.context}
          </Text>
        ) : null}
        {meta ? (
          <Text
            numberOfLines={1}
            style={{ color: theme.colors.foregroundMuted, fontSize: fontSize(theme, "sm") }}
          >
            {meta}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function useFocusedAgentId(workspaceId: string): string | null {
  return useWorkspaceLayout(workspaceId, (state) => {
    const agentOf = (tabId: string | null | undefined): string | null => {
      const tab = state.tabs.find((candidate) => candidate.id === tabId);
      if (tab?.panelId !== "paseo/agent") return null;
      const id = tab.params.agentId;
      return typeof id === "string" && id ? id : null;
    };
    const focused = agentOf(state.focusedTabId);
    if (focused) return focused;
    for (const pane of state.panes) {
      if (pane.kind !== "main") continue;
      const id = agentOf(pane.activeTabId);
      if (id) return id;
    }
    return null;
  });
}

export function GalleryPanel({
  theme,
  layout,
  workspaceId,
  params,
  revision,
}: PluginWorkspacePanelProps<GalleryParams>) {
  const focusedAgentId = useFocusedAgentId(workspaceId);
  const agentId = focusedAgentId ?? params.agentId;
  const agentTitle = useAgent(agentId ?? "", (agent) => agent.title);
  return <Gallery {...{ theme, layout, workspaceId, agentId, agentTitle, params, revision }} />;
}

export function Gallery({ theme, layout, workspaceId, agentId, agentTitle, params, revision }: {
  theme: Theme;
  layout: Layout;
  workspaceId?: string;
  agentId?: string;
  agentTitle?: string | null;
  params: GalleryParams;
  revision?: PluginWorkspacePanelProps<GalleryParams>["revision"];
}) {
  const t = useMessages();
  const [wantedScope, setWantedScope] = useState<MediaScope>(params.scope ?? "agent");
  const [wantedFilter, setFilter] = useState<Filter>(params.category ?? "all");
  const [pendingId, setPendingId] = useState<string | null>(params.selectedId ?? null);
  const [viewer, setViewer] = useState<ViewerRequest | null>(null);
  const [width, setWidth] = useState(0);

  // Each open() that targets this tab can carry new hints.
  useEffect(() => {
    if (params.scope) setWantedScope(params.scope);
    if (params.category) setFilter(params.category);
    if (params.selectedId) setPendingId(params.selectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  const scope: MediaScope = wantedScope === "agent" && !agentId ? "workspace" : wantedScope;
  const filter = scope === "shared" && wantedFilter === "link" ? "all" : wantedFilter;
  const list = useMediaList({ scope, agentId, workspaceId });
  const items = useMemo(() => list.data?.items ?? [], [list.data]);

  const counts = useMemo(() => {
    const out: Record<Filter, number> = { all: items.length, image: 0, video: 0, audio: 0, document: 0, link: 0 };
    for (const item of items) out[item.category] += 1;
    return out;
  }, [items]);

  const pad = layout.compact ? 12 : 16;
  const inner = Math.max(0, width - pad * 2);
  const columns = Math.max(1, Math.min(8, Math.floor((inner + GAP) / 138)));
  const tile = inner > 0 ? Math.floor((inner - GAP * (columns - 1)) / columns) : 0;
  const rows = useMemo(() => buildRows(items, filter, columns), [items, filter, columns]);

  const openViewer = (item: GalleryItem) =>
    setViewer({
      category: item.category,
      scope,
      agentId,
      workspaceId,
      selectedId: item.id,
      seed: items,
    });

  useEffect(() => {
    if (!pendingId || !list.data) return;
    const found = items.find((item) => item.id === pendingId);
    setPendingId(null);
    if (found) openViewer(found);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingId, list.data]);

  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setWidth((previous) => (previous === next ? previous : next));
  };

  const failure = list.isError || list.data?.error ? rpcError(t, list.data?.error, "loadFailed") : undefined;
  const subtitle =
    scope === "shared" ? t("shared") : scope === "agent"
      ? agentTitle || t("agent")
      : t("agents", { total: list.data?.agentCount ?? 0 });

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }} onLayout={onLayout}>
      <View style={{ paddingHorizontal: pad, paddingTop: pad, gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {workspaceId ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexShrink: 1 }}
              contentContainerStyle={{
                flexDirection: "row",
                padding: 2,
                borderRadius: 10,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Segment
                theme={theme}
                label={t("agent")}
                selected={scope === "agent"}
                disabled={!agentId}
                onPress={() => setWantedScope("agent")}
              />
              <Segment
                theme={theme}
                label={t("workspace")}
                selected={scope === "workspace"}
                onPress={() => setWantedScope("workspace")}
              />
              <Segment
                theme={theme}
                label={t("shared")}
                selected={scope === "shared"}
                onPress={() => setWantedScope("shared")}
              />
            </ScrollView>
          ) : (
            <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: fontSize(theme, "lg"), fontWeight: "600" }}>
              {t("gallery")}
            </Text>
          )}
          <IconButton
            theme={theme}
            icon="RefreshCw"
            label={t("refresh")}
            disabled={list.isFetching}
            onPress={() => void list.refetch()}
          />
        </View>
        <Text
          numberOfLines={1}
          style={{ color: theme.colors.foregroundMuted, fontSize: fontSize(theme, "sm") }}
        >
          {subtitle}
          {list.data?.truncated ? (scope === "shared" ? t("recent") : t("partial")) : ""}
        </Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0 }}
        contentContainerStyle={{ gap: 8, paddingHorizontal: pad, paddingVertical: 10 }}
      >
        {FILTERS.filter(value => scope !== "shared" || value !== "link").map((value) => (
          <FilterChip
            key={value}
            theme={theme}
            label={value === "all" ? t("all") : t(value)}
            icon={value === "all" ? undefined : CATEGORY_ICON[value]}
            count={counts[value]}
            selected={filter === value}
            onPress={() => setFilter(value)}
          />
        ))}
      </ScrollView>

      <View style={{ flex: 1, minHeight: 0 }}>
        {list.isPending ? (
          <Loading />
        ) : failure && items.length === 0 ? (
          <Notice theme={theme} icon="TriangleAlert" title={t("loadFailed")} detail={failure}>
            <ActionButton theme={theme} icon="RefreshCw" label={t("retry")} onPress={() => void list.refetch()} />
          </Notice>
        ) : rows.length === 0 ? (
          <Notice
            theme={theme}
            icon="Images"
            title={t("empty")}
            detail={scope === "shared" ? t("emptyShared") : t("emptyChat")}
          />
        ) : (
          <FlatList
            style={{ flex: 1 }}
            data={rows}
            keyExtractor={(row) => row.key}
            extraData={tile}
            contentContainerStyle={{ paddingHorizontal: pad, paddingBottom: pad, gap: GAP }}
            renderItem={({ item: row }) => (
              <GalleryRow
                row={row}
                theme={theme}
                layout={layout}
                tile={tile}
                showAgent={scope !== "agent"}
                onOpen={openViewer}
              />
            )}
          />
        )}
      </View>

      {viewer ? (
        <MediaViewer request={viewer} theme={theme} layout={layout} onClose={() => setViewer(null)} />
      ) : null}
    </View>
  );
}

function GalleryRow({
  row,
  theme,
  tile,
  showAgent,
  onOpen,
}: {
  row: Row;
  theme: Theme;
  layout: Layout;
  tile: number;
  showAgent: boolean;
  onOpen(item: GalleryItem): void;
}) {
  const t = useMessages();
  if (row.type === "header") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 8 }}>
        <Icon name={CATEGORY_ICON[row.category]} size={14} color={theme.colors.foregroundMuted} />
        <Text
          style={{ color: theme.colors.foreground, fontSize: fontSize(theme, "base"), fontWeight: "600" }}
        >
          {t(row.category)}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSize(theme, "sm") }}>
          {row.count}
        </Text>
      </View>
    );
  }
  if (row.type === "grid") {
    if (tile <= 0) return null;
    return (
      <View style={{ flexDirection: "row", gap: GAP }}>
        {row.items.map((item) => (
          <Tile key={item.id} item={item} theme={theme} size={tile} onPress={() => onOpen(item)} />
        ))}
      </View>
    );
  }
  return <Card item={row.item} theme={theme} showAgent={showAgent} onPress={() => onOpen(row.item)} />;
}
