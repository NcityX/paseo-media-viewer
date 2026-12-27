import { IMAGE_CAP_BYTES, IMAGE_MIME } from "../shared/local-files";
import { isTailscaleActive, type Settings } from "../shared/settings";
import { publishMedia } from "./publish";
import type { resolveMediaRpc } from "../shared/contracts";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import dns from "node:dns/promises";
import { constants } from "node:fs";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { open } from "node:fs/promises";
import path from "node:path";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { readDocumentRpc, readImageDataUrlRpc } from "../shared/contracts";
import { resolveReadableFile, type ResolvedFile } from "./paths";

const TEXT_CAP = 256 * 1024;
const REMOTE_TIMEOUT_MS = 5000;

const BINARY_MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ...IMAGE_MIME,
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  opus: "audio/ogg",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  m4v: "video/x-m4v",
  mkv: "video/x-matroska",
};

const TEXT_MIME: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  csv: "text/csv",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
};

const REMOTE_TEXT_EXT = new Set(["md", "txt", "json", "log", "csv", "yaml", "yml"]);

type DocumentResult = RpcOutput<typeof readDocumentRpc>;
type ImageResult = RpcOutput<typeof readImageDataUrlRpc>;

function extOf(name: string): string {
  return path.extname(name).slice(1).toLowerCase();
}

function decodeText(bytes: Uint8Array, cut: boolean): string {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // A cut in the middle of a multi-byte character leaves a replacement character at the end.
  return cut ? text.replace(/�+$/, "") : text;
}

function looksBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i += 1) if (bytes[i] === 0) return true;
  return false;
}

function textResult(title: string, ext: string, bytes: Uint8Array, total: number): DocumentResult {
  const truncated = total > bytes.length;
  if (looksBinary(bytes)) {
    return {
      ok: true,
      kind: "binary",
      title,
      mimeType: BINARY_MIME[ext] ?? "application/octet-stream",
      byteLength: total,
    };
  }
  const markdown = ext === "md" || ext === "markdown";
  return {
    ok: true,
    kind: markdown ? "markdown" : "text",
    title,
    mimeType: TEXT_MIME[ext] ?? "text/plain",
    content: decodeText(bytes, truncated),
    byteLength: total,
    truncated,
  };
}

async function readHead(file: Extract<ResolvedFile, { ok: true }>, cap: number): Promise<Uint8Array> {
  const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== file.dev || info.ino !== file.ino || info.nlink !== 1) {
      throw new Error("The file changed during preview.");
    }
    const buffer = new Uint8Array(cap);
    let offset = 0;
    while (offset < cap) {
      const { bytesRead } = await handle.read(buffer, offset, cap - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

const blockedV4 = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blockedV4.addSubnet(network, bits);

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const specialV6 = new BlockList();
specialV6.addSubnet("2001::", 23, "ipv6");
specialV6.addSubnet("2001:db8::", 32, "ipv6");
specialV6.addSubnet("2002::", 16, "ipv6");
specialV6.addSubnet("3fff::", 20, "ipv6");

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !blockedV4.check(address);
  // Only global unicast IPv6, excluding transition and documentation prefixes.
  return isIP(address) === 6 && !address.includes("%") &&
    globalV6.check(address, "ipv6") && !specialV6.check(address, "ipv6");
}

async function requestDocument(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  const host = url.hostname.replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || !host.includes(".") ||
      host.startsWith("[") || isIP(host) || /\.(local|internal|lan|home|localhost)$/.test(host)) {
    throw new Error("No inline preview for this host.");
  }
  const answers = await dns.lookup(host, { all: true });
  if (signal.aborted) throw new Error("The document took too long to load.");
  if (!answers.length || !answers.every(entry => publicAddress(entry.address))) {
    throw new Error("No inline preview for this address.");
  }
  // Connect directly to the checked address. Preserve TLS identity and HTTP routing.
  return new Promise((resolve, reject) => {
    https.get({
      hostname: answers[0].address,
      port: url.port || 443,
      servername: host,
      path: url.pathname + url.search,
      headers: { host: url.host, accept: "text/*, application/json;q=0.9" },
      agent: false,
      signal,
    }, resolve).once("error", reject);
  });
}

async function fetchText(url: URL, title: string, ext: string, signal: AbortSignal): Promise<DocumentResult> {
  // node:https never follows redirects automatically.
  for (let hops = 0; ; hops++) {
    const response = await requestDocument(url, signal);
    try {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        if (hops >= 3 || !response.headers.location) throw new Error("Invalid document redirect.");
        url = new URL(response.headers.location, url);
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`The server answered ${status}.`);
      const head = Buffer.alloc(TEXT_CAP);
      let size = 0;
      for await (const chunk of response) {
        chunk.copy(head, size, 0, TEXT_CAP - size);
        size += chunk.length;
        if (size > TEXT_CAP) {
          const declared = Number(response.headers["content-length"]);
          return textResult(title, ext, head, Number.isSafeInteger(declared) ? Math.max(size, declared) : size);
        }
      }
      return textResult(title, ext, head.subarray(0, size), size);
    } finally {
      response.destroy();
    }
  }
}

async function readRemoteDocument(target: string): Promise<DocumentResult> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let title = "Document";
  try {
    const url = new URL(target);
    title = decodeURIComponent(path.basename(url.pathname)) || url.hostname;
    const ext = extOf(url.pathname);
    if (!REMOTE_TEXT_EXT.has(ext)) throw new Error("No inline preview for this file type.");
    // The deadline also covers DNS, which does not take an AbortSignal.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new Error("The document took too long to load."));
      }, REMOTE_TIMEOUT_MS);
    });
    return await Promise.race([fetchText(url, title, ext, abort.signal), deadline]);
  } catch (error) {
    return {
      ok: false, kind: "binary", title, mimeType: "application/octet-stream",
      error: error instanceof Error ? error.message : "Document unavailable.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function readDocument({
  target, agentId,
}: RpcInput<typeof readDocumentRpc>, ctx: PluginHandlerContext): Promise<DocumentResult> {
  if (/^https?:\/\//i.test(target.trim())) return readRemoteDocument(target.trim());
  const file = await resolveReadableFile(target, agentId, ctx);
  if (!file.ok) {
    return {
      ok: false,
      kind: "binary",
      title: target,
      mimeType: "application/octet-stream",
      error: file.error,
    };
  }
  const title = path.basename(file.path);
  const ext = extOf(file.path);
  if (BINARY_MIME[ext]) {
    return { ok: true, kind: "binary", title, mimeType: BINARY_MIME[ext], byteLength: file.size };
  }
  try {
    const head = await readHead(file, Math.min(TEXT_CAP, Math.max(file.size, 1)));
    return textResult(title, ext, head, file.size);
  } catch (error) {
    return {
      ok: false,
      kind: "binary",
      title,
      mimeType: "application/octet-stream",
      byteLength: file.size,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function readImageDataUrl({
  target, agentId,
}: RpcInput<typeof readImageDataUrlRpc>, ctx: PluginHandlerContext): Promise<ImageResult> {
  const file = await resolveReadableFile(target, agentId, ctx, { allowPrivateAttachments: true });
  if (!file.ok) return { ok: false, error: file.error };
  const mimeType = IMAGE_MIME[extOf(file.path)];
  if (!mimeType) return { ok: false, error: "Not an image file." };
  if (file.size > IMAGE_CAP_BYTES) return { ok: false, error: "The image is larger than 20 MB." };
  try {
    const bytes = await readHead(file, file.size);
    return {
      ok: true,
      mimeType,
      dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function resolveMedia(
  { target, category, agentId }: RpcInput<typeof resolveMediaRpc>, settings: Settings, ctx: PluginHandlerContext,
): Promise<RpcOutput<typeof resolveMediaRpc>> {
  try {
    const file = await resolveReadableFile(target, agentId, ctx, { allowPrivateAttachments: category === "image" });
    if (!file.ok) return file;
    const ext = extOf(file.path);
    if (!BINARY_MIME[ext]?.startsWith(category + "/")) return { ok: false, error: "Unexpected media type." };
    if (isTailscaleActive(settings) && !file.privateAttachment) {
      try {
        return { ok: true, mode: "url", url: await publishMedia(file.path, settings, file) };
      } catch {
        if (category !== "image") return { ok: false, error: "Media unavailable." };
      }
    }
    if (category !== "image") return { ok: false, error: "Local playback unavailable." };
    const image = await readImageDataUrl({ target, agentId }, ctx);
    return image.dataUrl ? { ok: true, mode: "data", dataUrl: image.dataUrl }
      : { ok: false, error: image.error ?? "Image unavailable." };
  } catch { return { ok: false, error: "Media unavailable." }; }
}
