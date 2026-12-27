// HTML for the sandboxed HtmlFrame audio and video players. It lives in shared/ because markup is not allowed
// in cross-platform client components.

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Resource errors on the media element do not necessarily fail the frame load.
const reportErrors = `<script>document.addEventListener("error",function(e){if(e.target.matches?.("audio,video"))window.parent.postMessage("media-error","*")},true)</script>`;

export function audioFrameHtml(url: string, title: string): string {
  return [
    "<style>body{margin:0;background:#111;color:#eee;color-scheme:dark;font:16px system-ui;display:grid;place-content:center;min-height:100vh;text-align:center}main{width:min(90vw,520px);overflow-wrap:anywhere}audio{width:100%}</style>",
    reportErrors,
    `<main><p>${escapeHtml(title)}</p><audio controls playsinline preload="metadata" src="${escapeHtml(url)}"></audio></main>`,
  ].join("");
}

export function videoFrameHtml(url: string): string {
  const src = escapeHtml(url);
  return [
    "<style>html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}</style>",
    reportErrors,
    `<video controls playsinline webkit-playsinline allowfullscreen preload="metadata" style="width:100%;height:100%;object-fit:contain;background:#000" src="${src}"></video>`,
  ].join("");
}
