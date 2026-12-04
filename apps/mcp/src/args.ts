// cpg-mcp's argv (U10.1.1, C-MCP): `--workspace <dir>` is required (VD-35: a host's cwd is rarely
// the workspace), `--config <file>` is optional. Pure: main.ts passes argv and cwd.

import { isAbsolute, resolve } from 'node:path';

/** What argv asks for. `usage` is a refusal: main.ts prints its message and USAGE, exit 2. */
export type McpArgs =
  | {
      readonly kind: 'serve';
      /** Absolute: `--workspace` resolved against cwd. */
      readonly workspace: string;
      /** Absolute: `--config` resolved against cwd; undefined when not given. */
      readonly config: string | undefined;
    }
  | { readonly kind: 'help' }
  | { readonly kind: 'version' }
  | { readonly kind: 'usage'; readonly message: string };

/** The usage text: the only one, printed for `--help` (stdout) and after a refusal (stderr). */
export const USAGE = [
  'usage: cpg-mcp --workspace <dir> [--config <file>]',
  '',
  'Serves the graph of one workspace to an MCP host over stdio (read-only).',
  '  --workspace <dir>  the workspace root (required)',
  '  --config <file>    cpg.config.yaml; else the nearest ancestor of the root holding one, stopping at .git',
  '  --help             print this usage and exit',
  '  --version          print the version and exit',
].join('\n');

/**
 * Reads argv (process.argv.slice(2)). An argument exactly `--help` or `--version`, anywhere, wins,
 * help first. Else, left to right, the first problem is the `usage` message: each of `--workspace`
 * and `--config` takes the next argument (`--name value`) or its `=` form (`--name=value`); a value
 * that is missing, empty or starts with `--` is `<flag> needs a value`, a second one of a flag is
 * `<flag> given twice`, and any other argument is `unknown argument: <arg>`. No `--workspace` is
 * `--workspace is required`. A relative value resolves against `cwd`; an absolute one is kept.
 */
// SEAT
export function parseArgs(argv: readonly string[], cwd: string): McpArgs {
  void isAbsolute;
  void resolve;
  void argv;
  void cwd;
  throw new Error('SEAT: parseArgs (U10.1.1)');
}
