// Pure text parsing shared by the app bundle (Hermes) and the daemon subprocess.
// No URL, Buffer, Node or React APIs here: targets are parsed by hand.

import { IMAGE_CAP_BYTES, IMAGE_MIME, hasSensitiveSegment } from "./local-files";

export const CATEGORIES = ["image", "video", "audio", "document", "link"] as const;
export type MediaCategory = typeof CATEGORIES[number];

export function categoryGroups<T extends { category: MediaCategory }>(items: T[]) {
  return CATEGORIES.map(category => ({
    category,
    items: items.filter(item => item.category === category),
  })).filter(group => group.items.length > 0);
}

/** Resolve the tapped card or category, including after a scope refresh. */
export function viewerGroup<T extends { category: MediaCategory; id: string }>(
  groups: { category: MediaCategory; items: T[] }[],
  currentId: string,
  fallback: MediaCategory,
) {
  return groups.find(group => group.items.some(item => item.id === currentId))
    ?? groups.find(group => group.category === fallback) ?? groups[0];
}

export interface MediaItem {
  /** Stable hash of category + canonical target; equal in the chat row and in the server list. */
  id: string;
  category: MediaCategory;
  /** The URL or local absolute path as written (angle brackets and trailing punctuation removed). */
  target: string;
  /** Canonical form used for deduplication. */
  key: string;
  title: string;
  /** Short snippet of the surrounding message text. */
  context: string;
  /** True for file:// links and absolute local paths. */
  local: boolean;
  /** Lowercased host for http(s) targets, empty for local ones. */
  host: string;
  /** Lowercased extension without the dot, or empty. */
  ext: string;
  fileName: string;
}

export type MessageSegment =
  | { type: "markdown"; text: string }
  | { type: "media"; items: MediaItem[] };

export interface SplitMessage {
  /** Every item of the message, in order, deduplicated. */
  items: MediaItem[];
  /** Prose and standalone media blocks in their original order. */
  segments: MessageSegment[];
  /** The prose alone (standalone media lines removed). */
  markdown: string;
  /** Playable media rendered as cards. */
  visuals: MediaItem[];
  /** Documents and ordinary links. */
  chips: MediaItem[];
  /** Offload photos that came from a provider note line (`[User attached image saved locally ...]`). */
  noted: MediaItem[];
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"]);
const VIDEO_EXT = new Set(["mp4", "mov", "webm", "m4v", "mkv"]);
const AUDIO_EXT = new Set(["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus"]);
const DOCUMENT_EXT = new Set([
  "md",
  "pdf",
  "txt",
  "log",
  "json",
  "yaml",
  "yml",
  "csv",
  "html",
  "htm",
  "docx",
  "xlsx",
  "pptx",
  "ts",
  "tsx",
  "js",
  "py",
  "sh",
  "swift",
  "rs",
  "go",
  "css",
]);

const CONTEXT_LENGTH = 120;

/** Private folder where provider plugins save user-attached images (`~/.paseo/media-offload/`). */
export const OFFLOAD_DIR = "/.paseo/media-offload/";

// 1: "!" for an image  2: label  3: target  |  4: <autolink>  |  5: bare URL
// 6: character before  7: plain offload path (`~/.paseo/media-offload/...` or `/.../.paseo/media-offload/...`)
// No lookbehind: this also runs on Hermes.
const TOKEN_SOURCE =
  "(!?)\\[((?:[^\\[\\]\\\\]|\\\\.)*)\\]\\(\\s*(<[^>\\n]+>|[^()\\s]+(?:\\([^()\\s]*\\)[^()\\s]*)*)(?:\\s+(?:\"[^\"\\n]*\"|'[^'\\n]*'))?\\s*\\)" +
  "|<((?:https?|file):\\/\\/[^>\\s]+)>" +
  "|((?:https?|file):\\/\\/[A-Za-z0-9\\-._~:/?#@!$&()*+,;=%]+)" +
  "|(^|[\\s:=|\\[(\"'])((?:~|\\/(?!\\/)[^\\s|\\[\\]()<>\"'`]*?)\\/\\.paseo\\/media-offload\\/[^\\s|\\[\\]()<>\"'`]+)";

interface Token {
  start: number;
  end: number;
  syntax: "image" | "link" | "bare" | "offload";
  label: string;
  rawTarget: string;
}

interface ParsedTarget {
  target: string;
  key: string;
  local: boolean;
  host: string;
  pathname: string;
}

function hash(input: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function mediaItemId(category: MediaCategory, key: string): string {
  const value = `${category}:${key}`;
  return hash(value, 2166136261) + hash(value, 3339675911);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Removes a trailing `#L10`, `#L10-L20` or `#L10-20` line anchor. */
export function stripLineAnchor(value: string): string {
  return value.replace(/#L\d+(?:[-:]L?\d+)?$/i, "");
}

function stripFragment(value: string): string {
  const index = value.indexOf("#");
  return index === -1 ? value : value.slice(0, index);
}

function extensionOf(pathname: string): string {
  const segment = pathname.slice(pathname.lastIndexOf("/") + 1);
  const dot = segment.lastIndexOf(".");
  if (dot <= 0 || dot === segment.length - 1) return "";
  const ext = segment.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : "";
}

function fileNameOf(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return safeDecode(trimmed.slice(trimmed.lastIndexOf("/") + 1));
}

function isValidHost(authority: string): boolean {
  const withoutUser = authority.slice(authority.lastIndexOf("@") + 1);
  if (/^\[[0-9a-f:.]+\](?::\d+)?$/i.test(withoutUser)) return true;
  const host = withoutUser.replace(/:\d*$/, "");
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(host)) return false;
  return !host.includes("..");
}

/** Resolves a written target to a canonical one, or null when it is not a usable URL or path. */
export function parseTarget(raw: string, allowPath: boolean): ParsedTarget | null {
  let value = raw.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
  if (!value) return null;

  const http = /^(https?):\/\/([^/?#\s]+)(.*)$/i.exec(value);
  if (http) {
    const authority = http[2] ?? "";
    const rest = http[3] ?? "";
    if (!isValidHost(authority) || /\s/.test(rest)) return null;
    const hostPort = authority.slice(authority.lastIndexOf("@") + 1).toLowerCase();
    const host = hostPort.startsWith("[") ? hostPort : hostPort.replace(/:\d*$/, "");
    const queryIndex = rest.search(/[?#]/);
    const pathname = queryIndex === -1 ? rest : rest.slice(0, queryIndex);
    const scheme = (http[1] ?? "https").toLowerCase();
    const canonicalRest = stripLineAnchor(rest);
    return {
      target: value,
      key: `${scheme}://${authority.toLowerCase()}${canonicalRest === "/" ? "" : canonicalRest}`,
      local: false,
      host,
      pathname,
    };
  }

  const file = /^file:\/\/([^/]*)(\/.*)$/i.exec(value);
  if (file) {
    const fileHost = (file[1] ?? "").toLowerCase();
    if (fileHost && fileHost !== "localhost") return null;
    const pathname = safeDecode(stripFragment(file[2] ?? "").replace(/\?.*$/, ""));
    if (pathname.length < 2) return null;
    return { target: value, key: `file://${pathname}`, local: true, host: "", pathname };
  }

  if (allowPath && /^(\/(?!\/)|~\/)/.test(value)) {
    const pathname = safeDecode(stripLineAnchor(value));
    // Require an extension so site-relative links such as /docs/page are not taken for files.
    if (!extensionOf(pathname)) return null;
    return { target: value, key: `file://${pathname}`, local: true, host: "", pathname };
  }

  return null;
}

function classify(parsed: ParsedTarget, ext: string, syntax: Token["syntax"]): MediaCategory {
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (parsed.local) return "document";
  if (DOCUMENT_EXT.has(ext)) return "document";
  return syntax === "image" ? "image" : "link";
}

/** Replaces fenced code blocks and inline code with spaces, keeping every index. */
function maskCode(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const open = /^\s*(?:>\s*)*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(" ".repeat(line.length));
      const stripped = line.replace(/^\s*(?:>\s*)*/, "").trim();
      if (open && (open[1] ?? "").startsWith(fence) && stripped === open[1]) fence = null;
      continue;
    }
    if (open) {
      fence = (open[1] ?? "").slice(0, 3);
      out.push(" ".repeat(line.length));
      continue;
    }
    out.push(line.replace(/(`+)[^`\n]+?\1/g, (match) => " ".repeat(match.length)));
  }
  return out.join("\n");
}

function trimBareUrl(url: string): string {
  let value = url;
  for (;;) {
    const last = value.charAt(value.length - 1);
    if (/[.,;:!?*_~]/.test(last)) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === ")") {
      const opens = value.split("(").length - 1;
      const closes = value.split(")").length - 1;
      if (closes > opens) {
        value = value.slice(0, -1);
        continue;
      }
    }
    return value;
  }
}

function tokenize(masked: string): Token[] {
  const pattern = new RegExp(TOKEN_SOURCE, "gi");
  const tokens: Token[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(masked)) !== null) {
    const start = match.index;
    if (match[3] !== undefined) {
      tokens.push({
        start,
        end: start + match[0].length,
        syntax: match[1] === "!" ? "image" : "link",
        label: (match[2] ?? "").replace(/\\(.)/g, "$1").trim(),
        rawTarget: match[3],
      });
    } else if (match[4] !== undefined) {
      tokens.push({
        start,
        end: start + match[0].length,
        syntax: "bare",
        label: "",
        rawTarget: match[4],
      });
    } else if (match[5] !== undefined) {
      const url = trimBareUrl(match[5]);
      tokens.push({ start, end: start + url.length, syntax: "bare", label: "", rawTarget: url });
      pattern.lastIndex = start + Math.max(url.length, 1);
    } else if (match[7] !== undefined) {
      const pathStart = start + (match[6] ?? "").length;
      const filePath = trimBareUrl(match[7]);
      tokens.push({
        start: pathStart,
        end: pathStart + filePath.length,
        syntax: "offload",
        label: "",
        rawTarget: filePath,
      });
      pattern.lastIndex = pathStart + Math.max(filePath.length, 1);
    }
  }
  return tokens;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function plainText(value: string): string {
  return value
    .replace(/!?\[([^\[\]]*)\]\([^)\s]*\)/g, "$1")
    .replace(/(?:https?|file):\/\/\S+/gi, "")
    .replace(/[*_`#>]+/g, " ");
}

function contextFor(text: string, token: Token, title: string): string {
  const half = CONTEXT_LENGTH / 2;
  const before = text.slice(Math.max(0, token.start - half * 3), token.start);
  const after = text.slice(token.end, token.end + half * 3);
  const head = collapse(plainText(before));
  const tail = collapse(plainText(after));
  const left = head.length > half ? `…${head.slice(head.length - half)}` : head;
  const right = tail.length > half ? `${tail.slice(0, half)}…` : tail;
  const snippet = collapse(`${left} ${right}`);
  return snippet || title;
}

function toItem(text: string, token: Token): MediaItem | null {
  const parsed = parseTarget(token.rawTarget, token.syntax !== "bare");
  if (!parsed) return null;
  const ext = extensionOf(parsed.pathname);
  // A plain offload path is only taken when it names a photo.
  if (token.syntax === "offload" && !IMAGE_EXT.has(ext)) return null;
  const category = classify(parsed, ext, token.syntax);
  const fileName = fileNameOf(parsed.pathname);
  const label = token.label && token.label !== token.rawTarget ? token.label : "";
  let title = label;
  if (!title) {
    if (category === "link") {
      const path = parsed.pathname.replace(/\/+$/, "");
      title = `${parsed.host}${safeDecode(path)}`;
    } else {
      title = fileName || parsed.host || parsed.target;
    }
  }
  return {
    id: mediaItemId(category, parsed.key),
    category,
    target: parsed.target,
    key: parsed.key,
    title,
    context: contextFor(text, token, title),
    local: parsed.local,
    host: parsed.host,
    ext,
    fileName,
  };
}

/** Ordered, deduplicated media items of one message. Code blocks and inline code are skipped. */
export function extractItems(text: string): MediaItem[] {
  if (!text || !/:\/\/|\]\(|\.paseo\/media-offload\//.test(text)) return [];
  const seen = new Set<string>();
  const items: MediaItem[] = [];
  for (const token of tokenize(maskCode(text))) {
    const item = toItem(text, token);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return items;
}

function isPlayable(item: MediaItem): boolean {
  return item.category === "image" || item.category === "video" || item.category === "audio";
}

/** True for a local photo saved under `~/.paseo/media-offload/`. */
export function isOffloadImage(item: MediaItem): boolean {
  if (item.category !== "image" || !item.local) return false;
  return item.key.includes(OFFLOAD_DIR) || item.key.startsWith("file://~/.paseo/media-offload/");
}

/**
 * A provider note such as `[User attached image saved locally (...): <path> | 1170x2532 | 2.1 MB | image/png. ...]`:
 * a line of one or more bracketed notes whose only targets are offload photos. The cards replace the notes.
 */
function isOffloadNote(rest: string, found: MediaItem[]): boolean {
  return /^\s*(?:\[[^\[\]]*\]\s*)+$/.test(rest) && found.every(isOffloadImage);
}

// A list/quote marker alone, or a short caption ending with a colon.
function caption(prefix: string): string | null {
  const label = prefix.trimStart().replace(/^(?:>\s*|(?:[-+*]|\d+[.)])\s+)+/, "").trim();
  if (!label) return "";
  if (label.length > 100 || !/[:：]$/.test(label) || /[`\[\]<>]|:\/\//.test(label)) return null;
  return label.slice(0, -1).trim().replace(/^(\*\*|__)(.+)\1$/, "$2");
}

function inlineLabel(item: MediaItem) {
  const title = /:\/\/|www\./i.test(item.title) ? item.fileName : item.title;
  const plain = title.replace(/[\r\n]/g, " ").replace(/([\\*_\[\]<>`~])/g, "\\$1");
  return "**" + (/:\/\/|www\./i.test(plain) ? item.category : plain) + "**";
}

export function splitMessageMedia(text: string): SplitMessage {
  const items = extractItems(text);
  if (items.length === 0) {
    const markdown = text.trim();
    return {
      items,
      segments: markdown ? [{ type: "markdown", text: markdown }] : [],
      markdown,
      visuals: [],
      chips: [],
      noted: [],
    };
  }
  const byId = new Map(items.map((item) => [item.id, item]));
  const lines = text.split("\n");
  const maskedLines = maskCode(text).split("\n");
  const segments: MessageSegment[] = [];
  const placed = new Set<string>();
  const noted = new Set<string>();
  let prose: string[] = [];
  let media: MediaItem[] = [];
  let pendingBlank: string[] = [];
  let inlineRun = false;

  const flushProse = () => {
    const value = prose.join("\n").replace(/^\n+|\s+$/g, "");
    if (value.trim()) segments.push({ type: "markdown", text: value });
    prose = [];
  };
  const flushMedia = () => {
    if (inlineRun) flushProse();
    inlineRun = false;
    if (media.length > 0) segments.push({ type: "media", items: media });
    media = [];
  };

  lines.forEach((line, index) => {
    const masked = maskedLines[index] ?? "";
    const lineTokens = masked.trim() ? tokenize(masked) : [];
    const playable = lineTokens.flatMap(token => {
      const item = toItem(line, token);
      const known = item && byId.get(item.id);
      return known && isPlayable(known) ? [{ token, item, known }] : [];
    });
    if (playable.length) {
      let rest = line;
      let rewritten = line;
      for (const { token, item } of [...playable].reverse()) {
        rest = rest.slice(0, token.start) + rest.slice(token.end);
        rewritten = rewritten.slice(0, token.start) + inlineLabel(item) + rewritten.slice(token.end);
      }
      const found = playable.map(entry => entry.known);
      const first = playable[0];
      const label = playable.length === 1 && !line.slice(first.token.end).trim()
        ? caption(line.slice(0, first.token.start)) : null;
      if (isOffloadNote(rest, found)) {
        for (const item of found) noted.add(item.id);
      } else if (label !== null) {
        if (label) {
          if (first.known.title === first.known.fileName) first.known.title = label;
          else if (!first.known.title.includes(label)) first.known.title = `${label}: ${first.known.title}`;
        }
      } else if (rest.trim()) {
        // Keep adjacent prose lines together so mixed inline links get one grouped block.
        if (!inlineRun) flushMedia();
        inlineRun = true;
        prose.push(...pendingBlank, rewritten);
      }
      if (!inlineRun) flushProse();
      pendingBlank = [];
      for (const item of found) {
        if (placed.has(item.id)) continue;
        placed.add(item.id);
        media.push(item);
      }
      return;
    }
    if (line.trim() === "" && media.length > 0) {
      // Blank lines between two media lines keep them in one block.
      pendingBlank.push(line);
      return;
    }
    if (inlineRun && /^\s*\|/.test(line)) {
      // Keep subsequent rows of a Markdown table attached before rendering its media cards.
      prose.push(...pendingBlank, line);
      pendingBlank = [];
      return;
    }
    flushMedia();
    prose.push(...pendingBlank, line);
    pendingBlank = [];
  });
  flushMedia();
  flushProse();

  const visuals = items.filter((item) => placed.has(item.id));
  const chips = items.filter((item) => !placed.has(item.id));
  const markdown = segments
    .filter((segment): segment is { type: "markdown"; text: string } => segment.type === "markdown")
    .map((segment) => segment.text)
    .join("\n\n");
  return { items, segments, markdown, visuals, chips, noted: items.filter((item) => noted.has(item.id)) };
}

/** `https://host[:port]` of an https URL, for an HtmlFrame resource origin. */
export function httpsOrigin(url: string): string | null {
  const match = /^https:\/\/([^/?#\s]+)/i.exec(url);
  if (!match) return null;
  const authority = (match[1] ?? "").slice((match[1] ?? "").lastIndexOf("@") + 1).toLowerCase();
  if (!isValidHost(authority)) return null;
  return `https://${authority}`;
}

/**
 * One entry of `user_message.images`. Paseo 0.20.3 sends `{ id, fileName, mimeType, size, path }`
 * with `path` under `~/.paseo/uploads/`; `url` and inline `data` are accepted defensively.
 */
export type UploadedImageInput = {
  id?: string;
  fileName?: string;
  mimeType?: string;
  size?: number;
  path?: string;
  url?: string;
  data?: string;
};

/** Keeps the known fields of `user_message.images`, dropping anything that is not an object. */
export function normalizeUploadedImages(value: unknown): UploadedImageInput[] {
  if (!Array.isArray(value)) return [];
  const out: UploadedImageInput[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const image: UploadedImageInput = {};
    for (const key of ["id", "fileName", "mimeType", "path", "url", "data"] as const) {
      const field = record[key];
      if (typeof field === "string" && field) image[key] = field;
    }
    if (typeof record.size === "number" && Number.isFinite(record.size)) image.size = record.size;
    out.push(image);
  }
  return out;
}

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/bmp": "bmp",
};

function messageContext(text: string, fallback: string): string {
  const snippet = collapse(plainText(maskCode(text)));
  if (!snippet) return fallback;
  return snippet.length > CONTEXT_LENGTH ? `${snippet.slice(0, CONTEXT_LENGTH)}…` : snippet;
}

/** A photo item for one uploaded image, or null when it has no usable path, URL or image data. */
export function uploadedImageItem(image: UploadedImageInput, text = ""): MediaItem | null {
  const mimeType = (image.mimeType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
  if (mimeType && !mimeType.startsWith("image/")) return null;
  const mimeExt = MIME_EXT[mimeType] ?? "";
  const build = (target: string, key: string, local: boolean, host: string, pathname: string) => {
    const fileName = image.fileName || fileNameOf(pathname) || "";
    const ext = extensionOf(pathname) || extensionOf(fileName) || mimeExt;
    const title = fileName || "Attached photo";
    return {
      id: mediaItemId("image", key),
      category: "image" as const,
      target,
      key,
      title,
      context: messageContext(text, title),
      local,
      host,
      ext,
      fileName,
    };
  };

  const path = image.path?.trim() ?? "";
  if (path) {
    // Only files the daemon will serve, so an unreadable upload keeps Paseo's own row.
    const readable = (pathname: string) =>
      Boolean(IMAGE_MIME[extensionOf(pathname)]) &&
      !hasSensitiveSegment(pathname) &&
      !(typeof image.size === "number" && image.size > IMAGE_CAP_BYTES);
    if (/^file:\/\//i.test(path)) {
      const parsed = parseTarget(path, true);
      if (!parsed || !readable(parsed.pathname)) return null;
      return build(parsed.target, parsed.key, true, "", parsed.pathname);
    }
    if (/^(\/(?!\/)|~\/)/.test(path) && !/[\n\r]/.test(path)) {
      const pathname = safeDecode(path);
      if (!readable(pathname)) return null;
      return build(path, `file://${pathname}`, true, "", pathname);
    }
    return null;
  }

  const url = image.url?.trim() ?? "";
  if (/^https?:\/\//i.test(url)) {
    const parsed = parseTarget(url, false);
    if (parsed) return build(parsed.target, parsed.key, false, parsed.host, parsed.pathname);
  }

  const data = image.data?.trim() ?? "";
  if (data) {
    const inline = /^data:([^;,]+)[;,]/i.exec(data);
    if (inline) {
      if (!(inline[1] ?? "").toLowerCase().startsWith("image/")) return null;
    } else if (!mimeType || !/^[A-Za-z0-9+/=\s]+$/.test(data.slice(0, 256))) {
      return null;
    }
    const dataUrl = inline ? data : `data:${mimeType};base64,${data.replace(/\s+/g, "")}`;
    const key = image.id ? `upload:${image.id}` : `data:${hash(dataUrl, 2166136261)}${hash(dataUrl, 3339675911)}`;
    return build(dataUrl, key, false, "", image.fileName ?? "");
  }
  return null;
}

/** Photo items for `user_message.images`, in order, deduplicated. */
export function uploadedImageItems(images: unknown, text = ""): MediaItem[] {
  const seen = new Set<string>();
  const items: MediaItem[] = [];
  for (const image of normalizeUploadedImages(images)) {
    const item = uploadedImageItem(image, text);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return items;
}

/**
 * Splits a message that may carry uploaded images. Uploads come first as one photo block, followed
 * by the text's own prose and media. A text target equal to an upload is dropped. Offload photos from
 * provider note lines are dropped when the message has at least as many uploads, because the provider
 * saved them from the same attachments; offload paths written any other way are kept.
 */
export function splitUserMessage(text: string, images: unknown): SplitMessage {
  const split = splitMessageMedia(text);
  const uploads = uploadedImageItems(images, text);
  if (uploads.length === 0) return split;
  const uploadIds = new Set(uploads.map((item) => item.id));
  const notes = split.noted.filter((item) => !uploadIds.has(item.id));
  const copies = new Set(notes.length <= uploads.length ? notes.map((item) => item.id) : []);
  const keep = (item: MediaItem) => !uploadIds.has(item.id) && !copies.has(item.id);

  const segments: MessageSegment[] = [{ type: "media", items: uploads }];
  for (const segment of split.segments) {
    if (segment.type === "markdown") {
      segments.push(segment);
      continue;
    }
    const items = segment.items.filter(keep);
    if (items.length > 0) segments.push({ type: "media", items });
  }
  return {
    items: [...uploads, ...split.items.filter(keep)],
    segments,
    markdown: split.markdown,
    visuals: [...uploads, ...split.visuals.filter(keep)],
    chips: split.chips.filter(keep),
    noted: split.noted.filter(keep),
  };
}

/** Every media item of a timeline message, in the order the chat row shows them. */
export function messageMediaItems(text: string, images?: unknown): MediaItem[] {
  return splitUserMessage(text, images).items;
}
