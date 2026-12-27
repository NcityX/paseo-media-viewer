import { realpath, lstat } from "node:fs/promises";
import { accessSync, constants, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { extractItems } from "../shared/extract";
import { isTailscaleActive, normalizeBaseUrl, type Settings } from "../shared/settings";
import { isPrivatePaseoPath, localPathOf, isSensitivePath } from "./paths";
import { publishMarkdown, stdioSource } from "./publish";

const reminder =
  "For owner-facing images and videos, use publish_media_url and include its HTTPS Markdown instead of local paths. Never publish private attachments.";
const correction = "[Media viewer correction]";
const media = /\.(png|jpe?g|gif|webp|avif|bmp|mp4|mov|m4v|mkv|webm)$/i;

function outsideCode(text: string) {
  let fence = "";
  return text
    .split("\n")
    .map((line) => {
      const marker = /^\s*([~]{3,}|\x60{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
        return "";
      }
      if (marker) {
        fence = marker;
        return "";
      }
      return line.replace(/(\x60+)[^\x60]*?\1/g, " ");
    })
    .join("\n");
}

export async function missingLinks(text: string, baseUrl: string) {
  const body = outsideCode(text);
  const base = normalizeBaseUrl(baseUrl) + "/";
  const linked = new Set<string>();
  const candidates = new Set(
    extractItems(body)
      .filter((item) => item.local)
      .map((item) => item.target),
  );
  for (const match of body.matchAll(/https:\/\/[^\s<>"')]+/gi)) {
    if (!match[0].startsWith(base)) continue;
    try {
      const leaf = decodeURIComponent(path.basename(new URL(match[0]).pathname)).replace(/[.,!]+$/, "");
      linked.add(leaf);
      linked.add(leaf.replace(/^\d{6}-(?:\d+-)?/, ""));
    } catch {
      /* Ignore malformed links. */
    }
  }
  for (const match of body.matchAll(
    /(?:^|[\s("'<=\[])((?:file:\/\/(?:localhost)?|~)?\/[^\s<>"')\]]+?\.(?:png|jpe?g|gif|webp|avif|bmp|mp4|mov|m4v|mkv|webm))(?=$|[\s.,;:!?"')\]>])/gi,
  )) {
    candidates.add(match[1]!);
  }
  const missing = new Set<string>();
  for (const target of candidates) {
    const input = localPathOf(target);
    if (!input || !media.test(input)) continue;
    // This guard checks metadata only. It never reads or publishes the file.
    const resolved = await realpath(input).catch(() => null);
    if (!resolved || isSensitivePath(input) || isSensitivePath(resolved)) continue;
    const info = await lstat(resolved).catch(() => null);
    if (
      !info?.isFile() || info.nlink !== 1 ||
      !media.test(resolved) ||
      linked.has(path.basename(input)) ||
      linked.has(path.basename(resolved))
    )
      continue;
    if (!(await isPrivatePaseoPath(input)) && !(await isPrivatePaseoPath(resolved))) missing.add(resolved);
  }
  return [...missing].sort();
}

export function resolveNodeCommand(
  env: NodeJS.ProcessEnv,
  execPath = process.execPath,
  fallbackDirs = [path.join(env.HOME || homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"],
): { command: string; env: Record<string, string> } {
  const PATH = env.PATH ?? "/usr/bin:/bin";
  for (const dir of [...PATH.split(path.delimiter), ...fallbackDirs]) {
    if (!path.isAbsolute(dir)) continue;
    const command = path.join(dir, "node");
    try {
      accessSync(command, constants.X_OK);
      if (statSync(command).isFile()) return { command, env: { PATH } };
    } catch {
      /* Missing or inaccessible candidate. */
    }
  }
  return { command: execPath, env: { PATH, ELECTRON_RUN_AS_NODE: "1" } };
}

export function registerEnforcement(server: PluginServerContext, read: () => Promise<Settings>) {
  let dir: string | undefined;
  function script() {
    if (!dir) {
      const temp = mkdtempSync(path.join(tmpdir(), "paseo-safe-media-"));
      try {
        writeFileSync(path.join(temp, "safe-media.mjs"), stdioSource(), { mode: 0o600, flag: "wx" });
        dir = temp;
      } catch (error) {
        rmSync(temp, { recursive: true, force: true });
        throw error;
      }
    }
    return path.join(dir, "safe-media.mjs");
  }
  const tool = defineAgentTool({
    name: "publish_media_url",
    description: "Share an approved local image, video or audio file over Tailscale and return Markdown.",
    input: z.object({ path: z.string(), label: z.string().optional() }),
    async execute(input) {
      try {
        const settings = await read();
        if (!settings.injectSafeMedia || !isTailscaleActive(settings)) throw Error();
        return { text: await publishMarkdown(input.path, settings, input.label) };
      } catch {
        return { isError: true, text: "Sharing disabled or media unavailable." };
      }
    },
  });
  const open = server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive") return;
    const settings = await read();
    if (!isTailscaleActive(settings)) return;
    const next = { ...request };
    const caps = request.capabilities;
    if (settings.injectSafeMedia && !request.mcpServers?.["safe-media"]) {
      if (caps?.mcpServers !== false) {
        const node = resolveNodeCommand(process.env);
        const env: Record<string, string> = { ...node.env };
        for (const key of ["PASEO_MEDIA_SETTINGS_PATH", "PASEO_AGY_MEDIA_OFFLOAD_DIR", "HOME"]) {
          if (process.env[key]) env[key] = process.env[key]!;
        }
        next.mcpServers = {
          ...request.mcpServers,
          "safe-media": {
            type: "stdio",
            command: node.command,
            args: [script()],
            env,
          },
        };
      } else if (
        caps?.tools === true &&
        !caps.disabledTools?.includes(tool.name) &&
        !request.tools?.some((t) => t.name === tool.name)
      ) {
        next.tools = [...(request.tools ?? []), tool];
      }
    }
    if (
      settings.enforceTailscaleLinks &&
      !request.background &&
      !request.labels?.["paseo.parent-agent-id"] &&
      caps?.appendSystemPrompt !== false &&
      !request.appendSystemPrompt?.includes(reminder)
    ) {
      next.appendSystemPrompt = [...(request.appendSystemPrompt ?? []), reminder];
    }
    return next;
  });

  const seen = new Set<string>();
  const after = server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    if (
      !turnId ||
      outcome.kind !== "completed" ||
      agent.parentAgentId ||
      agent.background ||
      ["grok-bot", "muse-bot"].includes(agent.provider)
    )
      return;
    const settings = await read();
    if (!settings.enforceTailscaleLinks || !isTailscaleActive(settings)) return;
    const ref = paseo.agents.ref(agent.id);
    const page = await ref.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    let lastAssistant = "";
    for (const entry of page.entries) {
      if (entry.turnId !== turnId) continue;
      const item = entry.item;
      if (item.type === "user_message" && item.text.includes(correction)) return;
      if (item.type === "assistant_message") lastAssistant = item.text;
    }
    const paths = lastAssistant ? await missingLinks(lastAssistant, settings.baseUrl) : [];
    const key = JSON.stringify([agent.id, paths]);
    if (!paths.length || seen.has(key)) return;
    seen.add(key);
    if (seen.size > 512) seen.delete(seen.values().next().value!);
    await ref.send(
      correction + " " + reminder + " Resend the reply with links for these files:\n" + JSON.stringify(paths),
      { activeTurnBehavior: "queue" },
    );
  });
  return () => {
    open();
    after();
    if (dir) rmSync(dir, { recursive: true, force: true });
  };
}
