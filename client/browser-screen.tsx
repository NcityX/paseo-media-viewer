import { useMessages } from "./i18n";
import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { Gallery } from "./gallery-panel";

export function MediaBrowserScreen({ theme, layout }: PluginScreenProps) {
  return <Gallery theme={theme} layout={layout} params={{ scope: "shared" }} />;
}

export function BrowserSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const t = useMessages();
  return (
    <SidebarRow
      icon="Images"
      label={t("gallery")}
      active={currentScreen?.screenId === "media-browser"}
      onPress={() => openScreen({ screenId: "media-browser" })}
    />
  );
}
