import assert from "node:assert/strict";
import { test } from "node:test";
import { extractItems, httpsOrigin, parseTarget, splitMessageMedia } from "../shared/extract";
import { videoFrameHtml } from "../shared/video-html";

// Typical shared-media links as an agent would post them.
const PHOTO = "https://media.example.com/m/20261211/character%20idle.png";
const VIDEO = "https://media.example.com/m/20261211/demo-clip.mp4";

test("markdown image link is a photo", () => {
  const [item, ...rest] = extractItems(`Here is the take:\n\n![character idle](${PHOTO})\n`);
  assert.equal(rest.length, 0);
  assert.equal(item?.category, "image");
  assert.equal(item?.target, PHOTO);
  assert.equal(item?.title, "character idle");
  assert.equal(item?.fileName, "character idle.png");
  assert.equal(item?.host, "media.example.com");
  assert.equal(item?.local, false);
});

test("shared video link is a video in image, link and bare form", () => {
  for (const text of [`![demo-clip](${VIDEO})`, `[clip](${VIDEO})`, `watch ${VIDEO} now`]) {
    const items = extractItems(text);
    assert.equal(items.length, 1, text);
    assert.equal(items[0]?.category, "video", text);
    assert.equal(items[0]?.target, VIDEO, text);
  }
});

test("the same target has one id whatever the syntax", () => {
  const a = extractItems(`![x](${VIDEO})`)[0];
  const b = extractItems(`see ${VIDEO}.`)[0];
  assert.equal(a?.id, b?.id);
  assert.equal(extractItems(`![x](${VIDEO}) and again ${VIDEO}`).length, 1);
});

test("file links with line anchors are documents and dedupe by path", () => {
  const items = extractItems(
    "See [extract.ts](file:///Users/me/dev/app/shared/extract.ts#L10-L20) and " +
      "[again](file:///Users/me/dev/app/shared/extract.ts#L44) plus [notes](/Users/me/My%20Notes/plan.md#L3).",
  );
  assert.equal(items.length, 2);
  assert.equal(items[0]?.category, "document");
  assert.equal(items[0]?.ext, "ts");
  assert.equal(items[0]?.key, "file:///Users/me/dev/app/shared/extract.ts");
  assert.equal(items[0]?.target, "file:///Users/me/dev/app/shared/extract.ts#L10-L20");
  assert.equal(items[0]?.local, true);
  assert.equal(items[1]?.category, "document");
  assert.equal(items[1]?.key, "file:///Users/me/My Notes/plan.md");
  assert.equal(items[1]?.fileName, "plan.md");
});

test("local images and videos keep their category", () => {
  const items = extractItems(
    "![shot](file:///tmp/out/shot.PNG) [clip](/tmp/out/clip.mov) [dir](file:///tmp/out/README)",
  );
  assert.deepEqual(
    items.map((item) => item.category),
    ["image", "video", "document"],
  );
});

test("document extensions on http urls are documents, the rest are links", () => {
  const items = extractItems(
    "[spec](https://example.com/docs/spec.pdf) [raw](https://example.com/a/readme.md?plain=1) " +
      "[home](https://paseo.sh/docs) https://example.sh",
  );
  assert.deepEqual(
    items.map((item) => item.category),
    ["document", "document", "link", "link"],
  );
  assert.equal(items[2]?.title, "home");
  assert.equal(items[3]?.title, "example.sh");
});

test("bare urls lose trailing punctuation but keep balanced parentheses", () => {
  const items = extractItems(
    "Read https://example.com/a/b. Then (https://example.com/c), https://en.wikipedia.org/wiki/Paseo_(disambiguation); " +
      "and **https://example.com/bold** or <https://example.com/angle>!",
  );
  assert.deepEqual(
    items.map((item) => item.target),
    [
      "https://example.com/a/b",
      "https://example.com/c",
      "https://en.wikipedia.org/wiki/Paseo_(disambiguation)",
      "https://example.com/bold",
      "https://example.com/angle",
    ],
  );
  assert.ok(items.every((item) => item.category === "link"));
});

test("a bare url stops at non-ASCII text", () => {
  const items = extractItems(`사진은 ${PHOTO}를 보세요`);
  assert.equal(items[0]?.target, PHOTO);
});

test("paseo links, relative paths, mail and malformed urls are ignored", () => {
  const items = extractItems(
    "[agent](paseo://h/abc/agent/1) [rel](./docs/readme.md) [mail](mailto:a@b.c) " +
      "[bad](https://) https:///nohost http://exa_mple..com/x [site](/docs/page) ftp://example.com/a.png",
  );
  assert.deepEqual(items, []);
});

test("code blocks and inline code are skipped", () => {
  const text = [
    "Run this:",
    "```bash",
    `curl ${PHOTO}`,
    "![x](https://example.com/in-fence.png)",
    "```",
    "and `https://example.com/inline.png` too, but https://example.com/real.png counts.",
  ].join("\n");
  const items = extractItems(text);
  assert.deepEqual(
    items.map((item) => item.target),
    ["https://example.com/real.png"],
  );
  const split = splitMessageMedia(text);
  assert.equal(split.visuals.length, 0);
  assert.ok(split.markdown.includes("in-fence.png"));
});

test("context is a short snippet without the url", () => {
  const long = "word ".repeat(80);
  const item = extractItems(`${long}Final render of the boss room ![boss](${PHOTO}) ${long}`)[0];
  assert.ok(item);
  assert.ok(item.context.includes("Final render of the boss room"));
  assert.ok(!item.context.includes("https://"));
  assert.ok(item.context.length <= 125, String(item.context.length));
});

test("standalone media lines are split from prose in order", () => {
  const text = [
    "Two takes for you.",
    "",
    `![take A](${PHOTO})`,
    "",
    "![take B](https://example.com/b.jpg)",
    "",
    "And the clip:",
    VIDEO,
    "",
    "Details in [the log](file:///tmp/run.log#L5) and [docs](https://paseo.sh/docs).",
  ].join("\n");
  const split = splitMessageMedia(text);
  assert.deepEqual(
    split.segments.map((segment) => segment.type),
    ["markdown", "media", "markdown", "media", "markdown"],
  );
  const first = split.segments[1];
  assert.ok(first?.type === "media");
  assert.deepEqual(
    first.items.map((item) => item.title),
    ["take A", "take B"],
  );
  assert.deepEqual(
    split.visuals.map((item) => item.category),
    ["image", "image", "video"],
  );
  assert.deepEqual(
    split.chips.map((item) => item.category),
    ["document", "link"],
  );
  assert.equal(split.items.length, 5);
  assert.ok(!split.markdown.includes(PHOTO));
  assert.ok(!split.markdown.includes(VIDEO));
  assert.ok(split.markdown.includes("[the log](file:///tmp/run.log#L5)"));
});

test("inline media stays in the prose and becomes a chip", () => {
  const text = `Compare ![a](${PHOTO}) with the [clip](${VIDEO}) please.`;
  const split = splitMessageMedia(text);
  assert.equal(split.visuals.length, 0);
  assert.deepEqual(
    split.chips.map((item) => item.category),
    ["image", "video"],
  );
  assert.equal(split.markdown, text);
  assert.deepEqual(split.segments, [{ type: "markdown", text }]);
});

test("a line of only a link is not standalone media", () => {
  const split = splitMessageMedia("https://paseo.sh/docs\n[plan](file:///tmp/plan.md)");
  assert.equal(split.visuals.length, 0);
  assert.equal(split.chips.length, 2);
  assert.equal(split.segments.length, 1);
});

test("a message that is only media has no prose", () => {
  const split = splitMessageMedia(`![a](${PHOTO})\n[clip](${VIDEO})\n`);
  assert.equal(split.markdown, "");
  assert.deepEqual(
    split.segments.map((segment) => segment.type),
    ["media"],
  );
  assert.equal(split.visuals.length, 2);
});

test("plain text yields nothing", () => {
  assert.deepEqual(extractItems("no links here, just a [bracket] and (parens)."), []);
  assert.deepEqual(splitMessageMedia("hello").segments, [{ type: "markdown", text: "hello" }]);
});

test("parseTarget and httpsOrigin", () => {
  assert.equal(parseTarget("/tmp/a.png", false), null);
  assert.equal(parseTarget("~/notes/a.md#L4", true)?.key, "file://~/notes/a.md");
  assert.equal(parseTarget("file://remote-host/tmp/a.png", true), null);
  assert.equal(httpsOrigin(VIDEO), "https://media.example.com");
  assert.equal(httpsOrigin("https://Example.com:8443/a.mp4"), "https://example.com:8443");
  assert.equal(httpsOrigin("http://example.com/a.mp4"), null);
});

test("video frame html escapes the url", () => {
  const html = videoFrameHtml('https://example.com/a.mp4?x="><script>alert(1)</script>&y=1');
  assert.ok(html.includes("<video"));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&quot;&gt;&lt;script&gt;"));
  assert.ok(html.includes("&amp;y=1"));
});
