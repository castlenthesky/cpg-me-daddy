// SEAT (BMO-161 RED, controller decision 323): memory of the engine and its children, from /proc.

/** VmRSS and VmHWM of a /proc/<pid>/status text, in kB; null when either line is missing. */
export function parseStatus(_text: string): { rssKiB: number; hwmKiB: number } | null {
  throw new Error('SEAT: parseStatus');
}

/** The pids of a /proc/<pid>/task/<tid>/children text (space-separated; '' is none). */
export function parseChildren(_text: string): number[] {
  throw new Error('SEAT: parseChildren');
}
