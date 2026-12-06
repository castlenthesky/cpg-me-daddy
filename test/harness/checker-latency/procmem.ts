// REAL (BMO-161 RED, controller decision 323): memory of the engine and its children, from /proc.

/** VmRSS and VmHWM of a /proc/<pid>/status text, in kB; null when either line is missing. */
export function parseStatus(text: string): { rssKiB: number; hwmKiB: number } | null {
  const rss = /^VmRSS:\s+(\d+)\s+kB/m.exec(text)?.[1];
  const hwm = /^VmHWM:\s+(\d+)\s+kB/m.exec(text)?.[1];
  if (rss === undefined || hwm === undefined) return null;
  return { rssKiB: Number(rss), hwmKiB: Number(hwm) };
}

/** The pids of a /proc/<pid>/task/<tid>/children text (space-separated; '' is none). */
export function parseChildren(text: string): number[] {
  return text
    .split(/\s+/)
    .filter((s) => s !== '')
    .map(Number);
}
