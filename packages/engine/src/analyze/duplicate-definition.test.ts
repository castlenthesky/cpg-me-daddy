// BMO-226 U-b (decisions 373, 376, 400): the duplicate-definition rule. Expected values come from
// duplicate-definition.ts's doc comment, the ticket Gherkin and the probed amendments, never from
// running the rule.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation, type GraphNode, type GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import { analyze } from './analyze';
import { duplicateDefinitions } from './duplicate-definition';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding, type FindingSeverity } from './types';

async function indexedPayload(spec: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-dup-def-'));
  await Promise.all(
    Object.entries(spec).map(async ([path, text]) => {
      const abs = join(root, ...path.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
  const engine = createEngine({
    version: '0',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
  try {
    await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return await engine.inspect(session, { root });
  } finally {
    await session.close();
    await rm(root, { recursive: true, force: true });
  }
}

const show = (f: Finding): string =>
  `${f.ruleId}/${f.severity} ${f.file} ${String(f.range.startRow + 1)}:${String(f.range.startColumn)} ${f.message} | ${f.nodeIds.join(' ')}`;

const full = (f: Finding): string => {
  const { startRow: r0, startColumn: c0, endRow: r1, endColumn: c1 } = f.range;
  return `${f.ruleId}/${f.severity} ${f.file} ${String(r0)}:${String(c0)}-${String(r1)}:${String(c1)} ${f.message} | ${f.nodeIds.join(' ')}`;
};

const dupOf = (p: GraphPayload) => {
  const r = analyze(p, ANALYZE_DEFAULTS);
  return [
    r.findings.filter((f) => f.ruleId === 'duplicate-definition').map(show),
    r.skipped['duplicate-definition'],
  ] as const;
};

const hashesOf = (p: GraphPayload, name?: string) =>
  p.nodes
    .filter((n) => n.type === 'METHOD' && (name === undefined || n.name === name))
    .map((m) => m.data?.['body_hash']);

/** Looks up METHOD ids by `<file>#<name>` or `<file>#<name>:<1-based line>`, never spelling an id. */
function methodIds(p: GraphPayload, refs: string): string {
  return refs
    .split(/\s+/)
    .map((ref) => {
      const [file = '', rest = ''] = ref.split('#');
      const [name = '', lineText] = rest.split(':');
      const line = lineText === undefined ? undefined : Number(lineText);
      const hit = p.nodes.filter((n) => {
        if (n.type !== 'METHOD' || n.name !== name || n.data?.['file'] !== file) return false;
        if (line === undefined) return true;
        const loc = readNodeLocation(n);
        return (
          loc.state === 'present' && (loc.value.nameRange ?? loc.value.range).startRow + 1 === line
        );
      });
      if (hit.length !== 1 || hit[0] === undefined) throw new Error(`bad ref ${ref}`);
      return hit[0].id;
    })
    .join(' ');
}

const lines = (text: string): string[] =>
  text
    .trim()
    .split('\n')
    .map((l) => l.trim());
const want = (p: GraphPayload, table: string): string[] =>
  lines(table).map((r) => {
    const [head = '', refs = ''] = r.split(' | ');
    return `${head} | ${methodIds(p, refs)}`;
  });

const X_TS =
  "function isRecord(v: unknown): v is Record<string, unknown> {\n  return typeof v === 'object' && v !== null && !Array.isArray(v);\n}\n";
const Y_TS =
  "const isRecord = (value: unknown): value is Record<string, unknown> =>\n  typeof value === 'object' && // not null\n  value !== null && !Array.isArray(value);\n";
const Z_TS =
  "/** Plain object. */\nfunction isRecord(value: unknown): value is Record<string, unknown> {\n  return typeof value === 'object' && value !== null && !Array.isArray(value)\n}\n";
const P_TS =
  "const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;\n";
const Q_TS =
  "function isRecord(value: unknown): value is Record<string, unknown> {\n  return typeof value === 'object' && value !== null;\n}\n";

const DIFFER_ROWS = lines(`
string literal | export function f(n: number) { return 'hello' + n; } | export function f(n: number) { return 'hullo' + n; }
number literal | export function f(n: number) { return n * 2; } | export function f(n: number) { return n * 3; }
operator | export function f(n: number) { return n < 0; } | export function f(n: number) { return n <= 0; }
local name | export function f(n: number) { const t = n * 2; return t; } | export function f(n: number) { const u = n * 2; return u; }
cast | export function f(n: number) { return n as unknown as string; } | export function f(n: number) { return n as unknown as number; }
async vs sync | export async function f(n: number) { return n; } | export function f(n: number) { return n; }
`).map((r) => {
  const [label = '', a = '', b = ''] = r.split(' | ');
  return [label, `${a}\n`, `${b}\n`] as const;
});

const GROUPS: readonly (readonly [string, Readonly<Record<string, string>>, string])[] = [
  [
    'x/y/z: whitespace, comments, param names, semicolons and arrow form are ignored',
    { 'src/x.ts': X_TS, 'src/y.ts': Y_TS, 'src/z.ts': Z_TS },
    `duplicate-definition/info src/x.ts 1:9 duplicate definition: isRecord has the same body in 3 places: src/x.ts:1, src/y.ts:1, src/z.ts:2 | src/x.ts#isRecord src/y.ts#isRecord src/z.ts#isRecord`,
  ],
  [
    'two isRecord variants stay separate groups',
    { 'src/x.ts': X_TS, 'src/y.ts': Y_TS, 'src/p.ts': P_TS, 'src/q.ts': Q_TS },
    `duplicate-definition/info src/p.ts 1:6 duplicate definition: isRecord has the same body in 2 places: src/p.ts:1, src/q.ts:1 | src/p.ts#isRecord src/q.ts#isRecord
duplicate-definition/info src/x.ts 1:9 duplicate definition: isRecord has the same body in 2 places: src/x.ts:1, src/y.ts:1 | src/x.ts#isRecord src/y.ts#isRecord`,
  ],
  [
    'Python to_dict ignores docstring, comment and self name',
    {
      'pkg/a.py':
        'class User:\n    def to_dict(self):\n        """User as a dict."""\n        return {"id": self.id}\n',
      'pkg/b.py':
        'class Team:\n    def to_dict(me):\n        # same shape\n        return {"id": me.id}\n',
      'pkg/c.py': 'class Org:\n    def to_dict(self):\n        return {"id": self.name}\n',
    },
    `duplicate-definition/info pkg/a.py 2:8 duplicate definition: to_dict has the same body in 2 places: pkg/a.py:2, pkg/b.py:2 | pkg/a.py#to_dict pkg/b.py#to_dict`,
  ],
  [
    'order: findings and members sort by file, then position',
    {
      'src/a.ts': 'export function beta(): number {\n  return 2;\n}\n',
      'src/b.ts': 'export function alpha(): number {\n  return 1;\n}\n',
      'src/c.ts':
        'export function alpha(): number {\n  return 1;\n}\n\nexport function beta(): number {\n  return 2;\n}\n',
    },
    `duplicate-definition/info src/a.ts 1:16 duplicate definition: beta has the same body in 2 places: src/a.ts:1, src/c.ts:5 | src/a.ts#beta src/c.ts#beta
duplicate-definition/info src/b.ts 1:16 duplicate definition: alpha has the same body in 2 places: src/b.ts:1, src/c.ts:1 | src/b.ts#alpha src/c.ts#alpha`,
  ],
  [
    'Python non-dunder method is still reported (decision 400)',
    {
      'pkg/a.py': 'class A:\n    def client(self):\n        return self._client\n',
      'pkg/b.py': 'class B:\n    def client(self):\n        return self._client\n',
    },
    `duplicate-definition/info pkg/a.py 2:8 duplicate definition: client has the same body in 2 places: pkg/a.py:2, pkg/b.py:2 | pkg/a.py#client pkg/b.py#client`,
  ],
  [
    'TypeScript __init__ is not exempt (decision 400)',
    {
      'src/a.ts': 'export class A {\n  __init__(): number {\n    return 1;\n  }\n}\n',
      'src/b.ts': 'export class B {\n  __init__(): number {\n    return 1;\n  }\n}\n',
    },
    `duplicate-definition/info src/a.ts 2:2 duplicate definition: __init__ has the same body in 2 places: src/a.ts:2, src/b.ts:2 | src/a.ts#__init__ src/b.ts#__init__`,
  ],
  [
    'TypeScript and JavaScript copies share a body_hash and form one group',
    {
      'src/a.ts': 'export function clamp(n: number): number {\n  return n < 0 ? 0 : n;\n}\n',
      'src/b.js': 'export function clamp(n) {\n  return n < 0 ? 0 : n;\n}\n',
    },
    `duplicate-definition/info src/a.ts 1:16 duplicate definition: clamp has the same body in 2 places: src/a.ts:1, src/b.js:1 | src/a.ts#clamp src/b.js#clamp`,
  ],
];

describe('duplicate-definition: indexed workspaces (BMO-226)', () => {
  it('clamp: identical functions in two modules give one finding at the first location', async () => {
    const p = await indexedPayload({
      'src/a.ts': 'export function clamp(n: number): number {\n  return n < 0 ? 0 : n;\n}\n',
      'src/b.ts': 'function clamp(n: number): number {\n  return n < 0 ? 0 : n;\n}\n',
    });
    const r = analyze(p, ANALYZE_DEFAULTS);
    const fs = r.findings.filter((f) => f.ruleId === 'duplicate-definition');
    const exp = {
      ruleId: 'duplicate-definition',
      severity: 'info',
      file: 'src/a.ts',
      range: { startRow: 0, startColumn: 16, endRow: 0, endColumn: 21 },
      message: 'duplicate definition: clamp has the same body in 2 places: src/a.ts:1, src/b.ts:1',
      nodeIds: methodIds(p, 'src/a.ts#clamp src/b.ts#clamp').split(' '),
    };
    expect([fs, r.skipped['duplicate-definition']]).toStrictEqual([[exp], {}]);
  });

  it.each(GROUPS)('%s', async (_name, files, table) => {
    const p = await indexedPayload(files);
    expect(dupOf(p)).toStrictEqual([want(p, table), {}]);
  });

  it.each(DIFFER_ROWS)('bodies that differ in %s give no finding', async (_label, a, b) => {
    const p = await indexedPayload({ 'src/a.ts': a, 'src/b.ts': b });
    expect(hashesOf(p, 'f').map((h) => typeof h)).toStrictEqual(['string', 'string']);
    expect(dupOf(p)).toStrictEqual([[], {}]);
  });

  // Loop 13 decision 636: C# METHODs have a fingerprint, so the rule reads them, and counts their lambdas.
  it('a C# method copied into another file is one finding, a block and `=>` alike', async () => {
    const p = await indexedPayload({
      'src/A.cs':
        'class A {\n  static int Clamp(int n) { return n < 0 ? 0 : n; }\n  D d = F(x => x);\n}\n',
      'src/B.cs':
        'class B {\n  int Clamp(int value) => value < 0 ? 0 : value;\n  D d = F(x => x);\n}\n',
      'src/c.ts': 'export function Clamp(n: number): number {\n  return n < 0 ? 0 : n;\n}\n',
    });
    const [findings, skipped] = dupOf(p);
    expect(findings.map((line) => line.split(' | ')[0])).toStrictEqual([
      'duplicate-definition/info src/A.cs 2:13 duplicate definition: Clamp has the same body in 2 places: src/A.cs:2, src/B.cs:2',
    ]);
    expect(skipped).toStrictEqual({ METHOD: { lambda: 2 } });
  });

  it('different names with the same body are not reported', async () => {
    const p = await indexedPayload({
      'src/a.ts': 'export function double(n: number): number {\n  return n * 2;\n}\n',
      'src/b.ts': 'export function twice(n: number): number {\n  return n * 2;\n}\n',
    });
    const hs = hashesOf(p);
    expect([hs.length, typeof hs[0], hs[0] === hs[1]]).toStrictEqual([2, 'string', true]);
    expect(dupOf(p)).toStrictEqual([[], {}]);
  });

  it('copies in one module are only reported when another shares them, and methods group with functions', async () => {
    const mTs =
      'class A {\n  size(): number { return 0; }\n}\nclass B {\n  size(): number { return 0; }\n}\n';
    expect(dupOf(await indexedPayload({ 'src/m.ts': mTs }))).toStrictEqual([[], {}]);
    const two = await indexedPayload({
      'src/m.ts': mTs,
      'src/n.ts': 'export function size(): number {\n  return 0;\n}\n',
    });
    const exp = want(
      two,
      `duplicate-definition/info src/m.ts 2:2 duplicate definition: size has the same body in 3 places: src/m.ts:2, src/m.ts:5, src/n.ts:1 | src/m.ts#size:2 src/m.ts#size:5 src/n.ts#size:1`,
    );
    expect(dupOf(two)).toStrictEqual([exp, {}]);
  });

  // A1 (decision 415): an inline METHOD binds no name but keeps its body_hash, so the rule still sees
  // it. Two object-literal methods and an ordinary function with one body: one group of 3. The first
  // member's location is its key token, `run` at 1:19 in `export const t = { run(...`.
  it('inline METHODs (object-literal members, decision 415) are still candidates, with each other and with a function', async () => {
    const p = await indexedPayload({
      'src/a.ts': 'export const t = { run(n: number): number { return n * 2; } };\n',
      'src/b.ts': 'export const u = { run(n: number): number { return n * 2; } };\n',
      'src/c.ts': 'export function run(n: number): number {\n  return n * 2;\n}\n',
    });
    expect(p.nodes.filter((n) => n.type === 'METHOD' && n.data?.['inline'] === true).length).toBe(
      2,
    );
    expect(dupOf(p)).toStrictEqual([
      want(
        p,
        `duplicate-definition/info src/a.ts 1:19 duplicate definition: run has the same body in 3 places: src/a.ts:1, src/b.ts:1, src/c.ts:1 | src/a.ts#run src/b.ts#run src/c.ts#run`,
      ),
      {},
    ]);
  });

  it('empty bodies are never grouped and carry no body_hash', async () => {
    const p = await indexedPayload({
      'pkg/a.py': 'def setup(self):\n    pass\n',
      'pkg/b.py': 'def setup(self):\n    pass\n',
      'src/a.ts': 'export function noop(): void {}\n',
      'src/b.ts': 'export function noop(): void {}\n',
    });
    expect(hashesOf(p)).toStrictEqual([undefined, undefined, undefined, undefined]);
    expect(dupOf(p)).toStrictEqual([[], {}]);
  });

  it('Python dunder methods are exempt, counted, and keep their body_hash (decision 400)', async () => {
    const aenter = await indexedPayload({
      'pkg/a.py': 'class A:\n    async def __aenter__(self):\n        return self\n',
      'pkg/b.py': 'class B:\n    async def __aenter__(self):\n        return self\n',
    });
    const hs = hashesOf(aenter, '__aenter__');
    expect([hs.length, typeof hs[0], hs[0] === hs[1]]).toStrictEqual([2, 'string', true]);
    expect(dupOf(aenter)).toStrictEqual([[], { METHOD: { 'python-dunder': 2 } }]);
  });

  it('every Python dunder candidate is counted, lone and module-level included (decision 400)', async () => {
    const three = await indexedPayload({
      'pkg/a.py':
        'def __getattr__(name):\n    return name\n\nclass A:\n    def __repr__(self):\n        return "A"\n',
      'pkg/b.py': 'def __getattr__(name):\n    return name\n',
    });
    expect(dupOf(three)).toStrictEqual([[], { METHOD: { 'python-dunder': 3 } }]);
  });

  // BMO-236 (decision 422): a METHOD of kind `lambda` (a call or `new` argument function named
  // `<callee>()`, an IIFE `$iife`, a returned function `$return`) has a synthetic name, so it is left
  // out of the groups and counted under skipped.METHOD.lambda, one per candidate. Acceptance 1.
  it('callbacks named after their callee are left out and counted (decision 422, acceptance 1)', async () => {
    const p = await indexedPayload({
      'src/a.ts':
        'export function idsA(items: { id: number }[]): number[] {\n  return items.map((x) => x.id);\n}\n',
      'src/b.ts':
        'export function idsB(items: { id: number }[]): number[] {\n  return items.map((x) => x.id);\n}\n',
    });
    const maps = p.nodes.filter((n) => n.type === 'METHOD' && n.name === 'map()');
    const [firstMap] = maps;
    // Anti-vacuity: two callbacks of kind lambda with one body_hash, a group before decision 422.
    expect(
      maps.map((m) => [
        m.data?.['kind'],
        m.data?.['inline'],
        typeof m.data?.['body_hash'],
        m.data?.['body_hash'] === firstMap?.data?.['body_hash'],
      ]),
    ).toStrictEqual([
      ['lambda', true, 'string', true],
      ['lambda', true, 'string', true],
    ]);
    expect(dupOf(p)).toStrictEqual([[], { METHOD: { lambda: 2 } }]);
  });

  it('IIFEs and returned functions are left out and counted (decision 422)', async () => {
    const p = await indexedPayload({
      'src/a.ts':
        'export const va = (() => 7)();\nexport function mkA() {\n  return () => 42;\n}\n',
      'src/b.ts':
        'export const vb = (() => 7)();\nexport function mkB() {\n  return () => 42;\n}\n',
    });
    const lambdas = p.nodes.filter((n) => n.type === 'METHOD' && n.data?.['kind'] === 'lambda');
    expect(lambdas.map((m) => m.name ?? '').toSorted()).toStrictEqual([
      '$iife',
      '$iife',
      '$return',
      '$return',
    ]);
    expect(dupOf(p)).toStrictEqual([[], { METHOD: { lambda: 4 } }]);
  });

  // Decision 422: an inline METHOD named by its slot (kind lambda_named: an object pair's arrow, a
  // class field's arrow) stays a candidate. The first member's location is the key `run` at 1:19.
  it('inline METHODs named by a key or a field stay candidates (decision 422)', async () => {
    const p = await indexedPayload({
      'src/a.ts': 'export const t = { run: (n: number): number => n * 2 };\n',
      'src/b.ts': 'export class B {\n  run = (n: number): number => n * 2;\n}\n',
    });
    const runs = p.nodes.filter((n) => n.type === 'METHOD' && n.name === 'run');
    expect(runs.map((m) => [m.data?.['kind'], m.data?.['inline']])).toStrictEqual([
      ['lambda_named', true],
      ['lambda_named', true],
    ]);
    expect(dupOf(p)).toStrictEqual([
      want(
        p,
        `duplicate-definition/info src/a.ts 1:19 duplicate definition: run has the same body in 2 places: src/a.ts:1, src/b.ts:2 | src/a.ts#run src/b.ts#run`,
      ),
      {},
    ]);
  });
});

// ── hand-built payloads calling duplicateDefinitions directly ──

const withSeverity = (severity: FindingSeverity): AnalyzeConfig => ({
  rules: { ...ANALYZE_DEFAULTS.rules, 'duplicate-definition': { enabled: true, severity } },
});

/**
 * `files <lang> <path...>` adds FILEs; `m <id> <name|-> <file> <range> [hash=<v>|numhash=<n>]
 * [name=<r>] [kind=<k>] [inline]` a METHOD (`kind=` sets `data.kind`, `inline` sets `inline: true`).
 */
function handBuilt(table: string): GraphPayload {
  const nodes: GraphNode[] = [];
  let fileSeq = 0;
  for (const raw of table.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (line === '') continue;
    const [kind = '', ...rest] = line.split(/\s+/);
    if (kind === 'files') {
      const [language = '', ...paths] = rest;
      for (const path of paths) {
        fileSeq += 1;
        nodes.push({ id: `F${String(fileSeq)}`, type: 'FILE', data: { path, language } });
      }
      continue;
    }
    const [id = '', rawName = '', file = '', range = '', ...flags] = rest;
    const data: Record<string, unknown> = { file, range };
    for (const flag of flags) {
      if (flag.startsWith('hash=')) data['body_hash'] = flag.slice(5);
      else if (flag.startsWith('numhash=')) data['body_hash'] = Number(flag.slice(8));
      else if (flag.startsWith('name=')) data['name_range'] = flag.slice(5);
      else if (flag.startsWith('kind=')) data['kind'] = flag.slice(5);
      else if (flag === 'inline') data['inline'] = true;
    }
    nodes.push({ id, type: 'METHOD', ...(rawName === '-' ? {} : { name: rawName }), data });
  }
  return { seq: 0, nodes, edges: [] };
}

describe('duplicateDefinitions: hand-built payloads', () => {
  it('pre-v16 payload with no body_hash gives no finding and skips nothing', () => {
    const p = handBuilt('m m:a f a.ts 1:0-3:1\nm m:b f b.ts 1:0-3:1');
    expect(duplicateDefinitions(p, ANALYZE_DEFAULTS)).toStrictEqual({ findings: [], skipped: {} });
  });

  it('dunder check reads FILE language (not extension) and requires length > 4 with __ at both ends', () => {
    const p = handBuilt(`
      files typescript a.py          # .py extension but FILE says typescript -> not exempt
      files python x.txt y.py p1.py p2.py
      m m:ts1 __init__ a.py 1:0-2:0 hash=h1
      m m:ts2 __init__ b.py 1:0-2:0 hash=h1  # no FILE node -> not python
      m m:py1 __init__ x.txt 1:0-2:0 hash=h2 # non-.py extension but FILE says python -> exempt
      m m:py2 __init__ y.py 1:0-2:0 hash=h2
      m m:4a ____ p1.py 1:0-2:0 hash=h3      # length 4: not > 4
      m m:4b ____ p2.py 1:0-2:0 hash=h3
      m m:5a __a__ p1.py 3:0-4:0 hash=h4     # length 5: exempt
      m m:5b __a__ p2.py 3:0-4:0 hash=h4
      m m:s1 _foo__ p1.py 5:0-6:0 hash=h5
      m m:s2 _foo__ p2.py 5:0-6:0 hash=h5
      m m:e1 __foo_ p1.py 7:0-8:0 hash=h6
      m m:e2 __foo_ p2.py 7:0-8:0 hash=h6
    `);
    const out = duplicateDefinitions(p, ANALYZE_DEFAULTS);
    const exp = lines(`
      duplicate-definition/info a.py 1:0 duplicate definition: __init__ has the same body in 2 places: a.py:1, b.py:1 | m:ts1 m:ts2
      duplicate-definition/info p1.py 1:0 duplicate definition: ____ has the same body in 2 places: p1.py:1, p2.py:1 | m:4a m:4b
      duplicate-definition/info p1.py 5:0 duplicate definition: _foo__ has the same body in 2 places: p1.py:5, p2.py:5 | m:s1 m:s2
      duplicate-definition/info p1.py 7:0 duplicate definition: __foo_ has the same body in 2 places: p1.py:7, p2.py:7 | m:e1 m:e2
    `);
    expect([out.findings.map(show), out.skipped]).toStrictEqual([
      exp,
      { METHOD: { 'python-dunder': 4 } },
    ]);
  });

  it('non-candidates are passed over uncounted, and repeated METHOD ids read only the first node', () => {
    const nonCand = handBuilt(`
      files python p.py q.py
      m m:badloc __init__ p.py garbage hash=h1
      m m:nohash __init__ p.py 2:0-3:0
      m m:numhash __init__ p.py 4:0-5:0 numhash=42
      m m:noname1 - p.py 6:0-7:0 hash=h2
      m m:noname2 - q.py 6:0-7:0 hash=h2
      m m:ok f p.py 8:0-9:0 hash=h3
      m m:unloc f q.py garbage hash=h3
    `);
    expect(duplicateDefinitions(nonCand, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: {},
    });
    const dupId = handBuilt(`
      files python p.py
      files typescript q.ts
      m m:same f a.ts 1:0-2:0 hash=h1
      m m:o f b.ts 1:0-2:0 hash=h1
      m m:same f c.ts 1:0-2:0 hash=h1
      m m:py __init__ p.py 1:0-2:0 hash=h2
      m m:py __init__ q.ts 1:0-2:0 hash=h3
    `);
    const out = duplicateDefinitions(dupId, ANALYZE_DEFAULTS);
    expect([out.findings.map(show), out.skipped]).toStrictEqual([
      [
        'duplicate-definition/info a.ts 1:0 duplicate definition: f has the same body in 2 places: a.ts:1, b.ts:1 | m:same m:o',
      ],
      { METHOD: { 'python-dunder': 1 } },
    ]);
  });

  // Decision 422: kind `lambda` alone decides (inline or not), one count per candidate, grouped or
  // lone; a non-candidate (no body_hash, no location) is passed over uncounted, as for python-dunder.
  // lambda_named, method and accessor inline METHODs stay candidates.
  it('kind lambda is left out and counted beside python-dunder; other inline kinds stay (decision 422)', () => {
    const p = handBuilt(`
      files python p1.py p2.py
      files typescript a.ts b.ts
      m m:d1 __init__ p1.py 1:0-2:0 hash=h1
      m m:d2 __init__ p2.py 1:0-2:0 hash=h1
      m m:l1 map() a.ts 1:0-1:9 hash=h2 kind=lambda inline
      m m:l2 map() b.ts 1:0-1:9 hash=h2 kind=lambda inline
      m m:l3 $iife a.ts 3:0-3:9 hash=h3 kind=lambda inline    # lone: counted too
      m m:l4 $return b.ts 3:0-3:9 hash=h4 kind=lambda         # kind alone decides
      m m:l5 then() a.ts 5:0-5:9 kind=lambda inline           # no body_hash: uncounted
      m m:l6 then() b.ts garbage hash=h5 kind=lambda inline   # no location: uncounted
      m m:n1 run a.ts 7:0-7:9 hash=h6 kind=lambda_named inline
      m m:n2 run b.ts 7:0-7:9 hash=h6 kind=method inline
      m m:g1 size a.ts 9:0-9:9 hash=h7 kind=getter inline
      m m:g2 size b.ts 9:0-9:9 hash=h7 kind=setter inline
    `);
    const out = duplicateDefinitions(p, ANALYZE_DEFAULTS);
    const exp = lines(`
      duplicate-definition/info a.ts 7:0 duplicate definition: run has the same body in 2 places: a.ts:7, b.ts:7 | m:n1 m:n2
      duplicate-definition/info a.ts 9:0 duplicate definition: size has the same body in 2 places: a.ts:9, b.ts:9 | m:g1 m:g2
    `);
    expect([out.findings.map(show), out.skipped]).toStrictEqual([
      exp,
      { METHOD: { 'python-dunder': 2, lambda: 4 } },
    ]);
  });

  it('sorts members by code-unit file, row, column and id, uses nameRange ?? range, and honours severity', () => {
    const p = handBuilt(`
      m m:f2 f z.ts 1:0-2:0 hash=h2
      m m:f1 f a.ts 2:3-4:0 hash=h2
      m m:4 g a.ts 10:0-10:9 name=10:2-10:3 hash=h1
      m m:3 g B.ts 10:0-10:9 hash=h1
      m m:2 g B.ts 8:0-10:0 name=9:8-9:9 hash=h1
      m m:b g B.ts 9:0-9:12 name=9:4-9:5 hash=h1
      m m:A g B.ts 9:0-9:12 name=9:4-9:5 hash=h1
    `);
    const out = duplicateDefinitions(p, withSeverity('error'));
    const exp = lines(`
      duplicate-definition/error B.ts 8:4-8:5 duplicate definition: g has the same body in 5 places: B.ts:9, B.ts:9, B.ts:9, B.ts:10, a.ts:10 | m:A m:b m:2 m:3 m:4
      duplicate-definition/error a.ts 1:3-3:0 duplicate definition: f has the same body in 2 places: a.ts:2, z.ts:1 | m:f1 m:f2
    `);
    expect([out.findings.map(full), out.skipped]).toStrictEqual([exp, {}]);
  });
});
