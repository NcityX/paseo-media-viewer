// Pure text parsing shared by the app bundle (Hermes) and the daemon subprocess.
// No URL, Buffer, Node or React APIs here: targets are parsed by hand.

export type MediaCategory = "image" | "video" | "document" | "link";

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
  /** Photos and videos that sit on their own line. */
  visuals: MediaItem[];
  /** Everything else: documents, links, and inline photo/video links. */
  chips: MediaItem[];
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"]);
const VIDEO_EXT = new Set(["mp4", "mov", "webm", "m4v", "mkv"]);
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

// 1: "!" for an image  2: label  3: target  |  4: <autolink>  |  5: bare URL
const TOKEN_SOURCE =
  "(!?)\\[((?:[^\\[\\]\\\\]|\\\\.)*)\\]\\(\\s*(<[^>\\n]+>|[^()\\s]+(?:\\([^()\\s]*\\)[^()\\s]*)*)(?:\\s+(?:\"[^\"\\n]*\"|'[^'\\n]*'))?\\s*\\)" +
  "|<((?:https?|file):\\/\\/[^>\\s]+)>" +
  "|((?:https?|file):\\/\\/[A-Za-z0-9\\-._~:/?#@!$&()*+,;=%]+)";

interface Token {
  start: number;
  end: number;
  syntax: "image" | "link" | "bare";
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
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(" ".repeat(line.length));
      if (open && (open[1] ?? "").startsWith(fence) && line.trim() === open[1]) fence = null;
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
  if (!text || !/:\/\/|\]\(/.test(text)) return [];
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

function isVisual(item: MediaItem): boolean {
  return item.category === "image" || item.category === "video";
}

/**
 * Splits a message into prose and standalone visual media. A line is standalone when it holds
 * nothing but photo or video targets (Markdown image, Markdown link, or bare URL).
 */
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
    };
  }
  const byId = new Map(items.map((item) => [item.id, item]));
  const lines = text.split("\n");
  const maskedLines = maskCode(text).split("\n");
  const segments: MessageSegment[] = [];
  const placed = new Set<string>();
  let prose: string[] = [];
  let media: MediaItem[] = [];
  let pendingBlank: string[] = [];

  const flushProse = () => {
    const value = prose.join("\n").replace(/^\n+|\s+$/g, "");
    if (value.trim()) segments.push({ type: "markdown", text: value });
    prose = [];
  };
  const flushMedia = () => {
    if (media.length > 0) segments.push({ type: "media", items: media });
    media = [];
  };

  lines.forEach((line, index) => {
    const masked = maskedLines[index] ?? "";
    const lineTokens = masked.trim() ? tokenize(masked) : [];
    let standalone: MediaItem[] | null = null;
    if (lineTokens.length > 0) {
      let rest = masked;
      const found: MediaItem[] = [];
      for (const token of [...lineTokens].reverse()) {
        rest = rest.slice(0, token.start) + rest.slice(token.end);
        const item = toItem(line, token);
        const known = item ? byId.get(item.id) : undefined;
        if (!known || !isVisual(known)) {
          found.length = 0;
          rest = "x";
          break;
        }
        found.unshift(known);
      }
      if (found.length > 0 && rest.trim() === "") standalone = found;
    }

    if (standalone) {
      if (media.length === 0) {
        prose.push(...pendingBlank);
        flushProse();
      }
      pendingBlank = [];
      for (const item of standalone) {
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
  return { items, segments, markdown, visuals, chips };
}

/** `https://host[:port]` of an https URL, for an HtmlFrame resource origin. */
export function httpsOrigin(url: string): string | null {
  const match = /^https:\/\/([^/?#\s]+)/i.exec(url);
  if (!match) return null;
  const authority = (match[1] ?? "").slice((match[1] ?? "").lastIndexOf("@") + 1).toLowerCase();
  if (!isValidHost(authority)) return null;
  return `https://${authority}`;
}
