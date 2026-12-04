// parseArgs (U10.1.1, C-MCP I-9): --workspace is required and explicit; expected values are written
// from the doc comment's rules, one row per rule.

import { describe, expect, it } from 'vitest';
import { parseArgs } from './args';
import type { McpArgs } from './args';

const CWD = '/w';

// One row per line: argv (space separated, `<none>` for empty) => the expected McpArgs as JSON.
const TABLE = String.raw`
--workspace ws                        => {"kind":"serve","workspace":"/w/ws","config":null}
--workspace=/abs/ws                   => {"kind":"serve","workspace":"/abs/ws","config":null}
--workspace ws --config c.yaml        => {"kind":"serve","workspace":"/w/ws","config":"/w/c.yaml"}
--config=/etc/c.yaml --workspace=ws   => {"kind":"serve","workspace":"/w/ws","config":"/etc/c.yaml"}
--workspace ../up/ws                  => {"kind":"serve","workspace":"/up/ws","config":null}
--help                                => {"kind":"help"}
--workspace ws --help                 => {"kind":"help"}
--bogus --help                        => {"kind":"help"}
--version                             => {"kind":"version"}
--version --help                      => {"kind":"help"}
--workspace ws --version              => {"kind":"version"}
--bogus --version                     => {"kind":"version"}
--workspace --version                 => {"kind":"version"}
<none>                                => {"kind":"usage","message":"--workspace is required"}
--config c.yaml                       => {"kind":"usage","message":"--workspace is required"}
--workspace                           => {"kind":"usage","message":"--workspace needs a value"}
--workspace=                          => {"kind":"usage","message":"--workspace needs a value"}
--workspace --config c.yaml           => {"kind":"usage","message":"--workspace needs a value"}
--workspace ws --config               => {"kind":"usage","message":"--config needs a value"}
--workspace a --workspace b           => {"kind":"usage","message":"--workspace given twice"}
--workspace a --config b --config=c   => {"kind":"usage","message":"--config given twice"}
--workspace a extra                   => {"kind":"usage","message":"unknown argument: extra"}
--root a                              => {"kind":"usage","message":"unknown argument: --root"}
-w a                                  => {"kind":"usage","message":"unknown argument: -w"}
--help=x --workspace ws               => {"kind":"usage","message":"unknown argument: --help=x"}
extra --workspace                     => {"kind":"usage","message":"unknown argument: extra"}
extra --workspace a --workspace b     => {"kind":"usage","message":"unknown argument: extra"}
`;

interface Row {
  readonly argv: readonly string[];
  readonly expected: McpArgs;
}

function isMcpArgs(v: unknown): v is McpArgs {
  return typeof v === 'object' && v !== null && 'kind' in v;
}

// JSON has no undefined: a serve row's `config: null` means a present `config: undefined`.
function rowsOf(table: string): Row[] {
  return table
    .trim()
    .split('\n')
    .map((line) => {
      const [left = '', right = ''] = line.split('=>').map((s) => s.trim());
      const parsed: unknown = JSON.parse(right);
      if (!isMcpArgs(parsed)) throw new Error(`bad row: ${line}`);
      const expected: McpArgs =
        parsed.kind === 'serve'
          ? { ...parsed, config: typeof parsed.config === 'string' ? parsed.config : undefined }
          : parsed;
      return { argv: left === '<none>' ? [] : left.split(/\s+/), expected };
    });
}

describe('parseArgs', () => {
  it.each(rowsOf(TABLE).map((r) => [r.argv.join(' '), r] as const))('%s', (_name, row) => {
    expect(parseArgs(row.argv, CWD)).toStrictEqual(row.expected);
  });

  it('keeps config undefined (not absent) on a serve without --config', () => {
    const args = parseArgs(['--workspace', 'ws'], CWD);
    expect(args).toHaveProperty('config', undefined);
    expect(Object.keys(args).toSorted()).toEqual(['config', 'kind', 'workspace']);
  });
});
