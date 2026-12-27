import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readDocument, readImageDataUrl, resolveMedia } from "./server/files";
import { listMedia } from "./server/list";
import { registerEnforcement } from "./server/enforce";
import { mediaListRpc, readDocumentRpc, readImageDataUrlRpc, resolveMediaRpc } from "./shared/contracts";
import { tailscaleSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(tailscaleSettings);
  async function read() {
    const state = await settings.read();
    return state.status === "ready" ? state.values : tailscaleSettings.schema.parse({});
  }
  server.handle(mediaListRpc, (input, context) => listMedia(input, context, read));
  server.handle(readDocumentRpc, readDocument);
  server.handle(readImageDataUrlRpc, readImageDataUrl);
  server.handle(resolveMediaRpc, async (input, ctx) => resolveMedia(input, await read(), ctx));
  return registerEnforcement(server, read);
}
