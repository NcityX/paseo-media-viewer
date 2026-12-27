# Media viewer 0.2.0

Open **Media gallery** with the **Media** composer pill, `/gallery` or the Command Center. Choose **Current chat** or **Workspace**, then filter photos, videos, audio, documents and links. Tap a chat card or a gallery item to open the viewer. Swipe or use arrow keys, switch categories, zoom photos and play supported HTTPS media. Text previews show up to 256 KiB.

Local previews require a matching chat reference and a regular file inside the agent’s working directory. Supported private uploads and offloaded photos can also appear as image previews. Data URLs are limited to 20 MiB. Remote text previews require public HTTPS addresses.

**Tailscale sharing is off by default.** On trusted hosts, configure **Media sharing** to play eligible local audio and video and browse the newest 500 shared files from the sidebar. Opening previews, including thumbnails, can copy files into the served folder. Private attachments are excluded. Disabling sharing leaves existing copies in place.

See the [sharing guide](docs/tailscale-and-hooks.md) for setup, retention, optional safe-media tools and CLI guards. The interface follows Paseo’s language and defaults to English. Korean is also supported.
