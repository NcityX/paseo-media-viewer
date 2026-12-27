import * as childProcess from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";
import * as readline from "node:readline";
import * as util from "node:util";
import type { Settings } from "../shared/settings";
// @ts-expect-error Standalone JavaScript entry is also serialized for stdio.
import { runSafeMedia } from "./safe-media-mcp.mjs";

interface MediaLibrary {
  publish(input: string, settings: Settings, expected?: { dev: number; ino: number }): Promise<string>;
  privatePath(input: string): Promise<boolean>;
  markdown(url: string, label?: string): string;
}
// The in-memory plugin bundle has no ESM file URL or dynamic import callback.
const builtins: Record<string, unknown> = {
  "node:child_process": childProcess,
  "node:fs/promises": fs,
  "node:os": os,
  "node:path": { default: path },
  "node:readline": readline,
  "node:util": util,
};
const library: Promise<MediaLibrary> = runSafeMedia((name: string) => builtins[name], true);
export async function publishMedia(input: string, settings: Settings, expected?: { dev: number; ino: number }) {
  return (await library).publish(input, settings, expected);
}
export async function publishMarkdown(input: string, settings: Settings, label?: string) {
  return (await library).markdown(await publishMedia(input, settings), label);
}
export async function isPrivatePaseoPath(input: string) {
  return (await library).privatePath(input);
}
export function stdioSource() {
  // Some bundlers preserve function names with this helper.
  return "const __name = fn => fn;\nawait (" + runSafeMedia.toString() + ")((name) => import(name));\n";
}
