import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export function normalizeBaseUrl(value: string): string {
  if (!/^https:\/\/[^/?#]+/i.test(value) || /[\s?#\\\x00-\x1f]/.test(value)) return "";
  try {
    const url = new URL(value);
    return url.username || url.password || !url.hostname ? "" : url.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export const tailscaleSettings = defineSettings({
  id: "tailscale",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(false),
    baseUrl: z.string().default(""),
    publishDir: z.string().default("~/Public/paseo-media"),
    keepDays: z.number().int().min(1).max(30).default(2),
    injectSafeMedia: z.boolean().default(true),
    enforceTailscaleLinks: z.boolean().default(true),
  }),
});
export type Settings = z.output<typeof tailscaleSettings.schema>;

export function isTailscaleActive(settings: Pick<Settings, "enabled" | "baseUrl">) {
  return settings.enabled === true && !!normalizeBaseUrl(settings.baseUrl);
}
