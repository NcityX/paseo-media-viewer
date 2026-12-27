import { useMessages, rpcError } from "./i18n";
import { openExternalUrl, useRpc, useSettings } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  type GalleryItem,
  type MediaScope,
  mediaListRpc,
  readDocumentRpc,
  resolveMediaRpc,
} from "../shared/contracts";
import { tailscaleSettings } from "../shared/settings";
import type { MediaItem } from "../shared/extract";

type ScopedItem = MediaItem & { agentId: string };

const KEY = "paseo-media-viewer";

export function useMediaList(input: {
  scope: MediaScope;
  agentId?: string;
  workspaceId?: string;
  enabled?: boolean;
}) {
  const list = useRpc(mediaListRpc);
  const { scope, agentId, workspaceId } = input;
  const settings = useSettings(tailscaleSettings);
  const revision = settings.status === "ready" ? settings.revision : settings.status;
  const ready = scope === "shared" ? settings.status !== "loading"
    : scope === "agent" ? Boolean(agentId) : Boolean(workspaceId);
  return useQuery({
    queryKey: [KEY, "list", scope, scope === "shared" ? revision : scope === "agent" ? agentId : workspaceId],
    queryFn: () => list({ scope, agentId, workspaceId }),
    enabled: ready && input.enabled !== false,
    staleTime: 15_000,
  });
}

export function useImageUri(item: ScopedItem, enabled: boolean) {
  return useMediaUri(item, enabled, "image");
}

/** Share local previews only after the host settings have loaded. */
export function useMediaUri(item: ScopedItem, enabled: boolean, category: "image" | "video" | "audio") {
  const t = useMessages();
  const settings = useSettings(tailscaleSettings);
  const read = useRpc(resolveMediaRpc);
  const query = useQuery({
    queryKey: [KEY, category, item.agentId, item.local ? item.target : item.key, settings.status === "ready" ? settings.revision : settings.status],
    queryFn: () => read({ agentId: item.agentId, target: item.target, category }),
    enabled: enabled && !!item.agentId && item.local && settings.status !== "loading",
    staleTime: 5 * 60_000,
    gcTime: 2 * 60_000,
  });
  if (!item.local) return { uri: item.target, loading: false, error: null as string | null };
  if (query.isPending) return { uri: null, loading: enabled, error: null };
  if (query.isError) return { uri: null, loading: false, error: t("mediaFailed") };
  if (!query.data.ok) {
    return { uri: null, loading: false, error: rpcError(t, query.data.error, "mediaFailed") };
  }
  return {
    uri: query.data.mode === "url" ? query.data.url : query.data.dataUrl,
    loading: false,
    error: null,
  };
}

export function useDocumentPreview(item: ScopedItem, enabled: boolean) {
  const read = useRpc(readDocumentRpc);
  return useQuery({
    queryKey: [KEY, "doc", item.agentId, item.target],
    queryFn: () => read({ agentId: item.agentId || "shared", target: item.target }),
    enabled: enabled && (!item.local || !!item.agentId),
    staleTime: 30_000,
    gcTime: 2 * 60_000,
  });
}

/** Seed entry for a viewer opened from a chat row, before the full list arrives. */
export function toGalleryItem(
  item: MediaItem,
  meta: { agentId: string; timestamp: string; role: "assistant" | "user" },
): GalleryItem {
  return { ...item, agentTitle: "", messageId: "", ...meta };
}

export function useItemActions() {
  const t = useMessages();
  const toast = useToast();
  const copy = useCallback(
    async (item: MediaItem) => {
      try {
        await copyText(item.target);
        toast.show(item.local ? t("pathCopied") : t("linkCopied"), {
          variant: "success",
        });
        return true;
      } catch {
        toast.error(t("copyFailed"));
        return false;
      }
    },
    [toast, t],
  );
  const openExternal = useCallback(
    async (item: MediaItem) => {
      const url = item.local && !/^file:/i.test(item.target) ? `file://${item.target}` : item.target;
      try {
        await openExternalUrl(url);
      } catch {
        toast.error(t("openFailed"));
      }
    },
    [toast, t],
  );
  return { copy, openExternal };
}
