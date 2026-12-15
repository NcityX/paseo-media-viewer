import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { readDocument, readImageDataUrl } from "../server/files";
import { isSensitivePath } from "../server/paths";

function context(cwd: string, ...targets: string[]) {
  return { paseo: { agents: { ref: (id: string) => ({
    cwd, timeline: { refetch: async () => ({
      entries: id === "chat" ? targets.map(target => ({
        item: { type: "assistant_message", text: `[media](${target})` },
      })) : [],
    }) },
  }) } } } as unknown as PluginHandlerContext;
}

async function fixture(t: TestContext) {
  const base = await mkdtemp(path.resolve("preview-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, "chat");
  await mkdir(root);
  const doc = path.join(root, "note.md");
  const image = path.join(root, "photo.png");
  const outside = path.join(base, "private.png");
  for (const file of [doc, image, outside]) await writeFile(file, "sample");
  return { root, doc, image, outside };
}

test("unlisted files and a different agent cannot authorize either RPC", async t => {
  const { root, doc, image, outside } = await fixture(t);
  const ctx = context(root);
  for (const target of [outside, doc]) {
    assert.equal((await readDocument({ target, agentId: "chat" }, ctx)).ok, false);
  }
  assert.equal((await readImageDataUrl({ target: image, agentId: "chat" }, ctx)).ok, false);
  assert.equal((await readDocument({ target: doc, agentId: "other" }, context(root, doc))).ok, false);
});

test("even indexed references must stay inside the agent root", async t => {
  const { root, outside } = await fixture(t);
  const ctx = context(root, outside, "/etc/hosts");
  for (const target of [outside, "/etc/hosts"]) {
    assert.equal((await readDocument({ target, agentId: "chat" }, ctx)).ok, false);
  }
});

test("indexed symlinks cannot escape or disguise a sensitive directory", async t => {
  const { root, outside } = await fixture(t);
  const alias = path.join(root, "alias.png");
  await symlink(outside, alias);
  const hidden = path.join(root, ".ssh");
  await mkdir(hidden);
  await writeFile(path.join(hidden, "file.md"), "sample");
  await symlink(hidden, path.join(root, "public"));
  const target = path.join(root, "public/file.md");
  const ctx = context(root, alias, target);
  assert.equal((await readImageDataUrl({ target: alias, agentId: "chat" }, ctx)).ok, false);
  assert.equal((await readDocument({ target, agentId: "chat" }, ctx)).ok, false);
});

test("first chat click indexes documents and images without a prior list", async t => {
  const { root, doc, image } = await fixture(t);
  const ctx = context(root, doc, image);
  assert.equal((await readDocument({ target: doc, agentId: "chat" }, ctx)).content, "sample");
  assert.equal((await readImageDataUrl({ target: image, agentId: "chat" }, ctx)).dataUrl,
    "data:image/png;base64,c2FtcGxl");
});

test("generic credential directories and token files are blocked", () => {
  for (const p of [".config/gh/a", ".tool-accounts/a", ".tokens", "api-token.json", "credentials/a"]) {
    assert.equal(isSensitivePath(p), true, p);
  }
});

function network(t: TestContext, addresses: string[], redirect?: string, next?: string[]) {
  const calls: https.RequestOptions[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("unexpected"));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  t.mock.method(dns, "lookup", async () => (calls.length && next ? next : addresses).map(address => ({
    address, family: address.includes(":") ? 6 : 4,
  })));
  t.mock.method(https, "get", (options: https.RequestOptions, receive: Function) => {
    calls.push(options);
    const response = Object.assign(Readable.from([Buffer.alloc(300000, 97)]), {
      statusCode: redirect ? 302 : 200, headers: { location: redirect },
    });
    queueMicrotask(() => receive(response));
    return response;
  });
  return calls;
}

const remote = (target: string) => readDocument({ target, agentId: "chat" }, context(""));
const url = "https://docs.example/file.md";
const publicIp = "93.184.216.34";

test("non-HTTPS schemes and embedded credentials never connect", async t => {
  const calls = network(t, [publicIp]);
  for (const target of ["http://docs.example/a.md", "data:text/plain,a", "file://remote/a.md",
    "https://user:pass@docs.example/a.md"]) {
    assert.equal((await remote(target)).ok, false);
  }
  assert.equal(calls.length, 0);
});

test("one private or reserved DNS answer blocks the entire connection", async t => {
  const addresses = [publicIp, ""];
  const calls = network(t, addresses);
  for (const address of ["127.0.0.2", "169.254.169.254", "10.0.0.1", "172.31.1.1",
    "192.168.0.1", "100.64.0.1", "224.1.1.1", "0.0.0.0", "::1", "fc00::1", "fe80::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "ff02::1", "2001:db8::1"]) {
    addresses[1] = address;
    assert.equal((await remote(url)).ok, false, address);
  }
  assert.equal(calls.length, 0);
});

test("redirect to metadata stops after the pinned public request", async t => {
  const calls = network(t, [publicIp], "https://169.254.169.254/a.md");
  assert.equal((await remote(url)).ok, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].hostname, publicIp);
  assert.equal(calls[0].servername, "docs.example");
});

test("redirect loop stops at three hops", async t => {
  const calls = network(t, [publicIp], "/again.md");
  assert.equal((await remote(url)).ok, false);
  assert.equal(calls.length, 4);
});

test("public HTTPS response is capped while streaming", async t => {
  const calls = network(t, [publicIp]);
  const result = await remote(url);
  assert.equal(result.content?.length, 256 * 1024);
  assert.equal(result.truncated, true);
  assert.equal(calls.length, 1);
});

test("same-host redirect checks DNS again before connecting", async t => {
  const calls = network(t, [publicIp], "/again.md", ["10.0.0.1"]);
  assert.equal((await remote(url)).ok, false);
  assert.equal(calls.length, 1);
});

test("the shared deadline also stops a pending DNS lookup", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = network(t, [publicIp]);
  const preview = remote(url);
  t.mock.timers.tick(5001);
  assert.match((await preview).error ?? "", /too long/);
  assert.equal(calls.length, 0);
});
