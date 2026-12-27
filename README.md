# Paseo Media Viewer

Version 0.2.0 brings photos, videos, audio, documents and links from [Paseo](https://github.com/getpaseo/paseo) chats into one gallery. The interface follows Paseo’s language, with English as the default and Korean available throughout.

![Demo](docs/demo.gif)

## Features

- Open **Media gallery** from Explorer, the **Media** composer pill, the Command Center or `/gallery`. Switch between **Current chat**, **Workspace** and **Shared**. Filter by category or choose **All**.
- Tap a captioned photo, a video or audio card, or a document or link chip in a completed message. Supported uploads and offloaded images appear alongside message media. Playable media in lists, quotes and prose opens inside Paseo. Code and Markdown tables keep their formatting.
- Swipe between items, use the arrows or switch categories inside the viewer. Pinch or use the wheel to zoom photos up to 5×. Drag to pan, double-tap to toggle fit and 2.5×, or use `+`, `-` and `0`. Hide the controls for full screen.
- Play HTTPS video and audio in an isolated frame. If playback fails, use the open action. Read up to 256 KiB of text or Markdown and copy the path or URL from the viewer.
- Open the sidebar gallery directly to browse shared files without selecting a workspace.

## Requirements

- Paseo **>=0.22.0** on both the daemon and app. Development uses the 0.22.4 plugin SDK.
- Node.js and npm for development. Optional host services and CLI dependencies are listed in the [sharing guide](docs/tailscale-and-hooks.md).

## Install

Paseo plugins are trusted and run unsandboxed, so review the source before installing.

```sh
# From GitHub
paseo plugin install https://github.com/NcityX/paseo-media-viewer

# Or from a local checkout
git clone https://github.com/NcityX/paseo-media-viewer
paseo plugin install ./paseo-media-viewer
```

Check that it is running:

```sh
paseo plugin ls
paseo plugin logs paseo-media-viewer
```

## Optional Tailscale sharing and CLI hooks

**Sharing is off by default.** On a trusted daemon, serve a dedicated directory over tailnet-only HTTPS, then open **Settings → Plugins → Media viewer → Media sharing**. Set the URL, folder and retention, enable **Tailscale sharing** and save.

Rendering a thumbnail or opening local playback can publish a file, including from older messages. The publisher tries an APFS clone and falls back to a copy in a dated folder. The shared playback path returns a URL over RPC. It does not copy file contents into Paseo’s database or stream them over RPC. Eligible unpublished images can still travel over RPC as data URLs.

**Shared** lists the newest 500 recognized files at the root and in YYYYMMDD directories. A failed day scan does not hide other days. Publishing prunes expired date folders. Disabling sharing leaves earlier copies on disk and accessible to anyone who can reach the file server.

With sharing enabled, interactive agents can receive the safe-media MCP server for image inspection and publishing, or a native publishing tool where MCP is unavailable. A separate reminder and bounded follow-up can request missing image or video links. Both options have host switches. See the [setup guide](docs/tailscale-and-hooks.md) for Caddy, Tailscale Serve and optional Claude, Codex, Grok and Antigravity CLI hooks.

## Preview access and security

- Each local preview requires a nonempty agent ID and an exact reference in that agent’s scanned timeline. Both the requested path and its resolved destination must stay inside the agent’s working directory, except for the image rule below. Sensitive locations such as `.config/gh`, `.env*`, `.ssh`, keys, credentials, tokens, secrets and account stores are blocked.
- Local reads require a regular file with one link. The daemon opens it read-only with no-follow and nonblocking flags, then checks device, inode and link count before reading.
- Only timeline-referenced image previews may also use `~/.paseo/uploads/`, `~/.paseo/media-offload/` or the configured `PASEO_AGY_MEDIA_OFFLOAD_DIR`. Image data URLs are capped at 20 MiB. Document reads and publishing exclude these locations and the private `paseo-attachments`, `desktop-attachments` and `reply-offload` directories under the default `~/.paseo/` home (if you use a custom `paseo daemon --home`, keep its private upload folders separate from shared files).
- Remote text previews require a public HTTPS hostname. To prevent SSRF, the daemon checks every DNS answer at every hop, pins the connection to a validated address and preserves TLS hostname checks. Up to three redirects share a five-second deadline. Private and shared address ranges, including Tailscale, are blocked for daemon document fetches. The client loads remote photos and players directly.
- Agent tools have separate local file access. Only enable them for trusted providers and chats. Review content and metadata before sharing. The gallery’s filters do not restrict direct access to files served by Caddy.

## Development

```sh
npm install
npm run typecheck
npm test
```

After editing, reload the plugin with `paseo plugin reload paseo-media-viewer`.

## Layout

| Path | Purpose |
| --- | --- |
| `index.client.tsx`, `client/` | Entry points, translations, chat cards, viewer, gallery and settings |
| `index.server.ts`, `server/` | RPC handlers, scoped reads, listing, publisher, safe-media MCP and agent hooks |
| `shared/` | Extraction, contracts, file rules, settings and player HTML |
| `hooks/`, `docs/` | Optional Python guard, setup guide and demo |
| `test/` | Node test suites for security, translations, extraction, browsing, sharing and controls |

## Limitations

- Streaming messages and unsupported uploads retain Paseo’s native rendering. Inline code and fenced code are ignored.
- Local audio and video need sharing for inline playback. HTTPS playback depends on frame support, connectivity and device codecs. PDF, Office and other binary documents show details and actions.
- Workspace scans skip archived and background agents and cover up to 60 agents. Each chat scan reads up to 40 pages of 200 entries. Older items outside the scan cannot authorize local previews.
- Shared browsing skips hidden files, symlinks, hardlinks and sensitive or private paths. Refresh to pick up changes.

## Disclaimer

This is an unofficial, independent community plugin and is **not affiliated with, endorsed by, or supported by Paseo**.

This software is provided **"AS IS"**, without warranty of any kind, express or implied (see [LICENSE](LICENSE), MIT).

**Use at your own risk.** Paseo plugins are trusted and run unsandboxed; the author and contributors are not responsible or liable for any issues, file access or display behavior, account problems, data loss, or any other direct or indirect damages arising from installing or using this plugin. You are solely responsible for reviewing the source code, verifying local file permissions, and complying with all applicable Terms of Service.

## License

[MIT](LICENSE)
