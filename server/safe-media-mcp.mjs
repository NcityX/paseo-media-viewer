// Paseo evaluates an in-memory CJS bundle with no plugin directory. Keep this
// function self-contained so its source can also run as a standalone ESM file.
export async function runSafeMedia(load, library = false) {
  const { execFile } = await load("node:child_process");
  const { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } =
    await load("node:fs/promises");
  const { homedir, tmpdir } = await load("node:os");
  const { default: path } = await load("node:path");
  const { createInterface } = await load("node:readline");
  const { promisify } = await load("node:util");

  const run = promisify(execFile);
  const options = { timeout: 20000, maxBuffer: 1024 * 1024 };
  const ceiling = 250 * 1024;
  const text = (value) => ({ type: "text", text: value });
  const schema = (properties) => ({
    type: "object",
    required: ["path"],
    additionalProperties: false,
    properties: { path: { type: "string" }, ...properties },
  });
  const tools = [
    {
      name: "inspect_image",
      description: "View a compact JPEG preview of a local image. Prefer this over read_file for images.",
      inputSchema: schema({
        maxDim: { type: "number", default: 1024 },
        quality: { type: "number", default: 75 },
      }),
    },
    {
      name: "publish_media_url",
      description:
        "Publish an approved local media file and return Markdown. Never publish user attachments.",
      inputSchema: schema({ label: { type: "string" } }),
    },
  ];

  // Kept inside the serialized entry so both processes use the same checks.
  const sensitive =
    /(?:^|[\\/])(?:\.env[^/]*|\.config[\\/]gh|[^/]*-accounts|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|\.agy-accounts|keychains|id_(?:rsa|ed25519|ecdsa|dsa)[^/]*|[^/]*(?:secret|credential|password|token)[^/]*|[^/]*\.(?:pem|key|p12|pfx|kdbx|jks|keystore|ppk))(?:[\\/]|$)/i;
  const expand = (value) => (value.startsWith("~/") ? path.join(homedir(), value.slice(2)) : value);
  const normalize = (value) => path.resolve(value).normalize("NFC").toLowerCase();
  async function privatePath(input) {
    const file = normalize(expand(input));
    if (/\/\.paseo\/(media-offload|uploads|paseo-attachments|desktop-attachments|reply-offload)(\/|$)/.test(file)) return true;
    const roots = ["media-offload", "uploads", "paseo-attachments", "desktop-attachments", "reply-offload"].map((name) =>
      path.join(homedir(), ".paseo", name),
    );
    if (process.env.PASEO_AGY_MEDIA_OFFLOAD_DIR) roots.push(expand(process.env.PASEO_AGY_MEDIA_OFFLOAD_DIR));
    for (const root of roots) {
      const canonical = await realpath(root).catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return root;
      });
      for (const dir of [normalize(root), normalize(canonical)]) {
        if (file === dir || file.startsWith(dir + "/")) return true;
      }
    }
    return false;
  }

  async function checkedPath(input, publishing) {
    if (typeof input !== "string" || !path.isAbsolute(expand(input))) throw Error("Absolute path required");
    const candidate = expand(input);
    const file = await realpath(candidate);
    if (sensitive.test(input) || sensitive.test(file)) throw Error("Sensitive path denied");
    const info = await stat(file);
    if (!info.isFile()) throw Error("Regular file required");
    if (publishing) {
      if (info.nlink !== 1) throw Error("Single-link regular file required");
      if ((await privatePath(candidate)) || (await privatePath(file)))
        throw Error("Private media denied");
    }
    if (!publishing && info.size > 50 * 1024 * 1024) throw Error("Image exceeds 50 MiB");
    return { file, size: info.size };
  }

  const pad = (n) => String(n).padStart(2, "0");
  const stamp = (d) => String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate());
  async function publish(input, { enabled, baseUrl, publishDir = "~/Public/paseo-media", keepDays = 2 }, expected) {
    if (
      enabled !== true ||
      typeof baseUrl !== "string" ||
      !/^https:\/\/[^/?#]+/i.test(baseUrl) ||
      /[\s?#\\\x00-\x1f]/.test(baseUrl)
    )
      throw Error("Sharing disabled or invalid HTTPS URL");
    const base = new URL(baseUrl);
    if (base.username || base.password || !base.hostname) throw Error("Invalid HTTPS URL");
    const { file } = await checkedPath(input, true);
    const source = await stat(file);
    if (expected && (file !== input || source.dev !== expected.dev || source.ino !== expected.ino))
      throw Error("File changed before publication");
    const name = path.basename(file);
    if (!/\.(png|jpe?g|webp|gif|avif|bmp|mp4|mov|webm|m4v|mkv|mp3|wav|m4a|ogg|flac|aac|opus)$/i.test(name))
      throw Error("Unsupported media");
    const root = expand(publishDir);
    if (/[\r\n\0]/.test(root) || path.basename(root) === ".paseo")
      throw Error("Invalid publishing directory");
    if (
      !Number.isInteger(keepDays) ||
      keepDays < 1 ||
      keepDays > 30 ||
      !path.isAbsolute(root) ||
      /(^|\/)\.{1,2}(\/|$)/.test(publishDir) ||
      sensitive.test(root) ||
      (await privatePath(root)) ||
      ["/", normalize(homedir())].includes(normalize(root))
    )
      throw Error("Invalid publishing settings");
    await mkdir(root, { recursive: true });
    const dir = await realpath(root);
    if (
      path.basename(dir) === ".paseo" ||
      (await lstat(path.resolve(root))).isSymbolicLink() ||
      sensitive.test(dir) ||
      (await privatePath(dir)) ||
      ["/", normalize(homedir())].includes(normalize(dir))
    )
      throw Error("Unsafe publishing directory");
    const now = new Date();
    const day = stamp(now);
    const folder = path.join(dir, day);
    await mkdir(folder).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(folder)).isDirectory()) throw Error("Unsafe date directory");
    const cutoff = new Date(now);
    cutoff.setDate(now.getDate() - keepDays);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^\d{8}$/.test(entry.name) && entry.name < stamp(cutoff)) {
        await rm(path.join(dir, entry.name), { recursive: true, force: true });
      }
    }
    const prefix = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("");
    const url = (leaf) =>
      base.href.replace(/\/+$/, "") +
      "/" +
      day +
      "/" +
      encodeURIComponent(leaf).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"));
    // Stage a clone, then install exclusively. Concurrent publishers cannot overwrite a winner.
    const staging = await mkdtemp(path.join(folder, ".stage-"));
    const temp = path.join(staging, "media");
    try {
      for (let i = 0; i < 1000; i++) {
        const leaf = i === 0 ? name : prefix + "-" + (i > 1 ? i + "-" : "") + name;
        const dest = path.join(folder, leaf);
        const existing = await lstat(dest).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        if (existing) {
          if (!existing.isFile() || existing.nlink !== 1) throw Error("Unsafe destination");
          try {
            await run("/usr/bin/cmp", ["-s", file, dest]);
            return url(leaf);
          } catch (error) {
            if (error.code !== 1) throw error;
          }
          continue;
        }
        try {
          await run("/bin/cp", ["-c", file, temp], options);
        } catch {
          await copyFile(file, temp);
        }
        const current = await lstat(file);
        if (
          !current.isFile() ||
          current.nlink !== 1 ||
          source.dev !== current.dev ||
          source.ino !== current.ino ||
          source.ctimeMs !== current.ctimeMs ||
          (await realpath(file)) !== file
        )
          throw Error("Source changed during publication");
        try {
          await link(temp, dest);
          return url(leaf);
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
        }
      }
      throw Error("Too many name collisions");
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  function markdown(url, label) {
    const title = String(label || "Media").replace(/[\[\]\r\n\\]/g, " ");
    return (/\.(mp4|mov|webm|m4v|mkv|mp3|wav|m4a|ogg|flac|aac|opus)$/i.test(url) ? "" : "!") + "[" + title + "](" + url + ")";
  }
  if (library) return { publish, privatePath, markdown };

  const clamp = (n, min, max, fallback) =>
    Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
  async function measure(file) {
    const { stdout } = await run("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", file], options);
    const w = stdout.match(/pixelWidth: (\d+)/)?.[1];
    const h = stdout.match(/pixelHeight: (\d+)/)?.[1];
    if (!w || !h) throw Error("Unknown dimensions");
    return `${w}x${h}`;
  }

  async function resize(file, output, dim, quality) {
    try {
      await run(
        "/usr/bin/sips",
        [
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          String(quality),
          "-Z",
          String(dim),
          file,
          "--out",
          output,
        ],
        options,
      );
      return await measure(output);
    } catch {
      const ffmpegArgs = [
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,tiff_pipe,gif,mov,mp4,m4a,3gp,3g2,mj2",
        "-i",
        file,
        "-frames:v",
        "1",
        "-vf",
        `scale=${dim}:${dim}:force_original_aspect_ratio=decrease`,
        "-q:v",
        String(Math.round(2 + (90 - quality) / 3)),
        output,
      ];
      let lastError;
      for (const bin of ["ffmpeg", "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]) {
        try {
          await run(bin, ffmpegArgs, options);
          return measure(output).catch(() => "unknown");
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError;
    }
  }

  // Walk length-prefixed segments, skipping APP metadata (including embedded thumbnails).
  function jpegDimensions(bytes) {
    if (
      bytes.length < 4 ||
      bytes.length > ceiling ||
      bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
    )
      return;
    let frame;
    for (let i = 2; i < bytes.length && bytes[i] === 0xff;) {
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (i + 2 > bytes.length || marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd9)) return;
      const length = bytes.readUInt16BE(i);
      if (length < 2 || i + length > bytes.length - 2) return;
      if (marker === 0xda) {
        // Require a scan header and some image data before EOI.
        if (length >= 8 && length === 6 + 2 * bytes[i + 2] && i + length < bytes.length - 2) return frame;
        return;
      }
      if (marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (frame || length < 11 || length !== 8 + 3 * bytes[i + 7]) return;
        const height = bytes.readUInt16BE(i + 3);
        const width = bytes.readUInt16BE(i + 5);
        if (!width || !height) return;
        frame = { width, height };
      }
      i += length;
    }
  }

  async function inspect({ path: input, maxDim, quality }) {
    const { file, size } = await checkedPath(input, false);
    if (!/\.(png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif)$/i.test(file)) throw Error("Unsupported image");
    let dim = clamp(maxDim, 256, 1600, 1024);
    const source = size <= ceiling ? await readFile(file) : null;
    const frame = source && jpegDimensions(source);
    const original = frame ? `${frame.width}x${frame.height}` : await measure(file).catch(() => "unknown");
    const preview = (bytes, dimensions, mode = "JPEG") => ({
      content: [
        { type: "image", data: bytes.toString("base64"), mimeType: "image/jpeg" },
        text(
          `Inspected image: ${file} (original ${original}, ${size} bytes -> ${mode} ${dimensions}, ${bytes.length} bytes)`,
        ),
      ],
    });
    if (frame && Math.max(frame.width, frame.height) <= dim) {
      return preview(source, original, "passthrough JPEG");
    }

    const dir = await mkdtemp(path.join(tmpdir(), "safe-media-"));
    try {
      let q = clamp(quality, 40, 90, 75);
      for (let attempt = 0; attempt < 4; attempt++) {
        const output = path.join(dir, attempt + ".jpg");
        const dimensions = await resize(file, output, dim, q);
        const bytes = await readFile(output);
        if (frame && bytes.length > source.length) {
          return preview(source, original, "passthrough JPEG");
        }
        if (bytes.length <= ceiling && bytes[0] === 255 && bytes[1] === 216) {
          return preview(bytes, dimensions);
        }
        dim = Math.max(256, Math.floor(dim * 0.6));
        q = Math.min(q, 60);
      }
      throw Error("Preview exceeds 250 KiB. Try maxDim 512.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function call({ name, arguments: args = {} }) {
    try {
      if (name === "inspect_image") return await inspect(args);
      if (name === "publish_media_url") {
        const config =
          process.env.PASEO_MEDIA_SETTINGS_PATH ||
          path.join(homedir(), ".paseo/plugin-settings/paseo-media-viewer/tailscale.json");
        const { version, values } = JSON.parse(await readFile(config, "utf8"));
        if (version !== 1 || !values || (values.injectSafeMedia ?? true) !== true)
          throw Error("Sharing disabled");
        const url = await publish(args.path, values);
        return { content: [text(markdown(url, args.label))] };
      }
      throw Error("Unknown tool");
    } catch (error) {
      // Never relay subprocess stderr or file contents.
      return {
        isError: true,
        content: [
          text(error.code || error.cmd ? "Media file unavailable or processing failed" : error.message),
        ],
      };
    }
  }

  const reply = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n");
  for await (const line of createInterface({ input: process.stdin })) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      reply(null, { error: { code: -32700, message: "Parse error" } });
      continue;
    }
    if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
      reply(null, { error: { code: -32600, message: "Invalid request" } });
      continue;
    }
    const { id, method, params } = message;
    if (id === undefined) continue; // Includes notifications/initialized.
    switch (method) {
      case "initialize":
        reply(id, {
          result: {
            protocolVersion: params?.protocolVersion === "2024-11-05" ? "2024-11-05" : "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "safe-media", version: "1.0.0" },
          },
        });
        break;
      case "ping":
        reply(id, { result: {} });
        break;
      case "tools/list":
        reply(id, { result: { tools } });
        break;
      case "tools/call":
        reply(id, { result: await call(params ?? {}) });
        break;
      default:
        reply(id, { error: { code: -32601, message: "Method not found" } });
    }
  }
}

if (process.argv[1]?.endsWith("/safe-media-mcp.mjs")) void runSafeMedia((name) => import(name));
