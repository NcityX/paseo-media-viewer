import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryGroups, viewerGroup, extractItems, httpsOrigin, parseTarget, splitMessageMedia } from "../shared/extract";
import { audioFrameHtml, videoFrameHtml } from "../shared/video-html";

// Typical Markdown output lines from a Tailscale media sharing helper.
const PHOTO = "https://media.example.test/m/20261211/alice%20idle.png";
const VIDEO = "https://media.example.test/m/20261211/boss-intro.mp4";

test("markdown image from a shared HTTPS URL is a photo", () => {
  const [item, ...rest] = extractItems(`Here is the take:\n\n![alice idle](${PHOTO})\n`);
  assert.equal(rest.length, 0);
  assert.equal(item?.category, "image");
  assert.equal(item?.target, PHOTO);
  assert.equal(item?.title, "alice idle");
  assert.equal(item?.fileName, "alice idle.png");
  assert.equal(item?.host, "media.example.test");
  assert.equal(item?.local, false);
});

test("shared HTTPS video is a video in image, link and bare form", () => {
  for (const text of [`![boss-intro](${VIDEO})`, `[clip](${VIDEO})`, `watch ${VIDEO} now`]) {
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
  assert.deepEqual(split.visuals.map(item => item.fileName), ["real.png"]);
  assert.ok(split.markdown.includes("in-fence.png"));
  assert.ok(split.markdown.includes("`https://example.com/inline.png`"));
  assert.ok(!split.markdown.includes("https://example.com/real.png"));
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

test("inline media loses its external links and becomes cards below the prose", () => {
  const split = splitMessageMedia(`Compare ![a](${PHOTO}) with the [clip](${VIDEO}) please.`);
  assert.deepEqual(split.visuals.map(item => item.category), ["image", "video"]);
  assert.deepEqual(split.chips, []);
  assert.equal(split.markdown, "Compare **a** with the **clip** please.");
  assert.deepEqual(split.segments.map(s => s.type), ["markdown", "media"]);
});

test("bullets, labeled clips, numbered photos and quoted audio share one card block", () => {
  const root = "https://host.ts.net/m/20261227";
  const split = splitMessageMedia([
    `- [Scene preview with audio (17.2s)](${root}/v10.mp4)`,
    `- **Take A (6.0s muted)**: [Part A](${root}/partA.mp4)`,
    `- **Combined mix**: [full.mp4](${root}/full.mp4)`,
    `1. ![still](${root}/a.png)`,
    `> [audio](${root}/a.mp3)`,
    `2) Original: ${root}/b.mp4`,
  ].join("\n"));
  assert.equal(split.markdown, "");
  assert.equal(split.segments.length, 1);
  assert.deepEqual(split.visuals.map(i => i.title), [
    "Scene preview with audio (17.2s)", "Take A (6.0s muted): Part A", "Combined mix", "still", "audio", "Original",
  ]);
  assert.deepEqual(split.chips, []);
});

test("two 2K PNGs keep the prose and both actionable cards", () => {
  const root = "https://host.ts.net/m/20261227";
  const split = splitMessageMedia(`- High-res originals: [Lobby 2D](${root}/lobby.png) · [Street 2D](${root}/street.png)`);
  assert.equal(split.markdown, "- High-res originals: **Lobby 2D** · **Street 2D**");
  assert.deepEqual(split.visuals.map(i => i.fileName), ["lobby.png", "street.png"]);
  assert.deepEqual(split.segments.map(s => s.type), ["markdown", "media"]);
});

test("bare and angle URLs are removed even on repeat, with web links and code intact", () => {
  const code = "`https://example.test/code.wav`";
  const web = "[site](https://example.test/page)";
  const split = splitMessageMedia(`${web} ${VIDEO}, <${VIDEO}> ${code} and https://example.test/a.mp3.`);
  assert.equal(split.markdown, `${web} **boss-intro.mp4**, **boss-intro.mp4** ${code} and **a.mp3**.`);
  assert.deepEqual(split.chips.map(i => i.category), ["link"]);
  assert.equal(split.visuals.length, 2);
  assert.equal(splitMessageMedia(code + " " + VIDEO).markdown, code + " **boss-intro.mp4**");
});

test("adjacent inline media lines share one grouped card block", () => {
  const split = splitMessageMedia([`See ${PHOTO} here.`, `Then ${VIDEO} here.`, "Next."].join("\n"));
  assert.deepEqual(split.segments.map(s => s.type), ["markdown", "media", "markdown"]);
  assert.deepEqual(categoryGroups(split.visuals).map(g => g.category), ["image", "video"]);
  assert.doesNotMatch(split.markdown, /https:/);
});

test("viewer category switching keeps chronological order and selects the first item of each group", () => {
  const items = extractItems(`${VIDEO} ${PHOTO} https://example.test/a.mp3 https://example.test/b.mp4 https://example.test/a.pdf https://example.test`);
  const groups = categoryGroups(items);
  assert.deepEqual(groups.map(g => g.category), ["image", "video", "audio", "document", "link"]);
  assert.deepEqual(groups.map(g => g.items[0].id), [1, 0, 2, 4, 5].map(i => items[i].id));
  assert.deepEqual(groups[1].items, [items[0], items[3]]);
  assert.equal(viewerGroup(groups, items[3].id, "image"), groups[1]);
  assert.equal(viewerGroup(groups, groups[2].items[0].id, "video"), groups[2]);
  assert.equal(viewerGroup(groups, "removed", "audio"), groups[2]);
  assert.equal(viewerGroup([], "removed", "image"), undefined);
  assert.deepEqual(categoryGroups([]), []);
});

test("audio extensions and escaping of both frame inputs", () => {
  for (const ext of ["mp3", "WAV", "m4a", "ogg", "flac", "aac", "opus"]) {
    assert.equal(extractItems("https://example.test/audio." + ext + "?v=1")[0].category, "audio");
  }
  const html = audioFrameHtml('https://example.test/a.mp3?x=">&', "</p><script>alert(1)</script>");
  assert.match(html, /<audio controls playsinline preload="metadata"/);
  assert.match(html, /&quot;&gt;&amp;/);
  assert.match(html, /&lt;script&gt;alert/);
  assert.doesNotMatch(html, /<script>alert/);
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
  assert.equal(httpsOrigin(VIDEO), "https://media.example.test");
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

test("indented code fences inside lists are preserved untouched", () => {
  const text = [
    "10. Download with curl:",
    "    ```sh",
    `    curl -O ${VIDEO}`,
    "    ```",
  ].join("\n");
  assert.deepEqual(extractItems(text), []);
  const split = splitMessageMedia(text);
  assert.equal(split.visuals.length, 0);
  assert.ok(split.markdown.includes(VIDEO));
});

test("labeled prefix and markdown tables stay intact", () => {
  const labeled = splitMessageMedia(`- 로비 배경: [최종본](${PHOTO})`);
  assert.equal(labeled.visuals[0]?.title, "로비 배경: 최종본");
  const table = splitMessageMedia([
    "| 항목 | 결과 |",
    "| --- | --- |",
    `| 1 | [시트](${PHOTO}) |`,
    "| 2 | 텍스트만 |",
  ].join("\n"));
  assert.deepEqual(table.segments.map((s) => s.type), ["markdown", "media"]);
  assert.ok(table.markdown.includes("| 2 | 텍스트만 |"));
  assert.doesNotMatch(table.markdown, /https:/);
});
