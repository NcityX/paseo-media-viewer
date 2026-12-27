// Rules for local files the daemon may show, shared by the app bundle (Hermes) and the daemon.
// Pure string checks: no Node APIs here.

/** Largest local image the daemon sends as a data URL (phone photos run 12-15 MB). */
export const IMAGE_CAP_MB = 20;
export const IMAGE_CAP_BYTES = IMAGE_CAP_MB * 1024 * 1024;

/** Extensions the daemon serves as images. */
export const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  bmp: "image/bmp",
};

const SENSITIVE_SEGMENTS = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".agy-accounts",
  ".password-store",
  "keychains",
  "local-credential",
  "credentials",
  "credentials.json",
  "secrets.yaml",
  "secrets.yml",
  "secrets.json",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);

const SENSITIVE_PATTERNS = [
  /^\.env/i,
  /\.(pem|key|p12|pfx|keystore|jks|kdbx|ppk)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)/i,
  /(^|[._-])(secrets?|credentials?|tokens?|accounts|keys?)([._-]|$)/i,
];

/** True when one path segment looks like a credential, key or secret store. */
export function isSensitiveSegment(segment: string): boolean {
  return (
    SENSITIVE_SEGMENTS.has(segment.toLowerCase()) ||
    SENSITIVE_PATTERNS.some((pattern) => pattern.test(segment))
  );
}

/** True when any segment of a `/`- or `\`-separated path looks sensitive. */
export function hasSensitiveSegment(filePath: string): boolean {
  return /(?:^|[\\/])\.config[\\/]gh(?:[\\/]|$)/i.test(filePath) || filePath.split(/[\\/]+/).filter(Boolean).some(isSensitiveSegment);
}
