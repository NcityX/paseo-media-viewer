import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { GalleryItem, mediaListRpc } from "../shared/contracts";
import { extractItems, messageMediaItems } from "../shared/extract";
import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isPrivatePaseoPath, isSensitivePath } from "./paths";
import { isTailscaleActive, normalizeBaseUrl, type Settings } from "../shared/settings";

const PAGE_LIMIT = 200;
const MAX_PAGES_PER_AGENT = 40;
const MAX_AGENTS = 60;
const AGENT_CONCURRENCY = 4;

type Paseo = PluginHandlerContext["paseo"];
type ListResult = RpcOutput<typeof mediaListRpc>;

interface AgentScan {
  items: GalleryItem[];
  truncated: boolean;
}

interface AgentTarget {
  id: string;
  title: string;
}

async function scanAgent(paseo: Paseo, target: AgentTarget): Promise<AgentScan> {
  const timeline = paseo.agents.ref(target.id).timeline;
  const items: GalleryItem[] = [];
  let title = target.title;
  let truncated = false;
  let page = await timeline.refetch({
    direction: "tail",
    limit: PAGE_LIMIT,
    projection: "projected",
  });
  for (let pages = 1; ; pages += 1) {
    if (!title && page.agent?.title) title = page.agent.title;
    const found: GalleryItem[] = [];
    for (const entry of page.entries) {
      const item = entry.item;
      if (item.type !== "assistant_message" && item.type !== "user_message") continue;
      const role = item.type === "assistant_message" ? "assistant" : "user";
      const messageId = item.messageId ?? `${target.id}:${entry.seqStart}`;
      // Same items and order as the chat row, so the viewer can swap its seed for this list.
      const images = item.type === "user_message" && "images" in item ? item.images : undefined;
      for (const media of messageMediaItems(item.text, images)) {
        found.push({
          ...media,
          agentId: target.id,
          agentTitle: title,
          timestamp: entry.timestamp,
          messageId,
          role,
        });
      }
    }
    // Pages walk backwards, so older pages go in front.
    items.unshift(...found);
    if (!page.hasOlder || !page.startCursor || page.entries.length === 0) break;
    if (pages >= MAX_PAGES_PER_AGENT) {
      truncated = true;
      break;
    }
    page = await timeline.refetch({
      direction: "before",
      cursor: page.startCursor,
      limit: PAGE_LIMIT,
      projection: "projected",
    });
  }
  for (const item of items) item.agentTitle = title;
  return { items, truncated };
}

async function workspaceAgents(
  paseo: Paseo,
  workspaceId: string,
): Promise<{ agents: AgentTarget[]; truncated: boolean }> {
  const agents: AgentTarget[] = [];
  let cursor: string | undefined;
  let truncated = false;
  for (;;) {
    const result = await paseo.agents.list({
      filter: { workspaceId, includeArchived: false },
      sort: [{ key: "created_at", direction: "asc" }],
      page: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    for (const { agent } of result.entries) {
      if (agent.archivedAt || agent.background || agent.internal) continue;
      if (agent.workspaceId && agent.workspaceId !== workspaceId) continue;
      agents.push({ id: agent.id, title: agent.title ?? "" });
    }
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) break;
    if (agents.length >= MAX_AGENTS) {
      truncated = true;
      break;
    }
    cursor = result.pageInfo.nextCursor;
  }
  if (agents.length > MAX_AGENTS) {
    truncated = true;
    // Keep the newest agents when the workspace has more than the cap.
    agents.splice(0, agents.length - MAX_AGENTS);
  }
  return { agents, truncated };
}

function time(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Oldest first, one entry per target (the first time it was sent). */
export function mergeChronological(groups: GalleryItem[][]): GalleryItem[] {
  const all = groups
    .flat()
    .map((item, index) => ({ item, index }))
    .sort((a, b) => time(a.item.timestamp) - time(b.item.timestamp) || a.index - b.index);
  const seen = new Set<string>();
  const out: GalleryItem[] = [];
  for (const { item } of all) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

const SHARED_LIMIT = 500;

function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 ** 2).toFixed(1) + " MB";
}

async function listShared(settings?: Settings): Promise<ListResult> {
  const empty = { items: [], agentCount: 0, truncated: false };
  if (!settings || !isTailscaleActive(settings)) {
    return { ...empty, error: "Tailscale sharing is off. Enable it in settings." };
  }
  const base = normalizeBaseUrl(settings.baseUrl);
  const raw = settings.publishDir;
  const expanded = raw.startsWith("~/") ? path.join(homedir(), raw.slice(2)) : raw;
  const root = path.resolve(expanded);
  const unsafe = (name: string) => isSensitivePath(name) || /secret|credential|password|token|[\\\x00-\x1f]/i.test(name);
  const invalid = { ...empty, error: "Check the shared folder settings and permissions." };
  if (!path.isAbsolute(expanded) || /(^|\/)\.{1,2}(\/|$)/.test(raw) ||
      root === "/" || root === homedir() || path.basename(root).toLowerCase() === ".paseo" ||
      unsafe(root) || await isPrivatePaseoPath(root)) return invalid;

  const items: GalleryItem[] = [];
  async function scan(day: string) {
    const dir = path.join(root, day);
    if (!(await lstat(dir)).isDirectory() || await realpath(dir) !== dir ||
        await isPrivatePaseoPath(dir)) return false;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = entry.name;
      if (name.startsWith(".") || unsafe(name)) continue;
      if (!day && entry.isDirectory() && /^\d{8}$/.test(name)) {
        await scan(name).catch(() => false);
        continue;
      }
      if (!entry.isFile()) continue;
      const file = path.join(dir, name);
      const info = await lstat(file).catch(() => null);
      if (!info?.isFile() || info.nlink !== 1 || await realpath(file).catch(() => null) !== file) continue;
      const leaf = encodeURIComponent(name).replace(/\(/g, "%28").replace(/\)/g, "%29");
      const url = [base, day, leaf].filter(Boolean).join("/");
      const [item] = extractItems("<" + url + ">");
      if (!item || item.category === "link" || item.target !== url) continue;
      items.push({
        ...item, title: name, context: sizeLabel(info.size), agentTitle: day,
        agentId: "", messageId: item.id, timestamp: info.mtime.toISOString(), role: "assistant",
      });
    }
    return true;
  }
  try {
    if (!await scan("")) return invalid;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? empty : invalid;
  }
  items.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.target.localeCompare(b.target));
  return { items: items.slice(-SHARED_LIMIT), agentCount: 0, truncated: items.length > SHARED_LIMIT };
}

export async function listMedia(
  input: RpcInput<typeof mediaListRpc>,
  { paseo }: PluginHandlerContext,
  readSettings?: () => Promise<Settings>,
): Promise<ListResult> {
  try {
    if (input.scope === "shared") return await listShared(await readSettings?.());
    let targets: AgentTarget[];
    let truncated = false;
    if (input.scope === "agent") {
      if (!input.agentId) return { items: [], agentCount: 0, truncated: false };
      targets = [{ id: input.agentId, title: "" }];
    } else {
      if (!input.workspaceId) return { items: [], agentCount: 0, truncated: false };
      const found = await workspaceAgents(paseo, input.workspaceId);
      targets = found.agents;
      truncated = found.truncated;
    }

    const groups: GalleryItem[][] = new Array(targets.length);
    const errors: string[] = [];
    let next = 0;
    const worker = async () => {
      for (;;) {
        const index = next;
        next += 1;
        const target = targets[index];
        if (!target) return;
        try {
          const scan = await scanAgent(paseo, target);
          groups[index] = scan.items;
          truncated = truncated || scan.truncated;
        } catch (error) {
          groups[index] = [];
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(AGENT_CONCURRENCY, targets.length) }, () => worker()),
    );

    const items = mergeChronological(groups.map((group) => group ?? []));
    const failedAll = targets.length > 0 && errors.length === targets.length;
    return {
      items,
      agentCount: targets.length,
      truncated,
      ...(failedAll ? { error: errors[0] } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[media-viewer] media.list failed: ${message}`);
    return { items: [], agentCount: 0, truncated: false, error: message };
  }
}
