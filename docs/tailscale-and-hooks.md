# Tailscale sharing and optional CLI hooks

Version 0.2.0 starts with sharing disabled. Enable it only on a trusted host with trusted chats. Rendering a thumbnail, including one in an older message or the workspace gallery, can copy a local image into the shared directory. Opening video or audio can do the same. Any tailnet member with access to the server can fetch those copies. File names and embedded metadata are preserved. Path checks cannot tell whether the picture itself is confidential.

## Serve a dedicated directory

Use a new directory writable only by the daemon account. Never point the publisher at a home, project, backup, or general web root. Each publication recursively removes expired eight-digit date directories under that root. Keep symlinks and unrelated files out of it.

On the daemon host, with Caddy and Tailscale installed, run the following in one terminal. The Caddy file server supports byte ranges for video seeking. Leave directory browsing disabled.

```sh
mkdir -p "$HOME/Public/paseo-media"
caddy file-server --root "$HOME/Public/paseo-media" --listen 127.0.0.1:8765
```

In another terminal, inspect existing routes first. Use a free HTTPS endpoint and keep it tailnet-only. The example assumes the default HTTPS route is unused.

```sh
tailscale serve status
tailscale serve --bg http://127.0.0.1:8765
tailscale serve status
```

Copy the HTTPS address printed by [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). Restrict access with tailnet policy. Keep Caddy running separately. The plugin does not start services or configure the network.

## Configure the host

In Paseo Settings → Plugins → Media viewer → Media sharing, select the daemon host.

1. Enter the Serve address under **HTTPS base URL**. Use the exact prefix mapped to the directory, without credentials, whitespace, query, or fragment.
2. Set **Dedicated shared folder** to the same directory as Caddy. The default is `~/Public/paseo-media`. **Days to keep** accepts 1–30 days and defaults to 2 (keeps today plus the previous 2 calendar days). Pruning happens on publication only.
3. Enable **Tailscale sharing** and press **Save**. Test with a disposable non-sensitive photograph. Check the dated URL from a second authorized device. If playback fails, check the device's tailnet connection, certificate, path mapping, range support and media codec.
4. **Add safe-media tools** and **Check for missing share links** default on. Reopen agent sessions after changing launch settings. The first adds a stdio MCP server for interactive providers that accept it, or a native publishing tool on tools-only providers. Existing safe-media registrations remain in place. The second reminds top-level agents to include HTTPS links and queues a correction for missing image or video links after a completed turn. Background turns, children and bot providers are excluded from follow-ups.

Open **Media gallery** from the sidebar or choose **Shared** in `/gallery`. The browser groups the newest 500 recognized files by Photos, Videos, Audio and Documents. It reads regular files at the root and one level inside YYYYMMDD folders, skipping hidden files, symlinks and hardlinks. Refresh after adding files. Opening a card stays in Paseo. The player supports MP3, WAV, M4A, OGG, FLAC, AAC and Opus where the device supports the codec.

Disabling sharing hides the shared list and stops new publication. Already copied files remain accessible until removed or the server is stopped. Local and private image previews over RPC have a 20 MiB limit. Private uploads, attachments and offload directories under the default `~/.paseo` home never qualify for publishing (if you run `paseo daemon --home` in another directory, keep its private upload folders out of shared roots). Local private videos and audio use the open action. For custom offload storage pass the same `PASEO_AGY_MEDIA_OFFLOAD_DIR` to the daemon and CLI processes.

The stdio helper reads `~/.paseo/plugin-settings/paseo-media-viewer/tailscale.json` at publish time. Override with `PASEO_MEDIA_SETTINGS_PATH` for a custom installation. Use the Settings screen to edit the version 1 document. The helper uses Node, macOS sips or ffmpeg (PATH, /opt/homebrew/bin or /usr/local/bin) for JPEG inspection (50 MiB input, 250 KiB preview), and cmp for collision checks. APFS clone attempts fall back to file copies.

## Optional CLI guards

These are separate from the Paseo hooks. They require Python 3 and the packaged `hooks/media-output-guard.py`. From the plugin folder, place a stable copy at the location used below. Refresh it when upgrading. Merge hook arrays with existing configuration and avoid installing duplicate guards.

```sh
mkdir -p "$HOME/.local/share/paseo-media-viewer/hooks"
install -m 700 hooks/media-output-guard.py "$HOME/.local/share/paseo-media-viewer/hooks/media-output-guard.py"
```

### Claude, Codex and Grok

Use the same JSON for Claude in `~/.claude/settings.json`, Codex in `~/.codex/hooks.json`, or Grok in `~/.grok/hooks/media.json`. Enable hooks and approve the commands in the CLI if prompted.

```json
{
  "hooks": {
    "Stop": [
      {"matcher":"","hooks":[{"type":"command","command":"python3 \"$HOME/.local/share/paseo-media-viewer/hooks/media-output-guard.py\"","timeout":10}]}
    ],
    "PreToolUse": [
      {"matcher":"Bash","hooks":[{"type":"command","command":"python3 \"$HOME/.local/share/paseo-media-viewer/hooks/media-output-guard.py\" --pretool","timeout":10}]}
    ]
  }
}
```

### Antigravity CLI

Keep each Stop command directly in the Stop array. Only PreToolUse uses a nested matcher here. In an enabled Antigravity plugin under `~/.gemini/config/plugins/`, merge this named group into its `hooks.json`.

```json
{
  "media-output-guard": {
    "Stop": [
      {"type":"command","command":"python3 \"$HOME/.local/share/paseo-media-viewer/hooks/media-output-guard.py\"","timeout":10}
    ],
    "PreToolUse": [
      {"matcher":"run_command","hooks":[{"type":"command","command":"python3 \"$HOME/.local/share/paseo-media-viewer/hooks/media-output-guard.py\" --pretool","timeout":10}]}
    ]
  }
}
```

Restart the CLI session after editing its hook configuration. With sharing and enforcement enabled, Stop requests a corrected reply for local media without matching links. PreToolUse checks macOS open commands. These guards do not install an MCP server in standalone CLIs. For clients outside Paseo, register `node /absolute/path/to/paseo-media-viewer/server/safe-media-mcp.mjs` as a stdio command if needed.

## Verify and disable

1. Open a test photo from a chat and confirm the dated copy appears under the served root. Refresh **Shared** and check the same file from an authorized client. The shared media RPC returns a URL. The client fetches the bytes over HTTPS. Private and fallback image previews may use RPC data URLs.
2. Open a fresh interactive session and check for the safe-media tools. A tools-only provider receives only the publisher. Standalone CLI guards check image and video paths and can be removed independently by removing their hook entries and restarting the CLI.
3. Turn off **Tailscale sharing**, save and reopen sessions. Verify that **Shared** reports sharing is off. To revoke access to existing files, remove the dedicated Serve route or stop its Caddy process. Review retained copies separately. Avoid resetting unrelated Serve routes.
