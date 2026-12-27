import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { listMedia } from "./list";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { stripLineAnchor } from "../shared/extract";
import { hasSensitiveSegment, IMAGE_CAP_BYTES, IMAGE_MIME } from "../shared/local-files";
import { isPrivatePaseoPath } from "./publish";
export { isPrivatePaseoPath };

export type ResolvedFile =
  | { ok: true; path: string; size: number; dev: number; ino: number; privateAttachment: boolean }
  | { ok: false; error: string };

/** Turns a `file://` URL, `~/` path or absolute path into a local path, or null for anything else. */
export function localPathOf(target: string): string | null {
  const value = target.trim();
  const file = /^file:\/\/([^/]*)(\/.*)$/i.exec(value);
  if (file) {
    const host = (file[1] ?? "").toLowerCase();
    if (host && host !== "localhost") return null;
    const raw = (file[2] ?? "").replace(/[?#].*$/, "");
    try {
      return path.normalize(decodeURIComponent(raw));
    } catch {
      return path.normalize(raw);
    }
  }
  const plain = stripLineAnchor(value);
  let decoded = plain;
  try {
    decoded = decodeURIComponent(plain);
  } catch {
    // Keep the literal path.
  }
  if (decoded.startsWith("~/")) return path.join(homedir(), decoded.slice(2));
  if (decoded.startsWith("/") && !decoded.startsWith("//")) return path.normalize(decoded);
  return null;
}

export const isSensitivePath = hasSensitiveSegment;

function attachmentRoots() {
  const roots = ["uploads", "media-offload"].map(name => path.join(homedir(), ".paseo", name));
  const custom = process.env.PASEO_AGY_MEDIA_OFFLOAD_DIR;
  if (custom) roots.push(custom.startsWith("~/") ? path.join(homedir(), custom.slice(2)) : custom);
  return roots.filter(root => path.isAbsolute(root) && path.resolve(root) !== path.parse(root).root);
}

// Share simultaneous thumbnail scans, without carrying grants across requests or clients.
type Scan = ReturnType<typeof listMedia>;
const pending = new WeakMap<PluginHandlerContext["paseo"], Map<string, Scan>>();

function indexAgent(agentId: string, ctx: PluginHandlerContext): Scan {
  let scans = pending.get(ctx.paseo);
  if (!scans) {
    scans = new Map();
    pending.set(ctx.paseo, scans);
  }
  const current = scans.get(agentId);
  if (current) return current;
  const scan = listMedia({ scope: "agent", agentId }, ctx).finally(() => scans.delete(agentId));
  scans.set(agentId, scan);
  return scan;
}

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return !!rel && !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

export async function resolveReadableFile(
  target: string, agentId: string, ctx: PluginHandlerContext,
  options: { allowPrivateAttachments?: boolean } = {},
): Promise<ResolvedFile> {
  const denied = { ok: false, error: "This file is unavailable for preview." } as const;
  const candidate = localPathOf(target);
  if (!agentId || !candidate || isSensitivePath(candidate)) return denied;
  try {
    const { items } = await indexAgent(agentId, ctx);
    if (!items.some(item => item.local && item.agentId === agentId && item.target === target)) {
      return denied;
    }
    const resolved = await realpath(candidate);
    if (isSensitivePath(resolved)) return denied;
    const attachment = await isPrivatePaseoPath(candidate) || await isPrivatePaseoPath(resolved);
    if (attachment) {
      if (!options.allowPrivateAttachments || !IMAGE_MIME[path.extname(resolved).slice(1).toLowerCase()]) return denied;
      const root = attachmentRoots().find(dir => inside(dir, candidate));
      if (!root || !inside(await realpath(root), resolved)) return denied;
    } else {
      const agent = ctx.paseo.agents.ref(agentId);
      if (!agent.cwd) await agent.refresh();
      const root = agent.cwd;
      if (!root || !path.isAbsolute(root) || !inside(root, candidate) ||
          !inside(await realpath(root), resolved)) return denied;
    }
    const info = await lstat(resolved);
    if (!info.isFile() || info.nlink !== 1 || await realpath(resolved) !== resolved) return denied;
    if (attachment && info.size > IMAGE_CAP_BYTES) {
      return { ok: false, error: "The image is larger than 20 MB." };
    }
    return { ok: true, path: resolved, size: info.size, dev: info.dev, ino: info.ino, privateAttachment: attachment };
  } catch {
    return denied;
  }
}
