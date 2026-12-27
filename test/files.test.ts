import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { context } from "./context";
import path from "node:path";
import { after, before, test } from "node:test";
import { readImageDataUrl as read, readDocument } from "../server/files";
import { isSensitivePath, localPathOf } from "../server/paths";

// A throwaway home, so the real ~/.paseo/media-offload is never touched.
let root = "";
let offload = "";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

const home = process.env.HOME;
function readImageDataUrl({ target }: { target: string }) {
  return read({ target, agentId: "chat" }, context(path.join(root, "workspace"), target));
}

before(async () => {
  root = await mkdtemp(path.resolve("test/.files-"));
  process.env.HOME = root;
  offload = path.join(root, ".paseo", "media-offload", "20261217");
  await mkdir(offload, { recursive: true });
  await mkdir(path.join(root, ".ssh"), { recursive: true });
  await writeFile(path.join(offload, "141151-1a2b3c4d.png"), PNG);
  await writeFile(path.join(root, ".env"), "TOKEN=x");
  await writeFile(path.join(root, "server.key"), "k");
  await writeFile(path.join(root, ".ssh", "photo.png"), PNG);
});

after(async () => {
  if (home === undefined) delete process.env.HOME;
  else process.env.HOME = home;
  if (root) await rm(root, { recursive: true, force: true });
});

test("an offload photo is read as a data URL from a path, file:// URL and ~/ path", async () => {
  const file = path.join(offload, "141151-1a2b3c4d.png");
  const expected = `data:image/png;base64,${PNG.toString("base64")}`;
  for (const target of [file, `file://${file}`]) {
    const result = await readImageDataUrl({ target });
    assert.equal(result.ok, true, `${target}: ${result.error}`);
    assert.equal(result.mimeType, "image/png");
    assert.equal(result.dataUrl, expected);
  }
  const previousHome = process.env.HOME;
  process.env.HOME = root;
  try {
    assert.equal(localPathOf("~/.paseo/media-offload/20261217/141151-1a2b3c4d.png"), file);
    const result = await readImageDataUrl({ target: "~/.paseo/media-offload/20261217/141151-1a2b3c4d.png" });
    assert.equal(result.ok, true, result.error);
  } finally {
    process.env.HOME = previousHome;
  }
});

test("a 15 MB phone photo is read and a file over 20 MB is refused", async () => {
  const big = path.join(offload, "phone.jpg");
  await writeFile(big, "");
  await truncate(big, 15 * 1024 * 1024);
  const ok = await readImageDataUrl({ target: big });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.mimeType, "image/jpeg");

  const huge = path.join(offload, "huge.jpg");
  await writeFile(huge, "");
  await truncate(huge, 20 * 1024 * 1024 + 1);
  const refused = await readImageDataUrl({ target: huge });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, "The image is larger than 20 MB.");
});

test("credentials, keys and .ssh are never read", async () => {
  for (const target of [
    path.join(root, ".env"),
    path.join(root, "server.key"),
    path.join(root, ".ssh", "photo.png"),
  ]) {
    const result = await readImageDataUrl({ target });
    assert.equal(result.ok, false, target);
    assert.equal(result.dataUrl, undefined, target);
  }
  for (const sensitive of [
    "/Users/x/.ssh/id_ed25519",
    "/Users/x/.env.local",
    "/Users/x/.paseo/media-offload/20261217/id_rsa.png",
    "/Users/x/.paseo/media-offload/20261217/client_secret.png",
    "/Users/x/.paseo/media-offload/20261217/vault.kdbx",
    "/Users/x/.paseo/local-credential/a.png",
  ]) {
    assert.equal(isSensitivePath(sensitive), true, sensitive);
  }
  assert.equal(isSensitivePath("/Users/x/.paseo/media-offload/20261217/141151-1a2b3c4d.png"), false);
  assert.equal(isSensitivePath("/Users/x/.paseo/uploads/upload_0001/sample.jpg"), false);
});

test("an offload symlink pointing at a secret is refused after realpath", async () => {
  const toEnv = path.join(offload, "link-env.png");
  const toKey = path.join(offload, "link-key.png");
  await symlink(path.join(root, ".env"), toEnv);
  await symlink(path.join(root, "server.key"), toKey);
  for (const target of [toEnv, toKey]) {
    const result = await readImageDataUrl({ target });
    assert.equal(result.ok, false, target);
    assert.equal(result.error, "This file is unavailable for preview.", target);
  }
});

test("non-image offload files and folders are refused", async () => {
  await writeFile(path.join(offload, "notes.txt"), "x");
  assert.equal((await readImageDataUrl({ target: path.join(offload, "notes.txt") })).ok, false);
  assert.equal((await readImageDataUrl({ target: offload })).ok, false);
  assert.equal((await readImageDataUrl({ target: path.join(offload, "missing.png") })).error, "This file is unavailable for preview.");
});

test("only indexed image previews may use private attachments even under cwd", async () => {
  const target = path.join(offload, "141151-1a2b3c4d.png");
  const input = { target, agentId: "chat" };
  assert.equal((await read(input, context(root))).ok, false);
  assert.equal((await readDocument(input, context(root, target))).ok, false);
});
