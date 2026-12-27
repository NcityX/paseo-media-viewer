import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { tailscaleSettings, isTailscaleActive, normalizeBaseUrl } from "../shared/settings";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { listMedia } from "../server/list";
import { publishMarkdown, publishMedia, stdioSource } from "../server/publish";
import { context } from "./context";
import { resolveMedia } from "../server/files";
import { missingLinks, registerEnforcement } from "../server/enforce";

const baseUrl = "https://media.example.test/m";
const defaults = tailscaleSettings.schema.parse({});
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
async function setup(t: TestContext) {
  const root = await mkdtemp(path.resolve("test/.sharing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const publishDir = path.join(root, "public");
  const settings = { ...defaults, enabled: true, baseUrl, publishDir };
  async function file(name: string) {
    const f = path.join(root, name);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, png);
    return f;
  }
  return { root, publishDir, settings, file, image: await file("image.png") };
}

test("host defaults, HTTPS validation and retention range", () => {
  assert.deepEqual(defaults, {
    enabled: false,
    baseUrl: "",
    publishDir: "~/Public/paseo-media",
    keepDays: 2,
    injectSafeMedia: true,
    enforceTailscaleLinks: true,
  });
  assert.equal(normalizeBaseUrl(baseUrl + "///"), baseUrl);
  for (const url of [
    "http://example.test",
    "https://",
    "https:///a",
    baseUrl + "?",
    baseUrl + "#x",
    "https://user@example.test",
    baseUrl + " ",
    "https://example.test:99999",
  ]) {
    assert.equal(isTailscaleActive({ enabled: true, baseUrl: url }), false, url);
  }
  for (const keepDays of [0, 31, 1.5]) assert.throws(() => tailscaleSettings.schema.parse({ keepDays }));
});

test("publication reuses identical content, protects collisions and prunes only old date folders", async (t) => {
  const { file, settings, publishDir } = await setup(t);
  const first = await file("a/my image.png");
  const other = await file("b/my image.png");
  await writeFile(other, "new");
  await file("public/20000101/expired.png");
  await file("public/keep/ok.png");
  await symlink(path.dirname(first), path.join(publishDir, "20000102"));
  const url = await publishMedia(first, settings);
  assert.match(url, /\/\d{8}\/my%20image.png$/);
  assert.equal(await publishMedia(first, settings), url);
  assert.match(await publishMedia(other, settings), /\/\d{6}-my%20image.png$/);
  assert.deepEqual(await readFile(path.join(publishDir, decodeURIComponent(url.slice(baseUrl.length)))), png);
  assert.deepEqual(
    (await readdir(publishDir)).sort().filter((x) => !/^20[2-9]/.test(x)),
    ["20000102", "keep"],
  );
});

test("denies sensitive aliases, directories, hard links, private storage and symlink destinations", async (t) => {
  const { file, settings, root, image } = await setup(t);
  for (const name of [
    ".ssh",
    "passwords",
    "accessToken",
    "credentials",
    ".env",
    ".paseo/uploads",
    ".paseo/paseo-attachments",
    ".paseo/desktop-attachments",
    ".paseo/media-offload",
    ".paseo/reply-offload",
  ]) {
    const f = await file(name + "/x.png");
    const alias = path.join(root, "alias-" + (await readdir(root)).length + ".png");
    await symlink(f, alias);
    await assert.rejects(publishMedia(f, settings));
    await assert.rejects(publishMedia(alias, settings));
  }
  await assert.rejects(publishMedia(root, settings));
  await symlink(path.join(root, ".paseo/uploads"), settings.publishDir);
  await assert.rejects(publishMedia(image, settings));
  await rm(settings.publishDir);
  await link(image, path.join(root, "other.png"));
  await assert.rejects(publishMedia(image, settings));
  assert.ok(!existsSync(settings.publishDir));
});

test("sharing cannot authorize an unlisted file, a different agent or an outside path", async t => {
  const { settings, image, root, publishDir } = await setup(t);
  const input = { agentId: "chat", target: image, category: "image" as const };
  const listed = context(root, image);
  assert.equal((await resolveMedia(input, settings, context(root))).ok, false);
  assert.equal((await resolveMedia({ ...input, agentId: "other" }, settings, listed)).ok, false);
  assert.equal((await resolveMedia(input, settings, context(path.join(root, "sub"), image))).ok, false);
  assert.equal(existsSync(publishDir), false);
});

test("resolve handles OFF, HTTPS, large images, private aliases and local video", async (t) => {
  const { file, settings, image, root } = await setup(t);
  const video = await file("movie.mp4");
  const home = process.env.HOME;
  process.env.HOME = root;
  t.after(() => {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  });
  const resolve = (target: string, category: "image" | "video" = "image", s = settings) =>
    resolveMedia({ target, category, agentId: "chat" }, s, context(root, target));
  const local = await resolve(image, "image", defaults);
  assert.ok(local.ok && local.mode === "data");
  const designToken = await file("design-tokens/button.png");
  const designLocal = await resolve(designToken, "image", defaults);
  assert.equal(designLocal.ok, false, "token paths remain blocked");
  assert.equal((await resolve(video, "video", defaults)).ok, false);
  assert.equal((await resolve(video)).ok, false);
  const prev = process.env.PASEO_AGY_MEDIA_OFFLOAD_DIR;
  process.env.PASEO_AGY_MEDIA_OFFLOAD_DIR = path.join(root, "private");
  t.after(() => {
    if (prev === undefined) delete process.env.PASEO_AGY_MEDIA_OFFLOAD_DIR;
    else process.env.PASEO_AGY_MEDIA_OFFLOAD_DIR = prev;
  });
  const alias = path.join(root, "alias.png");
  await symlink(await file("private/photo.png"), alias);
  assert.equal((await resolve(alias)).ok, false);
  await assert.rejects(publishMedia(alias, settings));
  for (const f of [await file("private/photo.png"), await file(".paseo/uploads/a.png"), await file(".paseo/media-offload/a.png")]) {
    const result = await resolve(f);
    assert.ok(result.ok && result.mode === "data" && result.dataUrl.startsWith("data:image/png;"));
    await assert.rejects(publishMedia(f, settings));
  }
  assert.equal((await resolve(await file("private/movie.mp4"), "video")).ok, false);
  assert.ok(!existsSync(settings.publishDir));
  await truncate(image, 21 * 1024 * 1024);
  for (const result of [await resolve(image), await resolve(video, "video")]) {
    assert.ok(result.ok && result.mode === "url" && result.url.startsWith(baseUrl + "/"));
  }
});

test("serialized stdio MCP responds with JPEG, Markdown, and denials using host settings", async (t) => {
  const { root, image, file, settings } = await setup(t);
  const script = path.join(root, "stdio.mjs");
  const config = path.join(root, "settings.json");
  await writeFile(script, stdioSource());
  await writeFile(config, JSON.stringify({ version: 1, values: settings }));
  const big = await file("large.png");
  await truncate(big, 51 * 1024 * 1024);
  const call = (name: string, path: string) => ({
    method: "tools/call",
    params: { name, arguments: { path } },
  });
  const requests = [
    { method: "initialize" },
    { method: "tools/list" },
    call("inspect_image", image),
    call("publish_media_url", image),
    call("publish_media_url", await file(".paseo/uploads/private.png")),
    call("inspect_image", await file(".ssh/photo.png")),
    call("inspect_image", big),
  ];
  const run = () => {
    const proc = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 20000,
      env: { ...process.env, PASEO_MEDIA_SETTINGS_PATH: config, TMPDIR: root },
      input: requests.map((r, id) => JSON.stringify({ jsonrpc: "2.0", id, ...r })).join("\n") + "\n",
    });
    assert.equal(proc.status, 0, proc.stderr);
    return proc.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).result);
  };
  const results = run();
  assert.equal(results[0].serverInfo.name, "safe-media");
  assert.equal(results[1].tools.length, 2);
  const preview = results[2].content[0];
  assert.equal(preview.mimeType, "image/jpeg", preview.text);
  assert.ok(Buffer.from(preview.data, "base64").length <= 250 * 1024);
  assert.ok(results[3].content[0].text.includes(baseUrl));
  for (const i of [4, 5, 6]) assert.equal(results[i].isError, true);
  await writeFile(config, JSON.stringify({ version: 1, values: defaults }));
  assert.equal(run()[3].isError, true);
});

function harness(t: TestContext) {
  let settings = { ...defaults, enabled: true, baseUrl };
  const hooks: Record<string, Function> = {};
  const dispose = registerEnforcement(
    {
      addHook(name: string, cb: Function) {
        hooks[name] = cb;
        return () => delete hooks[name];
      },
    } as unknown as PluginServerContext,
    async () => settings,
  );
  t.after(dispose);
  return {
    dispose,
    settings,
    open: (extra = {}) =>
      hooks["agent.open.before"]({
        request: {
          purpose: "interactive",
          tools: [],
          mcpServers: { "antigravity-local": {} },
          ...extra,
        },
      }),
    after: hooks["agent.turn.after"],
  };
}

test("open injects private temp MCP, preserves existing servers and falls back to tools", async (t) => {
  const { open, settings, dispose } = harness(t);
  const result = await open();
  assert.ok(result.mcpServers["antigravity-local"]);
  const script = result.mcpServers["safe-media"].args[0];
  assert.equal(statSync(script).mode & 0o777, 0o600);
  assert.equal(result.appendSystemPrompt.length, 1);
  assert.equal(
    (await open({ mcpServers: { "safe-media": { command: "keep" } } })).mcpServers["safe-media"].command,
    "keep",
  );
  const native = await open({ capabilities: { mcpServers: false, tools: true, appendSystemPrompt: false } });
  assert.equal(native.tools[0].name, "publish_media_url");
  assert.equal(native.appendSystemPrompt, undefined);
  assert.equal((await open({ labels: { "paseo.parent-agent-id": "parent" } })).appendSystemPrompt, undefined);
  assert.equal((await open({ background: true })).appendSystemPrompt, undefined);
  assert.equal(await open({ purpose: "history" }), undefined);
  settings.injectSafeMedia = false;
  assert.equal((await open()).mcpServers["safe-media"], undefined);
  settings.enabled = false;
  assert.equal(await open(), undefined);
  dispose();
  assert.ok(!existsSync(script));
});

test("detects markdown and bare paths, skips code, private and matched URLs", async (t) => {
  const { image, file } = await setup(t);
  const privateFile = await file(".paseo/uploads/private.png");
  const spaced = await file("a b.png");
  assert.equal((await missingLinks("![photo](file://" + encodeURI(spaced) + ")", baseUrl)).length, 1);
  assert.deepEqual(
    await missingLinks("![photo](" + image + ") " + baseUrl + "/20260101/123456-image.png", baseUrl),
    [],
  );
  assert.deepEqual(
    await missingLinks(privateFile + " \x60" + image + "\x60\n~~~\n" + image + "\n~~~", baseUrl),
    [],
  );
  assert.equal((await missingLinks(image + " https://other.example/image.png", baseUrl)).length, 1);
});

test("turn hook filters by role, turn, agent, outcome and settings, dedupes and skips correction turns", async (t) => {
  const { image } = await setup(t);
  const { after, settings } = harness(t);
  const sent: string[] = [];
  const entries = [
    { turnId: "old", item: { type: "assistant_message", text: image } },
    { turnId: "t", item: { type: "user_message", text: image } },
  ];
  const ref = {
    timeline: { refetch: async () => ({ entries }) },
    send: async (text: string) => sent.push(text),
  };
  const run = (agent = {}, kind = "completed") =>
    after(
      { agent: { id: "a", ...agent }, turnId: "t", outcome: { kind } },
      { paseo: { agents: { ref: () => ref } } },
    );
  await run();
  entries.push({ turnId: "t", item: { type: "assistant_message", text: image } });
  for (const agent of [
    { parentAgentId: "a" },
    { background: true },
    { provider: "grok-bot" },
    { provider: "muse-bot" },
  ])
    await run(agent);
  await run({}, "failed");
  settings.enforceTailscaleLinks = false;
  await run();
  settings.enforceTailscaleLinks = true;
  assert.equal(sent.length, 0);
  await Promise.all([run(), run()]);
  assert.equal(sent.length, 1);
  await run({ id: "b" });
  assert.equal(sent.length, 2);
  entries[1].item.text = sent[0];
  await run({ id: "c" });
  assert.equal(sent.length, 2);
  // If a CLI Stop hook already rewrote the final reply inside the same turn, do not double-prompt.
  entries[1].item.text = "user prompt";
  entries.push({ turnId: "t", item: { type: "assistant_message", text: "Fixed cleanly with no raw path." } });
  await run({ id: "d" });
  assert.equal(sent.length, 2);
});

test("a symlink replacing today's output directory cannot receive a publication", async (t) => {
  const { settings, image, root, publishDir } = await setup(t);
  const url = await publishMedia(image, settings);
  const day = path.join(publishDir, url.split("/").at(-2)!);
  await rm(day, { recursive: true });
  const other = path.join(root, "other");
  await mkdir(other);
  await symlink(other, day);
  await assert.rejects(publishMedia(image, settings));
  assert.deepEqual(await readdir(other), []);
});

test("audio publishes as a plain Markdown link and resolves only with sharing enabled", async t => {
  const { settings, file, root } = await setup(t);
  for (const ext of ["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus"]) {
    const target = await file("sound." + ext);
    const url = await publishMedia(target, settings);
    assert.equal(await publishMarkdown(target, settings, "sound"), "[sound](" + url + ")");
    const input = { target, agentId: "chat", category: "audio" as const };
    assert.deepEqual(await resolveMedia(input, settings, context(root, target)), { ok: true, mode: "url", url });
    assert.equal((await resolveMedia(input, defaults, context(root, target))).ok, false);
    assert.equal((await resolveMedia({ ...input, category: "video" }, settings, context(root, target))).ok, false);
  }
  const target = await file(".paseo/uploads/private.mp3");
  assert.equal((await resolveMedia({ target, category: "audio", agentId: "chat" }, settings, context(root, target))).ok, false);
  const linked = await file("linked.mp3");
  await link(linked, path.join(root, "alias.mp3"));
  await assert.rejects(publishMedia(linked, settings));
});

function shared(settings: typeof defaults) {
  return listMedia({ scope: "shared" }, {} as PluginHandlerContext, async () => settings);
}

test("shared scope checks host settings before scanning and rejects unsafe roots", async t => {
  const { settings, file, root, publishDir } = await setup(t);
  await file("public/test.mp3");
  const off = await shared({ ...settings, enabled: false });
  assert.deepEqual(off.items, []);
  assert.match(off.error ?? "", /Enable it in settings/);
  const alias = path.join(root, "alias");
  await symlink(publishDir, alias);
  for (const dir of [alias, path.join(root, ".paseo/uploads"), path.join(root, "credentials")]) {
    if (dir !== alias) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "hidden.mp3"), png);
    }
    const result = await shared({ ...settings, publishDir: dir });
    assert.deepEqual(result.items, []);
    assert.ok(result.error);
  }
});

test("shared listing accepts direct and dated regular files only, escaping URL components", async t => {
  const { settings, file, publishDir, root } = await setup(t);
  const first = await file("public/20261227/노래 (1)#.mp3");
  await utimes(first, 100, 100);
  for (const name of ["photo.png", "20261227/clip.mp4", "notes.md", ".hidden.png",
    "20261227/.hidden.mp4", "20261227/nested/photo.jpg", "credentials.json", "token.png",
    "other/photo.png", ".stage-a/movie.mp4", "archive.zip"]) await file("public/" + name);
  const outside = await file("source/data.png");
  await symlink(outside, path.join(publishDir, "alias.png"));
  await symlink(path.join(root, "source"), path.join(publishDir, "20261228"));
  await link(outside, path.join(publishDir, "hardlink.png"));
  const { items, truncated, error } = await shared(settings);
  assert.equal(error, undefined);
  assert.equal(truncated, false);
  assert.deepEqual(items.map(i => i.category).sort(), ["audio", "document", "image", "video"]);
  assert.ok(items.every(i => !i.local));
  assert.equal(items[0].target, baseUrl + "/20261227/%EB%85%B8%EB%9E%98%20%281%29%23.mp3");
  assert.equal(items[0].agentTitle, "20261227");
  assert.equal(items[0].timestamp, new Date(100000).toISOString());
  assert.equal(items[0].context, png.length + " B");
  assert.equal(items[0].title, "노래 (1)#.mp3");
});

test("shared scope returns the 500 newest items in chronological order", async t => {
  const { settings, file } = await setup(t);
  for (let i = 501; i >= 0; i--) {
    const target = await file("public/" + i + ".wav");
    await utimes(target, i + 1, i + 1);
  }
  const result = await shared(settings);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.items.map(i => i.title), Array.from({ length: 500 }, (_, i) => (i + 2) + ".wav"));
});
