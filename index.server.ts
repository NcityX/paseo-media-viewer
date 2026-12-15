import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readDocument, readImageDataUrl } from "./server/files";
import { listMedia } from "./server/list";
import { mediaListRpc, readDocumentRpc, readImageDataUrlRpc } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  server.handle(mediaListRpc, listMedia);
  server.handle(readDocumentRpc, readDocument);
  server.handle(readImageDataUrlRpc, readImageDataUrl);
  return () => {};
}
