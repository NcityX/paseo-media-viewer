import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  type GalleryItem,
  type MediaScope,
  mediaListRpc,
  readDocumentRpc,
  readImageDataUrlRpc,
} from "../shared/contracts";
import type { MediaItem } from "../shared/extract";

const KEY = "paseo-media-viewer";

export function useMediaList(input: {
  scope: MediaScope;
  agentId?: string;
  workspaceId?: string;
  enabled?: boolean;
}) {
  const list = useRpc(mediaListRpc);
  const { scope, agentId, workspaceId } = input;
  const ready = scope === "agent" ? Boolean(agentId) : Boolean(workspaceId);
  return useQuery({
    queryKey: [KEY, "list", scope, scope === "agent" ? agentId : workspaceId],
    queryFn: () => list({ scope, agentId, workspaceId }),
    enabled: ready && input.enabled !== false,
    staleTime: 15_000,
  });
}

/** The URI an Image can load: the URL itself, or a data URL read by the daemon for local files. */
export function useImageUri(item: MediaItem & { agentId: string }, enabled: boolean) {
  const read = useRpc(readImageDataUrlRpc);
  const query = useQuery({
    queryKey: [KEY, "image", item.agentId, item.key],
    queryFn: () => read({ target: item.target, agentId: item.agentId }),
    enabled: enabled && item.local,
    staleTime: 5 * 60_000,
    gcTime: 2 * 60_000,
  });
  if (!item.local) return { uri: item.target, loading: false, error: null as string | null };
  if (query.isPending) return { uri: null, loading: enabled, error: null };
  if (query.isError) return { uri: null, loading: false, error: String(query.error) };
  if (!query.data.ok || !query.data.dataUrl) {
    return { uri: null, loading: false, error: query.data.error ?? "Could not read the image." };
  }
  return { uri: query.data.dataUrl, loading: false, error: null };
}

export function useDocumentPreview(item: MediaItem & { agentId: string }, enabled: boolean) {
  const read = useRpc(readDocumentRpc);
  return useQuery({
    queryKey: [KEY, "doc", item.agentId, item.key],
    queryFn: () => read({ target: item.target, agentId: item.agentId }),
    enabled,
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
  const toast = useToast();
  const copy = useCallback(
    async (item: MediaItem) => {
      try {
        await copyText(item.target);
        toast.show(item.local ? "Path copied" : "Link copied", {
          variant: "success",
        });
        return true;
      } catch {
        toast.error("Couldn't copy");
        return false;
      }
    },
    [toast],
  );
  const openExternal = useCallback(
    async (item: MediaItem) => {
      const url = item.local && !/^file:/i.test(item.target) ? `file://${item.target}` : item.target;
      try {
        await openExternalUrl(url);
      } catch {
        toast.error("Couldn't open");
      }
    },
    [toast],
  );
  return { copy, openExternal };
}
