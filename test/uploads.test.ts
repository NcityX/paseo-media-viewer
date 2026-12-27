import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractItems,
  isOffloadImage,
  messageMediaItems,
  normalizeUploadedImages,
  splitMessageMedia,
  splitUserMessage,
  uploadedImageItems,
} from "../shared/extract";

// Synthetic shape of `user_message.images` in Paseo.
const UPLOAD = {
  id: "upload_00000000-0000-0000-0000-000000000001",
  fileName: "sample-upload.jpg",
  mimeType: "image/jpeg",
  size: 123456,
  path: "/Users/example/.paseo/uploads/upload_00000000-0000-0000-0000-000000000001/sample-upload.jpg",
};
const OFFLOAD = "/Users/example/.paseo/media-offload/20261217/141151-1a2b3c4d.jpg";
// Format written by an offload-capable provider plugin.
const NOTE = `[User attached image saved locally (0 inline bytes sent): ${OFFLOAD} | 1080x2400 | 2.6 MB | image/jpeg. Call the safe-media MCP tool inspect_image with this path when you need to view it.]`;

test("path upload becomes a local photo keyed by its file path", () => {
  const [item, ...rest] = uploadedImageItems([UPLOAD], "Please soften the edges here");
  assert.equal(rest.length, 0);
  assert.equal(item?.category, "image");
  assert.equal(item?.local, true);
  assert.equal(item?.target, UPLOAD.path);
  assert.equal(item?.key, `file://${UPLOAD.path}`);
  assert.equal(item?.title, "sample-upload.jpg");
  assert.equal(item?.fileName, "sample-upload.jpg");
  assert.equal(item?.ext, "jpg");
  assert.equal(item?.context, "Please soften the edges here");
});

test("url and inline data uploads are photos too", () => {
  const [url] = uploadedImageItems([{ id: "u1", mimeType: "image/png", url: "https://example.com/a/b.png" }]);
  assert.equal(url?.local, false);
  assert.equal(url?.target, "https://example.com/a/b.png");
  assert.equal(url?.host, "example.com");

  const [raw] = uploadedImageItems([{ id: "u2", mimeType: "image/png", data: "iVBORw0KGgo=", fileName: "shot.png" }]);
  assert.equal(raw?.target, "data:image/png;base64,iVBORw0KGgo=");
  assert.equal(raw?.local, false);
  assert.equal(raw?.key, "upload:u2");
  assert.equal(raw?.title, "shot.png");

  const [full] = uploadedImageItems([{ data: "data:image/webp;base64,UklGRg==" }]);
  assert.equal(full?.target, "data:image/webp;base64,UklGRg==");
  assert.equal(full?.title, "Attached photo");
});

test("unusable or non-image uploads are skipped", () => {
  const items = uploadedImageItems([
    null,
    "x",
    {},
    { mimeType: "application/pdf", path: "/tmp/a.pdf" },
    { data: "data:text/html;base64,PGgxPg==" },
    { data: "not base64 !!", mimeType: "image/png" },
    { url: "javascript:alert(1)", mimeType: "image/png" },
    { path: "relative/a.png", mimeType: "image/png" },
  ]);
  assert.deepEqual(items, []);
  assert.deepEqual(normalizeUploadedImages(undefined), []);
  assert.deepEqual(normalizeUploadedImages([{ path: 3, id: "a", extra: true }]), [{ id: "a" }]);
});

test("uploads come first, text keeps its prose and links", () => {
  const text = "이거 봐\n\nhttps://example.com/page 참고";
  const split = splitUserMessage(text, [UPLOAD]);
  assert.equal(split.segments[0]?.type, "media");
  assert.deepEqual(
    split.segments.map((segment) => segment.type),
    ["media", "markdown"],
  );
  assert.equal(split.items.length, 2);
  assert.equal(split.items[0]?.target, UPLOAD.path);
  assert.equal(split.items[1]?.category, "link");
  assert.equal(split.visuals.length, 1);
  assert.equal(split.chips.length, 1);
  assert.match(split.markdown, /이거 봐/);
});

test("an upload also written in the text shows once", () => {
  for (const text of [`![사진](${UPLOAD.path})`, `see file://${UPLOAD.path}`]) {
    const split = splitUserMessage(text, [UPLOAD]);
    assert.equal(split.items.length, 1, text);
    assert.equal(split.items[0]?.target, UPLOAD.path, text);
    const placed = split.segments.flatMap((segment) => (segment.type === "media" ? segment.items : []));
    assert.equal(placed.length, 1, text);
    assert.equal(split.chips.length, 0, text);
  }
});

test("offload copies of the attachments are dropped next to native uploads", () => {
  const split = splitUserMessage(`이 사진 봐줘\n${NOTE}`, [UPLOAD]);
  assert.deepEqual(
    split.items.map((item) => item.target),
    [UPLOAD.path],
  );
  assert.equal(split.chips.length, 0);
  assert.doesNotMatch(split.markdown, /saved locally/);
  assert.match(split.markdown, /이 사진 봐줘/);
});

test("an offload path pasted outside a note stays next to a new upload", () => {
  const split = splitUserMessage(`예전 사진: ${OFFLOAD}`, [UPLOAD]);
  assert.deepEqual(
    split.items.map((item) => item.target),
    [UPLOAD.path, OFFLOAD],
  );
});

test("two notes on one line are both replaced by cards", () => {
  const other = "/Users/example/.paseo/media-offload/20261217/141152-deadbeef.png";
  const split = splitMessageMedia(`${NOTE} [User attached image saved locally: ${other} | 10x10]`);
  assert.equal(split.visuals.length, 2);
  assert.equal(split.noted.length, 2);
  assert.doesNotMatch(split.markdown, /saved locally/);
});

test("uploads the daemon cannot serve are not taken, so the native row stays", () => {
  const base = { id: "u", mimeType: "image/jpeg" };
  for (const image of [
    { ...base, mimeType: "image/heic", path: "/Users/x/.paseo/uploads/u/IMG_1.HEIC" },
    { ...base, path: "/Users/x/.paseo/uploads/u/blob" },
    { ...base, path: "/Users/x/.paseo/uploads/u/big.jpg", size: 25 * 1024 * 1024 },
    { ...base, path: "/Users/x/.paseo/uploads/u/client_secret.jpg" },
    { ...base, path: "/Users/x/.ssh/photo.jpg" },
  ]) {
    assert.deepEqual(uploadedImageItems([image]), [], image.path);
  }
  assert.equal(uploadedImageItems([{ ...base, path: "/Users/x/.paseo/uploads/u/ok.jpg", size: 15 * 1024 * 1024 }]).length, 1);
});

test("more offload photos than uploads are all kept", () => {
  const other = "/Users/example/.paseo/media-offload/20261217/141152-deadbeef.png";
  const split = splitUserMessage(`${NOTE}\n[User attached image saved locally: ${other} | 10x10]`, [UPLOAD]);
  assert.equal(split.items.length, 3);
});

test("without images the row and the server list agree with extractItems", () => {
  const text = `![a](https://example.com/a.png)\n${NOTE}`;
  assert.deepEqual(messageMediaItems(text), extractItems(text));
  assert.deepEqual(messageMediaItems(text, []), extractItems(text));
  assert.deepEqual(splitUserMessage(text, undefined), splitMessageMedia(text));
  assert.deepEqual(
    messageMediaItems(text, [UPLOAD]).map((item) => item.id),
    splitUserMessage(text, [UPLOAD]).items.map((item) => item.id),
  );
});

test("offload note line becomes one standalone photo", () => {
  const split = splitMessageMedia(`사진 첨부\n${NOTE}\n끝`);
  assert.equal(split.items.length, 1);
  const [item] = split.items;
  assert.equal(item?.target, OFFLOAD);
  assert.equal(item?.local, true);
  assert.equal(item?.category, "image");
  assert.equal(isOffloadImage(item!), true);
  assert.deepEqual(
    split.segments.map((segment) => segment.type),
    ["markdown", "media", "markdown"],
  );
  assert.equal(split.visuals.length, 1);
  assert.equal(split.chips.length, 0);
  assert.doesNotMatch(split.markdown, /saved locally/);
});

test("offload paths in markdown, file:// and plain form are photos", () => {
  const cases: Array<[string, string]> = [
    [`![shot](${OFFLOAD})`, OFFLOAD],
    [`file://${OFFLOAD}`, `file://${OFFLOAD}`],
    [`saved at ${OFFLOAD}.`, OFFLOAD],
    [`(${OFFLOAD})`, OFFLOAD],
    ["~/.paseo/media-offload/20261217/141151-1a2b3c4d.png", "~/.paseo/media-offload/20261217/141151-1a2b3c4d.png"],
    [`path=${OFFLOAD}, done`, OFFLOAD],
  ];
  for (const [text, target] of cases) {
    const items = extractItems(text);
    assert.equal(items.length, 1, text);
    assert.equal(items[0]?.category, "image", text);
    assert.equal(items[0]?.target, target, text);
    assert.equal(items[0]?.local, true, text);
    assert.equal(isOffloadImage(items[0]!), true, text);
  }
});

test("offload paths in code, non-image offload files and other plain paths are ignored", () => {
  for (const text of [
    `\`${OFFLOAD}\``,
    `\`\`\`\n${NOTE}\n\`\`\``,
    "/Users/example/.paseo/media-offload/20261217/notes.txt",
    "/Users/example/.paseo/media-offload/20261217/.env",
    "/Users/example/Pictures/plain.png",
    "/Users/example/.paseo/uploads/x/1.png",
    "foo/.paseo/media-offload/a.png",
  ]) {
    assert.deepEqual(extractItems(text), [], text);
  }
});

test("a markdown image of an offload path is one item, not two", () => {
  const items = extractItems(`![a](${OFFLOAD}) and again ${OFFLOAD}`);
  assert.equal(items.length, 1);
});
