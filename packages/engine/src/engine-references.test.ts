// REFERENCES (loop 13 decisions 539, 592a, 596 and 597), end to end through createEngine, the memory
// store and the default resolvers. The rule: a use of `e` as a value REFERENCES the function a call
// `e()` at the same place would CALL, from the METHOD the use is in, or the MODULE at module or class
// level, to that function's SYMBOL.
//
// Each source line is followed by its expected edges. `«` stands just before each name that is a use,
// is taken out before the file is written, and gives the edge's line and column; a line with no `«`
// has no use of a function. Every target is read off the sources here by ECMA-262, the JSX
// specification or the Python reference, never off a run.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createExtractor, sealExtractedFiles } from '@cpg/extract';
import { type GraphPayload, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  ChainResolver,
  createDefinitionLookup,
  NullResolver,
  PythonPathResolver,
  TsPathResolver,
} from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { analyze } from './analyze/analyze';
import { ANALYZE_DEFAULTS } from './analyze/types';
import { createCodeTier } from './code-tier';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

/** A source line, then `<from> -> <to>` for each `«` in it, in order. */
type Line = string | readonly [line: string, ...edges: string[]];
type Workspace = Readonly<Record<string, readonly Line[]>>;

function wsPath(path: string): WorkspacePath {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  return path;
}

const MARK = '«';
const textOf = (line: Line): string => (typeof line === 'string' ? line : line[0]);
const edgesOf = (line: Line): readonly string[] => (typeof line === 'string' ? [] : line.slice(1));

/** `<line>:<column> <from> -> <to>` of each mark of `lines`. */
function expectedOf(lines: readonly Line[]): string[] {
  return lines.flatMap((line, row) => {
    const parts = textOf(line).split(MARK);
    const edges = edgesOf(line);
    if (parts.length - 1 !== edges.length) throw new Error(`marks of ${textOf(line)}`);
    return edges.map((edge, i) => {
      const column = parts.slice(0, i + 1).join('').length;
      return `${String(row + 1)}:${String(column)} ${edge}`;
    });
  });
}

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function graphOf(files: Workspace): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-references-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([rel, lines]) => {
      const abs = join(root, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, `${lines.map((l) => textOf(l).replaceAll(MARK, '')).join('\n')}\n`);
    }),
  );
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  const report = await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  expect(report.warnings).toEqual([]);
  return memory.readAll();
}

/** Every REFERENCES edge from `file`, as expectedOf writes it; a status but `resolved` is added. */
function usesIn(graph: GraphPayload, file: string): string[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return graph.edges
    .filter((e) => e.type === 'REFERENCES' && byId.get(e.source)?.data?.['file'] === file)
    .map((e) => {
      const from = byId.get(e.source);
      const status = e.data?.['status'] === 'resolved' ? '' : ` ${String(e.data?.['status'])}`;
      const line = Number(e.data?.['line']);
      const column = Number(e.data?.['column']);
      const holder = from?.type === 'MODULE' ? '$root' : String(from?.data?.['name']);
      const target = String(byId.get(e.target)?.data?.['fqn']).replaceAll('`', '');
      return { line, column, text: `${line}:${column} ${holder} -> ${target}${status}` };
    })
    .toSorted((a, b) => a.line - b.line || a.column - b.column)
    .map(({ text }) => text);
}

/** The graph of `files`, the uses in each of them, and the uses their marks tell. */
async function read(files: Workspace) {
  const graph = await graphOf(files);
  const got = Object.fromEntries(Object.keys(files).map((f) => [f, usesIn(graph, f)]));
  const want = Object.fromEntries(
    Object.entries(files).map(([f, lines]) => [f, expectedOf(lines)]),
  );
  return { graph, got, want };
}

const LIB: readonly Line[] = [
  'export function helper() {}',
  'export const arrow = () => {};',
  'export class Box { static make() {} get size() { return 1; } }',
  'export const limit = 3;',
  'export default function main() {}',
];
const HELPER = 'lib.ts/helper().';
const ARROW = 'lib.ts/arrow().';

describe('TypeScript: where a function is used as a value', () => {
  it('each form that evaluates a function`s name and does not call it', async () => {
    const { got, want } = await read({
      'lib.ts': LIB,
      'use.ts': [
        "import main, { helper, arrow as go, Box } from './lib';",
        "import * as lib from './lib';",
        'declare function register(...cbs: unknown[]): any;',
        ['register(«helper);', `$root -> ${HELPER}`],
        ['register(1, «go, «helper);', `$root -> ${ARROW}`, `$root -> ${HELPER}`],
        ['new Promise(«main);', '$root -> lib.ts/main().'],
        // 2026-12-22 (owner request): a class read as a value is used too; `Box.make` reads Box.
        [
          'register(lib.«helper, «Box.«make);',
          `$root -> ${HELPER}`,
          '$root -> lib.ts/Box#',
          '$root -> lib.ts/Box#make().',
        ],
        ['register(...[«go]);', `$root -> ${ARROW}`],
        [
          'export const table = { «helper, run: «go, deep: [«main] };',
          `$root -> ${HELPER}`,
          `$root -> ${ARROW}`,
          '$root -> lib.ts/main().',
        ],
        ['export const again = «helper;', `$root -> ${HELPER}`],
        ['let later: unknown; later = «helper;', `$root -> ${HELPER}`],
        ['later ??= «go;', `$root -> ${ARROW}`],
        ['export function giver() { return «helper; }', `giver -> ${HELPER}`],
        [
          'export function pick(flag: boolean) { return flag ? «helper : later ?? «go; }',
          `pick -> ${HELPER}`,
          `pick -> ${ARROW}`,
        ],
        [
          'export function same() { return typeof «helper + String(«helper === «go); }',
          `same -> ${HELPER}`,
          `same -> ${HELPER}`,
          `same -> ${ARROW}`,
        ],
        ['register((«helper as any)!);', `$root -> ${HELPER}`],
        ['«helper.bind(null);', `$root -> ${HELPER}`],
        ['(«go as any).displayName = 1;', `$root -> ${ARROW}`],
        ['export function* each() { yield «helper; }', `each -> ${HELPER}`],
        ['register(`${«helper}`);', `$root -> ${HELPER}`],
        ['export default «helper;', `$root -> ${HELPER}`],
        // What TypeScript writes for a call of an import is a call (loop 13 decision 628); a callee that chooses.
        '(0, lib.helper)();',
        ['(«helper || «go)();', `$root -> ${HELPER}`, `$root -> ${ARROW}`],
        ['export const get = () => «helper;', `get -> ${HELPER}`],
      ],
    });
    expect(got).toEqual(want);
  });

  it('a parameter or a variable that hides a function names no function', async () => {
    const { got, want } = await read({
      'lib.ts': LIB,
      'use.ts': [
        "import * as lib from './lib';",
        'export function helper() {}',
        'export function shadow(helper: unknown) { return helper; }',
        'export function hidden(lib: any) { return lib.helper; }',
        'export function local() { const helper = 1; return helper; }',
        'export function caught() { try {} catch (helper) { return helper; } return null; }',
        [
          'export function open() { return [«helper, lib.«helper]; }',
          'open -> use.ts/helper().',
          `open -> ${HELPER}`,
        ],
      ],
    });
    expect(got).toEqual(want);
  });

  it('two uses in one function are two edges, and a call beside a use stays a call', async () => {
    const { graph, got, want } = await read({
      'lib.ts': LIB,
      'use.ts': [
        "import { helper } from './lib';",
        [
          'export function twice(on: any) { on(«helper); helper(); on(«helper); }',
          `twice -> ${HELPER}`,
          `twice -> ${HELPER}`,
        ],
      ],
    });
    expect(got).toEqual(want);
    const symbol = graph.nodes.find((n) => n.data?.['fqn'] === `\`lib.ts\`/helper().`)?.id;
    expect(graph.edges.filter((e) => e.type === 'CALLS' && e.target === symbol)).toHaveLength(1);
  });

  it('what is no use of a function has no edge, the one that is has', async () => {
    const { got, want } = await read({
      'lib.ts': LIB,
      'use.ts': [
        "import main, { helper, Box, limit } from './lib';",
        "import * as lib from './lib';",
        "export { arrow } from './lib';",
        'declare function register(...cbs: unknown[]): any;',
        'helper(); lib.helper(); new Box(); main?.(); (helper)();',
        'helper`x`;',
        // 2026-12-22: a class passed is used; `new Box()` is a call, no use.
        ['register(limit, «Box, lib, new Box().size);', '$root -> lib.ts/Box#'],
        'export type Fn = typeof helper; export let held: typeof helper;',
        'export function shadow(helper: unknown) { return helper; }',
        'export function own(cb: () => void) { const inner = cb; register(cb, inner); }',
        'export const o: any = { helper: 1, main() {} }; o.helper = 1; register(o.helper);',
        'export { helper };',
        'outer: for (;;) { break outer; }',
        ['register(«helper);', `$root -> ${HELPER}`],
      ],
    });
    expect(got).toEqual(want);
  });

  it('a function declared in a function, and an arrow that is an argument', async () => {
    const { got, want } = await read({
      'use.ts': [
        'declare function register(...cbs: unknown[]): any;',
        'export function outer() {',
        ['  function inner() { return «inner; }', 'inner -> use.ts/outer().inner().'],
        '  const local = () => {};',
        [
          '  return { «inner, «local };',
          'outer -> use.ts/outer().inner().',
          'outer -> use.ts/outer().local().',
        ],
        '}',
        'export function top() {}',
        ['register(() => { register(«top); });', 'register() -> use.ts/top().'],
      ],
    });
    expect(got).toEqual(want);
  });

  it('a default value of a parameter or a pattern (rulings 3 and 4 of decision 596)', async () => {
    const { got, want } = await read({
      'lib.ts': LIB,
      'use.ts': [
        "import { helper, arrow } from './lib';",
        ['export function declared(cb = «helper) { return cb; }', `declared -> ${HELPER}`],
        ['export const named = (cb = «helper) => cb;', `named -> ${HELPER}`],
        [
          'export function picked({ cb = «helper, d: { e = «arrow } = {} }: any) { return cb ?? e; }',
          `picked -> ${HELPER}`,
          `picked -> ${ARROW}`,
        ],
        ['export class K { m(cb = [«helper]) { return cb; } }', `m -> ${HELPER}`],
        [
          'export function local(o: any) { const { cb = «helper } = o; return cb; }',
          `local -> ${HELPER}`,
        ],
        'export function outer() {',
        ['  function inner(cb = «helper) { return cb; }', `inner -> ${HELPER}`],
        ['  const bound = (cb = «arrow) => cb;', `bound -> ${ARROW}`],
        '}',
        // The default's call is a named gap; what it is given is a use all the same.
        ['export function given(cb = helper(«arrow)) { return cb; }', `given -> ${ARROW}`],
      ],
    });
    expect(got).toEqual(want);
  });

  it('a JSX tag runs the component it names; a closing tag and a DOM element name none', async () => {
    const { got, want } = await read({
      'rows.tsx': [
        'export function Row(props: any) { return null; }',
        'export const Cell = () => null;',
      ],
      'view.tsx': [
        "import { Row, Cell } from './rows';",
        "import * as rows from './rows';",
        [
          'export const View = () => <div><«Row a={«Cell} /><«Row>x</Row><rows.«Cell /></div>;',
          'View -> rows.tsx/Row().',
          'View -> rows.tsx/Cell().',
          'View -> rows.tsx/Row().',
          'View -> rows.tsx/Cell().',
        ],
      ],
    });
    expect(got).toEqual(want);
  });
});

describe('a member of a class read as a value (decisions 596 and 597)', () => {
  it('TypeScript: a method, a static method and a field holding a function; no other field', async () => {
    const { got, want } = await read({
      'lib.ts': LIB,
      'panel.ts': [
        "import { helper } from './lib';",
        'declare function on(...cbs: unknown[]): void;',
        'export class Panel {',
        '  onUnload = () => {};',
        '  onLoad = function () {};',
        '  width = 1;',
        ['  handler = «helper;', `$root -> ${HELPER}`],
        '  static tick() {}',
        '  get size() { return 1; }',
        '  open() {',
        [
          '    on(this.«open, this.«onUnload, this.«onLoad);',
          'open -> panel.ts/Panel#open().',
          'open -> panel.ts/Panel#onUnload.',
          'open -> panel.ts/Panel#onLoad.',
        ],
        '    on(this.width, this.size, this.handler);',
        // 2026-12-22 (owner request): `Panel.x` reads the class Panel as a value, called or not.
        [
          '    setTimeout(«Panel.«tick, 1); this.«open.bind(this);',
          'open -> panel.ts/Panel#',
          'open -> panel.ts/Panel#tick().',
          'open -> panel.ts/Panel#open().',
        ],
        ['    this.open(); this.onUnload(); «Panel.tick();', 'open -> panel.ts/Panel#'],
        '  }',
        '}',
        ['on(«Panel.«tick);', '$root -> panel.ts/Panel#', '$root -> panel.ts/Panel#tick().'],
      ],
      'private.ts': [
        'declare function on(...cbs: unknown[]): void;',
        'export class Hidden {',
        '  #run() {}',
        '  #close = () => {};',
        [
          '  go() { on(this.«#run, this.«#close); }',
          'go -> private.ts/Hidden##run().',
          'go -> private.ts/Hidden##close.',
        ],
        '}',
      ],
      'app.ts': [
        "import { Panel } from './panel';",
        'declare function on(...cbs: unknown[]): void;',
        'export function start(panel: Panel) {',
        [
          '  on(panel.«open, panel.«onUnload, panel.width, panel.handler);',
          'start -> panel.ts/Panel#open().',
          'start -> panel.ts/Panel#onUnload.',
        ],
        '}',
      ],
    });
    expect(got).toEqual(want);
  });

  it('JavaScript: a method of an object the file made, bound or passed', async () => {
    const { got, want } = await read({
      'fragments.js': ['export default class Fragments { sync() {} next() {} }'],
      'deck.js': [
        "import Fragments from './fragments.js';",
        'const fragments = new Fragments();',
        [
          'export const api = { sync: fragments.«sync.bind(fragments), next: fragments.«next };',
          '$root -> fragments.js/Fragments#sync().',
          '$root -> fragments.js/Fragments#next().',
        ],
        'fragments.sync();',
      ],
    });
    expect(got).toEqual(want);
  });
});

describe('JavaScript: CommonJS exports', () => {
  it('what a module gives to module.exports is used there', async () => {
    const { got, want } = await read({
      'lib.js': [
        'function helper() {}',
        'function other() {}',
        [
          'module.exports = { «helper, renamed: «other };',
          '$root -> lib.js/helper().',
          '$root -> lib.js/other().',
        ],
      ],
      'use.js': [
        "const { helper } = require('./lib.js');",
        ['setTimeout(«helper, 1);', '$root -> lib.js/helper().'],
      ],
    });
    expect(got).toEqual(want);
  });
});

describe('Python: where a function is used as a value', () => {
  const PY_LIB: readonly Line[] = [
    'LIMIT = 3',
    'def helper(*args): ...',
    'def tag(f): return f',
    'class Box:',
    '    def open(self): ...',
  ];
  const PY = 'lib.py/helper().';

  it('each form that evaluates a function`s name and does not call it', async () => {
    const { got, want } = await read({
      'lib.py': PY_LIB,
      'use.py': [
        'import lib',
        'from lib import helper, helper as go',
        ['sorted([1], key=«helper)', `$root -> ${PY}`],
        ['list(map(«go, [1]))', `$root -> ${PY}`],
        ['print(lib.«helper)', `$root -> ${PY}`],
        [
          'TABLE = {"a": «helper, "b": [«helper], "c": («helper, 1)}',
          ...Array<string>(3).fill(`$root -> ${PY}`),
        ],
        ['again = «helper', `$root -> ${PY}`],
        ['«helper.tag = 1', `$root -> ${PY}`],
        ['def giver():'],
        ['    return «helper', `giver -> ${PY}`],
        'def pick(flag):',
        ['    return «helper if flag else None or «go', `pick -> ${PY}`, `pick -> ${PY}`],
        'def outer():',
        '    def inner(): ...',
        ['    yield «inner', 'outer -> use.py/outer().inner().'],
        ['    print(f"{«helper}")', `outer -> ${PY}`],
        'class Panel:',
        ['    handler = «helper', `$root -> ${PY}`],
        '    def run(self):',
        ['        self.cb = self.«run', 'run -> use.py/Panel#run().'],
        ['        return self.«stop', 'run -> use.py/Panel#stop().'],
        '    def stop(self): ...',
      ],
    });
    expect(got).toEqual(want);
  });

  it('a default value is evaluated where the def is', async () => {
    const { got, want } = await read({
      'lib.py': PY_LIB,
      'use.py': [
        'from lib import helper',
        ['def register(cb=«helper): ...', `$root -> ${PY}`],
        'def outer():',
        ['    def inner(cb=«helper): ...', `outer -> ${PY}`],
        ['    return «inner', 'outer -> use.py/outer().inner().'],
        // A method's default runs in the class body, and that when the file does.
        'class Panel:',
        ['    def m(self, cb=«helper): ...', `$root -> ${PY}`],
      ],
    });
    expect(got).toEqual(want);
  });

  // 2026-12-22 (owner request): Python evaluates a class it tests against, catches or matches; each is
  // a use, none a call.
  it('a class read as a value: isinstance, except, a class pattern, a member read', async () => {
    const { got, want } = await read({
      'lib.py': PY_LIB,
      'use.py': [
        'from lib import Box',
        'def check(x):',
        ['    if isinstance(x, «Box): return 1', 'check -> lib.py/Box#'],
        '    try:',
        '        pass',
        ['    except «Box:', 'check -> lib.py/Box#'],
        '        pass',
        '    match x:',
        ['        case «Box():', 'check -> lib.py/Box#'],
        '            return 2',
        ['    return «Box.«open', 'check -> lib.py/Box#', 'check -> lib.py/Box#open().'],
      ],
    });
    expect(got).toEqual(want);
  });

  it('what is no use of a function has no edge, the one that is has', async () => {
    const { got, want } = await read({
      'lib.py': PY_LIB,
      'use.py': [
        'from lib import helper, tag, LIMIT, Box',
        // 2026-12-22 (owner request): a class passed is used; `Box()` is a call, no use.
        ['helper(); print(LIMIT, «Box, Box())', '$root -> lib.py/Box#'],
        '@tag',
        'def tagged(x: helper) -> helper: ...',
        'def shadow(helper): return helper',
        'print([helper for helper in [1]])',
        'import lib',
        'def hidden(lib): return lib.helper',
        'def own(cb):',
        '    inner = cb',
        '    print(cb, inner)',
        'class Panel:',
        '    @property',
        '    def size(self): return 1',
        '    def read(self): return self.size',
        'print(helper=1)',
        '__all__ = ["helper"]',
        ['print(«helper)', '$root -> lib.py/helper().'],
      ],
    });
    expect(got).toEqual(want);
  });
});

/** `<line - offset> <fqn> <status> <reason> <confidence> <resolvedBy>`, the four as JSON, of each edge of `type` to a function. */
function toFunctions(graph: GraphPayload, type: string, file: string, offset: number): string[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return graph.edges
    .filter((e) => e.type === type && byId.get(e.source)?.data?.['file'] === file)
    .map((e) => {
      const range = String(byId.get(e.source)?.data?.['range']);
      const line = Number(e.data?.['line'] ?? range.split(':')[0]) - offset;
      const said = ['status', 'reason', 'confidence', 'resolvedBy'].map((k) =>
        JSON.stringify(e.data?.[k] ?? null),
      );
      return `${line} ${String(byId.get(e.target)?.data?.['fqn'])} ${said.join(' ')}`;
    })
    .filter((row) => row.includes('().'))
    .toSorted();
}

/**
 * `<name> <status> <reason> <confidence> <resolvedBy> <target>` of each site of `kind` in `path`, the
 * target only where it is a function of the workspace.
 */
async function answersOf(path: string, kind: string, files: Workspace): Promise<string[]> {
  const registry = createLanguageRegistry();
  for (const language of BUILTIN_LANGUAGES) registry.register(language);
  registry.freeze();
  const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });
  const extracted = await Promise.all(
    Object.entries(files).map(async ([rel, lines]) => {
      const bytes = new TextEncoder().encode(lines.map(textOf).join('\n'));
      const walked = {
        path: wsPath(rel),
        parent: wsPath('.'),
        language: rel.endsWith('.py') ? 'python' : 'typescript',
        sizeBytes: bytes.byteLength,
        revision_id: createHash('sha256').update(bytes).digest('hex'),
      };
      const result = await tier.run(walked, bytes);
      if (result.kind !== 'extracted') throw new Error(`${rel}: ${result.kind}`);
      return result.file;
    }),
  );
  const sealed = sealExtractedFiles(extracted);
  if (sealed.kind !== 'ok') throw new Error('seal failed');
  const chain = new ChainResolver([
    new PythonPathResolver(),
    new TsPathResolver(),
    new NullResolver(),
  ]);
  await chain.open({ rootPath: '/ws', definitions: createDefinitionLookup(sealed.set) });
  const sites = sealed.set.files.get(wsPath(path))?.refSites ?? [];
  const { resolutions } = await chain.resolve(wsPath(path), sites);
  return resolutions.flatMap(({ status, reason, confidence, resolvedBy, target }, i) => {
    const site = sites[i];
    if (site?.kind !== kind || site.nameParts.at(-1) === 'given') return [];
    const fqn = target?.filePath !== undefined && target.fqn.endsWith('().') ? target.fqn : '-';
    return [
      [site.nameParts.join('.'), status, reason ?? '-', confidence, resolvedBy, fqn].join(' '),
    ];
  });
}

/** The answers of `e()` and of `given(e)`, for each `callee` e, each kind in a workspace of its own. */
async function bothOf(
  path: string,
  { lib, head, callee }: { lib: Workspace; head: readonly string[]; callee: readonly string[] },
  indent: string,
): Promise<(readonly string[])[]> {
  const answers = async (kind: string, write: (e: string) => string) =>
    await answersOf(path, kind, {
      ...lib,
      [path]: [...head, ...callee.map((e) => `${indent}${write(e)}`)],
    });
  return [
    await answers('call', (e) => `${e}()`),
    // `lib` of lib.helper is a use too, and no callee here.
    (await answers('reference', (e) => `given(${e})`)).filter(
      (row, i, rows) => !/^(lib|loose) /.test(row) || i === rows.length - 1,
    ),
  ];
}

/** `<name> <status> <reason>` of each answer. */
const statuses = (rows: readonly string[] | undefined) =>
  rows?.map((row) => row.split(' ').slice(0, 3).join(' '));

describe('the rule: a use names the functions a call at the same place would call', () => {
  // The calls and the uses are each read in a workspace of their own, so an answer that needs what the
  // other file holds (a built-in some file calls) differs.
  it('each answer, refused and external ones too, is the call`s', async () => {
    const py = {
      lib: { 'lib.py': ['def helper(): ...', 'class Box: ...', 'LIMIT = 1'] },
      head: [
        'import lib',
        'from lib import Box, LIMIT, helper, missing',
        'from os import getcwd',
        'def given(x): ...',
        'def run(loose):',
      ],
      callee: [
        'helper',
        'lib.helper',
        'Box',
        'LIMIT',
        'missing',
        'getcwd',
        'loose.m',
        'nowhere',
        'len',
        'lib',
      ],
    };
    const ts = {
      lib: {
        'lib.ts': ['export function helper() {}', 'export class Box {}', 'export const limit = 1;'],
      },
      head: [
        "import * as lib from './lib';",
        "import { Box, helper, limit, missing } from './lib';",
        "import { cwd } from 'node:process';",
        'declare function given(x: unknown): void; declare const loose: any;',
      ],
      callee: [
        'helper',
        'lib.helper',
        'Box',
        'limit',
        'missing',
        'cwd',
        'loose.m',
        'nowhere',
        'parseInt',
        'lib',
      ],
    };
    const [pyCalls, pyUses] = await bothOf('m.py', py, '    ');
    const [tsCalls, tsUses] = await bothOf('m.ts', ts, '');
    expect(pyUses).toEqual(pyCalls);
    expect(tsUses).toEqual(tsCalls);
    expect(statuses(pyCalls)).toContain('len external builtin');
    expect(statuses(tsCalls)).toContain('parseInt external builtin');
    expect(pyCalls).toHaveLength(py.callee.length);
    // A module nobody can read may bind any name, so `len` may not be the builtin.
    const starred = { ...py, head: ['from json import *', ...py.head], callee: ['len'] };
    const [starCalls, starUses] = await bothOf('m.py', starred, '    ');
    expect(starUses).toEqual(starCalls);
    expect(statuses(starUses)).toEqual(['len unresolved wildcard']);
    expect(tsCalls).toHaveLength(ts.callee.length);
  });

  // Each expression `e`, written once as `e();` and once as `given(e);`. No target is written here: the
  // CALLS of the first is what the second must give, but for what is no function.
  it('Python: resolved, ambiguous, and refused', async () => {
    const head = [
      'import lib',
      'from lib import Base, helper, missing',
      'from os import getcwd',
      'def given(x): ...',
      'def run(base: Base, loose):',
    ];
    const callee = ['base.m', 'helper', 'lib.helper', 'missing', 'getcwd', 'loose.m', 'nowhere'];
    const graph = await graphOf({
      'lib.py': [
        'def helper(): ...',
        'class Base:',
        '    def m(self): ...',
        'class Sub(Base):',
        '    def m(self): ...',
      ],
      'calls.py': [...head, ...callee.map((e) => `    ${e}()`)],
      'uses.py': [...head, ...callee.map((e) => `    given(${e})`)],
    });
    const calls = toFunctions(graph, 'CALLS', 'calls.py', head.length);
    const uses = toFunctions(graph, 'REFERENCES', 'uses.py', head.length);
    expect(uses).toEqual(calls);
    // A Base may be a Sub, whose own m then runs: one edge to each, as CALLS (BMO-266).
    expect(calls.map((row) => row.split(' ').slice(0, 3).join(' '))).toEqual([
      '1 `lib.py`/Base#m(). "ambiguous"',
      '1 `lib.py`/Sub#m(). "ambiguous"',
      '2 `lib.py`/helper(). "resolved"',
      '3 `lib.py`/helper(). "resolved"',
    ]);
  });

  it('TypeScript: a rebound name, an overridden method, a barrel and an untyped object', async () => {
    const head = [
      "import { helper, renamed, Base, turned } from './barrel';",
      'declare function given(x: unknown): void;',
      'declare const base: Base; declare const loose: any;',
    ];
    const callee = ['helper', 'renamed', 'base.run', 'loose.run', 'turned'];
    const graph = await graphOf({
      'lib.ts': [
        'export function helper() {}',
        'export class Base { run() {} }',
        'export class Sub extends Base { run() {} }',
        'export let turned = () => {}; turned = helper;',
      ],
      'barrel.ts': ["export * from './lib';", "export { helper as renamed } from './lib';"],
      'calls.ts': [...head, ...callee.map((e) => `${e}();`)],
      'uses.ts': [...head, ...callee.map((e) => `given(${e});`)],
    });
    const calls = toFunctions(graph, 'CALLS', 'calls.ts', head.length);
    expect(toFunctions(graph, 'REFERENCES', 'uses.ts', head.length)).toEqual(calls);
    expect(calls.map((row) => row.split(' ').slice(0, 2).join(' '))).toEqual([
      '1 `lib.ts`/helper().',
      '2 `lib.ts`/helper().',
      '3 `lib.ts`/Base#run().',
    ]);
  });
});

/** Every method, function and class finding of hub, centrality and community, nothing below its place. */
function dependents(graph: GraphPayload) {
  const { rules } = ANALYZE_DEFAULTS;
  const { findings, skipped } = analyze(graph, {
    ...ANALYZE_DEFAULTS,
    rules: {
      ...rules,
      hub: { ...rules.hub, top: 99, minCount: 1 },
      centrality: { ...rules.centrality, top: 99 },
      community: { ...rules.community, top: 99, members: 99 },
    },
  });
  const about = (rule: string, name: string) =>
    findings
      .filter((f) => f.ruleId === rule && f.message.includes(name))
      // hub and centrality say more of their own calls (loop 14 decision 657), community of the workspace's.
      .map((f) => f.message.replace(rule === 'community' ? /; calls.*$/ : /; .*$/, ''));
  return { about, skipped, findings };
}

// Loop 13 decisions 596 and 603: hub, centrality and community count a function used as a value. It
// replaces 13O-a's pin that they did not.
describe('analyze reads the uses (sprint 13O-b)', () => {
  const USERS = ['a', 'b', 'c'];

  it('TypeScript: a function no code calls, but three functions pass and a table holds', async () => {
    const graph = await graphOf({
      'lib.ts': ['export function planted() {}', 'export function lonely() {}'],
      'table.ts': ["import { planted } from './lib';", 'export const table = { run: planted };'],
      ...Object.fromEntries(
        USERS.map((name) => [
          `${name}.ts`,
          ["import { planted } from './lib';", `export function ${name}(on: any) { on(planted); }`],
        ]),
      ),
    });
    const { about, skipped } = dependents(graph);
    expect(about('hub', 'planted')).toEqual([
      'method planted: fan-in 4 (distinct callers: 0, others using it as a value: 4)',
    ]);
    expect(about('hub', 'lonely')).toEqual([]);
    // The table is the module's own: table.ts's MODULE is its user, the edge table.ts -> planted
    // (2026-12-22), so planted has 4 in the function graph too and nothing is left out.
    expect(about('centrality', 'planted')).toEqual([
      expect.stringContaining('in-degree 4 (#1), out-degree 0 (5 functions and classes)'),
    ]);
    expect(about('community', '(functions and classes)')).toEqual([
      expect.stringMatching(
        /: 5 functions and classes, .*: planted 4, a 1, b 1, c 1, table\.ts 1$/,
      ),
    ]);
    expect(skipped.centrality).not.toHaveProperty('REFERENCES');
    expect(skipped.community).not.toHaveProperty('REFERENCES');
    expect(skipped.hub).not.toHaveProperty('REFERENCES');
  });

  it('TypeScript: a field that holds a function, called and passed through the field', async () => {
    const graph = await graphOf({
      'panel.ts': [
        'export class Panel {',
        '  onUnload = () => {};',
        '  title = "x";',
        '  wire(on: any) { on(this.onUnload, this.title); }',
        '  close() { this.onUnload(); }',
        '  drop() { this.onUnload(); }',
        '}',
      ],
    });
    const { about } = dependents(graph);
    expect(about('hub', 'onUnload')).toEqual([
      'method onUnload: fan-in 3 (distinct callers: 2, others using it as a value: 1)',
    ]);
    // wire, close and drop, and Panel, which defines the field's function (2026-12-22).
    expect(about('centrality', 'onUnload')).toEqual([
      expect.stringContaining('in-degree 4 (#1), out-degree 0 (5 functions and classes)'),
    ]);
  });

  it('TypeScript: a field assigned again stands for every function written in it, and no other', async () => {
    const graph = await graphOf({
      'panel.ts': [
        'function named() {}',
        'export class Panel {',
        '  told: () => void = () => {};',
        '  untold: () => void = () => {};',
        '  set() { this.told = () => {}; this.untold = named; }',
        '  fire() { this.told(); this.untold(); }',
        '}',
      ],
    });
    const { about } = dependents(graph);
    // told may hold either of the two functions written in it, and fire calls the field.
    const one = 'fan-in 1 (distinct callers)';
    expect(about('hub', 'method told')).toEqual([`method told: ${one}`, `method told: ${one}`]);
    // The known limit (uses.ts): no edge says that untold holds named, so fire is not its caller.
    expect(about('hub', 'method untold')).toEqual([`method untold: ${one}`]);
    expect(about('hub', 'method named')).toEqual([
      'method named: fan-in 1 (distinct callers: 0, others using it as a value: 1)',
    ]);
  });

  it('Python: a function passed, and one that may be either of two', async () => {
    const graph = await graphOf({
      'lib.py': [
        'def planted(): ...',
        'class Base:',
        '    def m(self): ...',
        'class Sub(Base):',
        '    def m(self): ...',
      ],
      'use.py': [
        'from lib import Base, planted',
        'def one(xs): return map(planted, xs)',
        'def two(on, base: Base): on(base.m)',
      ],
    });
    const { about, skipped } = dependents(graph);
    expect(about('hub', 'planted')).toEqual([
      'method planted: fan-in 1 (distinct callers: 0, others using it as a value: 1)',
    ]);
    // base.m is Base's or Sub's: one place, in neither one's fan-in.
    expect(about('hub', 'method m')).toEqual([]);
    expect(skipped.hub?.REFERENCES).toEqual({ ambiguous: 1 });
  });

  it('with no use and no call through a field, says what it said before', async () => {
    const graph = await graphOf({
      'lib.ts': [
        'export function helper() {}',
        'export class Box { title = "x"; size() { return 1; } }',
      ],
      'use.ts': [
        "import { helper } from './lib';",
        'export function one() { helper(); }',
        'export function two() { helper(); one(); }',
      ],
    });
    expect(graph.edges.filter((e) => e.type === 'REFERENCES')).toEqual([]);
    const { findings, skipped } = dependents(graph);
    // Loop 14 decision 657: was the workspace's calls, 3 of 3 resolved, on each method row.
    const none = '; no unresolved call names it';
    expect(findings.filter((f) => f.ruleId === 'hub').map((f) => f.message)).toEqual([
      'module lib.ts: fan-in 1 (modules that import it)',
      `method helper: fan-in 2 (distinct callers)${none}`,
      'module use.ts: fan-out 1 (modules it imports)',
      `method one: fan-in 1 (distinct callers)${none}`,
      'method one: fan-out 1 (distinct callees); its only call is resolved',
      'method two: fan-out 2 (distinct callees); all 2 of its calls are resolved',
    ]);
    // helper, one and two are joined; Box and its size are not.
    expect(JSON.stringify([skipped.hub, skipped.centrality, skipped.community])).toBe(
      '[{"CALLS":{},"IMPORTS":{}},{"CALLS":{},"IMPORTS":{}},{"CALLS":{"singleton":2},"IMPORTS":{}}]',
    );
  });
});
