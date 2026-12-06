// SEAT (BMO-161 RED, controller decision 323): the harness's command line.

export const CONFIGS = ['A', 'B', 'G', 'BG', 'auto-index'] as const;
export type ConfigName = (typeof CONFIGS)[number];

export const USAGE = [
  'usage: bun run harness:checker-latency prepare --from <workspace> --to <dir>',
  '       bun run harness:checker-latency run --pristine <dir> --config <A|B|G|BG|auto-index> --out <dir>',
  '         [--runs <n>] [--seed <s>] [--falkordb-port <port>] [--saves-only]',
].join('\n');

/** Copy the workspace's git-listed files (workspace.ts) to `to`, index it with A, write the samples. */
export interface PrepareArgs {
  readonly mode: 'prepare';
  readonly from: string;
  readonly to: string;
}

export interface RunArgs {
  readonly mode: 'run';
  /** A `prepare`d directory: each run copies it afresh. */
  readonly pristine: string;
  readonly config: ConfigName;
  readonly out: string;
  /** Default 3. */
  readonly runs: number;
  /** Default '161'. */
  readonly seed: string;
  /** FalkorDB on localhost at this port instead of the memory store; default null. */
  readonly falkordbPort: number | null;
  /** Only the per-save loop after the index (decision 323's FalkorDB pass); default false. */
  readonly savesOnly: boolean;
}

/**
 * `prepare --from <dir> --to <dir>` or `run --pristine <dir> --config <name> --out <dir>` plus the
 * optional flags, each flag once, in any order. Errors, `{ error }`:
 * - no first word, or one that is neither: `expected prepare or run`;
 * - a flag the mode does not take: `unknown flag <flag>`; a flag given twice: `<flag> given twice`;
 * - a value flag last, with no value: `<flag> needs a value`;
 * - a required flag absent: `missing <flag>` (the first missing, in the order the usage names them);
 * - `--config <v>` not in CONFIGS: `--config must be one of A, B, G, BG, auto-index, got '<v>'`;
 * - `--runs <v>` not a positive integer (digits only): `--runs must be a positive integer, got '<v>'`;
 * - `--falkordb-port <v>` not an integer 1 to 65535 (digits only):
 *   `--falkordb-port must be an integer 1 to 65535, got '<v>'`.
 */
export function parseArgs(_argv: readonly string[]): PrepareArgs | RunArgs | { error: string } {
  throw new Error('SEAT: parseArgs');
}
