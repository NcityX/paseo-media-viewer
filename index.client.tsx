import { messages, useMessages } from "./client/i18n";
import { BrowserSidebarItem, MediaBrowserScreen } from "./client/browser-screen";
import { MediaSettings } from "./client/settings";
import type {
  PluginClientContext,
  PluginComposerPillItemProps,
  PluginWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { GALLERY_PANEL_ID, GalleryPanel, galleryParams } from "./client/gallery-panel";
import { MESSAGE_KIND, MESSAGE_VERSION, MediaMessage, messageSchema } from "./client/timeline";
import {
  extractItems,
  messageMediaItems,
  normalizeUploadedImages,
  uploadedImageItems,
} from "./shared/extract";

function openGallery(
  workspaceLayout: PluginWorkspaceLayout,
  params: { scope: "agent" | "workspace"; agentId?: string },
) {
  workspaceLayout.open({ panelId: GALLERY_PANEL_ID, params }, { placement: { type: "explorer" } });
  workspaceLayout.explorer.show();
}

/** The agent of the focused chat tab, for commands that run in workspace context. */
function focusedAgentId(workspaceLayout: PluginWorkspaceLayout): string | undefined {
  const state = workspaceLayout.get();
  const tab = state.tabs.find((candidate) => candidate.id === state.focusedTabId);
  const id = tab?.panelId === "paseo/agent" ? tab.params.agentId : undefined;
  return typeof id === "string" && id ? id : undefined;
}

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void | Promise<void>> = [];
  cleanups.push(
    client.addScreen({ id: "media-browser", title: messages.message("gallery"), Component: MediaBrowserScreen }),
    client.addSidebarHeaderItem({ id: "media-browser", title: messages.message("gallery"), Component: BrowserSidebarItem }),
    client.addCommandCenterItem({
      id: "open-shared-media-browser",
      title: messages.message("openShared"),
      icon: "Images",
      context: "global",
      keywords: ["공유함", "미디어", "Tailscale"],
      onSelect({ openScreen }) {
        openScreen({ screenId: "media-browser" });
      },
    }),
  );
  cleanups.push(client.addSettingsScreen({ id: "tailscale", title: messages.message("sharing"), icon: "Images", Component: MediaSettings }));

  cleanups.push(
    client.addWorkspacePanel({
      id: GALLERY_PANEL_ID,
      title: messages.message("gallery"),
      icon: "Images",
      locations: ["explorer"],
      params: galleryParams,
      Component: GalleryPanel,
    }),
  );

  cleanups.push(
    client.addTimelineTransformer({
      id: "media-assistant-message",
      query: { itemType: "assistant_message" },
      transform({ item, phase }) {
        // Streaming and plain messages stay with Paseo's own renderer.
        if (phase !== "complete" || extractItems(item.text).length === 0) return undefined;
        return {
          items: [
            {
              type: "plugin",
              kind: MESSAGE_KIND,
              version: MESSAGE_VERSION,
              data: { text: item.text, role: "assistant" },
            },
          ],
        };
      },
    }),
  );
  cleanups.push(
    client.addTimelineTransformer({
      id: "media-user-message",
      query: { itemType: "user_message" },
      transform({ item, phase }) {
        if (phase !== "complete") return undefined;
        const images = normalizeUploadedImages(item.images);
        // Keep the native row when an upload cannot be shown here, so no attachment disappears.
        if (uploadedImageItems(images).length < images.length) return undefined;
        if (messageMediaItems(item.text, images).length === 0) return undefined;
        return {
          items: [
            {
              type: "plugin",
              kind: MESSAGE_KIND,
              version: MESSAGE_VERSION,
              data: {
                text: item.text,
                role: "user",
                ...(images.length > 0 ? { images } : {}),
              },
            },
          ],
        };
      },
    }),
  );
  cleanups.push(
    client.addTimelineRenderer({
      kind: MESSAGE_KIND,
      version: MESSAGE_VERSION,
      schema: messageSchema,
      Component: MediaMessage,
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "gallery",
      description: messages.message("description"),
      argumentHint: "",
      context: "workspace",
      onSubmit({ workspaceLayout }) {
        const agentId = focusedAgentId(workspaceLayout);
        openGallery(workspaceLayout, agentId ? { scope: "agent", agentId } : { scope: "workspace" });
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-media-gallery-agent",
      title: messages.message("openGallery"),
      icon: "Images",
      keywords: ["media", "gallery", "photo", "video", "link", "미디어", "사진", "영상", "모아보기"],
      context: "agent",
      onSelect({ workspaceLayout, agent }) {
        openGallery(workspaceLayout, { scope: "agent", agentId: agent.id });
      },
    }),
  );
  cleanups.push(
    client.addCommandCenterItem({
      id: "open-media-gallery-workspace",
      title: messages.message("openWorkspace"),
      icon: "Images",
      keywords: ["media", "gallery", "workspace", "미디어", "워크스페이스", "모아보기"],
      context: "workspace",
      onSelect({ workspaceLayout }) {
        openGallery(workspaceLayout, { scope: "workspace" });
      },
    }),
  );

  function GalleryPill({ workspaceId, agentId }: PluginComposerPillItemProps) {
    const t = useMessages();
    if (!workspaceId || !agentId) return null;
    return (
      <ComposerPill
        icon="Images"
        label={t("media")}
        title={t("gallery")}
        onPress={() => openGallery(client.workspaceLayout(workspaceId), { scope: "agent", agentId })}
      />
    );
  }
  cleanups.push(
    client.addComposerPillItem({ id: "media-gallery", title: messages.message("gallery"), Component: GalleryPill }),
  );

  return async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  };
}
