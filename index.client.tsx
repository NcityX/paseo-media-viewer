import type {
  PluginClientContext,
  PluginComposerPillItemProps,
  PluginWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { GALLERY_PANEL_ID, GalleryPanel, galleryParams } from "./client/gallery-panel";
import { MESSAGE_KIND, MESSAGE_VERSION, MediaMessage, messageSchema } from "./client/timeline";
import { extractItems } from "./shared/extract";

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
    client.addWorkspacePanel({
      id: GALLERY_PANEL_ID,
      title: "Media gallery",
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
        // A message with uploaded images keeps the native row, which is the one that shows them.
        if (item.images && item.images.length > 0) return undefined;
        if (extractItems(item.text).length === 0) return undefined;
        return {
          items: [
            {
              type: "plugin",
              kind: MESSAGE_KIND,
              version: MESSAGE_VERSION,
              data: { text: item.text, role: "user" },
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
      description: "Open the photo, video, document and link gallery",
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
      title: "Open media gallery",
      icon: "Images",
      keywords: ["media", "gallery", "photo", "video", "link", "document", "image"],
      context: "agent",
      onSelect({ workspaceLayout, agent }) {
        openGallery(workspaceLayout, { scope: "agent", agentId: agent.id });
      },
    }),
  );
  cleanups.push(
    client.addCommandCenterItem({
      id: "open-media-gallery-workspace",
      title: "Open media gallery (whole workspace)",
      icon: "Images",
      keywords: ["media", "gallery", "workspace", "photo", "video"],
      context: "workspace",
      onSelect({ workspaceLayout }) {
        openGallery(workspaceLayout, { scope: "workspace" });
      },
    }),
  );

  function GalleryPill({ workspaceId, agentId }: PluginComposerPillItemProps) {
    if (!workspaceId || !agentId) return null;
    return (
      <ComposerPill
        icon="Images"
        label="Media"
        title="Media gallery"
        onPress={() => openGallery(client.workspaceLayout(workspaceId), { scope: "agent", agentId })}
      />
    );
  }
  cleanups.push(
    client.addComposerPillItem({ id: "media-gallery", title: "Media gallery", Component: GalleryPill }),
  );

  return async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  };
}
