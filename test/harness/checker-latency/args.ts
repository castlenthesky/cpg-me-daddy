// REAL (BMO-161 RED, controller decision 323): the harness's command line.

export const CONFIGS = ['A', 'B', 'G', 'BG', 'auto-index'] as const;
export type ConfigName = (typeof CONFIGS)[number];

export const USAGE = [
  'usage: bun run harness:checker-latency prepare --from <workspace> --to <dir>',
  '       bun run harness:checker-latency run --pristine <dir> --config <A|B|G|BG|auto-index> --out <dir>',
  '         [--runs <n>] [--falkordb-port <port>] [--saves-only]',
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
export function parseArgs(argv: readonly string[]): PrepareArgs | RunArgs | { error: string } {
  const mode = argv[0];
  if (mode !== 'prepare' && mode !== 'run') return { error: 'expected prepare or run' };
  const valueFlags =
    mode === 'prepare'
      ? ['--from', '--to']
      : ['--pristine', '--config', '--out', '--runs', '--falkordb-port'];
  const boolFlags = mode === 'run' ? ['--saves-only'] : [];
  const values = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i] ?? '';
    if (valueFlags.includes(flag)) {
      if (values.has(flag)) return { error: `${flag} given twice` };
      const value = argv[i + 1];
      if (value === undefined) return { error: `${flag} needs a value` };
      values.set(flag, value);
      i += 1;
    } else if (boolFlags.includes(flag)) {
      if (bools.has(flag)) return { error: `${flag} given twice` };
      bools.add(flag);
    } else {
      return { error: `unknown flag ${flag}` };
    }
  }
  const required = mode === 'prepare' ? ['--from', '--to'] : ['--pristine', '--config', '--out'];
  for (const flag of required) {
    if (!values.has(flag)) return { error: `missing ${flag}` };
  }
  if (mode === 'prepare') {
    return { mode, from: values.get('--from') ?? '', to: values.get('--to') ?? '' };
  }
  const config = values.get('--config') ?? '';
  const named = CONFIGS.find((c) => c === config);
  if (named === undefined) {
    return { error: `--config must be one of ${CONFIGS.join(', ')}, got '${config}'` };
  }
  let runs = 3;
  const runsText = values.get('--runs');
  if (runsText !== undefined) {
    if (!/^\d+$/.test(runsText) || Number(runsText) < 1) {
      return { error: `--runs must be a positive integer, got '${runsText}'` };
    }
    runs = Number(runsText);
  }
  let falkordbPort: number | null = null;
  const portText = values.get('--falkordb-port');
  if (portText !== undefined) {
    if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
      return { error: `--falkordb-port must be an integer 1 to 65535, got '${portText}'` };
    }
    falkordbPort = Number(portText);
  }
  return {
    mode,
    pristine: values.get('--pristine') ?? '',
    config: named,
    out: values.get('--out') ?? '',
    runs,
    falkordbPort,
    savesOnly: bools.has('--saves-only'),
  };
}
