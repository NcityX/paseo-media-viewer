import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const categorySchema = z.enum(["image", "video", "audio", "document", "link"]);
export const scopeSchema = z.enum(["agent", "workspace", "shared"]);

export const mediaItemSchema = z.object({
  id: z.string(),
  category: categorySchema,
  target: z.string(),
  key: z.string(),
  title: z.string(),
  context: z.string(),
  local: z.boolean(),
  host: z.string(),
  ext: z.string(),
  fileName: z.string(),
});

/** A media item with the message it came from. */
export const galleryItemSchema = mediaItemSchema.extend({
  agentId: z.string(),
  agentTitle: z.string(),
  /** ISO timestamp of the message, or empty when unknown. */
  timestamp: z.string(),
  messageId: z.string(),
  role: z.enum(["assistant", "user"]),
});

export type GalleryItem = z.infer<typeof galleryItemSchema>;
export type MediaScope = z.infer<typeof scopeSchema>;

export const mediaListRpc = defineRpc({
  name: "media.list",
  input: z.object({
    scope: scopeSchema,
    agentId: z.string().optional(),
    workspaceId: z.string().optional(),
  }),
  output: z.object({
    /** Oldest first. */
    items: z.array(galleryItemSchema),
    agentCount: z.number(),
    /** True when a history or agent cap cut the scan short. */
    truncated: z.boolean(),
    error: z.string().optional(),
  }),
});

export const readDocumentRpc = defineRpc({
  name: "media.read-document",
  input: z.object({ agentId: z.string().min(1), target: z.string() }),
  output: z.object({
    ok: z.boolean(),
    kind: z.enum(["markdown", "text", "binary"]),
    title: z.string(),
    mimeType: z.string(),
    content: z.string().optional(),
    byteLength: z.number().optional(),
    truncated: z.boolean().optional(),
    error: z.string().optional(),
  }),
});

export const readImageDataUrlRpc = defineRpc({
  name: "media.read-image-data-url",
  input: z.object({ agentId: z.string().min(1), target: z.string() }),
  output: z.object({
    ok: z.boolean(),
    dataUrl: z.string().optional(),
    mimeType: z.string().optional(),
    error: z.string().optional(),
  }),
});

export const resolveMediaRpc = defineRpc({
  name: "media.resolve",
  input: z.object({ agentId: z.string().min(1), target: z.string(), category: z.enum(["image", "video", "audio"]) }),
  output: z.union([
    z.object({ ok: z.literal(true), mode: z.literal("url"), url: z.string() }),
    z.object({ ok: z.literal(true), mode: z.literal("data"), dataUrl: z.string() }),
    z.object({ ok: z.literal(false), error: z.string() }),
  ]),
});
