// REAL (BMO-161 RED, controller decision 323): which of the files git lists in the measured workspace
// the harness copies. yggdrasil itself is only ever read (git --no-optional-locks -C, never cd).

/** Media, archives and model weights: never code, never indexed for resolution. */
export const SKIPPED_EXTENSIONS: readonly string[] = [
  '.wav',
  '.mp3',
  '.flac',
  '.ogg',
  '.m4a',
  '.aac',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
  '.avi',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.npz',
  '.pt',
  '.onnx',
  '.bin',
  '.safetensors',
  '.ckpt',
];

/**
 * Whether a workspace-relative path (forward slashes) is copied: false when its last segment's
 * extension, lowercased, is in SKIPPED_EXTENSIONS; false when any segment is `.git` or `.secrets`, or
 * starts with `.env` (`.env.example` too: a secret's neighbour is never copied); else true.
 */
export function copyable(path: string): boolean {
  const segments = path.split('/');
  for (const seg of segments) {
    if (seg === '.git' || seg === '.secrets' || seg.startsWith('.env')) return false;
  }
  const last = segments[segments.length - 1] ?? '';
  const dot = last.lastIndexOf('.');
  if (dot < 0) return true;
  return !SKIPPED_EXTENSIONS.includes(last.slice(dot).toLowerCase());
}
