import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { listMedia } from "./list";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { stripLineAnchor } from "../shared/extract";

const SENSITIVE_SEGMENTS = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".password-store",
  "keychains",
  "local-credential",
  "credentials",
  "credentials.json",
  "secrets.yaml",
  "secrets.yml",
  "secrets.json",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);

const SENSITIVE_PATTERNS = [
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)/i,
  /(^|[._-])(secrets?|credentials?|tokens?|accounts)([._-]|$)/i,
];

export type ResolvedFile =
  | { ok: true; path: string; size: number; dev: number; ino: number }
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

export function isSensitivePath(filePath: string): boolean {
  const segments = filePath.split(path.sep).filter(Boolean);
  return segments.some((segment, index) => {
    const lower = segment.toLowerCase();
    if (lower === "gh" && segments[index - 1]?.toLowerCase() === ".config") return true;
    return SENSITIVE_SEGMENTS.has(lower) || SENSITIVE_PATTERNS.some((re) => re.test(segment));
  });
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
): Promise<ResolvedFile> {
  const denied = { ok: false, error: "This file is unavailable for preview." } as const;
  const candidate = localPathOf(target);
  if (!agentId || !candidate || isSensitivePath(candidate)) return denied;
  try {
    const { items } = await indexAgent(agentId, ctx);
    if (!items.some(item => item.local && item.agentId === agentId && item.target === target)) {
      return denied;
    }
    const agent = ctx.paseo.agents.ref(agentId);
    if (!agent.cwd) await agent.refresh();
    const root = agent.cwd;
    if (!root || !path.isAbsolute(root) || !inside(root, candidate)) return denied;
    const canonicalRoot = await realpath(root);
    const resolved = await realpath(candidate);
    if (!inside(canonicalRoot, resolved) || isSensitivePath(resolved)) return denied;
    const info = await lstat(resolved);
    if (!info.isFile() || info.nlink !== 1 || await realpath(resolved) !== resolved) return denied;
    return { ok: true, path: resolved, size: info.size, dev: info.dev, ino: info.ino };
  } catch {
    return denied;
  }
}
