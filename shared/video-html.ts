// HTML for the sandboxed HtmlFrame video player. It lives in shared/ because markup is not allowed
// in cross-platform client components.

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function videoFrameHtml(url: string): string {
  const src = escapeHtml(url);
  return [
    "<style>html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}</style>",
    `<video controls playsinline webkit-playsinline allowfullscreen preload="metadata" style="width:100%;height:100%;object-fit:contain;background:#000" src="${src}"></video>`,
  ].join("");
}
