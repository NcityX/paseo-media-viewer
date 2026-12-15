# Paseo Media Viewer

A [Paseo](https://github.com/getpaseo/paseo) plugin that turns the photos, videos, documents and links in agent chats into something you can actually browse.

![Demo](docs/demo.gif)

## Features

- **Swipeable viewer** — tap a photo, video or link chip in a chat to open a full-screen viewer at that item. Swipe on mobile, or use Previous / Next and the arrow keys on desktop, to move through every item of the same kind in that chat.
- **Zoom and full screen** — pinch or mouse-wheel zoom up to 5x, drag to pan, double-tap to toggle fit / 2.5x, `+` `-` `0` keys on desktop. Hide the bars for an immersive view.
- **Categorized gallery** — a *Media gallery* panel groups everything into **Photos**, **Videos**, **Documents** and **Links**, scoped to the current chat or the whole workspace.
- **Inline cards** — photos and videos on their own line render as cards; other items become chips under the message.
- **Document preview** — text documents (local or https) preview the first 256 KB; other formats show a details card with open and copy actions.
- **Security path denylist** — the daemon never reads files that look like credentials (`.env*`, `.ssh`, `.aws`, `.gnupg`, `*.pem`, `*.key`, `id_*`, `*secret*`, `*credential*` and similar). Local images are capped at 10 MB.

Open the gallery from the Explorer, the `/gallery` slash command, the Command Center ("Open media gallery"), or the **Media** pill above the composer.

## Requirements

- Paseo **0.20.3 or later** on both the daemon and the app.
- Node.js and npm, for development only (verified with Node v22.23.5).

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

## Development

```sh
npm install
npm run typecheck
npm test
```

After editing, reload the plugin with `paseo plugin reload paseo-media-viewer`.

Layout:

| Path | Purpose |
| --- | --- |
| `index.client.tsx`, `client/` | App side: viewer, gallery panel, message renderers |
| `index.server.ts`, `server/` | Daemon side: timeline listing, scoped local reads, HTTPS preview checks |
| `shared/` | RPC contracts and the link/media extractor shared by both sides |
| `test/` | Node test runner suites (`tsx --test`) |

## Preview access

Local previews require an exact link in the originating chat and a regular file inside that agent’s working directory. The daemon checks the resolved path, rejects sensitive locations and hard-linked files, and verifies file identity before reading. Links outside the scanned history cannot be previewed.

Remote document previews require HTTPS and a public DNS name. The daemon checks every address at each hop, connects to a checked address, and allows up to three redirects within five seconds. This also excludes private networks and shared address space such as Tailscale.

## Limitations

- Messages that are still streaming, plain-text messages and user messages with uploaded images keep Paseo's own rendering.
- Videos play inline only from https URLs, in an isolated frame. Local video files show an open button instead.
- PDF, Office and other binary documents are not previewed.
- Links inside code blocks and inline code are ignored.
- The workspace scope skips archived and background agents and reads at most the 60 newest agents.
- Interface text is English only.

## Disclaimer

This is an unofficial, independent community plugin and is **not affiliated with, endorsed by, or supported by Paseo**.

This software is provided **"AS IS"**, without warranty of any kind, express or implied (see [LICENSE](LICENSE), MIT).

**Use at your own risk.** Paseo plugins are trusted and run unsandboxed; the author and contributors are not responsible or liable for any issues, file access or display behavior, account problems, data loss, or any other direct or indirect damages arising from installing or using this plugin. You are solely responsible for reviewing the source code, verifying local file permissions, and complying with all applicable Terms of Service.

## License

[MIT](LICENSE)
