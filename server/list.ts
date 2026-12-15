import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { GalleryItem, mediaListRpc } from "../shared/contracts";
import { extractItems } from "../shared/extract";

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
      for (const media of extractItems(item.text)) {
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

export async function listMedia(
  input: RpcInput<typeof mediaListRpc>,
  { paseo }: PluginHandlerContext,
): Promise<ListResult> {
  try {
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
