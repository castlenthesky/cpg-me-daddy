// CommandSpec: the single flag table per verb (C-CLI). The parser and renderUsage both read
// flagsOf(spec), so usage can never drift from what is accepted (I-7).

type Verb =
  | 'index'
  | 'watch'
  | 'query'
  | 'verify'
  | 'analyze'
  | 'impact'
  | 'inspect'
  | 'doctor'
  | 'config'
  | 'schema';
export const RESERVED_VERBS: readonly string[] = ['mcp', 'status'];

export interface FlagSpec {
  readonly name: string;
  readonly summary: string;
  // 'port' is a string on argv, validated to an integer in 1..65535 before any engine call (I-12).
  readonly type: 'boolean' | 'string' | 'port';
  readonly values?: readonly string[];
}
interface PositionalSpec {
  readonly name: string;
  readonly summary: string;
}
export interface CommandSpec {
  readonly verb: Verb;
  readonly summary: string;
  readonly positionals: readonly PositionalSpec[];
  readonly flags: readonly FlagSpec[];
  readonly stdin: 'none' | 'optional-document' | 'required-document';
  readonly stdout: 'document' | 'ndjson' | 'none';
  // Which store session the verb opens through engine.connect, if any.
  readonly session: 'read' | 'write' | 'none';
}

const HELP: FlagSpec = { name: 'help', type: 'boolean', summary: 'print this usage and exit' };
const format = (...values: string[]): FlagSpec => ({
  name: 'format',
  type: 'string',
  values,
  summary: 'output format; never inferred from the terminal',
});
const workspace: FlagSpec = { name: 'workspace', type: 'string', summary: 'workspace root' };
const config: FlagSpec = {
  name: 'config',
  type: 'string',
  summary:
    'path to cpg.config.yaml, relative to cwd; else the nearest ancestor of the root holding one, stopping at .git',
};
// No port default here: nothing user-facing may default to 6381, the test harness port (I-16).
const store: readonly FlagSpec[] = [
  { name: 'host', type: 'string', summary: 'graph store host' },
  { name: 'port', type: 'port', summary: 'graph store port' },
  { name: 'graph', type: 'string', summary: 'graph key' },
];
// The consumer switches a flag sets (03-architecture §8); the VS Code panel's switch is the extension.
const consumers: readonly FlagSpec[] = [
  { name: 'inspect', type: 'boolean', summary: 'switch on the browser inspector consumer' },
  {
    name: 'store',
    type: 'string',
    values: ['memory', 'falkor'],
    summary: 'the graph store consumer',
  },
];
const root: PositionalSpec = { name: 'root', summary: 'workspace root, when no flag names one' };
const bool = (name: string, summary: string): FlagSpec => ({ name, type: 'boolean', summary });
// Defaults shared by most verbs: a workspace positional, no stdin, one document on stdout.
const cmd = (
  verb: Verb,
  summary: string,
  session: CommandSpec['session'],
  flags: readonly FlagSpec[],
  rest: Partial<Pick<CommandSpec, 'positionals' | 'stdin' | 'stdout'>> = {},
): CommandSpec => ({
  verb,
  summary,
  session,
  flags,
  positionals: [root],
  stdin: 'none',
  stdout: 'document',
  ...rest,
});

export const COMMANDS: readonly CommandSpec[] = [
  cmd('index', 'index a workspace into the graph and print an index report', 'write', [
    workspace,
    config,
    format('text', 'json'),
    ...store,
    ...consumers,
    bool('dry-run', 'index without a store'),
    bool('rebuild', 'drop and recreate the graph key first (--store falkor only)'),
    bool('quiet', 'no progress on stderr'),
  ]),
  cmd(
    'watch',
    'index, then stream change batches as NDJSON',
    'write',
    [
      workspace,
      config,
      format('ndjson'),
      ...store,
      ...consumers,
      bool('quiet', 'no batch lines on stderr'),
    ],
    { stdout: 'ndjson' },
  ),
  cmd(
    'query',
    'run a read-only query against the graph',
    'read',
    [
      workspace,
      config,
      format('text', 'json'),
      ...store,
      { name: 'timeout', type: 'string', summary: 'ms; default queryTimeoutMs from the config' },
    ],
    {
      // SEAT: the query as a document on stdin (stdin: 'optional-document'); the positional is required.
      positionals: [{ name: 'cypher', summary: 'the read-only Cypher query' }],
      stdin: 'optional-document',
    },
  ),
  cmd('verify', 'run the six verify checks; exit 3 when the graph does not pass', 'read', [
    workspace,
    config,
    format('text', 'json'),
    ...store,
    ...consumers,
    bool('strict', 'treat unavailable checks as failures'),
  ]),
  // U6d.2 (BMO-145, controller decision 157): indexes in memory as verify does; exit 3 per 157a.
  cmd(
    'analyze',
    'index, run the analyze rules and print their findings; exit 3 on a warning or an error',
    'read',
    [workspace, config, format('text', 'json', 'sarif')],
  ),
  cmd(
    'impact',
    'show what your uncommitted changes could break, or what uses one declaration or file',
    'read',
    [workspace, config, format('text', 'json')],
    {
      positionals: [
        {
          name: 'target',
          summary: 'a name (Class.method), a file:line or a file; default: the changes since HEAD',
        },
      ],
    },
  ),
  cmd(
    'inspect',
    'render a saved cpg.graph.payload in the browser inspector until Ctrl-C',
    'none',
    [],
    {
      positionals: [
        { name: 'payload', summary: 'a cpg.graph.payload document file, or - for stdin' },
      ],
      stdin: 'optional-document',
      stdout: 'none',
    },
  ),
  // U5.2.1: exit 3 on a failing check (C-CLI EXIT: verify/doctor only).
  cmd(
    'doctor',
    'diagnose the installation and the store; exit 3 on a failing check',
    'none',
    [workspace, config, format('text', 'json'), ...store],
    { positionals: [] },
  ),
  cmd('config', 'print the resolved config with the layer and source of every key', 'none', [
    workspace,
    config,
    format('text', 'json'),
    ...store,
    ...consumers,
  ]),
  cmd(
    'schema',
    'print the graph schema, or check docs/outline/04-schema.yaml for drift',
    'none',
    [
      bool('print', 'print the schema as one cpg.schema document'),
      bool('check', 'exit 1 when the generated region of docs/outline/04-schema.yaml is stale'),
      workspace,
      format('json'),
    ],
    { positionals: [] },
  ),
];

export const flagsOf = (spec: CommandSpec): readonly FlagSpec[] => [...spec.flags, HELP];

const flagUsage = (f: FlagSpec): string =>
  f.type === 'boolean' ? `--${f.name}` : `--${f.name} <${f.values?.join('|') ?? f.type}>`;

// The ONLY producer of usage text. With no spec, the top-level usage.
export function renderUsage(spec?: CommandSpec): string {
  if (!spec) {
    const width = Math.max(...COMMANDS.map((c) => c.verb.length));
    return [
      'usage: cpg <command> [flags]',
      '',
      'commands:',
      ...COMMANDS.map((c) => `  ${c.verb.padEnd(width)}  ${c.summary}`),
      '',
      'cpg --version    print the version',
      'cpg <command> --help    usage for one command',
    ].join('\n');
  }
  const flags = flagsOf(spec);
  const width = Math.max(...flags.map((f) => flagUsage(f).length));
  return [
    `usage: cpg ${spec.verb}${spec.positionals.map((p) => ` [${p.name}]`).join('')} [flags]`,
    '',
    spec.summary,
    ...spec.positionals.map((p) => `  ${p.name}  ${p.summary}`),
    '',
    'flags:',
    ...flags.map((f) => `  ${flagUsage(f).padEnd(width)}  ${f.summary}`),
  ].join('\n');
}
