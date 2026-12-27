import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { listMedia } from "../server/list";
import { messageMediaItems } from "../shared/extract";

const UPLOAD_A = {
  id: "upload_a",
  fileName: "sample-a.jpg",
  mimeType: "image/jpeg",
  size: 123456,
  path: "/Users/example/.paseo/uploads/upload_a/sample-a.jpg",
};
const UPLOAD_B = {
  id: "upload_b",
  fileName: "1000020281.png",
  mimeType: "image/png",
  size: 2148512,
  path: "/Users/example/.paseo/uploads/upload_b/1000020281.png",
};
const OFFLOAD = "/Users/example/.paseo/media-offload/20261217/141151-1a2b3c4d.jpg";

type Entry = { seqStart: number; timestamp: string; item: Record<string, unknown> };

function entry(seq: number, item: Record<string, unknown>): Entry {
  return { seqStart: seq, timestamp: new Date(Date.UTC(2026, 11, 17, 0, seq)).toISOString(), item };
}

function fakePaseo(timelines: Record<string, Entry[]>, titles: Record<string, string> = {}) {
  const agents = Object.keys(timelines);
  return {
    agents: {
      ref(id: string) {
        return {
          timeline: {
            async refetch() {
              return {
                agent: { title: titles[id] ?? id },
                entries: timelines[id] ?? [],
                hasOlder: false,
                startCursor: null,
              };
            },
          },
        };
      },
      async list() {
        return {
          entries: agents.map((id) => ({ agent: { id, title: titles[id] ?? id, workspaceId: "ws" } })),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
    },
  } as unknown as PluginHandlerContext["paseo"];
}

const CHAT: Entry[] = [
  entry(1, { type: "user_message", text: "Please soften the edges", messageId: "m1", images: [UPLOAD_A] }),
  entry(2, { type: "assistant_message", text: "![결과](https://example.com/r.png)", messageId: "m2" }),
  entry(3, {
    type: "user_message",
    text: `다시\n[User attached image saved locally (0 inline bytes sent): ${OFFLOAD} | 1x1 | 1 KB | image/jpeg.]`,
    messageId: "m3",
    images: [UPLOAD_B],
  }),
  entry(4, { type: "user_message", text: `same one again ![x](${UPLOAD_A.path})`, messageId: "m4" }),
  entry(5, { type: "user_message", text: `only offload\n${OFFLOAD.replace("1a2b3c4d", "99999999")}` }),
];

test("chat scope lists uploaded photos and offload photos once, oldest first", async () => {
  const paseo = fakePaseo({ agent1: CHAT }, { agent1: "Kaede" });
  const result = await listMedia({ scope: "agent", agentId: "agent1" }, { paseo } as PluginHandlerContext);
  assert.equal(result.error, undefined);
  const photos = result.items.filter((item) => item.category === "image");
  assert.deepEqual(
    photos.map((item) => item.target),
    [
      UPLOAD_A.path,
      "https://example.com/r.png",
      UPLOAD_B.path,
      OFFLOAD.replace("1a2b3c4d", "99999999"),
    ],
  );
  assert.equal(photos[0]?.role, "user");
  assert.equal(photos[0]?.messageId, "m1");
  assert.equal(photos[0]?.agentTitle, "Kaede");
  assert.equal(photos[0]?.local, true);
  // m5 has no messageId, so the fallback id is used.
  assert.equal(photos[3]?.messageId, "agent1:5");
});

test("an upload written again in a later message is listed once", async () => {
  const paseo = fakePaseo({ agent1: CHAT });
  const result = await listMedia({ scope: "agent", agentId: "agent1" }, { paseo } as PluginHandlerContext);
  assert.equal(messageMediaItems(String(CHAT[3]!.item.text)).length, 1);
  assert.equal(result.items.filter((item) => item.target === UPLOAD_A.path).length, 1);
});

test("server ids match the chat row ids, so the viewer swaps seed for the full list", async () => {
  const paseo = fakePaseo({ agent1: CHAT });
  const result = await listMedia({ scope: "agent", agentId: "agent1" }, { paseo } as PluginHandlerContext);
  const row = messageMediaItems(String(CHAT[2]!.item.text), [UPLOAD_B]);
  for (const item of row) assert.ok(result.items.some((listed) => listed.id === item.id));
});

test("workspace scope dedupes the same upload across agents", async () => {
  const other: Entry[] = [
    entry(9, { type: "user_message", text: "forwarded", messageId: "x1", images: [UPLOAD_A] }),
  ];
  const paseo = fakePaseo({ agent1: CHAT, agent2: other });
  const result = await listMedia({ scope: "workspace", workspaceId: "ws" }, { paseo } as PluginHandlerContext);
  assert.equal(result.agentCount, 2);
  const uploads = result.items.filter((item) => item.target === UPLOAD_A.path);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0]?.agentId, "agent1");
});
