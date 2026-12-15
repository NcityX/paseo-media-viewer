# Media viewer

Media viewer turns the photos, videos, documents and links in an agent chat into things you can browse.

Tap a photo or video in a chat, or a chip under a message, and a viewer opens at that item. Swipe left and right on a phone, or use the Prev and Next buttons or the Left and Right arrow keys on desktop, to move through every item of the same kind in that chat, oldest to newest.

The viewer covers the whole screen. Pinch a photo to zoom up to 5x, drag to move it, and double-tap to switch between fitted and 2.5x; on desktop use the mouse wheel, a trackpad pinch, or the `+`, `-` and `0` keys. The full-screen button, or a single tap on a photo, hides the bars so the media has the whole screen. Escape or the Android back button leaves that view first, then closes the viewer.

The gallery panel, "Media gallery", collects everything into four groups: Photos, Videos, Documents and Links. Switch between the current chat and the whole workspace. Open it from the Explorer, with `/gallery`, from the Command Center ("Open media gallery"), or from the Media pill above the composer.

## How it works

Completed assistant and user messages that contain a link or image are drawn by the plugin: photos and videos on their own line become cards, and other items become chips under the message. Messages that are still streaming, plain text messages, and user messages with uploaded images keep Paseo's own rendering.

The daemon side reads agent timelines to build the gallery, reads local image files so the app can show them, and reads up to 256 KB of a local or https text document for preview.

## Limits

- Requires Paseo 0.20.3 or later on the daemon and the app.
- Videos play inline only from https URLs, in an isolated frame. Local video files show an open button instead.
- PDF, Office and other binary documents show a details card with open and copy actions, not a preview.
- Local images are capped at 10 MB. Files that look like credentials (`.env`, `.ssh`, key files) are never read.
- Links inside code blocks and inline code are ignored.
- The workspace scope skips archived and background agents and reads at most the 60 newest agents.
- Interface text is English.
