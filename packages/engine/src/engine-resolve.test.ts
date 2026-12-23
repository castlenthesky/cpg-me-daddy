// The resolve pass through createEngine (U6c.2a, BMO-50): index and watch write resolved edges, and
// verify's identity-invariants and resolution-health read them. Expected values: each Python ladder
// rung's [resolution] section (hand-written from the source), BMO-50's acceptance lines, the doc
// comments of resolve-pass.ts, verify.ts and watch.ts, python-path.ts's rules applied by hand, and
// controller decisions 121, 123, 131, 138 (a same-revision rewrite applies when its resolve edges
// differ) and 139 (one CALLS edge per CALL), and for U6d.1b decisions 148 and 155 (the resolution
// carrier is resolve output too, so it follows every re-resolve), and for U6c.1-ts part 2 decisions
// 205 and 206.2 (ts-path.ts's rules applied by hand; fixtures/resolver/ts-layered's [resolution]),
// and for sprint 87 part 1 decision 214 (a), (f) (engine.ts's and watch.ts's doc comments,
// ts-project.ts's rules applied by hand). Nothing is captured from running cpg.

import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createExtractor, type Extractor } from '@cpg/extract';
import { isWorkspacePath, type GraphDelta, type WorkspacePath } from '@cpg/model';
import {
  NullResolver,
  PythonPathResolver,
  TsPathResolver,
  unresolved,
  type DefinitionLookup,
  type PythonPathOptions,
  type RefSite,
  type ResolutionReason,
  type ResolveBatch,
  type Resolver,
  type TsProjectConfig,
} from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp, WriteReceipt } from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine, defaultResolvers, type EngineDeps } from './engine';
import type { CheckResult, CpgEngine, IndexConfig, StoreTarget, WatchEvent } from './port';
import type { ResolverOptions } from './resolve-pass';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function put(root: string, spec: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
}

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-resolve-'));
  roots.push(root);
  await put(root, spec);
  return root;
}

interface Built {
  readonly engine: CpgEngine;
  readonly memory: MemoryStore;
  readonly ops: WriteOp[];
  /** The receipt of each op in `ops`, at the same index. */
  readonly receipts: WriteReceipt[];
}

/** An engine whose memory store records every op it is handed (`onWrite` sees each first). */
function build(deps: Partial<EngineDeps> = {}, onWrite?: (op: WriteOp) => void): Built {
  const memory = createMemoryStore();
  const ops: WriteOp[] = [];
  const receipts: WriteReceipt[] = [];
  const recording: MemoryStore = {
    ...memory,
    async write(op) {
      ops.push(op);
      onWrite?.(op);
      const receipt = await memory.write(op);
      receipts.push(receipt);
      return receipt;
    },
  };
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore: recording, ...deps },
  );
  return { engine, memory, ops, receipts };
}

async function indexed(root: string, built: Built = build(), config: Partial<IndexConfig> = {}) {
  const session = await built.engine.connect(TARGET, { readOnly: false });
  const report = await built.engine.index(
    { config: { root, ...config }, session, resumeFrom: null },
    noop,
    never,
  );
  return { ...built, report, session };
}

async function checks(built: { readonly engine: CpgEngine }, root: string) {
  const session = await built.engine.connect(TARGET, { readOnly: true });
  const report = await built.engine.verify(session, { root }, null);
  const find = (id: string): CheckResult => {
    const row = report.checks.find((c) => c.id === id);
    if (row === undefined) throw new Error(`no ${id} row`);
    return row;
  };
  return { identity: find('identity-invariants'), health: find('resolution-health') };
}

const RESOLUTION = new Set(['CALLS', 'IMPORTS', 'LOADS', 'INHERITS_FROM']);
/**
 * A [resolution] line: CALLS and IMPORTS carry `status`, INHERITS_FROM `relation` (schema 04), LOADS
 * nothing (BMO-204).
 */
async function resolutionLines(memory: MemoryStore): Promise<string[]> {
  const { edges } = await memory.readAll();
  return edges
    .filter((e) => e.type !== undefined && RESOLUTION.has(e.type))
    .map((e) => {
      if (e.type === 'LOADS') return `LOADS ${e.source} -> ${e.target}`;
      const key = e.type === 'INHERITS_FROM' ? 'relation' : 'status';
      return `${e.type} ${e.source} -> ${e.target} ${key}=${String(e.data?.[key])}`;
    })
    .toSorted();
}

const CARRIER = ['resolution_status', 'resolution_reason', 'target_module'] as const;
/** Each node the store holds with a resolution carrier: `<id> <each carrier property as JSON>`. */
async function carrierLines(memory: MemoryStore): Promise<string[]> {
  const { nodes } = await memory.readAll();
  return nodes
    .filter((n) => n.data?.['resolution_status'] !== undefined)
    .map((n) =>
      [
        n.id,
        ...CARRIER.flatMap((k) => (n.data?.[k] === undefined ? [] : [JSON.stringify(n.data[k])])),
      ].join(' '),
    )
    .toSorted();
}

const replaceOf = (ops: readonly WriteOp[], file: string) => {
  const op = ops.find((o) => o.kind === 'replace-file' && o.file === file);
  if (op?.kind !== 'replace-file') throw new Error(`no replace-file for ${file}`);
  return op;
};

const edgesOf = (files: readonly { path: string; edges: number }[]) =>
  files.find((f) => f.path === 'main.py')?.edges;

const RUNG_06 = {
  'main.py': 'from util import helper\n\n\ndef main():\n    helper()\n',
  'util.py': 'def helper():\n    pass\n',
};
const HELPER = '`util.py`/helper().';
const MAIN_CALL = 'file:main.py:CALL:main:0';
const MAIN_IMPORT = 'file:main.py:IMPORT:$root:0';

// ── the ladder ──

const LADDER = join(__dirname, '../../../fixtures/ladder');

function section(rung: string, name: string): string[] {
  const out: string[] = [];
  let inSection = false;
  for (const raw of readFileSync(join(LADDER, rung, 'expected.cpg'), 'utf8').split('\n')) {
    const text = raw.replace(/(^|\s)#.*$/, '').trim();
    if (text === '') continue;
    const header = /^\[(\w+)\]$/.exec(text)?.[1];
    if (header !== undefined) inSection = header === name;
    else if (inSection) out.push(text.split(/\s+/).join(' '));
  }
  return out.toSorted();
}

const hasPython = (dir: string): boolean =>
  readdirSync(dir, { withFileTypes: true }).some((e) =>
    e.isDirectory() ? hasPython(join(dir, e.name)) : e.name.endsWith('.py'),
  );

describe('defaultResolvers (U6c.3a: the links the harness wraps)', () => {
  // Reworked for controller decision 205: ts-path joins between python-path and null.
  it('builds python-path, ts-path, then null, fresh on every call', () => {
    const first = defaultResolvers({ sourceRoots: [] });
    const second = defaultResolvers({ sourceRoots: [] });
    expect(first.map((link) => link.id)).toStrictEqual(['python-path', 'ts-path', 'null']);
    expect(first[0]).toBeInstanceOf(PythonPathResolver);
    expect(first[1]).toBeInstanceOf(TsPathResolver);
    expect(first[2]).toBeInstanceOf(NullResolver);
    for (const [n, link] of second.entries()) expect(link).not.toBe(first[n]);
  });

  it('hands python-path the options it is given (a source root resolves the import)', async () => {
    const root = await tree({
      'lib/pkg/__init__.py': 'def f():\n    pass\n',
      'main.py': 'from pkg import f\n',
    });
    const config = { resolve: { python: { sourceRoots: ['lib'] } } };
    const { memory } = await indexed(root, build({ createResolvers: defaultResolvers }), config);
    expect(await resolutionLines(memory)).toEqual([
      `IMPORTS ${MAIN_IMPORT} -> \`lib/pkg/__init__.py\`/f(). status=resolved`,
      // BMO-204: the statement loads the package found under the source root (it binds f).
      `LOADS ${MAIN_IMPORT} -> \`lib/pkg/__init__.py\`/`,
    ]);
  });
});

describe('index writes the resolve pass into the store (BMO-50; the ladder)', () => {
  it("every Python rung: the store's CALLS, IMPORTS and INHERITS_FROM equal its [resolution]", async () => {
    const rungs = readdirSync(LADDER, { withFileTypes: true })
      .filter((e) => e.isDirectory() && hasPython(join(LADDER, e.name, 'ws')))
      .map((e) => e.name);
    // Not vacuous: the cross-file rungs are in it.
    expect(rungs).toEqual(expect.arrayContaining(['06-import', '07-package', '13-inherits']));
    const problems: string[] = [];
    for (const rung of rungs) {
      // oxlint-disable-next-line no-await-in-loop -- one rung at a time
      const { memory } = await indexed(join(LADDER, rung, 'ws'));
      // oxlint-disable-next-line no-await-in-loop -- one rung at a time
      const got = await resolutionLines(memory);
      const want = section(rung, 'resolution');
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        problems.push(`${rung}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("a caller written before its definer: the caller's op carries the definer's SYMBOL row", async () => {
    const { ops, report } = await indexed(await tree(RUNG_06));
    const replaces = ops.flatMap((o) => (o.kind === 'replace-file' ? [o.file] : []));
    expect(replaces).toEqual(['main.py', 'util.py']);
    const main = replaceOf(ops, 'main.py');
    expect(main.nodes.filter((n) => n.label === 'SYMBOL' && n.key === HELPER)).toHaveLength(1);
    expect(
      main.edges
        .filter((e) => e.toKey === HELPER)
        .map((e) => `${e.type} ${e.fromKey}`)
        .toSorted(),
    ).toEqual([`CALLS ${MAIN_CALL}`, `IMPORTS ${MAIN_IMPORT}`]);
    expect(report.warnings).toEqual([]);
  });

  it("decision 123: one CALLS row per CALL, with the resolver's properties", async () => {
    const { ops } = await indexed(await tree({ 'g.py': 'def g():\n    pass\n\n\ng()\nlen([])\n' }));
    const calls = replaceOf(ops, 'g.py').edges.filter((e) => e.type === 'CALLS');
    expect(calls.map((e) => `${e.fromKey} -> ${e.toKey} ${JSON.stringify(e.properties)}`)).toEqual([
      'file:g.py:CALL:$root:0 -> `g.py`/g(). {"status":"resolved","confidence":0.9,"resolvedBy":"python-path"}',
      'file:g.py:CALL:$root:1 -> site:python-stdlib`len(). {"status":"external","reason":"builtin","confidence":1,"resolvedBy":"python-path"}',
    ]);
  });

  it("decision 139: an import-shadowed builtin call has one CALLS edge, the resolver's", async () => {
    const { memory } = await indexed(
      await tree({ 'm.py': 'def len(x):\n    pass\n', 'x.py': 'from m import len\nlen([])\n' }),
    );
    expect(await resolutionLines(memory)).toEqual([
      'CALLS file:x.py:CALL:$root:0 -> `m.py`/len(). status=resolved',
      'IMPORTS file:x.py:IMPORT:$root:0 -> `m.py`/len(). status=resolved',
      'LOADS file:x.py:IMPORT:$root:0 -> `m.py`/',
    ]);
  });

  it('IndexedFile.edges counts the resolve edges; a dry run counts the same', async () => {
    const root = await tree(RUNG_06);
    const { report, ops } = await indexed(root);
    const main = replaceOf(ops, 'main.py');
    expect(main.edges.filter((e) => e.type === 'IMPORTS')).toHaveLength(1);
    const dry = await build().engine.index(
      { config: { root }, session: null, resumeFrom: null },
      noop,
      never,
    );
    expect(edgesOf(report.files)).toBe(main.edges.length);
    expect(edgesOf(dry.files)).toBe(main.edges.length);
  });
});

// ── TypeScript (controller decisions 205, 206.2): ts-path writes the IMPORTS edges of relative
// imports. Sprint 88b (decisions 233, 234): it answers call and base sites too, so the store also
// holds TypeScript CALLS and INHERITS_FROM; the describe after this one compares them. ──

const TS_LAYERED = join(__dirname, '../../../fixtures/resolver/ts-layered');

function sectionOf(expected: string, name: string): string[] {
  const out: string[] = [];
  let inSection = false;
  for (const raw of readFileSync(expected, 'utf8').split('\n')) {
    const text = raw.replace(/(^|\s)#.*$/, '').trim();
    if (text === '') continue;
    const header = /^\[(\w+)\]$/.exec(text)?.[1];
    if (header !== undefined) inSection = header === name;
    else if (inSection) out.push(text.split(/\s+/).join(' '));
  }
  return out.toSorted();
}

const importsOnly = (lines: readonly string[]): string[] =>
  lines.filter((l) => l.startsWith('IMPORTS '));
/** BMO-204: a [resolution] section's IMPORTS and LOADS lines. */
const importsAndLoads = (lines: readonly string[]): string[] =>
  lines.filter((l) => l.startsWith('IMPORTS ') || l.startsWith('LOADS '));

const hasTypeScript = (dir: string): boolean =>
  readdirSync(dir, { withFileTypes: true }).some((e) =>
    e.isDirectory() ? hasTypeScript(join(dir, e.name)) : /\.(ts|tsx|mts|cts)$/.test(e.name),
  );

const LAYERED_IMPORTS = [
  'IMPORTS file:src/api/routes.ts:IMPORT:$root:0 -> `src/services/item_service.ts`/ItemService# status=resolved',
  'IMPORTS file:src/main.ts:IMPORT:$root:0 -> `src/api/routes.ts`/ItemAPI# status=resolved',
  'IMPORTS file:src/main.ts:IMPORT:$root:0 -> `src/api/routes.ts`/route(). status=resolved',
  'IMPORTS file:src/main.ts:IMPORT:$root:1 -> `src/database/db.ts`/Database# status=resolved',
  'IMPORTS file:src/main.ts:IMPORT:$root:2 -> `src/services/item_service.ts`/ItemService# status=resolved',
  // Sprint 86c (decision 211(c)): an interface by `import type`, an exported const, a const exported
  // as another name (its own fqn), an enum, and a type alias by `import type`.
  'IMPORTS file:src/services/item_service.ts:IMPORT:$root:0 -> `src/database/db.ts`/Row# status=resolved',
  'IMPORTS file:src/services/item_service.ts:IMPORT:$root:1 -> `src/database/db.ts`/Database# status=resolved',
  'IMPORTS file:src/services/limits.ts:IMPORT:$root:0 -> `src/database/db.ts`/DEFAULT_PATH. status=resolved',
  'IMPORTS file:src/services/limits.ts:IMPORT:$root:0 -> `src/database/db.ts`/MAX_ROWS. status=resolved',
  'IMPORTS file:src/services/limits.ts:IMPORT:$root:0 -> `src/database/db.ts`/Status# status=resolved',
  'IMPORTS file:src/services/limits.ts:IMPORT:$root:1 -> `src/api/routes.ts`/Handler# status=resolved',
];

describe("index writes ts-path's IMPORTS edges (controller decision 205)", () => {
  it("every TypeScript rung and ts-layered: the store's IMPORTS and LOADS (BMO-204) equal the [resolution] IMPORTS and LOADS", async () => {
    const rungs = readdirSync(LADDER, { withFileTypes: true })
      .filter((e) => e.isDirectory() && hasTypeScript(join(LADDER, e.name, 'ws')))
      .map((e) => join(LADDER, e.name));
    expect(rungs.map((r) => r.slice(LADDER.length + 1))).toEqual(
      expect.arrayContaining(['10-ts-import', '11-ts-receiver-call', '12-tsx-routing']),
    );
    const problems: string[] = [];
    let compared = 0;
    for (const dir of [...rungs, TS_LAYERED]) {
      // oxlint-disable-next-line no-await-in-loop -- one workspace at a time
      const { memory } = await indexed(join(dir, 'ws'));
      // oxlint-disable-next-line no-await-in-loop -- one workspace at a time
      const got = importsAndLoads(await resolutionLines(memory));
      const want = importsAndLoads(sectionOf(join(dir, 'expected.cpg'), 'resolution'));
      compared += want.length;
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        problems.push(`${dir}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      }
    }
    expect(problems).toEqual([]);
    // Not vacuous: rung 10's IMPORTS and LOADS lines, ts-layered's eleven IMPORTS and eight LOADS.
    expect(compared).toBe(21);
  });

  it('ts-layered: its [resolution] is the eleven edges; the IMPORTs that write none carry why', async () => {
    expect(importsOnly(sectionOf(join(TS_LAYERED, 'expected.cpg'), 'resolution'))).toEqual(
      LAYERED_IMPORTS,
    );
    const { memory } = await indexed(join(TS_LAYERED, 'ws'));
    expect(importsOnly(await resolutionLines(memory))).toEqual(LAYERED_IMPORTS);
    // Sprint 87 part 2 (decision 214 (d)): `node:fs` is a Node.js built-in, external with reason
    // builtin and no edge; `./defaults.json` is non-code, which no resolver handles (no-resolver).
    // limits.ts's third name, `Mode`, is a value and a type in db.ts: two fqns, refused
    // (no-definition, its module found, decision 193); its other three names wrote edges ('').
    // item_service.ts's `import type { Row }` wrote its edge, so it carries nothing. main.ts now
    // reaches its three modules through tsconfig paths, a `#` import and a workspace package.
    expect((await carrierLines(memory)).filter((l) => l.includes(':IMPORT:'))).toEqual([
      'file:src/config.ts:IMPORT:$root:0 ["external"] ["builtin"] [""]',
      'file:src/config.ts:IMPORT:$root:1 ["unresolved"] ["no-resolver"] [""]',
      'file:src/services/limits.ts:IMPORT:$root:0 ["","","unresolved",""] ["","","no-definition",""] ["","","src/database/db.ts",""]',
    ]);
  });

  it('a TypeScript import whose module is missing, and one whose name is not exported, write no edge and say why', async () => {
    const root = await tree({
      'a.ts':
        "import { gone } from './gone';\nimport { g } from './b';\nimport { f } from './b';\n",
      'b.ts': 'export function f() {}\nfunction g() {}\n',
    });
    const { memory } = await indexed(root);
    expect(await resolutionLines(memory)).toEqual([
      'IMPORTS file:a.ts:IMPORT:$root:2 -> `b.ts`/f(). status=resolved',
      // BMO-204: both statements load b.ts, whatever they bind; ./gone loads nothing.
      'LOADS file:a.ts:IMPORT:$root:1 -> `b.ts`/',
      'LOADS file:a.ts:IMPORT:$root:2 -> `b.ts`/',
    ]);
    expect(await carrierLines(memory)).toEqual([
      'file:a.ts:IMPORT:$root:0 ["unresolved"] ["module-not-found"] [""]',
      'file:a.ts:IMPORT:$root:1 ["unresolved"] ["name-not-exported"] ["b.ts"]',
    ]);
  });
});

// Sprint 88b's NEEDS_U9 held rung 11's `g.greet()` line, a member call on a value; BMO-229 R1a
// (decisions 378, 379) answers it through the declared type (`const g = new Greeter()`, rule 5b), so
// every line a TypeScript rung states is now compared.

describe("index writes ts-path's CALLS and INHERITS_FROM edges (sprint 88b, decisions 233, 234)", () => {
  it("every TypeScript rung and ts-layered: the store's resolution edges equal the [resolution]", async () => {
    const rungs = readdirSync(LADDER, { withFileTypes: true })
      .filter((e) => e.isDirectory() && hasTypeScript(join(LADDER, e.name, 'ws')))
      .map((e) => join(LADDER, e.name));
    const problems: string[] = [];
    let compared = 0;
    for (const dir of [...rungs, TS_LAYERED]) {
      // oxlint-disable-next-line no-await-in-loop -- one workspace at a time
      const { memory } = await indexed(join(dir, 'ws'));
      // oxlint-disable-next-line no-await-in-loop -- one workspace at a time
      const got = await resolutionLines(memory);
      const want = sectionOf(join(dir, 'expected.cpg'), 'resolution');
      compared += want.length;
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        problems.push(`${dir}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      }
    }
    expect(problems).toEqual([]);
    // Not vacuous: rung 10's IMPORTS, CALLS and LOADS, rung 11's `new Greeter()` and `g.greet()`
    // (BMO-229 R1a), ts-layered's eleven IMPORTS, eleven CALLS (two by rule 5b, three more by its
    // this-property form, BMO-229 R1b, one to a property member, R1e) and eight LOADS (BMO-204).
    expect(compared).toBe(35);
  });

  // BMO-229 R1a: main.ts's `db.connect(..)` (`const db = new Database()`) and routes.ts's
  // `api.getItems()` (`api: ItemAPI`) are typed by rule 5b and left this list. BMO-229 R1b
  // (decision 409): item_service.ts's `this.db.insert(..)` and `this.db.all()` (`db: Database`) and
  // routes.ts's `this.service.list()` (`service: ItemService`) write edges and left it too; db.ts's
  // `this.rows.push(..)` (`rows: Row[]`) is the built-in Array's, external builtin. routes.ts's
  // `createItem = async (..) => this.service.create(..)` is a field initializer, outside the region.
  // BMO-229 R1e (decision 410): main.ts's `api.createItem(..)` resolves to the class field
  // `ItemAPI#createItem.` (tsc: a PropertyDeclaration) and left it too. A2b (decision 417): the field
  // arrow is METHOD ItemAPI.createItem, so its call is CALL:ItemAPI.createItem:0 (a field initializer
  // still sets no thisMethod, decision 334: unresolved as before).
  it('ts-layered: each member call rule 5b does not type writes no edge and carries receiver-unknown, or external-root on a host root', async () => {
    const { memory } = await indexed(join(TS_LAYERED, 'ws'));
    expect((await carrierLines(memory)).filter((l) => l.includes(':CALL:'))).toEqual([
      ...['api/routes.ts:CALL:ItemAPI.createItem:0'].map(
        (id) => `file:src/${id} "unresolved" "receiver-unknown"`,
      ),
      'file:src/database/db.ts:CALL:Database.insert:0 "external" "builtin"',
      // BMO-229 R1g (decision 418): `process.argv.slice(2)` is rooted at the host root process.
      'file:src/main.ts:CALL:$root:1 "external" "external-root"',
    ]);
  });

  // lib.ts and main.ts by hand: REFERENCE (ts-path.ts) rules 3 (super), 6 (an import binding, the
  // file's own class, an external binding), 7 (`lib.helper()`, `lib.missing()`, `lib.Base`) and 8
  // (a class expression is the class it is the value of, loop 13 decision 617); applyResolutions' edge and
  // carrier rules.
  const NAMESPACE_AND_BASES = {
    'lib.ts':
      'export function helper(): void {}\nexport class Base {}\nexport const Mixed = class {};\n',
    'main.ts': [
      "import * as lib from './lib';",
      "import { Base, Mixed, helper } from './lib';",
      "import { readFileSync } from 'node:fs';",
      '',
      'export class A extends Base {}',
      'export class B extends lib.Base {}',
      'export class C extends A {',
      '  constructor() {',
      '    super();',
      '    lib.helper();',
      '    helper();',
      "    readFileSync('x');",
      '    lib.missing();',
      '  }',
      '}',
      'export class D extends Mixed {}',
      '',
    ].join('\n'),
  };

  it('a namespace member call, bases across files and a namespace base, external and super(..)', async () => {
    const root = await tree(NAMESPACE_AND_BASES);
    const built = build();
    const { memory } = await indexed(root, built);
    expect(await resolutionLines(memory)).toEqual([
      'CALLS file:main.ts:CALL:C.constructor:1 -> `lib.ts`/helper(). status=resolved',
      'CALLS file:main.ts:CALL:C.constructor:2 -> `lib.ts`/helper(). status=resolved',
      'IMPORTS file:main.ts:IMPORT:$root:1 -> `lib.ts`/Base# status=resolved',
      'IMPORTS file:main.ts:IMPORT:$root:1 -> `lib.ts`/Mixed# status=resolved',
      'IMPORTS file:main.ts:IMPORT:$root:1 -> `lib.ts`/helper(). status=resolved',
      'INHERITS_FROM file:main.ts:TYPE_DECL:A -> `lib.ts`/Base# relation=extends',
      'INHERITS_FROM file:main.ts:TYPE_DECL:B -> `lib.ts`/Base# relation=extends',
      'INHERITS_FROM file:main.ts:TYPE_DECL:C -> `main.ts`/A# relation=extends',
      'INHERITS_FROM file:main.ts:TYPE_DECL:D -> `lib.ts`/Mixed# relation=extends',
      // BMO-204: both './lib' statements load lib.ts; node:fs is external and loads nothing.
      'LOADS file:main.ts:IMPORT:$root:0 -> `lib.ts`/',
      'LOADS file:main.ts:IMPORT:$root:1 -> `lib.ts`/',
    ]);
    expect(await carrierLines(memory)).toEqual([
      'file:main.ts:CALL:C.constructor:0 "unresolved" "receiver-unknown"',
      'file:main.ts:CALL:C.constructor:3 "external" "builtin"',
      'file:main.ts:CALL:C.constructor:4 "unresolved" "no-definition"',
      'file:main.ts:IMPORT:$root:0 ["unresolved"] ["module-binding"] ["lib.ts"]',
      'file:main.ts:IMPORT:$root:2 ["external"] ["builtin"] [""]',
    ]);
    const { health } = await checks(built, root);
    expect(health.state).toBe('pass');
    expect(health.detail).toBe(
      [
        'call 5 sites, unresolved 40.0% (resolved 2, external 1, unresolved 2)',
        'import 5 sites, unresolved 20.0% (resolved 3, external 1, unresolved 1)',
        'receiver 2 sites, unresolved 100.0% (unresolved 2)',
        'receiver-type 2 sites, unresolved 100.0% (unresolved 2)',
        'base 4 sites, unresolved 0.0% (resolved 4)',
        // Loop 13 decision 596: `lib` of lib.helper() and of lib.missing(), a namespace and no function.
        'reference 2 sites, unresolved 100.0% (unresolved 2)',
        'edges CALLS 2, IMPORTS 3, INHERITS_FROM 4',
        'droppedNoSymbol 2',
        'degradedBatches 0, timedOutSites 0',
        'backend ready, restarts 0',
      ].join('; '),
    );
  });
});

describe('index: python-path source roots from config (controller decision 131)', () => {
  const SRC_LAYOUT = {
    'app/src/pkg/__init__.py': 'def f():\n    pass\n',
    'main.py': 'from pkg import f\n',
  };
  const IMPORTED = `IMPORTS ${MAIN_IMPORT} -> \`app/src/pkg/__init__.py\`/f(). status=resolved`;
  /** BMO-204: the statement loads the package found under the auto source root. */
  const LOADED = `LOADS ${MAIN_IMPORT} -> \`app/src/pkg/__init__.py\`/`;

  async function run(config: Partial<IndexConfig>) {
    const seen: unknown[] = [];
    const built = build({
      createResolvers: (o: PythonPathOptions) => {
        seen.push(o.sourceRoots);
        return [new PythonPathResolver(o), new NullResolver()];
      },
    });
    const { memory } = await indexed(await tree(SRC_LAYOUT), built, config);
    return { seen, lines: await resolutionLines(memory) };
  }

  it("absent, or 'auto': every src holding a package or module is a root", async () => {
    expect(await run({})).toEqual({ seen: [['app/src']], lines: [IMPORTED, LOADED] });
    expect(await run({ resolve: { python: { sourceRoots: 'auto' } } })).toEqual({
      seen: [['app/src']],
      lines: [IMPORTED, LOADED],
    });
  });

  it('a list replaces auto: [] leaves the import unresolved, so no edge', async () => {
    expect(await run({ resolve: { python: { sourceRoots: [] } } })).toEqual({
      seen: [[]],
      lines: [],
    });
  });
});

// ── verify: the two checks over what index wrote ──

// Decision 166 (U6c.2d part F): argparse.py's shape. The store holds the resolver's CALLS to the try
// body's import (decision 139 replaces the extractor's I11 edge to the fallback def), the fallback
// defs carry import_fallback, and both verify checks pass.
describe('index: a try/except ImportError fallback (decision 166)', () => {
  it("the try body's import answers; the fallback defs keep their mark; verify passes", async () => {
    const root = await tree({
      'gettext.py': 'def gettext(m):\n    return m\n',
      'argparse.py':
        'try:\n    from gettext import gettext as _\nexcept ImportError:\n    def _(message):\n        return message\n\n\ndef error():\n    _("x")\n',
    });
    const built = await indexed(root);
    expect(await resolutionLines(built.memory)).toEqual([
      'CALLS file:argparse.py:CALL:error:0 -> `gettext.py`/gettext(). status=resolved',
      'IMPORTS file:argparse.py:IMPORT:$root:0 -> `gettext.py`/gettext(). status=resolved',
      'LOADS file:argparse.py:IMPORT:$root:0 -> `gettext.py`/',
    ]);
    const { nodes } = await built.memory.readAll();
    expect(nodes.filter((n) => n.data?.['import_fallback'] === true).map((n) => n.id)).toEqual([
      'file:argparse.py:METHOD:_',
    ]);
    const { identity, health } = await checks(built, root);
    expect([identity.state, health.state]).toEqual(['pass', 'pass']);
  });
});

describe('verify after index: identity-invariants and resolution-health are live (BMO-50)', () => {
  it('rung 06: both pass, and resolution-health reports every kind over its own sites', async () => {
    const root = await tree(RUNG_06);
    const built = await indexed(root);
    const { identity, health } = await checks(built, root);
    expect(identity).toStrictEqual({
      id: 'identity-invariants',
      state: 'pass',
      observed: 0,
      expected: 0,
      localisedTo: [],
      asOfSeq: -1,
    });
    expect(health).toStrictEqual({
      id: 'resolution-health',
      state: 'pass',
      observed: 0,
      expected: 0,
      localisedTo: [],
      detail:
        'call 1 sites, unresolved 0.0% (resolved 1); import 1 sites, unresolved 0.0% (resolved 1); edges CALLS 1, IMPORTS 1, INHERITS_FROM 0; droppedNoSymbol 0; degradedBatches 0, timedOutSites 0; backend ready, restarts 0',
      asOfSeq: -1,
    });
  });

  it('a planted delete of the definer: verify fails identity-invariants, and resolution-health is stale', async () => {
    const root = await tree(RUNG_06);
    const built = await indexed(root);
    const passedThrough = Math.max(...(await built.memory.fileStates()).map((f) => f.seq));
    const planted = built.memory.nextWriteSeq();
    await built.memory.write({ kind: 'delete-file', file: wp('util.py'), seq: planted });
    const { identity, health } = await checks(built, root);
    // Reworked for BMO-147 (was: util.py's SYMBOLs stay, decision 104). Its DEFINES went with its
    // nodes; helper() stays, since main.py's CALLS and IMPORTS still reach it (acceptance 2), and
    // identity-invariants reports both (BMO-50 line 3). Reworked for BMO-204: its module SYMBOL
    // stays too, since main.py's LOADS still reaches it, and identity-invariants counts that edge
    // as a third undefined target (from MAIN_IMPORT, already named).
    const held = (await built.memory.readAll()).nodes.map((n) => n.id);
    expect([held.includes(HELPER), held.includes('`util.py`/')]).toEqual([true, true]);
    expect(identity).toMatchObject({
      state: 'fail',
      observed: 3,
      localisedTo: [MAIN_CALL, MAIN_IMPORT],
      detail: '0 missing targets, 3 undefined targets, 0 virtual root ids',
    });
    expect(health.state).toBe('stale');
    expect(health.detail).toMatch(
      new RegExp(
        `^resolve pass through write seq ${String(passedThrough)} lags the store's write seq ${String(planted)}; call 1 sites`,
      ),
    );
  });

  // Review r2-11: no Python file, so no code-tier write: the pass still runs and is current.
  it('a workspace with no Python: resolution-health passes with no ref sites', async () => {
    const root = await tree({ 'notes.txt': 'n\n' });
    const { health } = await checks(await indexed(root), root);
    expect(health).toMatchObject({
      state: 'pass',
      detail:
        'no ref sites; edges CALLS 0, IMPORTS 0, INHERITS_FROM 0; droppedNoSymbol 0; degradedBatches 0, timedOutSites 0; backend ready, restarts 0',
    });
  });

  it("a re-index whose last code write is a delete-file: the pass runs through that write's seq", async () => {
    const root = await tree(RUNG_06);
    const built = await indexed(root);
    await rm(join(root, 'util.py'));
    const before = built.ops.length;
    await built.engine.index(
      { config: { root }, session: built.session, resumeFrom: null },
      noop,
      never,
    );
    const second = built.ops.slice(before);
    const last = second.at(-1);
    if (last?.kind !== 'delete-file')
      throw new Error('the re-index did not end with a delete-file');
    const planted = built.memory.nextWriteSeq();
    await built.memory.write({ kind: 'delete-file', file: wp('main.py'), seq: planted });
    const { health } = await checks(built, root);
    expect(health.detail).toMatch(
      new RegExp(
        `^resolve pass through write seq ${String(last.seq)} lags the store's write seq ${String(planted)}; `,
      ),
    );
  });

  it('a dry run records no pass: resolution-health is unavailable', async () => {
    const root = await tree(RUNG_06);
    const built = build();
    await built.engine.index({ config: { root }, session: null, resumeFrom: null }, noop, never);
    await built.engine.connect(TARGET, { readOnly: false });
    const { health } = await checks(built, root);
    expect(health).toMatchObject({
      state: 'unavailable',
      detail: 'no resolve pass has run on this store',
    });
  });
});

// ── injected links (EngineDeps.createResolvers) ──

const CAPS = {
  extensions: ['.py'],
  kinds: ['call', 'import', 'base'],
  host: 'headless',
  maxConcurrentFiles: 1,
} as const;

function fakeLink(
  o: { restarts?: number; degradedFor?: string; cannotOpen?: boolean; opened?: string[] } = {},
): Resolver {
  return {
    id: 'fake',
    precision: 'syntactic',
    capabilities: CAPS,
    async open(ws) {
      o.opened?.push(ws.rootPath);
      if (o.cannotOpen === true) throw new Error('open broke');
    },
    async fileChanged() {},
    async resolve(filePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
      const degraded = filePath === o.degradedFor;
      return {
        resolutions: refs.map((r) => unresolved(r, 'fake', 'no-definition')),
        diagnostics: {
          resolverId: 'fake',
          filePath,
          siteCount: refs.length,
          backend: degraded ? 'degraded' : 'ready',
          degraded,
          elapsedMs: 0,
          timedOutSites: 0,
        },
      };
    },
    status: () => ({ resolverId: 'fake', state: 'ready', restarts: o.restarts ?? 0 }),
    async close() {},
  };
}

/**
 * Answers every import site resolved to a SYMBOL nothing holds, at `confidence`; the rest unresolved.
 * U7.1.1: it first asks the lookup for b.py's `x`, so a save that changes that answer reaches it.
 */
function ghostLink(confidence: number): Resolver {
  let definitions: DefinitionLookup | undefined;
  return {
    ...fakeLink(),
    async open(ws) {
      definitions = ws.definitions;
    },
    async resolve(filePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
      definitions?.symbolNamed(wp('b.py'), 'x');
      return {
        resolutions: refs.map((r) =>
          r.kind === 'import'
            ? {
                refId: r.id,
                status: 'resolved',
                target: { fqn: '`b.py`/ghost().' },
                resolvedBy: 'fake',
                confidence,
              }
            : unresolved(r, 'fake', 'no-definition'),
        ),
        diagnostics: {
          resolverId: 'fake',
          filePath,
          siteCount: refs.length,
          backend: 'ready',
          degraded: false,
          elapsedMs: 0,
          timedOutSites: 0,
        },
      };
    },
  };
}

describe('the chain links come from EngineDeps.createResolvers', () => {
  it("decision 121: resolution-health reports the chain's restarts; a degraded batch fails it", async () => {
    const root = await tree(RUNG_06);
    const opened: string[] = [];
    const built = await indexed(
      root,
      build({
        createResolvers: (o) => [
          fakeLink({ restarts: 2, degradedFor: 'main.py', opened }),
          new PythonPathResolver(o),
          new NullResolver(),
        ],
      }),
    );
    const { health } = await checks(built, root);
    expect(health).toMatchObject({ state: 'fail', observed: 1, localisedTo: ['main.py'] });
    // Review r2-14: the backend is status()'s state (ready), not the batch's diagnostics.
    expect(health.detail).toMatch(
      /; degradedBatches 1, timedOutSites 0; backend ready, restarts 2$/,
    );
    // Review r2-9: the chain is opened on the workspace root.
    expect(opened).toEqual([root]);
  });

  it('a pass that fails: a warning, the files still written without resolve edges, and verify fails', async () => {
    const root = await tree(RUNG_06);
    const built = await indexed(
      root,
      build({ createResolvers: () => [fakeLink({ cannotOpen: true })] }),
    );
    expect(built.report.warnings).toEqual(['resolve pass failed: open broke']);
    expect(replaceOf(built.ops, 'main.py').edges.filter((e) => e.type === 'IMPORTS')).toEqual([]);
    expect(await resolutionLines(built.memory)).toEqual([]);
    const { health } = await checks(built, root);
    expect(health).toMatchObject({
      state: 'fail',
      detail: 'the resolve pass failed: open broke',
    });
  });
});

// ── loop 13 decisions 559, 560: a failed pass marks the files it left unresolved out of date ──

/** `<path> <status>`, then the FILE's reason when it has one, per FILE, sorted. */
async function fileLines(memory: MemoryStore): Promise<string[]> {
  return (await memory.readAll()).nodes
    .filter((n) => n.type === 'FILE')
    .map((n) => {
      const { path, status, error_reason: error, stale_reason: stale } = n.data ?? {};
      return [path, status, error, stale]
        .flatMap((part) => (typeof part === 'string' ? [part] : []))
        .join(' ');
    })
    .toSorted();
}
const markStales = (ops: readonly WriteOp[]) =>
  ops.flatMap((op) => (op.kind === 'mark-stale' ? [op] : []));

/** The extractor, failing on one path. */
const failing = (path: string): Extractor => {
  const real = createExtractor();
  return {
    ...real,
    extract: (request) => {
      const got = real.extract(request);
      if (got.kind === 'ok' && got.file.path === path) throw new Error('bad broke');
      return got;
    },
  };
};
const brokenLinks = (): readonly Resolver[] => [fakeLink({ cannotOpen: true })];
const noLinks = (): never => {
  throw new Error('no chain');
};

describe('index: a failed pass marks the files it left unresolved (loop 13 decisions 559, 560)', () => {
  const BROKE = 'resolve pass failed: open broke';
  const MIXED = {
    'a.py': 'from b import f\nf()\n',
    'b.py': 'def f():\n    pass\n',
    'bad.py': 'from b import f\n',
    'side.ts': "import './t';\n",
    't.ts': 'export const t = 1;\n',
  };

  it('one mark-stale after the last code write, stale with the failure for each file with something to resolve; the next good index makes them ready', async () => {
    const root = await tree(MIXED);
    let isBroken = true;
    const built = build({
      extractor: failing('bad.py'),
      createResolvers: (o) => (isBroken ? [fakeLink({ cannotOpen: true })] : defaultResolvers(o)),
    });
    const marked = [
      `a.py stale ${BROKE}`,
      'b.py ready',
      // Error wins (C-WATCH INV-34): the code tier failed it, so the pass never had it.
      'bad.py error internal: bad broke',
      `side.ts stale ${BROKE}`,
      't.ts ready',
    ];
    const { report } = await indexed(root, built);
    expect(report.warnings).toContain(BROKE);
    expect(await fileLines(built.memory)).toEqual(marked);
    const [mark, ...others] = markStales(built.ops);
    expect(others).toEqual([]);
    expect(built.ops.at(-1)).toBe(mark);
    expect(mark?.files).toEqual([
      { file: 'a.py', stale_reason: BROKE },
      { file: 'side.ts', stale_reason: BROKE },
    ]);
    expect((await checks(built, root)).health.state).toBe('fail');

    isBroken = false;
    const start = built.ops.length;
    await indexed(root, built);
    expect(markStales(built.ops.slice(start))).toEqual([]);
    const ready = ['a.py ready', 'b.py ready', marked[2], 'side.ts ready', 't.ts ready'];
    expect(await fileLines(built.memory)).toEqual(ready);
    const fresh = await indexed(root, build({ extractor: failing('bad.py') }));
    expect(await resolutionLines(built.memory)).toEqual(await resolutionLines(fresh.memory));
    expect((await checks(built, root)).health.state).toBe('pass');

    // Over a good graph: the pass that fails writes the files without their edges and says so.
    isBroken = true;
    await indexed(root, built);
    expect(await resolutionLines(built.memory)).toEqual([]);
    expect(await fileLines(built.memory)).toEqual(marked);
  });

  it('a dry run counts the mark as a session does', async () => {
    const root = await tree(MIXED);
    const built = await indexed(root, build({ createResolvers: brokenLinks }));
    const { engine, report } = built;
    // Round two (review 6): the mark's receipt, a.py, bad.py and side.ts, is in the report's count.
    expect(built.receipts.at(-1)?.nodesWritten).toBe(3);
    expect(report.nodesWritten).toBe(summed(built.receipts).nodesWritten);
    const request = { config: { root }, session: null, resumeFrom: null };
    const dry = await engine.index(request, noop, never);
    expect(dry.warnings).toEqual(report.warnings);
    expect(dry.nodesWritten).toBe(report.nodesWritten);
  });

  it('a failed pass that left nothing unresolved marks nothing', async () => {
    const root = await tree({ 'b.py': MIXED['b.py'], 't.ts': MIXED['t.ts'] });
    const built = await indexed(root, build({ createResolvers: noLinks }));
    expect(built.report.warnings).toEqual(['resolve pass failed: no chain']);
    expect(markStales(built.ops)).toEqual([]);
    expect(await fileLines(built.memory)).toEqual(['b.py ready', 't.ts ready']);
  });
});

/** The default links, throwing for each file `broken` names, as it is when asked, with its message. */
const throwingFor =
  (broken: ReadonlyMap<string, string>) =>
  (o: ResolverOptions): readonly Resolver[] =>
    defaultResolvers(o).map((link): Resolver => ({
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      open: (ws) => link.open(ws),
      fileChanged: (file, text) => link.fileChanged(file, text),
      resolve: async (file, refs, ctx) => {
        const message = broken.get(file);
        if (message !== undefined) throw new Error(message);
        return link.resolve(file, refs, ctx);
      },
      ...(link.loads === undefined ? {} : { loads: link.loads.bind(link) }),
      status: () => link.status(),
      close: () => link.close(),
    }));

describe('index: a file whose resolution throws fails alone (loop 13 decision 562)', () => {
  const FILES = {
    'a.py': 'def f():\n    pass\n',
    'b.py': 'from a import f\nf()\n',
    'c.py': 'from a import f\nf()\n',
  };
  const WHY = 'resolve failed: b broke';

  it("every other link is a fresh index's; the file is stale with its own reason, named by the warning and by verify; the next good index makes it ready", async () => {
    const root = await tree(FILES);
    const broken = new Map([['b.py', 'b broke']]);
    const built = build({ createResolvers: throwingFor(broken) });
    const { report } = await indexed(root, built);
    const fresh = await resolutionLines((await indexed(root, build())).memory);
    const ofB = fresh.filter((line) => line.includes('file:b.py'));
    expect(ofB).not.toEqual([]);
    expect(await resolutionLines(built.memory)).toEqual(fresh.filter((l) => !ofB.includes(l)));
    expect(await fileLines(built.memory)).toEqual([
      'a.py ready',
      `b.py stale ${WHY}`,
      'c.py ready',
    ]);
    expect(report.warnings).toEqual([`${WHY}; 1 file(s) left stale: b.py`]);
    expect(markStales(built.ops)).toEqual([built.ops.at(-1)]);
    const { health } = await checks(built, root);
    expect(health).toMatchObject({ state: 'fail', observed: 1, localisedTo: ['b.py'] });
    expect(health.detail).toContain('b.py: b broke');

    broken.clear();
    await indexed(root, built);
    expect(await resolutionLines(built.memory)).toEqual(fresh);
    expect(await fileLines(built.memory)).toEqual(['a.py ready', 'b.py ready', 'c.py ready']);
    expect((await checks(built, root)).health.state).toBe('pass');

    // Over a good graph: its old links go with the write, so none is left to be out of date.
    broken.set('b.py', 'b broke');
    await indexed(root, built);
    expect(await resolutionLines(built.memory)).toEqual(fresh.filter((l) => !ofB.includes(l)));
    expect((await fileLines(built.memory))[1]).toBe(`b.py stale ${WHY}`);
  });

  it('one warning per message, naming its files', async () => {
    const root = await tree(FILES);
    const broken = new Map([
      ['b.py', 'same broke'],
      ['c.py', 'same broke'],
    ]);
    const { report } = await indexed(root, build({ createResolvers: throwingFor(broken) }));
    expect(report.warnings).toEqual([
      'resolve failed: same broke; 2 file(s) left stale: b.py, c.py',
    ]);

    // Round two (review 7): each file says its own failure, not the first one's.
    broken.set('b.py', 'b broke');
    const two = await indexed(root, build({ createResolvers: throwingFor(broken) }));
    expect(two.report.warnings).toEqual([
      `${WHY}; 1 file(s) left stale: b.py`,
      'resolve failed: same broke; 1 file(s) left stale: c.py',
    ]);
    expect(await fileLines(two.memory)).toEqual([
      'a.py ready',
      `b.py stale ${WHY}`,
      'c.py stale resolve failed: same broke',
    ]);
  });
});

// ── watch: a batch resolves its saved files (BMO-50 line 3) ──

interface FakeBackend extends WatchBackend {
  fire(...events: RawWatchEvent[]): void;
}

function fakeBackend(): FakeBackend {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const capabilities = {
    id: 'fake',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  return {
    capabilities,
    async subscribe(_root, events) {
      onEvents = events;
      return {
        capabilities,
        close: async () => {
          onEvents = undefined;
        },
      };
    },
    fire: (...events) => onEvents?.(events),
  };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type BatchEvent = Extract<WatchEvent, { kind: 'batch' }>;

async function watching(
  root: string,
  deps: Partial<EngineDeps> = {},
  config: Partial<IndexConfig> = {},
  onWrite?: (op: WriteOp) => void,
) {
  const backend = fakeBackend();
  const built = build({ watchBackend: backend, ...deps }, onWrite);
  const session = await built.engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    built.engine.watch(
      // Decision 264: a cascade budget no save here reaches, so a save resolves its whole cascade.
      {
        config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000, ...config },
        session,
      },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = () => events.filter((e): e is BatchEvent => e.kind === 'batch');
  const fire = async (kind: RawWatchEvent['kind'], ...paths: string[]): Promise<BatchEvent> => {
    const before = batches().length;
    backend.fire(
      ...paths.map(
        (p) => ({ kind, path: join(root, p), entry: 'file', observedAt: Date.now() }) as const,
      ),
    );
    // Decision 264: the batch's own event, never the cascade event that follows it.
    const own = (): BatchEvent | undefined =>
      batches()
        .slice(before)
        .find((e) => e.cause !== 'cascade');
    await until(() => own() !== undefined, `a batch for ${paths.join(', ')}`);
    const batch = own();
    if (batch === undefined) throw new Error('no batch');
    return batch;
  };
  return { ...built, events, fire, backend, controller };
}

/** Decision 264 (C-WATCH INV-33): the cascade event that follows `batch` at once, if any. */
const cascadeOf = (events: readonly WatchEvent[], batch: BatchEvent): BatchEvent | undefined => {
  const next = events[events.indexOf(batch) + 1];
  return next?.kind === 'batch' && next.cause === 'cascade' ? next : undefined;
};
const cascadeEvent = (events: readonly WatchEvent[], batch: BatchEvent): BatchEvent => {
  const next = cascadeOf(events, batch);
  if (next === undefined) throw new Error('no cascade event follows the batch');
  return next;
};
/** `origins <paths>`, then `<producer> <file>` per delta, of the cascade event; [] when none. */
const cascadeLines = (events: readonly WatchEvent[], batch: BatchEvent): string[] => {
  const next = cascadeOf(events, batch);
  return next === undefined
    ? []
    : [
        `origins ${(next.origins ?? []).join(' ')}`,
        ...next.deltas.map((d) => `${d.producer} ${d.file}`),
      ];
};

const codeDelta = (batch: BatchEvent, file: string): GraphDelta => {
  const delta = batch.deltas.find((d) => d.producer === 'code' && d.file === file);
  if (delta === undefined) throw new Error(`no code delta for ${file}`);
  return delta;
};

describe('watch: each batch runs the pass over its saved files (BMO-50 line 3)', () => {
  // Reworked in U6c.2b's RED (controller: a deleted definer's importers re-resolve too): the delete
  // batch rewrites a.py, so its edge no longer ends on b.py's SYMBOL. BMO-50 line 3's dangling
  // SYMBOL is what verify reports for a delete-file no rewrite follows (the planted delete above).
  it('saving a.py that imports b.py shows an IMPORTS edge; deleting b.py re-resolves a.py, and identity-invariants passes', async () => {
    // Review r2-1/r2-10: a.py already exists (index resolved it), so the save must re-resolve it;
    // r2-2: b.py has a call of its own, so a delete batch that skipped the pass, or kept b.py, shows.
    const root = await tree({ 'a.py': 'x = 1\n', 'b.py': 'def f():\n    pass\n\n\nf()\n' });
    const w = await watching(root);

    await put(root, { 'a.py': 'from b import f\n' });
    const saved = await w.fire('changed', 'a.py');
    expect(codeDelta(saved, 'a.py').addedEdges).toContainEqual({
      source: 'file:a.py:IMPORT:$root:0',
      target: '`b.py`/f().',
      type: 'IMPORTS',
      data: { status: 'resolved' },
    });
    const afterSave = await checks(w, root);
    expect([afterSave.identity.state, afterSave.health.state]).toEqual(['pass', 'pass']);

    await rm(join(root, 'b.py'));
    const deleted = await w.fire('deleted', 'b.py');
    // Decision 264: a.py's rewrite is the cascade event's, after the batch's own.
    expect(deltaLines(deleted)).toEqual(['filesystem b.py', 'code b.py']);
    expect(cascadeLines(w.events, deleted)).toEqual(['origins b.py', 'code a.py']);
    expect(resolveEdgesOf(codeDelta(cascadeEvent(w.events, deleted), 'a.py'))).toEqual([]);
    expect(await resolutionLines(w.memory)).toEqual([]);
    const afterDelete = await checks(w, root);
    expect(afterDelete.identity).toMatchObject({ state: 'pass', observed: 0 });
    // The delete batch's pass probed a.py, found b gone, and resolved it again.
    expect(afterDelete.health).toMatchObject({
      state: 'pass',
      detail:
        'import 1 sites, unresolved 100.0% (unresolved 1); edges CALLS 0, IMPORTS 0, INHERITS_FROM 0; droppedNoSymbol 0; degradedBatches 0, timedOutSites 0; backend ready, restarts 0',
    });
  });

  it("one batch saving a.py and the b.py it imports: the pass sees both, and resolves only the batch's files", async () => {
    // Each file has a ref site: ChainResolver asks no link about a file with none (chain.test.ts,
    // 'no refs: no answers, no link asked'), so a site-less file would never show here.
    const root = await tree({ 'c.py': 'def c():\n    pass\n\n\nc()\n' });
    const passes: string[][] = [];
    const rootsSeen: unknown[] = [];
    const w = await watching(
      root,
      {
        createResolvers: (o) => {
          const resolvedNow: string[] = [];
          passes.push(resolvedNow);
          rootsSeen.push(o.sourceRoots);
          const link = new PythonPathResolver(o);
          const recording: Resolver = {
            id: link.id,
            precision: link.precision,
            capabilities: link.capabilities,
            open: (ws) => link.open(ws),
            fileChanged: (p, t) => link.fileChanged(p, t),
            resolve: (p, refs, ctx) => {
              resolvedNow.push(p);
              return link.resolve(p, refs, ctx);
            },
            // BMO-204: the link's loads, so the watch's passes write LOADS as the default chain's do.
            ...(link.loads === undefined ? {} : { loads: link.loads.bind(link) }),
            status: () => link.status(),
            close: () => link.close(),
          };
          return [recording, new NullResolver()];
        },
      },
      { resolve: { python: { sourceRoots: ['lib'] } } },
    );
    expect(passes).toEqual([['c.py']]);

    await put(root, { 'a.py': 'from b import g\n', 'b.py': 'def g():\n    pass\n\n\ng()\n' });
    const batch = await w.fire('created', 'a.py', 'b.py');
    expect(batch.changes.map((c) => c.path).toSorted()).toEqual(['a.py', 'b.py']);
    expect(codeDelta(batch, 'a.py').addedEdges).toContainEqual({
      source: 'file:a.py:IMPORT:$root:0',
      target: '`b.py`/g().',
      type: 'IMPORTS',
      data: { status: 'resolved' },
    });
    expect(passes).toEqual([['c.py'], ['a.py', 'b.py']]);
    // Review r2-10c: the watch's passes take the config's roots too.
    expect(rootsSeen).toEqual([['lib'], ['lib']]);

    // Review r2-10b: a batch that writes no code tier runs no pass.
    await put(root, { 'notes.txt': 'n\n' });
    await w.fire('created', 'notes.txt');
    expect(passes).toHaveLength(2);
  });

  // Review r2-10d: a pass that fails inside a batch.
  // Post-implementation (sabotage wiring #14): a deleted file leaves the held files, so a later
  // save of its importer resolves against a set without it.
  it("after b.py's delete, saving a.py again no longer resolves into b.py, and identity-invariants passes", async () => {
    const root = await tree({ 'a.py': 'x = 1\n', 'b.py': 'def f():\n    pass\n' });
    const w = await watching(root);
    await put(root, { 'a.py': 'from b import f\n' });
    await w.fire('changed', 'a.py');
    await rm(join(root, 'b.py'));
    await w.fire('deleted', 'b.py');
    // Reworked in U6c.2b's RED: the delete batch rewrote a.py (it was 'fail' before).
    expect((await checks(w, root)).identity.state).toBe('pass');

    await put(root, { 'a.py': 'from b import f\n\n\nf()\n' });
    const again = await w.fire('changed', 'a.py');
    const added = codeDelta(again, 'a.py').addedEdges;
    expect(added.filter((e) => e.type === 'IMPORTS' || e.type === 'CALLS')).toEqual([]);
    expect((await checks(w, root)).identity.state).toBe('pass');
  });

  it('a batch whose pass fails: a warning, the saved file written without resolve edges, and resolution-health fails', async () => {
    const root = await tree({ 'b.py': 'def f():\n    pass\n' });
    let built = 0;
    const w = await watching(root, {
      createResolvers: (o) => {
        built += 1;
        return built === 1
          ? [new PythonPathResolver(o), new NullResolver()]
          : [fakeLink({ cannotOpen: true })];
      },
    });
    const start = w.ops.length;
    await put(root, { 'a.py': 'from b import f\n' });
    const saved = await w.fire('created', 'a.py');
    expect(codeDelta(saved, 'a.py').addedEdges.filter((e) => e.type === 'IMPORTS')).toEqual([]);
    // Loop 13 decision 560: the drain retries the pass once, fails too, and stops.
    const warned = (): string[] => warningsAfter(w.events, saved);
    await until(() => warned().length > 1, 'the warnings');
    await new Promise((done) => setTimeout(done, 200));
    expect(warned()).toEqual([
      'resolve pass failed: open broke',
      'cascade drain failed: open broke; 1 file(s) stay stale until a save resolves them',
    ]);
    expect(built).toBe(3);
    expect(opLines(w.ops.slice(start))).toEqual([
      'merge-filesystem',
      'replace-file a.py',
      'mark-stale',
    ]);
    expect(cascadeLines(w.events, saved)).toEqual(['origins a.py']);
    expect(await fileLines(w.memory)).toEqual([
      'a.py stale resolve pass failed: open broke',
      'b.py ready',
    ]);
    const { health } = await checks(w, root);
    expect(health).toMatchObject({
      state: 'fail',
      detail: 'the resolve pass failed: open broke',
    });
  });
});

// ── U6c.2b: a save re-resolves the files whose imports it changes (controller decisions 138, 139) ──

const opLines = (ops: readonly WriteOp[]): string[] =>
  ops.map((o) =>
    o.kind === 'replace-file' || o.kind === 'delete-file' ? `${o.kind} ${o.file}` : o.kind,
  );
const deltaLines = (batch: BatchEvent): string[] =>
  batch.deltas.map((d) => `${d.producer} ${d.file}`);
const resolveEdgesOf = (delta: GraphDelta): string[] =>
  delta.addedEdges
    .filter((e) => e.type !== undefined && RESOLUTION.has(e.type))
    .map(
      (e) =>
        `${e.type} ${e.source} -> ${e.target}${e.data === undefined ? '' : ` ${JSON.stringify(e.data)}`}`,
    )
    .toSorted();

const summed = (receipts: readonly WriteReceipt[]) => ({
  nodesWritten: receipts.reduce((n, r) => n + r.nodesWritten, 0),
  edgesWritten: receipts.reduce((n, r) => n + r.edgesWritten, 0),
  statementCount: receipts.reduce((n, r) => n + r.statementCount, 0),
});
const seqsOf = (batch: BatchEvent): number[] => batch.deltas.map((d) => d.seq);
const firstSeqOf = (batch: BatchEvent): number => batch.deltas[0]?.seq ?? Number.NaN;

const IMPORTER = {
  'a.py': 'from b import f\n\n\ndef main():\n    f()\n',
  'b.py': 'def f():\n    pass\n',
  'c.py': 'from d import h\n',
  'd.py': 'def h():\n    pass\n',
  'e.py': 'from b import f\n',
};
const realExtractor = createExtractor();
/** The real extractor, with `path`'s nodes, symbols and edges dropped (no MODULE). */
const moduleless = (path: string): Extractor => ({
  ...realExtractor,
  extract: (request) => {
    const got = realExtractor.extract(request);
    return got.kind === 'ok' && got.file.path === path
      ? { kind: 'ok', file: { ...got.file, nodes: [], symbols: [], edges: [] } }
      : got;
  },
});
const noModuleWarnings = (events: readonly WatchEvent[]): string[] =>
  events.flatMap((e) =>
    e.kind === 'warning' && e.message.includes('no MODULE') ? [e.message] : [],
  );
const C_TO_D = 'IMPORTS file:c.py:IMPORT:$root:0 -> `d.py`/h(). status=resolved';

describe('watch: a save rewrites the held files whose import answers it changes (U6c.2b)', () => {
  // Controller decision 205: the held form keeps each TypeScript file's export table (part 1), so a
  // save that renames an export re-resolves its importer exactly as a fresh index would.
  it('saving b.ts renaming the export a.ts imports rewrites a.ts; renaming it back restores the edge', async () => {
    const edge = 'IMPORTS file:a.ts:IMPORT:$root:0 -> `b.ts`/f(). status=resolved';
    // BMO-204: the statement loads b.ts whatever b.ts exports, so this edge never moves.
    const loads = 'LOADS file:a.ts:IMPORT:$root:0 -> `b.ts`/';
    const root = await tree({
      'a.ts': "import { f } from './b';\n",
      'b.ts': 'export function f() {}\n',
    });
    const w = await watching(root);
    expect(await resolutionLines(w.memory)).toEqual([edge, loads]);

    let start = w.ops.length;
    await put(root, { 'b.ts': 'function f() {}\nexport { f as g };\n' });
    const renamed = await w.fire('changed', 'b.ts');
    expect(opLines(w.ops.slice(start))).toEqual([
      'merge-filesystem',
      'replace-file b.ts',
      'replace-file a.ts',
    ]);
    expect(deltaLines(renamed)).toEqual(['filesystem b.ts', 'code b.ts']);
    expect(cascadeLines(w.events, renamed)).toEqual(['origins b.ts', 'code a.ts']);
    expect(await resolutionLines(w.memory)).toEqual([loads]);
    expect(await carrierLines(w.memory)).toEqual([
      'file:a.ts:IMPORT:$root:0 ["unresolved"] ["name-not-exported"] ["b.ts"]',
    ]);

    start = w.ops.length;
    await put(root, { 'b.ts': 'export function f() {}\n' });
    await w.fire('changed', 'b.ts');
    expect(opLines(w.ops.slice(start))).toEqual([
      'merge-filesystem',
      'replace-file b.ts',
      'replace-file a.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([edge, loads]);
    expect(await carrierLines(w.memory)).toEqual([]);
    const after = await checks(w, root);
    expect([after.identity.state, after.health.state]).toEqual(['pass', 'pass']);
  });

  it("saving b.py renaming the function a.py imports rewrites a.py, unedited: its code delta carries a.py's new edges", async () => {
    const root = await tree(IMPORTER);
    const w = await watching(root);
    const aRevision = replaceOf(w.ops, 'a.py').revision_id;

    let start = w.ops.length;
    await put(root, { 'b.py': 'def g():\n    pass\n' });
    const renamed = await w.fire('changed', 'b.py');
    // Review B4: two dependents, both applied, in path order.
    expect(opLines(w.ops.slice(start))).toEqual([
      'merge-filesystem',
      'replace-file b.py',
      'replace-file a.py',
      'replace-file e.py',
    ]);
    const aOp = replaceOf(w.ops.slice(start), 'a.py');
    expect(aOp.revision_id).toBe(aRevision);
    // Review A9: a dependent's op carries SOURCE_FILE like any other.
    expect(
      aOp.edges.filter((e) => e.type === 'SOURCE_FILE').map((e) => `${e.fromKey} -> ${e.toKey}`),
    ).toEqual(['file:a.py:MODULE:$root -> a.py']);
    // Decision 264: the dependents' rewrites are the cascade event's.
    expect(deltaLines(renamed)).toEqual(['filesystem b.py', 'code b.py']);
    expect(cascadeLines(w.events, renamed)).toEqual(['origins b.py', 'code a.py', 'code e.py']);
    const renamedCascade = cascadeEvent(w.events, renamed);
    // Review A10, as decision 264 splits it: the batch's write sums its own receipts (the
    // merge-filesystem and b.py's), the cascade event's the dependents'.
    expect(renamed.write).toEqual(summed(w.receipts.slice(start, start + 2)));
    expect(renamedCascade.write).toEqual(summed(w.receipts.slice(start + 2)));
    // Review A11: each delta takes the next graph seq; each event's is its last delta's.
    expect(seqsOf(renamed)).toEqual([0, 1].map((n) => n + firstSeqOf(renamed)));
    expect(renamed.graphSeq).toBe(firstSeqOf(renamed) + 1);
    expect(seqsOf(renamedCascade)).toEqual([2, 3].map((n) => n + firstSeqOf(renamed)));
    expect(renamedCascade.graphSeq).toBe(firstSeqOf(renamed) + 3);
    // BMO-204: each dependent's op still carries its LOADS edge to b.py, which b.py still is.
    expect(resolveEdgesOf(codeDelta(renamedCascade, 'e.py'))).toEqual([
      'LOADS file:e.py:IMPORT:$root:0 -> `b.py`/',
    ]);
    const aDelta = codeDelta(renamedCascade, 'a.py');
    expect(aDelta.revision_id).toBe(aRevision);
    expect(aDelta.removedNodeIds).toContain('file:a.py:IMPORT:$root:0');
    expect(resolveEdgesOf(aDelta)).toEqual(['LOADS file:a.py:IMPORT:$root:0 -> `b.py`/']);
    expect(await resolutionLines(w.memory)).toEqual([
      C_TO_D,
      'LOADS file:a.py:IMPORT:$root:0 -> `b.py`/',
      'LOADS file:c.py:IMPORT:$root:0 -> `d.py`/',
      'LOADS file:e.py:IMPORT:$root:0 -> `b.py`/',
    ]);
    const afterRename = await checks(w, root);
    expect([afterRename.identity.state, afterRename.health.state]).toEqual(['pass', 'pass']);

    start = w.ops.length;
    await put(root, { 'b.py': 'def f():\n    pass\n' });
    const restored = await w.fire('changed', 'b.py');
    expect(opLines(w.ops.slice(start))).toEqual([
      'merge-filesystem',
      'replace-file b.py',
      'replace-file a.py',
      'replace-file e.py',
    ]);
    expect(firstSeqOf(restored)).toBe(renamedCascade.graphSeq + 1);
    expect(restored.write).toEqual(summed(w.receipts.slice(start, start + 2)));
    expect(cascadeEvent(w.events, restored).write).toEqual(summed(w.receipts.slice(start + 2)));
    expect(resolveEdgesOf(codeDelta(cascadeEvent(w.events, restored), 'a.py'))).toEqual([
      'CALLS file:a.py:CALL:main:0 -> `b.py`/f(). {"status":"resolved","confidence":0.8,"resolvedBy":"python-path"}',
      'IMPORTS file:a.py:IMPORT:$root:0 -> `b.py`/f(). {"status":"resolved"}',
      'LOADS file:a.py:IMPORT:$root:0 -> `b.py`/',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([
      'CALLS file:a.py:CALL:main:0 -> `b.py`/f(). status=resolved',
      'IMPORTS file:a.py:IMPORT:$root:0 -> `b.py`/f(). status=resolved',
      C_TO_D,
      'IMPORTS file:e.py:IMPORT:$root:0 -> `b.py`/f(). status=resolved',
      'LOADS file:a.py:IMPORT:$root:0 -> `b.py`/',
      'LOADS file:c.py:IMPORT:$root:0 -> `d.py`/',
      'LOADS file:e.py:IMPORT:$root:0 -> `b.py`/',
    ]);
    // The rewrite is the batch's last code write: resolution-health is not stale.
    expect((await checks(w, root)).health.state).toBe('pass');

    // The next batch holds a.py's new answers: an unrelated save rewrites only itself.
    start = w.ops.length;
    await put(root, { 'c.py': 'from d import h\n\n\nh()\n' });
    await w.fire('changed', 'c.py');
    expect(opLines(w.ops.slice(start))).toEqual(['merge-filesystem', 'replace-file c.py']);
  });

  // Reworked for U6d.1b (decisions 148, 155): the edges stay the same (none), but the carrier
  // changes, so the rewrite applies, and target_module never names the deleted file.
  it('a rewrite whose resolve edges stay the same but whose carrier changes is applied, and sends its delta', async () => {
    // a.py's import is unresolved before (b defines no f: name-not-exported, module b.py) and after
    // (no b: module-not-found, no module): no edge either way.
    const root = await tree({ 'a.py': 'from b import f\n', 'b.py': 'x = 1\n' });
    const w = await watching(root);
    expect(await carrierLines(w.memory)).toEqual([
      'file:a.py:IMPORT:$root:0 ["unresolved"] ["name-not-exported"] ["b.py"]',
    ]);
    const start = w.ops.length;
    await rm(join(root, 'b.py'));
    const deleted = await w.fire('deleted', 'b.py');
    expect(opLines(w.ops.slice(start))).toEqual([
      'delete-file b.py',
      'merge-filesystem',
      'replace-file a.py',
    ]);
    expect(deltaLines(deleted)).toEqual(['filesystem b.py', 'code b.py']);
    expect(cascadeLines(w.events, deleted)).toEqual(['origins b.py', 'code a.py']);
    expect(await carrierLines(w.memory)).toEqual([
      'file:a.py:IMPORT:$root:0 ["unresolved"] ["module-not-found"] [""]',
    ]);
    const after = await checks(w, root);
    // Its seq counts (decision 98), so a record that missed it would be stale.
    expect([after.identity.state, after.health.state]).toEqual(['pass', 'pass']);
    expect(after.health.detail).toContain('import 1 sites, unresolved 100.0% (unresolved 1)');
  });

  // The old case's purpose, kept (decision 138): a dependent whose answers differ only where nothing
  // is written (an import answer's confidence) is rewritten, revision-unchanged, with no delta.
  // Reworked in U7.1.1's RED: b.py's save renames the `x` the link read, so a.py is in the cascade.
  it('a rewrite whose resolve output stays the same is written, revision-unchanged, and sends no delta', async () => {
    let passes = 0;
    const root = await tree({ 'a.py': 'from b import f\n', 'b.py': 'x = 1\n' });
    const w = await watching(root, {
      createResolvers: () => {
        passes += 1;
        return [ghostLink(passes % 2 === 0 ? 0.6 : 0.5)];
      },
    });
    // A rank-2 answer to a SYMBOL nothing holds writes no edge: its carrier is its status alone.
    expect(await carrierLines(w.memory)).toEqual([
      'file:a.py:IMPORT:$root:0 ["resolved"] [""] [""]',
    ]);
    const start = w.ops.length;
    await put(root, { 'b.py': 'y = 1\n' });
    const changed = await w.fire('changed', 'b.py');
    expect(opLines(w.ops.slice(start))).toEqual([
      'merge-filesystem',
      'replace-file b.py',
      'replace-file a.py',
    ]);
    expect(deltaLines(changed)).toEqual(['filesystem b.py', 'code b.py']);
    // Decision 264: the rewrite was written, so a cascade event follows; it was not applied, so it
    // carries no delta.
    expect(cascadeLines(w.events, changed)).toEqual(['origins b.py']);
    expect(w.receipts.at(-1)).toMatchObject({ applied: false });
    expect(await carrierLines(w.memory)).toEqual([
      'file:a.py:IMPORT:$root:0 ["resolved"] [""] [""]',
    ]);
  });

  // Reworked for loop 13 decision 560: the pass after the failed one is the drain's, with no save.
  it('the pass after a failed one rewrites every held file, so the edges the failure left out come back', async () => {
    const root = await tree({
      'a.py': 'x = 1\n',
      'b.py': 'def f():\n    pass\n',
      'c.py': 'y = 1\n',
      'x.py': 'z = 1\n',
    });
    let built = 0;
    const w = await watching(root, {
      // Review B3: x.py has no MODULE (and no ref site), so its rewrite has no SOURCE_FILE to attach.
      extractor: moduleless('x.py'),
      createResolvers: (o) => {
        built += 1;
        return built === 2
          ? [fakeLink({ cannotOpen: true })]
          : [new PythonPathResolver(o), new NullResolver()];
      },
    });
    const noModuleBefore = noModuleWarnings(w.events);
    const start = w.ops.length;
    await put(root, { 'a.py': 'from b import f\n' });
    const failed = await w.fire('changed', 'a.py');
    // The mark's event, then the drain's.
    const cascades = (): BatchEvent[] =>
      w.events.filter((e): e is BatchEvent => e.kind === 'batch' && e.cause === 'cascade');
    await until(() => cascades().length > 1, "the drain's event");
    expect(built).toBe(3);
    expect(opLines(w.ops.slice(start))).toEqual([
      'merge-filesystem',
      'replace-file a.py',
      'mark-stale',
      'replace-file a.py',
      'replace-file b.py',
      'replace-file c.py',
      'replace-file x.py',
    ]);
    // The other rewrites changed nothing; a.py's brought its IMPORTS back.
    expect(deltaLines(failed)).toEqual(['filesystem a.py', 'code a.py']);
    expect(cascadeLines(w.events, failed)).toEqual(['origins a.py']);
    expect(cascades().map((e) => [e.origins, e.deltas.map((d) => d.file)])).toEqual([
      [['a.py'], []],
      [['a.py'], ['a.py']],
    ]);
    expect(await fileLines(w.memory)).toEqual(
      ['a.py', 'b.py', 'c.py', 'x.py'].map((p) => `${p} ready`),
    );
    expect(await resolutionLines(w.memory)).toEqual([
      'IMPORTS file:a.py:IMPORT:$root:0 -> `b.py`/f(). status=resolved',
      'LOADS file:a.py:IMPORT:$root:0 -> `b.py`/',
    ]);
    const after = await checks(w, root);
    expect([after.identity.state, after.health.state]).toEqual(['pass', 'pass']);
    // A dependent's rewrite says nothing about its MODULE: that was said when it was first written.
    expect(noModuleWarnings(w.events)).toEqual(noModuleBefore);
  });
});

// Post-implementation (sabotage watch #9, a test gap; review B3's abort row): a stop that begins
// while a dependent is being written writes no further dependent and emits no batch.
// ── U6d.1b (decisions 148, 155): the carrier follows every re-resolve. Expected values from
// python-path.ts's rules applied by hand: with b.py's f renamed, `from b import f` is
// name-not-exported (module b.py) and main's `f()` binds nothing at $root (no-definition). ──
describe('watch: the resolution carrier follows each re-resolve (U6d.1b)', () => {
  it('resolved to unresolved adds the carrier; unresolved to resolved removes it; an edge never carries one', async () => {
    const root = await tree(IMPORTER);
    const w = await watching(root);
    expect(await carrierLines(w.memory)).toEqual([]);

    await put(root, { 'b.py': 'def g():\n    pass\n' });
    await w.fire('changed', 'b.py');
    expect(await carrierLines(w.memory)).toEqual([
      'file:a.py:CALL:main:0 "unresolved" "no-definition"',
      'file:a.py:IMPORT:$root:0 ["unresolved"] ["name-not-exported"] ["b.py"]',
      'file:e.py:IMPORT:$root:0 ["unresolved"] ["name-not-exported"] ["b.py"]',
    ]);
    expect(await withEdgeAndCarrier(w.memory)).toEqual([]);

    await put(root, { 'b.py': 'def f():\n    pass\n' });
    await w.fire('changed', 'b.py');
    expect(await carrierLines(w.memory)).toEqual([]);
    const { nodes } = await w.memory.readAll();
    const aImport = nodes.find((n) => n.id === 'file:a.py:IMPORT:$root:0');
    expect(
      Object.keys(aImport?.data ?? {}).filter(
        (k) => k.startsWith('resolution_') || k === 'target_module',
      ),
    ).toEqual([]);
    expect(await withEdgeAndCarrier(w.memory)).toEqual([]);
  });

  it('an unchanged answer writes nothing: a held file whose edgeless answers hold is not rewritten', async () => {
    const root = await tree({
      'a.py': 'import numpy\nfrom b import gone\n',
      'b.py': 'x = 1\n',
      'c.py': 'y = 1\n',
    });
    const w = await watching(root);
    const before = await carrierLines(w.memory);
    expect(before).toEqual([
      'file:a.py:IMPORT:$root:0 ["unresolved"] ["module-not-found"] [""]',
      'file:a.py:IMPORT:$root:1 ["unresolved"] ["name-not-exported"] ["b.py"]',
    ]);
    const start = w.ops.length;
    await put(root, { 'c.py': 'y = 2\n' });
    const batch = await w.fire('changed', 'c.py');
    expect(opLines(w.ops.slice(start))).toEqual(['merge-filesystem', 'replace-file c.py']);
    expect(deltaLines(batch)).toEqual(['filesystem c.py', 'code c.py']);
    expect(await carrierLines(w.memory)).toEqual(before);
  });
});

// Sprint 89c round two (review B G1; decisions 272, 273, C-RESOLVE INV-28 and INV-29): a save of a
// definer re-resolves its dependent, and the store then holds the dependent's new base answers and
// target_symbol, never the old ones. main.py imports Shape from base.py and subclasses it; renaming
// Shape away leaves both the import and the base without an edge; renaming it back restores both.
describe('watch: the base carrier and target_symbol follow each re-resolve (decisions 272, 273)', () => {
  it("a definer's save rewrites its dependent's base lists and target_symbol in the store", async () => {
    const SHAPE = '`base.py`/Shape#';
    const root = await tree({
      'base.py': 'class Shape:\n    pass\n',
      'main.py': 'from base import Shape\n\n\nclass Square(Shape):\n    pass\n',
    });
    const w = await watching(root);
    const carried = async () => {
      const { nodes } = await w.memory.readAll();
      const square = nodes.find((n) => n.id === 'file:main.py:TYPE_DECL:Square')?.data ?? {};
      const imp = nodes.find((n) => n.id === 'file:main.py:IMPORT:$root:0')?.data ?? {};
      return {
        base_names: square['base_names'],
        base_resolution_status: square['base_resolution_status'],
        base_target_symbol: square['base_target_symbol'],
        target_symbol: imp['target_symbol'],
        inherits: (await resolutionLines(w.memory)).filter((l) => l.startsWith('INHERITS_FROM')),
      };
    };
    const linked = {
      base_names: ['Shape'],
      base_resolution_status: ['resolved'],
      base_target_symbol: [SHAPE],
      target_symbol: [SHAPE],
      inherits: [`INHERITS_FROM file:main.py:TYPE_DECL:Square -> ${SHAPE} relation=extends`],
    };
    expect(await carried()).toEqual(linked);

    await put(root, { 'base.py': 'class Other:\n    pass\n' });
    await w.fire('changed', 'base.py');
    expect(await carried()).toEqual({
      base_names: ['Shape'],
      base_resolution_status: ['unresolved'],
      base_target_symbol: [''],
      target_symbol: [''],
      inherits: [],
    });

    await put(root, { 'base.py': 'class Shape:\n    pass\n' });
    await w.fire('changed', 'base.py');
    expect(await carried()).toEqual(linked);
  });
});

/** Every IMPORT or CALL the store holds with both a resolve edge from it and a carrier (I: never). */
async function withEdgeAndCarrier(memory: MemoryStore): Promise<string[]> {
  const { nodes, edges } = await memory.readAll();
  const sources = new Set(
    edges.filter((e) => e.type === 'CALLS' || e.type === 'IMPORTS').map((e) => e.source),
  );
  return nodes
    .filter((n) => sources.has(n.id) && n.data?.['resolution_status'] !== undefined)
    .map((n) => n.id);
}

describe("watch: a stop during the dependents' writes (U6c.2b, post-implementation)", () => {
  it('stops after the write in flight: the next dependent is never written', async () => {
    const root = await tree(IMPORTER);
    let armed = false;
    let stopWatch = noop;
    const w = await watching(root, {}, {}, (op) => {
      if (armed && op.kind === 'replace-file' && op.file === 'a.py') stopWatch();
    });
    stopWatch = () => w.controller.abort();
    const start = w.ops.length;
    const batchesBefore = w.events.filter((e) => e.kind === 'batch').length;
    armed = true;
    await put(root, { 'b.py': 'def g():\n    pass\n' });
    w.backend.fire({
      kind: 'changed',
      path: join(root, 'b.py'),
      entry: 'file',
      observedAt: Date.now(),
    });
    await until(() => w.events.some((e) => e.kind === 'closed'), 'closed');
    expect(opLines(w.ops.slice(start))).toEqual([
      'merge-filesystem',
      'replace-file b.py',
      'replace-file a.py',
    ]);
    expect(w.events.filter((e) => e.kind === 'batch')).toHaveLength(batchesBefore);
  });
});

// ── U6c.2d (controller decision 163a): an __init__.py makes its directory a package, and an absolute
// import never searches a package's own directory; a plain directory is searched last ──

describe('watch: an __init__.py created or deleted changes what an absolute import finds (decision 163a)', () => {
  it('creating app/__init__.py re-resolves app/main.py to module-not-found, a quiet save writes nothing more, deleting it finds app/util.py again', async () => {
    const root = await tree({
      'app/main.py': 'from util import helper\n',
      'app/util.py': 'def helper():\n    pass\n',
      'c.py': 'y = 1\n',
    });
    const w = await watching(root);
    const FOUND =
      'IMPORTS file:app/main.py:IMPORT:$root:0 -> `app/util.py`/helper(). status=resolved';
    // BMO-204: found in app/ (decision 163a's last root), the statement loads app/util.py.
    const LOADED = 'LOADS file:app/main.py:IMPORT:$root:0 -> `app/util.py`/';
    expect(await resolutionLines(w.memory)).toEqual([FOUND, LOADED]);

    const created = w.ops.length;
    await put(root, { 'app/__init__.py': '# a package now\n' });
    await w.fire('created', 'app/__init__.py');
    expect(opLines(w.ops.slice(created))).toEqual([
      'merge-filesystem',
      'replace-file app/__init__.py',
      'replace-file app/main.py',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(await carrierLines(w.memory)).toEqual([
      'file:app/main.py:IMPORT:$root:0 ["unresolved"] ["module-not-found"] [""]',
    ]);

    // Decision 138: an unchanged answer writes nothing.
    const quiet = w.ops.length;
    await put(root, { 'c.py': 'y = 2\n' });
    await w.fire('changed', 'c.py');
    expect(opLines(w.ops.slice(quiet))).toEqual(['merge-filesystem', 'replace-file c.py']);

    const deleted = w.ops.length;
    await rm(join(root, 'app', '__init__.py'));
    await w.fire('deleted', 'app/__init__.py');
    expect(opLines(w.ops.slice(deleted))).toEqual([
      'delete-file app/__init__.py',
      'merge-filesystem',
      'replace-file app/main.py',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([FOUND, LOADED]);
    expect(await carrierLines(w.memory)).toEqual([]);
  });
});

// ── sprint 87 part 1 (controller decision 214 (a), (f)): the TypeScript project configuration ──

const j = (value: unknown): string => JSON.stringify(value);

describe('index hands the links the TypeScript project configuration (sprint 87, decision 214 (a))', () => {
  it('createResolvers gets tsProject, read from the files the walk admitted', async () => {
    const root = await tree({
      'package.json': j({ name: 'root', workspaces: ['packages/*'] }),
      'tsconfig.json': '{ // alias\n "compilerOptions": { "paths": { "@/*": ["./src/*"] } }, }',
      'packages/a/package.json': j({ name: '@w/a', exports: { '.': './src/index.ts' } }),
      'packages/a/src/index.ts': 'export const a = 1;\n',
      'node_modules/dep/package.json': j({ name: 'dep' }),
      'dist/tsconfig.json': j({ compilerOptions: { baseUrl: '.' } }),
      'src/main.ts': "import { a } from '@w/a';\n",
    });
    const seen: ResolverOptions[] = [];
    const built = build({
      createResolvers: (o) => {
        seen.push(o);
        return defaultResolvers(o);
      },
    });
    const { report } = await indexed(root, built);
    expect(seen.map((o) => o.sourceRoots)).toEqual([[]]);
    expect(seen[0]?.tsProject).toStrictEqual({
      tsconfigs: new Map([
        [
          '',
          {
            kind: 'tsconfig',
            paths: { base: '', entries: [{ pattern: '@/*', substitutions: ['./src/*'] }] },
          },
        ],
      ]),
      packageJsons: new Map([
        ['', { kind: 'package', name: 'root' }],
        ['packages/a', { kind: 'package', name: '@w/a', exports: { '.': './src/index.ts' } }],
      ]),
      workspacePackages: new Map([['@w/a', 'packages/a']]),
    });
    expect(report.warnings).toEqual([]);
  });

  it('a configuration file it cannot read is a warning; an ignored one is not read', async () => {
    const root = await tree({
      '.gitignore': 'local/\n',
      'local/tsconfig.json': '{',
      'tsconfig.json': '{ "compilerOptions": ',
      'a.ts': 'export const a = 1;\n',
    });
    const seen: ResolverOptions[] = [];
    const { report } = await indexed(
      root,
      build({
        createResolvers: (o) => {
          seen.push(o);
          return defaultResolvers(o);
        },
      }),
    );
    expect(report.warnings).toEqual(['ts config: tsconfig.json: not valid JSON']);
    expect([...(seen[0]?.tsProject?.tsconfigs.keys() ?? [])]).toEqual(['']);
    // Review r2-2: the entry itself is unknown, never a guess beside a warning.
    expect(seen[0]?.tsProject?.tsconfigs.get('')).toStrictEqual({
      kind: 'unknown',
      reason: 'tsconfig.json: not valid JSON',
    });
  });
});

const TS_CAPS = {
  extensions: ['.ts'],
  kinds: ['import'],
  host: 'headless',
  maxConcurrentFiles: 1,
} as const;

/** Answers every site unresolved, its reason `reasonOf(options.tsProject)`: what the link was given. */
function configLink(
  reasonOf: (project: TsProjectConfig | undefined) => ResolutionReason,
  options: ResolverOptions,
): Resolver {
  return {
    ...fakeLink(),
    capabilities: TS_CAPS,
    async resolve(filePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
      const reason = reasonOf(options.tsProject);
      return {
        resolutions: refs.map((r) => unresolved(r, 'fake', reason)),
        diagnostics: {
          resolverId: 'fake',
          filePath,
          siteCount: refs.length,
          backend: 'ready',
          degraded: false,
          elapsedMs: 0,
          timedOutSites: 0,
        },
      };
    },
  };
}

/** No root tsconfig.json: module-binding; an unknown one: wildcard; paths: module-not-found; else no-definition. */
function rootTsconfigReason(project: TsProjectConfig | undefined): ResolutionReason {
  const entry = project?.tsconfigs.get('');
  if (entry === undefined) return 'module-binding';
  if (entry.kind === 'unknown') return 'wildcard';
  return entry.paths !== undefined ? 'module-not-found' : 'no-definition';
}

/** An unknown workspace: wildcard; packages/a's package.json held: module-not-found; else no-definition. */
function memberReason(project: TsProjectConfig | undefined): ResolutionReason {
  if (project === undefined || !(project.workspacePackages instanceof Map)) return 'wildcard';
  return project.packageJsons.has('packages/a') ? 'module-not-found' : 'no-definition';
}

const warningsAfter = (events: readonly WatchEvent[], batch: BatchEvent): string[] =>
  events.slice(events.indexOf(batch) + 1).flatMap((e) => (e.kind === 'warning' ? [e.message] : []));

const PATHS = j({ compilerOptions: { paths: { '@/*': ['./src/*'] } } });
const TS_IMPORTER_SOURCE = { 'src/a.ts': "import { x } from '@/x';\n" };
const TS_IMPORTER = { 'tsconfig.json': PATHS, ...TS_IMPORTER_SOURCE };
const carrier = (reason: string, file = 'src/a.ts') =>
  `file:${file}:IMPORT:$root:0 ["unresolved"] ["${reason}"] [""]`;

describe('watch: a configuration change re-resolves on the same batch (sprint 87, decision 214 (f))', () => {
  it('editing, breaking, deleting and recreating tsconfig.json rewrites the importer each time its answer changes', async () => {
    const root = await tree(TS_IMPORTER);
    const w = await watching(root, {
      createResolvers: (o) => [configLink(rootTsconfigReason, o)],
    });
    expect(await carrierLines(w.memory)).toEqual([carrier('module-not-found')]);

    let start = w.ops.length;
    await put(root, { 'tsconfig.json': '{}' });
    let batch = await w.fire('changed', 'tsconfig.json');
    expect(opLines(w.ops.slice(start))).toEqual(['merge-filesystem', 'replace-file src/a.ts']);
    expect(deltaLines(batch)).toEqual(['filesystem tsconfig.json']);
    expect(cascadeLines(w.events, batch)).toEqual(['origins tsconfig.json', 'code src/a.ts']);
    expect(await carrierLines(w.memory)).toEqual([carrier('no-definition')]);
    expect(warningsAfter(w.events, batch)).toEqual([]);

    // Decision 138: a configuration change that changes no answer rewrites nothing.
    start = w.ops.length;
    await put(root, { 'tsconfig.json': j({ compilerOptions: { strict: true } }) });
    batch = await w.fire('changed', 'tsconfig.json');
    expect(opLines(w.ops.slice(start))).toEqual(['merge-filesystem']);
    expect(deltaLines(batch)).toEqual(['filesystem tsconfig.json']);
    // Decision 264: nothing rewritten or marked, so no cascade event.
    expect(cascadeLines(w.events, batch)).toEqual([]);

    // A file that fails to parse: its answers are unknown, never stale, and the batch says why.
    await put(root, { 'tsconfig.json': '{ "compilerOptions": ' });
    batch = await w.fire('changed', 'tsconfig.json');
    expect(await carrierLines(w.memory)).toEqual([carrier('wildcard')]);
    expect(warningsAfter(w.events, batch)).toEqual(['ts config: tsconfig.json: not valid JSON']);
    // Review A7 (INV-33): the cascade event follows the batch's own at once, then its warnings.
    expect(cascadeLines(w.events, batch)).toEqual(['origins tsconfig.json', 'code src/a.ts']);
    expect(w.events[w.events.indexOf(batch) + 2]).toMatchObject({
      kind: 'warning',
      message: 'ts config: tsconfig.json: not valid JSON',
    });

    start = w.ops.length;
    await writeFile(join(root, 'tsconfig.json'), new Uint8Array([0x7b, 0xff, 0x7d]));
    batch = await w.fire('changed', 'tsconfig.json');
    expect(opLines(w.ops.slice(start))).toEqual(['merge-filesystem']);
    expect(warningsAfter(w.events, batch)).toEqual([
      'ts config: tsconfig.json: could not be read as UTF-8 text',
    ]);

    await rm(join(root, 'tsconfig.json'));
    batch = await w.fire('deleted', 'tsconfig.json');
    expect(await carrierLines(w.memory)).toEqual([carrier('module-binding')]);
    expect(deltaLines(batch)).toEqual(['filesystem tsconfig.json']);
    expect(cascadeLines(w.events, batch)).toEqual(['origins tsconfig.json', 'code src/a.ts']);

    await put(root, { 'tsconfig.json': PATHS });
    await w.fire('created', 'tsconfig.json');
    expect(await carrierLines(w.memory)).toEqual([carrier('module-not-found')]);
  });

  it('a package.json edit re-resolves; deleting the directory that holds one drops it', async () => {
    const root = await tree({
      'package.json': j({ workspaces: ['packages/*'] }),
      'packages/a/package.json': j({ name: '@w/a' }),
      'src/m.ts': "import { a } from '@w/a';\n",
    });
    const w = await watching(root, { createResolvers: (o) => [configLink(memberReason, o)] });
    expect(await carrierLines(w.memory)).toEqual([carrier('module-not-found', 'src/m.ts')]);

    await put(root, { 'packages/a/package.json': '{' });
    let batch = await w.fire('changed', 'packages/a/package.json');
    expect(await carrierLines(w.memory)).toEqual([carrier('wildcard', 'src/m.ts')]);
    expect(warningsAfter(w.events, batch)).toEqual([
      'ts config: packages/a/package.json: not valid JSON',
    ]);

    await rm(join(root, 'packages', 'a'), { recursive: true, force: true });
    const batchCount = () => w.events.filter((e) => e.kind === 'batch').length;
    const before = batchCount();
    w.backend.fire({
      kind: 'deleted',
      path: join(root, 'packages', 'a'),
      entry: 'directory',
      observedAt: Date.now(),
    });
    await until(() => batchCount() > before, 'the directory batch');
    // Decision 264: the batch's own event, which a cascade event follows.
    batch = w.events.filter((e): e is BatchEvent => e.kind === 'batch')[before] ?? batch;
    expect(batch.changes.map((c) => `${c.kind} ${c.entry} ${c.path}`)).toEqual([
      'deleted directory packages/a',
    ]);
    expect(await carrierLines(w.memory)).toEqual([carrier('no-definition', 'src/m.ts')]);
    // Review B7: the batch's ORIGINS are the configuration path it dropped, not the change's path.
    expect(cascadeOf(w.events, batch)?.origins).toEqual(['packages/a/package.json']);
  });

  it('a batch whose write fails is retried from the same held configuration, so the importer is still rewritten', async () => {
    const root = await tree(TS_IMPORTER);
    let failNext = false;
    const w = await watching(
      root,
      { createResolvers: (o) => [configLink(rootTsconfigReason, o)] },
      {},
      (op) => {
        if (failNext && op.kind === 'replace-file' && op.file === 'src/a.ts') {
          failNext = false;
          throw new Error('the write broke once');
        }
      },
    );
    failNext = true;
    await put(root, { 'tsconfig.json': '{}' });
    const batch = await w.fire('changed', 'tsconfig.json');
    expect(failNext).toBe(false);
    expect(await carrierLines(w.memory)).toEqual([carrier('no-definition')]);
    expect(deltaLines(batch)).toEqual(['filesystem tsconfig.json']);
    expect(cascadeLines(w.events, batch)).toEqual(['origins tsconfig.json', 'code src/a.ts']);
  });
});

// ── round two: the cross-model review's named defects (r2-N is the review's finding N) ──

describe('round two: index (sprint 87, decision 214 (a))', () => {
  // Reworked in sprint 87 part 2's RED: part 1's neutrality guard becomes part 2's claim, that the
  // configuration now decides the answer (paths, rule 2) and its absence is no-resolver (rule 6).
  it('r2-21: the same sources resolve through the configuration, and say no-resolver without it', async () => {
    const sources = { 'src/main.ts': "import { a } from '@w/a';\n" };
    const configured = await indexed(
      await tree({
        ...sources,
        'package.json': j({ name: 'root', workspaces: ['packages/*'] }),
        'tsconfig.json': j({ compilerOptions: { paths: { '@w/*': ['packages/*/src/index.ts'] } } }),
        'packages/a/package.json': j({ name: '@w/a' }),
        'packages/a/src/index.ts': 'export const a = 1;\n',
      }),
    );
    const bare = await indexed(await tree(sources));
    expect(await resolutionLines(configured.memory)).toEqual([
      'IMPORTS file:src/main.ts:IMPORT:$root:0 -> `packages/a/src/index.ts`/a. status=resolved',
      'LOADS file:src/main.ts:IMPORT:$root:0 -> `packages/a/src/index.ts`/',
    ]);
    expect(await carrierLines(configured.memory)).toEqual([]);
    expect(await resolutionLines(bare.memory)).toEqual([]);
    expect(await carrierLines(bare.memory)).toEqual([
      'file:src/main.ts:IMPORT:$root:0 ["unresolved"] ["no-resolver"] [""]',
    ]);
  });

  it('r2-26: the configuration warnings come before a resolve-pass failure', async () => {
    const root = await tree({ 'tsconfig.json': '{ "compilerOptions": ', ...TS_IMPORTER_SOURCE });
    const { report } = await indexed(
      root,
      build({
        createResolvers: () => [{ ...fakeLink({ cannotOpen: true }), capabilities: TS_CAPS }],
      }),
    );
    expect(report.warnings).toEqual([
      'ts config: tsconfig.json: not valid JSON',
      'resolve pass failed: open broke',
    ]);
  });
});

const batchCount = (events: readonly WatchEvent[]) =>
  events.filter((e) => e.kind === 'batch').length;

describe('round two: watch (sprint 87, decision 214 (f))', () => {
  it('r2-22: editing an extended tsconfig.base.json re-resolves', async () => {
    const root = await tree({
      'tsconfig.base.json': PATHS,
      'tsconfig.json': j({ extends: './tsconfig.base.json' }),
      ...TS_IMPORTER_SOURCE,
    });
    const w = await watching(root, { createResolvers: (o) => [configLink(rootTsconfigReason, o)] });
    expect(await carrierLines(w.memory)).toEqual([carrier('module-not-found')]);
    await put(root, { 'tsconfig.base.json': '{}' });
    await w.fire('changed', 'tsconfig.base.json');
    expect(await carrierLines(w.memory)).toEqual([carrier('no-definition')]);
  });

  it('r2-23: every importer whose answer changes is rewritten', async () => {
    const root = await tree({ ...TS_IMPORTER, 'lib/b.ts': "import { y } from '@/y';\n" });
    const w = await watching(root, { createResolvers: (o) => [configLink(rootTsconfigReason, o)] });
    await put(root, { 'tsconfig.json': '{}' });
    const batch = await w.fire('changed', 'tsconfig.json');
    expect(await carrierLines(w.memory)).toEqual([
      carrier('no-definition', 'lib/b.ts'),
      carrier('no-definition'),
    ]);
    expect(deltaLines(batch)).toEqual(['filesystem tsconfig.json']);
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins tsconfig.json',
      'code lib/b.ts',
      'code src/a.ts',
    ]);
  });

  it('r2-24: a moved configuration file is dropped at fromPath and read at its new path', async () => {
    const root = await tree({
      'tsconfig.base.json': PATHS,
      'tsconfig.json': j({ extends: './tsconfig.base.json' }),
      ...TS_IMPORTER_SOURCE,
    });
    const seen: (TsProjectConfig | undefined)[] = [];
    const w = await watching(root, {
      createResolvers: (o) => {
        seen.push(o.tsProject);
        return [configLink(rootTsconfigReason, o)];
      },
    });
    await put(root, { 'src/tsconfig.base.json': PATHS });
    await rm(join(root, 'tsconfig.base.json'));
    const before = batchCount(w.events);
    w.backend.fire({
      kind: 'moved',
      entry: 'file',
      path: join(root, 'src', 'tsconfig.base.json'),
      fromPath: join(root, 'tsconfig.base.json'),
      observedAt: Date.now(),
    });
    await until(() => batchCount(w.events) > before, 'the move batch');
    // ./tsconfig.base.json is held no more: the root tsconfig's chain is unknown.
    expect(await carrierLines(w.memory)).toEqual([carrier('wildcard')]);
    expect(seen.at(-1)?.tsconfigs.get('')).toStrictEqual({
      kind: 'unknown',
      reason: 'tsconfig.json: extends ./tsconfig.base.json, which the engine does not read',
    });
  });

  it('r2-25: deleting packages/a drops packages/a/package.json and keeps packages/ab/package.json', async () => {
    const root = await tree({
      'package.json': j({ workspaces: ['packages/*'] }),
      'packages/a/package.json': j({ name: '@w/a' }),
      'packages/ab/package.json': j({ name: '@w/ab' }),
      'src/m.ts': "import { a } from '@w/a';\n",
    });
    const seen: (TsProjectConfig | undefined)[] = [];
    const w = await watching(root, {
      createResolvers: (o) => {
        seen.push(o.tsProject);
        return [configLink(memberReason, o)];
      },
    });
    await rm(join(root, 'packages', 'a'), { recursive: true, force: true });
    const before = batchCount(w.events);
    w.backend.fire({
      kind: 'deleted',
      path: join(root, 'packages', 'a'),
      entry: 'directory',
      observedAt: Date.now(),
    });
    await until(() => batchCount(w.events) > before, 'the directory batch');
    expect(await carrierLines(w.memory)).toEqual([carrier('no-definition', 'src/m.ts')]);
    expect([...(seen.at(-1)?.packageJsons.keys() ?? [])]).toEqual(['', 'packages/ab']);
    expect(seen.at(-1)?.workspacePackages).toStrictEqual(new Map([['@w/ab', 'packages/ab']]));
  });

  it('r2-26: a batch says its configuration warnings before a resolve-pass failure', async () => {
    const root = await tree(TS_IMPORTER);
    const w = await watching(root, {
      createResolvers: () => [{ ...fakeLink({ cannotOpen: true }), capabilities: TS_CAPS }],
    });
    await put(root, { 'tsconfig.json': '{ "compilerOptions": ' });
    const batch = await w.fire('changed', 'tsconfig.json');
    // Loop 13 decision 560: then the drain's one retry, which fails too.
    await until(() => warningsAfter(w.events, batch).length > 2, 'the warnings');
    expect(warningsAfter(w.events, batch)).toEqual([
      'ts config: tsconfig.json: not valid JSON',
      'resolve pass failed: open broke',
      'cascade drain failed: open broke; 1 file(s) stay stale until a save resolves them',
    ]);
  });
});

// ── post-implementation (sabotage survivors #33, #34): the held configuration advances with the batch ──

describe('post-implementation: the held configuration advances with a successful batch (sprint 87, decision 214 (f))', () => {
  it('#33: a later batch that changes another configuration file keeps the earlier change', async () => {
    const root = await tree({ ...TS_IMPORTER, 'package.json': j({ name: 'root' }) });
    const w = await watching(root, { createResolvers: (o) => [configLink(rootTsconfigReason, o)] });
    await put(root, { 'tsconfig.json': '{}' });
    await w.fire('changed', 'tsconfig.json');
    expect(await carrierLines(w.memory)).toEqual([carrier('no-definition')]);
    // Step 4b starts from the held texts, which hold the edited tsconfig.json now.
    await put(root, { 'package.json': j({ name: 'renamed' }) });
    const batch = await w.fire('changed', 'package.json');
    expect(await carrierLines(w.memory)).toEqual([carrier('no-definition')]);
    // Schema version 15 (ND-17): the saved manifest's own code delta follows.
    expect(deltaLines(batch)).toEqual(['filesystem package.json', 'code package.json']);
  });

  it('#34: a code-only batch after a configuration change resolves with the new configuration', async () => {
    const root = await tree(TS_IMPORTER);
    const w = await watching(root, { createResolvers: (o) => [configLink(rootTsconfigReason, o)] });
    await put(root, { 'tsconfig.json': '{}' });
    await w.fire('changed', 'tsconfig.json');
    // No configuration file in this batch: it resolves with the held tsProject, the edited one.
    await put(root, { 'src/a.ts': "import { x } from '@/x';\nexport const y = 1;\n" });
    await w.fire('changed', 'src/a.ts');
    expect(await carrierLines(w.memory)).toEqual([carrier('no-definition')]);
  });
});

// ── Sprint 87 part 2 (U6c.1-ts-config, decision 214 (b)-(f)): the default chain's ts-path reads the
// configuration the engine hands it. Expected values are ts-path.ts's FIND rules applied by hand. ──

const MAIN_TS = (n: number) => `file:src/main.ts:IMPORT:$root:${String(n)}`;
/** src/main.ts's first import resolved to `x()` in `file`. */
const edgeTo = (file: string) => `IMPORTS ${MAIN_TS(0)} -> \`${file}\`/x(). status=resolved`;
/** BMO-204: src/main.ts's first import loads `file` (the file its specifier names). */
const loadsTo = (file: string) => `LOADS ${MAIN_TS(0)} -> \`${file}\`/`;

describe('index: ts-path answers non-relative specifiers from the configuration (sprint 87 part 2)', () => {
  it('paths, a workspace package, a # import, a package and a built-in; verify passes and counts them', async () => {
    const root = await tree({
      'package.json': j({
        name: 'app',
        workspaces: ['packages/*'],
        imports: { '#util': './src/util.ts' },
      }),
      'tsconfig.json': j({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
      'packages/ui/package.json': j({ name: '@w/ui', exports: { '.': './src/index.ts' } }),
      'packages/ui/src/index.ts': 'export function Button() {}\n',
      'src/util.ts': 'export const util = 1;\n',
      'src/lib/date.ts': 'export function format() {}\n',
      'src/main.ts': [
        "import { format } from '@/lib/date';",
        "import { Button } from '@w/ui';",
        "import { util } from '#util';",
        "import { useState } from 'react';",
        "import { readFile } from 'node:fs';",
        "import { gone } from '@/missing';",
        '',
      ].join('\n'),
    });
    const built = await indexed(root);
    expect(await resolutionLines(built.memory)).toEqual([
      `IMPORTS ${MAIN_TS(0)} -> \`src/lib/date.ts\`/format(). status=resolved`,
      `IMPORTS ${MAIN_TS(1)} -> \`packages/ui/src/index.ts\`/Button(). status=resolved`,
      `IMPORTS ${MAIN_TS(2)} -> \`src/util.ts\`/util. status=resolved`,
      // BMO-204: the three found modules; react and node:fs are external, @/missing not found.
      `LOADS ${MAIN_TS(0)} -> \`src/lib/date.ts\`/`,
      `LOADS ${MAIN_TS(1)} -> \`packages/ui/src/index.ts\`/`,
      `LOADS ${MAIN_TS(2)} -> \`src/util.ts\`/`,
    ]);
    // external writes no edge and names no module; a paths match with no target is not found.
    expect(await carrierLines(built.memory)).toEqual([
      `${MAIN_TS(3)} ["external"] [""] [""]`,
      `${MAIN_TS(4)} ["external"] ["builtin"] [""]`,
      `${MAIN_TS(5)} ["unresolved"] ["module-not-found"] [""]`,
    ]);
    const { identity, health } = await checks(built, root);
    expect([identity.state, health.state]).toEqual(['pass', 'pass']);
    expect(health.detail).toMatch(
      /^import 6 sites, unresolved 16\.7% \(resolved 3, external 2, unresolved 1\); edges CALLS 0, IMPORTS 3, INHERITS_FROM 0; droppedNoSymbol 2;/,
    );
  });
});

describe("watch: a configuration change moves ts-path's answers on the same batch (sprint 87 part 2, decision 214 (f))", () => {
  it('editing paths moves the edge; a tsconfig that fails to parse makes it no-resolver, never stale', async () => {
    const root = await tree({
      'tsconfig.json': j({ compilerOptions: { paths: { '@/*': ['./a/*'] } } }),
      'a/x.ts': 'export function x() {}\n',
      'b/x.ts': 'export function x() {}\n',
      'src/main.ts': "import { x } from '@/x';\n",
    });
    const w = await watching(root);
    expect(await resolutionLines(w.memory)).toEqual([edgeTo('a/x.ts'), loadsTo('a/x.ts')]);

    await put(root, { 'tsconfig.json': j({ compilerOptions: { paths: { '@/*': ['./b/*'] } } }) });
    let batch = await w.fire('changed', 'tsconfig.json');
    expect(deltaLines(batch)).toEqual(['filesystem tsconfig.json']);
    expect(cascadeLines(w.events, batch)).toEqual(['origins tsconfig.json', 'code src/main.ts']);
    expect(await resolutionLines(w.memory)).toEqual([edgeTo('b/x.ts'), loadsTo('b/x.ts')]);

    await put(root, { 'tsconfig.json': '{ "compilerOptions": ' });
    batch = await w.fire('changed', 'tsconfig.json');
    expect(deltaLines(batch)).toEqual(['filesystem tsconfig.json']);
    expect(cascadeLines(w.events, batch)).toEqual(['origins tsconfig.json', 'code src/main.ts']);
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(await carrierLines(w.memory)).toEqual([
      `${MAIN_TS(0)} ["unresolved"] ["no-resolver"] [""]`,
    ]);
  });

  it("editing a workspace package's exports re-resolves its importer; a target not indexed is not found", async () => {
    const ui = (target: string) => j({ name: '@w/ui', exports: target });
    const root = await tree({
      'package.json': j({ workspaces: ['packages/*'] }),
      'packages/ui/package.json': ui('./src/a.ts'),
      'packages/ui/src/a.ts': 'export function x() {}\n',
      'packages/ui/src/b.ts': 'export function x() {}\n',
      'src/main.ts': "import { x } from '@w/ui';\n",
    });
    const w = await watching(root);
    expect(await resolutionLines(w.memory)).toEqual([
      edgeTo('packages/ui/src/a.ts'),
      loadsTo('packages/ui/src/a.ts'),
    ]);

    await put(root, { 'packages/ui/package.json': ui('./src/b.ts') });
    let batch = await w.fire('changed', 'packages/ui/package.json');
    expect(deltaLines(batch)).toEqual([
      'filesystem packages/ui/package.json',
      'code packages/ui/package.json', // schema version 15 (ND-17)
    ]);
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins packages/ui/package.json',
      'code src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([
      edgeTo('packages/ui/src/b.ts'),
      loadsTo('packages/ui/src/b.ts'),
    ]);

    await put(root, { 'packages/ui/package.json': ui('./src/none.ts') });
    batch = await w.fire('changed', 'packages/ui/package.json');
    expect(deltaLines(batch)).toEqual([
      'filesystem packages/ui/package.json',
      'code packages/ui/package.json', // schema version 15 (ND-17)
    ]);
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins packages/ui/package.json',
      'code src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(await carrierLines(w.memory)).toEqual([
      `${MAIN_TS(0)} ["unresolved"] ["module-not-found"] [""]`,
    ]);
  });
});

// T1 (BMO-168, BMO-167; controller decision 334): main.ts by hand through ts-path's REFERENCE rules 5a,
// 6 and 7 and the extractor's RefSite.thisMethod. JSON is a parameter in `read`, so there it is not
// the global; a function expression rebinds `this`; console is a host's global.
describe("index writes ts-path's builtin and this-method answers (decision 334)", () => {
  const RECEIVERS = {
    'util.ts': 'export function helper(): void {}\n',
    'main.ts': [
      "import { helper } from './util';",
      'export class Store {',
      '  #items = new Map<string, number>();',
      '  private load(text: string): unknown {',
      '    return JSON.parse(text);',
      '  }',
      '  #size(): number {',
      '    return this.#items.size;',
      '  }',
      '  read(JSON: { parse(t: string): unknown }): void {',
      "    this.load('[]');",
      '    this.#size();',
      "    JSON.parse('x');",
      "    [1].forEach(function (this: Store) { this.load('y'); });",
      '    helper();',
      '    console.log(Math.max(1, 2));',
      '  }',
      // Round two (review B10): `G()` and `new G()` in a method body alike.
      "  fail(): void { Error('a'); throw new Error('b'); }",
      '}',
      '',
    ].join('\n'),
  };

  it('a private and a # method get a CALLS edge; globals external builtin; the rest receiver-unknown', async () => {
    const root = await tree(RECEIVERS);
    const { memory } = await indexed(root);
    expect(await resolutionLines(memory)).toEqual([
      'CALLS file:main.ts:CALL:Store.read:0 -> `main.ts`/Store#load(). status=resolved',
      'CALLS file:main.ts:CALL:Store.read:1 -> `main.ts`/Store#`#size`(). status=resolved',
      // A2a (decision 416): the forEach callback is METHOD:Store.read.forEach(), so its `this.load`
      // is that METHOD's CALL and Store.read's later ordinals drop by one (helper 5 -> 4).
      'CALLS file:main.ts:CALL:Store.read:4 -> `util.ts`/helper(). status=resolved',
      'IMPORTS file:main.ts:IMPORT:$root:0 -> `util.ts`/helper(). status=resolved',
      'LOADS file:main.ts:IMPORT:$root:0 -> `util.ts`/',
    ]);
    expect(await carrierLines(memory)).toEqual([
      'file:main.ts:CALL:$root:0 "external" "builtin"',
      'file:main.ts:CALL:Store.fail:0 "external" "builtin"',
      'file:main.ts:CALL:Store.fail:1 "external" "builtin"',
      'file:main.ts:CALL:Store.load:0 "external" "builtin"',
      // A2a (decision 416): the function expression rebinds `this`, so its this.load stays
      // receiver-unknown, now as the callback METHOD's CALL.
      'file:main.ts:CALL:Store.read.forEach():0 "unresolved" "receiver-unknown"',
      'file:main.ts:CALL:Store.read:2 "unresolved" "receiver-unknown"',
      // BMO-229 R1-lib: `[1].forEach(...)` is a literal array receiver, so rule 5c answers external builtin.
      'file:main.ts:CALL:Store.read:3 "external" "builtin"',
      // BMO-229 R1g (decision 418): `console.log(..)` is rooted at the host root console. A2a (decision
      // 416): the forEach callback's call moved to its METHOD, so console.log is :5 and Math.max :6.
      'file:main.ts:CALL:Store.read:5 "external" "external-root"',
      'file:main.ts:CALL:Store.read:6 "external" "builtin"',
    ]);
  });
});

// ── Sprint W1 (BMO-190, controller decision 349): pnpm workspaces end to end. The planted workspace is
// the W1 checkpoint's reproduction (node_modules/.ctl/spike/plant.mjs `pw`), where master answered all
// seven bound names `external`. Expected values: pnpm 12's own install of that tree and tsc's
// resolution of it (reports/W1-checkpoint.md section 2), and bun's hoisted and isolated installs of
// its package.json-workspaces twin; ts-path's FIND rule 6 by hand. IMPORTS edges only: each bound
// name's call in main.ts also writes a CALLS edge through its import (sprint 88b). ──

const PW_PKG = (name: string, version: string) =>
  j({ name, version, main: 'src/index.ts', types: 'src/index.ts' });
const PW_SRC = (fn: string) => `export function ${fn}(): number {\n  return 1;\n}\n`;
const PW_MEMBERS: Readonly<Record<string, string>> = {
  'packages/utils/package.json': PW_PKG('@acme/utils', '1.2.3'),
  'packages/utils/src/index.ts': PW_SRC('util'),
  'packages/core/package.json': PW_PKG('@acme/core', '2.0.0'),
  'packages/core/src/index.ts': PW_SRC('core'),
  'packages/lib/package.json': PW_PKG('@acme/lib', '0.1.0'),
  'packages/lib/src/index.ts': PW_SRC('lib'),
  'packages/undeclared/package.json': PW_PKG('@acme/undeclared', '1.0.0'),
  'packages/undeclared/src/index.ts': PW_SRC('und'),
  'apps/web/fixtures/fx/package.json': PW_PKG('@acme/fx', '1.0.0'),
  'apps/web/fixtures/fx/src/index.ts': PW_SRC('fx'),
  'apps/web/package.json': j({
    name: 'web',
    version: '0.0.0',
    dependencies: {
      '@acme/utils': 'workspace:*',
      '@acme/core': 'workspace:^',
      'core-alias': 'workspace:@acme/core@*',
      '@acme/lib': 'workspace:../../packages/lib',
    },
  }),
  'apps/web/src/main.ts': [
    "import { util } from '@acme/utils';",
    "import { core } from '@acme/core';",
    "import { core as aliased } from 'core-alias';",
    "import { lib } from '@acme/lib';",
    "import { und } from '@acme/undeclared';",
    'export const all = util() + core() + aliased() + lib() + und();',
    '',
  ].join('\n'),
  'apps/api/package.json': j({
    name: 'api',
    version: '0.0.0',
    dependencies: { '@acme/utils': 'workspace:~', '@acme/core': 'workspace:2.0.0' },
  }),
  'apps/api/src/main.ts': [
    "import { util } from '@acme/utils';",
    "import { core } from '@acme/core';",
    'export const all = util() + core();',
    '',
  ].join('\n'),
};
const PW_PATTERNS = ['packages/*', 'apps/**', '!**/fixtures/**'];
const PW_YAML = `packages:\n${PW_PATTERNS.map((p) => `  - '${p}'\n`).join('')}`;
const WEB = (n: number) => `file:apps/web/src/main.ts:IMPORT:$root:${String(n)}`;
const API = (n: number) => `file:apps/api/src/main.ts:IMPORT:$root:${String(n)}`;
const toFn = (id: string, file: string, fn: string) =>
  `IMPORTS ${id} -> \`${file}\`/${fn}(). status=resolved`;
const UTILS = 'packages/utils/src/index.ts';
const CORE = 'packages/core/src/index.ts';
const LIB = 'packages/lib/src/index.ts';
const UND = 'packages/undeclared/src/index.ts';
/** The carrier of the IMPORT site `id`, unresolved no-resolver. */
const noResolverCarrier = (id: string) => `${id} ["unresolved"] ["no-resolver"] [""]`;
/** The IMPORT carriers among carrierLines (each call in main.ts carries its own, from its import). */
const importCarriers = (lines: readonly string[]): string[] =>
  lines.filter((l) => l.includes(':IMPORT:'));

describe('index: pnpm and bun workspaces link as their manager links them (sprint W1)', () => {
  it('pnpm: six of the seven bound names link; the member apps/web never declares is module-not-found', async () => {
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': j({ name: 'pw-root', version: '0.0.0', private: true }),
      'pnpm-workspace.yaml': PW_YAML,
    });
    const built = await indexed(root);
    expect(importsOnly(await resolutionLines(built.memory))).toEqual(
      [
        toFn(API(0), UTILS, 'util'),
        toFn(API(1), CORE, 'core'),
        toFn(WEB(0), UTILS, 'util'),
        toFn(WEB(1), CORE, 'core'),
        toFn(WEB(2), CORE, 'core'),
        toFn(WEB(3), LIB, 'lib'),
      ].toSorted(),
    );
    expect(importCarriers(await carrierLines(built.memory))).toEqual([
      `${WEB(4)} ["unresolved"] ["module-not-found"] [""]`,
    ]);
    expect(built.report.warnings).toEqual([]);
  });

  it('bun hoisted (no bun.lock): every member from anywhere; the alias is no-resolver, never external', async () => {
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': j({ name: 'pw-root', version: '0.0.0', workspaces: PW_PATTERNS }),
    });
    const built = await indexed(root);
    expect(importsOnly(await resolutionLines(built.memory))).toEqual(
      [
        toFn(API(0), UTILS, 'util'),
        toFn(API(1), CORE, 'core'),
        toFn(WEB(0), UTILS, 'util'),
        toFn(WEB(1), CORE, 'core'),
        toFn(WEB(3), LIB, 'lib'),
        toFn(WEB(4), UND, 'und'),
      ].toSorted(),
    );
    expect(importCarriers(await carrierLines(built.memory))).toEqual([
      `${WEB(2)} ["unresolved"] ["no-resolver"] [""]`,
    ]);
    expect(built.report.warnings).toEqual([]);
  });

  it("bun isolated (bun.lock configVersion 1): pnpm's answers", async () => {
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': j({ name: 'pw-root', version: '0.0.0', workspaces: PW_PATTERNS }),
      'bun.lock': '{\n  "lockfileVersion": 1,\n  "configVersion": 1,\n  "workspaces": {},\n}\n',
    });
    const built = await indexed(root);
    expect(importsOnly(await resolutionLines(built.memory))).toEqual(
      [
        toFn(API(0), UTILS, 'util'),
        toFn(API(1), CORE, 'core'),
        toFn(WEB(0), UTILS, 'util'),
        toFn(WEB(1), CORE, 'core'),
        toFn(WEB(2), CORE, 'core'),
        toFn(WEB(3), LIB, 'lib'),
      ].toSorted(),
    );
    expect(importCarriers(await carrierLines(built.memory))).toEqual([
      `${WEB(4)} ["unresolved"] ["module-not-found"] [""]`,
    ]);
  });

  it('a declaration pnpm refuses to install: module-not-found and a ts config warning', async () => {
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': j({ name: 'pw-root', version: '0.0.0', private: true }),
      'pnpm-workspace.yaml': PW_YAML,
      'apps/api/package.json': j({
        name: 'api',
        dependencies: { '@acme/utils': 'workspace:^9.0.0', '@acme/core': 'workspace:*' },
      }),
    });
    const built = await indexed(root);
    expect(
      importCarriers(await carrierLines(built.memory)).filter((l) => l.startsWith('file:apps/api')),
    ).toEqual([`${API(0)} ["unresolved"] ["module-not-found"] [""]`]);
    expect(built.report.warnings).toEqual([
      'ts config: apps/api/package.json: @acme/utils workspace:^9.0.0: @acme/utils 1.2.3 does not satisfy ^9.0.0',
    ]);
  });

  it('a pnpm setting the engine does not read: every bare specifier no-resolver, with a warning', async () => {
    // Sprint 11F: shamefullyHoist is read now (decision 467); modulesDir is still not.
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': j({ name: 'pw-root', version: '0.0.0', private: true }),
      'pnpm-workspace.yaml': `${PW_YAML}modulesDir: vendor\n`,
    });
    const built = await indexed(root);
    expect(await resolutionLines(built.memory)).toEqual([]);
    // Round two (review defect 14): no-resolver, never external or module-not-found.
    expect(importCarriers(await carrierLines(built.memory))).toEqual(
      [API(0), API(1), WEB(0), WEB(1), WEB(2), WEB(3), WEB(4)].map(noResolverCarrier),
    );
    expect(built.report.warnings).toEqual([
      'ts config: pnpm-workspace.yaml: modulesDir is set, which the engine does not read',
    ]);
  });
});

describe('index: pnpm settings are read for what they do to a link (sprint 11F, decision 467)', () => {
  const PW_ROOT = j({ name: 'pw-root', version: '0.0.0', private: true });
  /** The seven imports' answers with no setting (the W1 pnpm case). */
  const PLAIN = [
    toFn(API(0), UTILS, 'util'),
    toFn(API(1), CORE, 'core'),
    toFn(WEB(0), UTILS, 'util'),
    toFn(WEB(1), CORE, 'core'),
    toFn(WEB(2), CORE, 'core'),
    toFn(WEB(3), LIB, 'lib'),
  ];

  it('decision 467 (d): a devDependencies workspace:* beside a peer range on the same name links', async () => {
    const root = await tree({
      'package.json': j({
        name: 'kit',
        version: '1.0.0',
        main: 'src/index.ts',
        types: 'src/index.ts',
      }),
      'pnpm-workspace.yaml': "packages:\n  - 'adapters/*'\n",
      'src/index.ts': PW_SRC('kit'),
      'adapters/node/package.json': j({
        name: '@kit/node',
        devDependencies: { kit: 'workspace:*' },
        peerDependencies: { kit: '>=1.0.0 || ^2.0.0-0' },
      }),
      'adapters/node/src/main.ts': "import { kit } from 'kit';\nexport const h = kit();\n",
    });
    const built = await indexed(root);
    expect(importsOnly(await resolutionLines(built.memory))).toEqual([
      toFn('file:adapters/node/src/main.ts:IMPORT:$root:0', 'src/index.ts', 'kit'),
    ]);
    expect(importCarriers(await carrierLines(built.memory))).toEqual([]);
    expect(built.report.warnings).toEqual([]);
  });

  it('linkWorkspacePackages and preferWorkspacePackages: a plain range the project satisfies links', async () => {
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': PW_ROOT,
      'pnpm-workspace.yaml': `${PW_YAML}linkWorkspacePackages: true\npreferWorkspacePackages: true\n`,
      'apps/api/package.json': j({
        name: 'api',
        dependencies: { '@acme/utils': '^1.2.0', '@acme/core': 'npm:@acme/core@2.0.0' },
      }),
    });
    const built = await indexed(root);
    expect(importsOnly(await resolutionLines(built.memory))).toEqual(PLAIN.toSorted());
    expect(importCarriers(await carrierLines(built.memory))).toEqual([
      `${WEB(4)} ["unresolved"] ["module-not-found"] [""]`,
    ]);
    expect(built.report.warnings).toEqual([]);
  });

  it('linkWorkspacePackages without preferWorkspacePackages: that range is no-resolver, with no warning', async () => {
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': PW_ROOT,
      'pnpm-workspace.yaml': `${PW_YAML}linkWorkspacePackages: true\n`,
      'apps/api/package.json': j({
        name: 'api',
        dependencies: { '@acme/utils': '^1.2.0', '@acme/core': 'workspace:2.0.0' },
      }),
    });
    const built = await indexed(root);
    expect(importsOnly(await resolutionLines(built.memory))).toEqual(
      PLAIN.filter((l) => !l.includes(API(0))).toSorted(),
    );
    expect(importCarriers(await carrierLines(built.memory))).toEqual(
      [noResolverCarrier(API(0)), `${WEB(4)} ["unresolved"] ["module-not-found"] [""]`].toSorted(),
    );
    expect(built.report.warnings).toEqual([]);
  });

  it('an override with a parent reaches only that project: web loses @acme/core, api keeps it', async () => {
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': PW_ROOT,
      'pnpm-workspace.yaml': `${PW_YAML}overrides:\n  'web>@acme/core': '-'\n  react: '18.2.0'\n`,
    });
    const built = await indexed(root);
    expect(importsOnly(await resolutionLines(built.memory))).toEqual(
      PLAIN.filter((l) => !l.includes(WEB(1))).toSorted(),
    );
    expect(importCarriers(await carrierLines(built.memory))).toEqual(
      [noResolverCarrier(WEB(1)), `${WEB(4)} ["unresolved"] ["module-not-found"] [""]`].toSorted(),
    );
    expect(built.report.warnings).toEqual([]);
  });

  it('a public hoist pattern matching a project no importer declares: no-resolver, not module-not-found', async () => {
    const root = await tree({
      ...PW_MEMBERS,
      'package.json': PW_ROOT,
      'pnpm-workspace.yaml': `${PW_YAML}publicHoistPattern: ['@acme/und*']\nautoInstallPeers: false\n`,
    });
    const built = await indexed(root);
    expect(importsOnly(await resolutionLines(built.memory))).toEqual(PLAIN.toSorted());
    expect(importCarriers(await carrierLines(built.memory))).toEqual([noResolverCarrier(WEB(4))]);
    expect(built.report.warnings).toEqual([]);
  });
});

/** The carrier of `file`'s first import, unresolved for `reason`. */
// ── Sprint 11G (BMO-246 part 2, controller decision 470 (a), (c), (d), (e); S1 C5): a workspace
// package whose exports name its build output answers with its source, through a shared config the
// walk holds under a name that is not tsconfig*.json. Expected values: ts-path's SOURCE and TARGET
// and buildTsProject's reading as the S1 checkpoint states them, by hand. ──

const G_SRC = (fn: string) => `export function ${fn}() {}\n`;
/** tools/cfg/base.json: NodeNext, and each extending project's own dist and src. */
const G_BASE = (more: Readonly<Record<string, unknown>> = {}) =>
  j({
    compilerOptions: {
      module: 'nodenext',
      outDir: '${configDir}/dist',
      rootDir: '${configDir}/src',
      ...more,
    },
  });
const G_WS: Readonly<Record<string, string>> = {
  'package.json': j({ name: 'root', workspaces: ['packages/*', 'apps/*', 'tools/*'] }),
  'tools/cfg/package.json': j({ name: '@w/cfg' }),
  'tools/cfg/base.json': G_BASE(),
  // Round two (A9): alt.json reaches its options through a second target.
  'tools/cfg/alt.json': j({ extends: './alt-inner.json' }),
  'tools/cfg/alt-inner.json': j({
    compilerOptions: { module: 'nodenext', customConditions: ['alt'] },
  }),
  'packages/u/package.json': j({
    name: '@w/u',
    exports: {
      '.': { source: './src/x.ts', alt: './src/alt.ts', default: './src/other.ts' },
      './y': { types: './dist/y.d.ts' },
    },
  }),
  'packages/u/tsconfig.json': j({ extends: '@w/cfg/base.json' }),
  'packages/u/src/x.ts': G_SRC('x'),
  'packages/u/src/alt.ts': G_SRC('x'),
  'packages/u/src/other.ts': G_SRC('x'),
  'packages/u/src/y.ts': G_SRC('y'),
  'apps/web/package.json': j({ name: 'web' }),
  // Round two (A8): apps/web sets its own options, so only packages/u's chain reaches base.json.
  'apps/web/tsconfig.json': j({
    compilerOptions: { module: 'nodenext', customConditions: ['source'] },
  }),
  'apps/web/src/main.ts': "import { x } from '@w/u';\nimport { y } from '@w/u/y';\n",
};
const G_LOADS = (n: number, file: string) => `LOADS ${WEB(n)} -> \`${file}\`/`;
/** Web's two imports: `@w/u` to `x` in `xFile`, `@w/u/y` to src/y.ts. */
const G_LINES = (xFile: string) => [
  toFn(WEB(0), xFile, 'x'),
  toFn(WEB(1), 'packages/u/src/y.ts', 'y'),
  G_LOADS(0, xFile),
  G_LOADS(1, 'packages/u/src/y.ts'),
];

describe('index: an export of build output answers with its source (sprint 11G, decision 470)', () => {
  it("the importer's customConditions pick src/x.ts; dist/y.d.ts maps back to src/y.ts", async () => {
    const built = await indexed(await tree(G_WS));
    expect(await resolutionLines(built.memory)).toEqual(G_LINES('packages/u/src/x.ts'));
    expect(await carrierLines(built.memory)).toEqual([]);
    expect(built.report.warnings).toEqual([]);
  });

  it('an extends through node_modules follows the workspace link (pnpm, isolated)', async () => {
    const built = await indexed(
      await tree({
        ...G_WS,
        'package.json': j({ name: 'root' }),
        'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - 'apps/*'\n  - 'tools/*'\n",
        'packages/u/package.json': j({
          ...JSON.parse(G_WS['packages/u/package.json'] ?? '{}'),
          devDependencies: { '@w/cfg': 'workspace:*' },
        }),
        'packages/u/tsconfig.json': j({ extends: './node_modules/@w/cfg/base.json' }),
        'apps/web/package.json': j({ name: 'web', dependencies: { '@w/u': 'workspace:*' } }),
      }),
    );
    expect(await resolutionLines(built.memory)).toEqual(G_LINES('packages/u/src/x.ts'));
    expect(built.report.warnings).toEqual([]);
  });

  it('round two (A9): a target that extends another target: the index reads until none is new', async () => {
    const built = await indexed(
      await tree({
        ...G_WS,
        'tools/cfg/base.json': j({ extends: './inner.json' }),
        'tools/cfg/inner.json': G_BASE(),
      }),
    );
    expect(await resolutionLines(built.memory)).toEqual(G_LINES('packages/u/src/x.ts'));
    expect(built.report.warnings).toEqual([]);
  });

  it('round two (B2): a target the walk refuses (under the default **/test/** exclude) is never read', async () => {
    const built = await indexed(
      await tree({
        ...G_WS,
        'test/cfg/web.json': j({
          compilerOptions: { module: 'nodenext', customConditions: ['source'] },
        }),
        'apps/web/tsconfig.json': j({ extends: '../../test/cfg/web.json' }),
      }),
    );
    expect(await resolutionLines(built.memory)).toEqual([]);
    expect(await carrierLines(built.memory)).toEqual([
      noResolverCarrier(WEB(0)),
      noResolverCarrier(WEB(1)),
    ]);
  });
});

describe('watch: customConditions, outDir and the extends target are configuration (sprint 11G, decision 470 (g))', () => {
  it("changing the importer's customConditions re-resolves it on the same batch", async () => {
    const root = await tree(G_WS);
    const w = await watching(root);
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/x.ts'));

    await put(root, { 'apps/web/tsconfig.json': j({ compilerOptions: { module: 'nodenext' } }) });
    const batch = await w.fire('changed', 'apps/web/tsconfig.json');
    expect(deltaLines(batch)).toEqual(['filesystem apps/web/tsconfig.json']);
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins apps/web/tsconfig.json',
      'code apps/web/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/other.ts'));
  });

  it('changing outDir in the extends target, a file no tsconfig name marks, re-resolves the importer', async () => {
    const root = await tree(G_WS);
    const w = await watching(root);

    await put(root, { 'tools/cfg/base.json': G_BASE({ outDir: '${configDir}/out' }) });
    let batch = await w.fire('changed', 'tools/cfg/base.json');
    expect(deltaLines(batch)).toEqual(['filesystem tools/cfg/base.json']);
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins tools/cfg/base.json',
      'code apps/web/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([
      toFn(WEB(0), 'packages/u/src/x.ts', 'x'),
      G_LOADS(0, 'packages/u/src/x.ts'),
    ]);
    expect(await carrierLines(w.memory)).toEqual([
      `${WEB(1)} ["unresolved"] ["module-not-found"] [""]`,
    ]);

    await put(root, { 'tools/cfg/base.json': G_BASE() });
    batch = await w.fire('changed', 'tools/cfg/base.json');
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/x.ts'));
  });

  it('a config that comes to extend a file the index never read reads it, and holds it as configuration', async () => {
    const root = await tree(G_WS);
    const w = await watching(root);

    await put(root, { 'apps/web/tsconfig.json': j({ extends: '../../tools/cfg/alt.json' }) });
    await w.fire('changed', 'apps/web/tsconfig.json');
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/alt.ts'));

    await put(root, {
      'tools/cfg/alt-inner.json': j({
        compilerOptions: { module: 'nodenext', customConditions: ['source'] },
      }),
    });
    const batch = await w.fire('changed', 'tools/cfg/alt-inner.json');
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins tools/cfg/alt-inner.json',
      'code apps/web/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/x.ts'));
  });

  it('sabotage gap: a target no longer named is dropped, so naming it again reads it afresh', async () => {
    const root = await tree(G_WS);
    const w = await watching(root);

    await put(root, { 'apps/web/tsconfig.json': j({ extends: '../../tools/cfg/alt.json' }) });
    await w.fire('changed', 'apps/web/tsconfig.json');
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/alt.ts'));

    // apps/web stops naming alt.json; then alt-inner.json changes while nothing names it.
    await put(root, { 'apps/web/tsconfig.json': G_WS['apps/web/tsconfig.json'] ?? '' });
    await w.fire('changed', 'apps/web/tsconfig.json');
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/x.ts'));
    await put(root, {
      'tools/cfg/alt-inner.json': j({
        compilerOptions: { module: 'nodenext', customConditions: [] },
      }),
    });
    await w.fire('changed', 'tools/cfg/alt-inner.json');
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/x.ts'));

    // Named again: read from disk (no conditions: the default, other.ts), never the old text.
    await put(root, { 'apps/web/tsconfig.json': j({ extends: '../../tools/cfg/alt.json' }) });
    await w.fire('changed', 'apps/web/tsconfig.json');
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/other.ts'));
  });

  it('round two (B2): a config that comes to extend a target the walk refuses does not read it', async () => {
    const root = await tree({
      ...G_WS,
      'test/cfg/web.json': j({
        compilerOptions: { module: 'nodenext', customConditions: ['source'] },
      }),
    });
    const w = await watching(root);
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/x.ts'));

    await put(root, { 'apps/web/tsconfig.json': j({ extends: '../../test/cfg/web.json' }) });
    await w.fire('changed', 'apps/web/tsconfig.json');
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(await carrierLines(w.memory)).toEqual([
      noResolverCarrier(WEB(0)),
      noResolverCarrier(WEB(1)),
    ]);
  });

  it('an extends target created after the index is read when it appears, re-read when changed, and dropped when deleted (decision 473)', async () => {
    const root = await tree({
      ...G_WS,
      'apps/web/tsconfig.json': j({ extends: '../../tools/cfg/late.json' }),
    });
    const w = await watching(root);
    const bare = [noResolverCarrier(WEB(0)), noResolverCarrier(WEB(1))];
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(await carrierLines(w.memory)).toEqual(bare);

    await put(root, {
      'tools/cfg/late.json': j({
        compilerOptions: { module: 'nodenext', customConditions: ['source'] },
      }),
    });
    let batch = await w.fire('created', 'tools/cfg/late.json');
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins tools/cfg/late.json',
      'code apps/web/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/x.ts'));

    // Changed: late.json is now held configuration, so its edit re-resolves the importer.
    await put(root, {
      'tools/cfg/late.json': j({ compilerOptions: { module: 'nodenext', customConditions: [] } }),
    });
    batch = await w.fire('changed', 'tools/cfg/late.json');
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins tools/cfg/late.json',
      'code apps/web/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual(G_LINES('packages/u/src/other.ts'));

    await rm(join(root, 'tools/cfg/late.json'));
    await w.fire('deleted', 'tools/cfg/late.json');
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(await carrierLines(w.memory)).toEqual(bare);
  });
});

const firstImportCarrier = (file: string, reason: string) =>
  `file:${file}:IMPORT:$root:0 ["unresolved"] ["${reason}"] [""]`;
/** A bun.lock (JSON) with this configVersion. */
const bunLock = (v: number) =>
  `{ "lockfileVersion": 1, "configVersion": ${String(v)}, "workspaces": {} }\n`;

describe('watch: the package-manager files are configuration (sprint W1)', () => {
  const SPEC: Readonly<Record<string, string>> = {
    'package.json': j({ name: 'root' }),
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - 'apps/*'\n",
    'packages/u/package.json': j({ name: '@w/u', version: '1.0.0', exports: './src/x.ts' }),
    'packages/u/src/x.ts': 'export function x() {}\n',
    'apps/web/package.json': j({ name: 'web', dependencies: { '@w/u': 'workspace:*' } }),
    'apps/web/src/main.ts': "import { x } from '@w/u';\n",
    'apps/api/package.json': j({ name: 'api' }),
    'apps/api/src/main.ts': "import { x } from '@w/u';\n",
  };
  const WEB_EDGE =
    'IMPORTS file:apps/web/src/main.ts:IMPORT:$root:0 -> `packages/u/src/x.ts`/x(). status=resolved';
  const API_EDGE =
    'IMPORTS file:apps/api/src/main.ts:IMPORT:$root:0 -> `packages/u/src/x.ts`/x(). status=resolved';
  // BMO-204: an importer that ts-path's hop-0 search finds the member for loads it, so each LOADS
  // line comes and goes with its IMPORTS edge.
  const WEB_LOADS = 'LOADS file:apps/web/src/main.ts:IMPORT:$root:0 -> `packages/u/src/x.ts`/';
  const API_LOADS = 'LOADS file:apps/api/src/main.ts:IMPORT:$root:0 -> `packages/u/src/x.ts`/';
  const at = firstImportCarrier;

  it('editing pnpm-workspace.yaml or a declaration re-resolves on the same batch', async () => {
    const root = await tree(SPEC);
    const w = await watching(root);
    expect(await resolutionLines(w.memory)).toEqual([WEB_EDGE, WEB_LOADS]);
    expect(await carrierLines(w.memory)).toEqual([at('apps/api/src/main.ts', 'module-not-found')]);

    await put(root, {
      'pnpm-workspace.yaml': `${SPEC['pnpm-workspace.yaml'] ?? ''}nodeLinker: hoisted\n`,
    });
    let batch = await w.fire('changed', 'pnpm-workspace.yaml');
    // Schema version 15 (ND-17): apps/web's REQUIRES links move, so its manifest is re-emitted.
    expect(deltaLines(batch)).toEqual([
      'filesystem pnpm-workspace.yaml',
      'code apps/web/package.json',
    ]);
    expect(cascadeLines(w.events, batch).toSorted()).toEqual([
      'code apps/api/src/main.ts',
      'code apps/web/src/main.ts',
      'origins pnpm-workspace.yaml',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(await carrierLines(w.memory)).toEqual([
      at('apps/api/src/main.ts', 'no-resolver'),
      at('apps/web/src/main.ts', 'no-resolver'),
    ]);
    expect(warningsAfter(w.events, batch)).toEqual([
      'ts config: pnpm-workspace.yaml: nodeLinker is set, which the engine does not read',
    ]);

    await put(root, { 'pnpm-workspace.yaml': SPEC['pnpm-workspace.yaml'] ?? '' });
    await w.fire('changed', 'pnpm-workspace.yaml');
    expect(await resolutionLines(w.memory)).toEqual([WEB_EDGE, WEB_LOADS]);

    await put(root, {
      'apps/api/package.json': j({ name: 'api', devDependencies: { '@w/u': 'workspace:^1.0.0' } }),
    });
    batch = await w.fire('changed', 'apps/api/package.json');
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins apps/api/package.json',
      'code apps/api/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([API_EDGE, WEB_EDGE, API_LOADS, WEB_LOADS]);
    expect(await carrierLines(w.memory)).toEqual([]);
  });

  it('sprint 11F (decision 467 (f)): editing linkWorkspacePackages, then an override, re-resolves the importers it reaches on the same batch', async () => {
    const YAML = SPEC['pnpm-workspace.yaml'] ?? '';
    const LINK = 'linkWorkspacePackages: true\npreferWorkspacePackages: true\n';
    const root = await tree({
      ...SPEC,
      'apps/api/package.json': j({ name: 'api', dependencies: { '@w/u': '^1.0.0' } }),
    });
    const w = await watching(root);
    // linkWorkspacePackages false: api's plain range is the registry's, and apps/web's workspace:*
    // keeps @w/u from reading as external.
    expect(await resolutionLines(w.memory)).toEqual([WEB_EDGE, WEB_LOADS]);
    expect(await carrierLines(w.memory)).toEqual([at('apps/api/src/main.ts', 'no-resolver')]);

    await put(root, { 'pnpm-workspace.yaml': `${YAML}${LINK}` });
    let batch = await w.fire('changed', 'pnpm-workspace.yaml');
    expect(deltaLines(batch)).toEqual([
      'filesystem pnpm-workspace.yaml',
      'code apps/api/package.json',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([API_EDGE, WEB_EDGE, API_LOADS, WEB_LOADS]);
    expect(await carrierLines(w.memory)).toEqual([]);
    expect(warningsAfter(w.events, batch)).toEqual([]);

    await put(root, { 'pnpm-workspace.yaml': `${YAML}${LINK}overrides:\n  'api>@w/u': '-'\n` });
    batch = await w.fire('changed', 'pnpm-workspace.yaml');
    expect(deltaLines(batch)).toEqual([
      'filesystem pnpm-workspace.yaml',
      'code apps/api/package.json',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([WEB_EDGE, WEB_LOADS]);
    expect(await carrierLines(w.memory)).toEqual([at('apps/api/src/main.ts', 'no-resolver')]);
    expect(warningsAfter(w.events, batch)).toEqual([]);
  });

  it('creating, rewriting and deleting bun.lock moves a bun workspace between hoisted and isolated', async () => {
    const { 'pnpm-workspace.yaml': _yaml, ...rest } = SPEC;
    const root = await tree({
      ...rest,
      'package.json': j({ name: 'root', workspaces: ['packages/*', 'apps/*'] }),
    });
    const w = await watching(root);
    // Hoisted: apps/api reaches @w/u though it does not declare it.
    expect(await resolutionLines(w.memory)).toEqual([API_EDGE, WEB_EDGE, API_LOADS, WEB_LOADS]);

    const lock = bunLock;
    await put(root, { 'bun.lock': lock(1) });
    let batch = await w.fire('created', 'bun.lock');
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins bun.lock',
      'code apps/api/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([WEB_EDGE, WEB_LOADS]);
    expect(await carrierLines(w.memory)).toEqual([at('apps/api/src/main.ts', 'module-not-found')]);

    await put(root, { 'bun.lock': lock(0) });
    batch = await w.fire('changed', 'bun.lock');
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins bun.lock',
      'code apps/api/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([API_EDGE, WEB_EDGE, API_LOADS, WEB_LOADS]);

    await put(root, { 'bun.lock': lock(1) });
    await w.fire('changed', 'bun.lock');
    await rm(join(root, 'bun.lock'));
    batch = await w.fire('deleted', 'bun.lock');
    expect(cascadeLines(w.events, batch)).toEqual([
      'origins bun.lock',
      'code apps/api/src/main.ts',
    ]);
    expect(await resolutionLines(w.memory)).toEqual([API_EDGE, WEB_EDGE, API_LOADS, WEB_LOADS]);
  });
});

// ── Sprint W1 round two (controller decision 349b): Q10 end to end, and (a) a linker file present on
// disk that the walk did not read makes the map unknown, with a warning naming it and why. ──

const SMALL_WS: Readonly<Record<string, string>> = {
  'package.json': j({ name: 'root', workspaces: ['packages/*', 'apps/*'] }),
  'packages/u/package.json': j({ name: '@w/u', version: '1.0.0', exports: './src/x.ts' }),
  'packages/u/src/x.ts': 'export function x() {}\n',
  'apps/web/package.json': j({ name: 'web', dependencies: { '@w/u': 'workspace:*' } }),
  'apps/web/src/main.ts': "import { x } from '@w/u';\n",
  'apps/api/package.json': j({ name: 'api' }),
  'apps/api/src/main.ts': "import { x } from '@w/u';\n",
};
const SMALL_WEB_EDGE =
  'IMPORTS file:apps/web/src/main.ts:IMPORT:$root:0 -> `packages/u/src/x.ts`/x(). status=resolved';
const SMALL_API_EDGE =
  'IMPORTS file:apps/api/src/main.ts:IMPORT:$root:0 -> `packages/u/src/x.ts`/x(). status=resolved';
/** BMO-204: each importer's LOADS line, which comes and goes with its IMPORTS edge. */
const SMALL_WEB_LOADS = 'LOADS file:apps/web/src/main.ts:IMPORT:$root:0 -> `packages/u/src/x.ts`/';
const SMALL_API_LOADS = 'LOADS file:apps/api/src/main.ts:IMPORT:$root:0 -> `packages/u/src/x.ts`/';
/** `text` padded with trailing spaces to exactly `bytes` bytes (ASCII). */
const padTo = (text: string, bytes: number): string => text + ' '.repeat(bytes - text.length);

describe('round two: bun isolated links a plain range a member satisfies (Q10)', () => {
  // Post-implementation: the acceptance line end to end for a spec LINK cannot evaluate.
  it("a plain spec the engine cannot evaluate on a member's name: no-resolver, never external", async () => {
    const root = await tree({
      ...SMALL_WS,
      'bun.lock': bunLock(1),
      'apps/api/package.json': j({ name: 'api', dependencies: { '@w/u': 'catalog:' } }),
    });
    const built = await indexed(root);
    expect(await resolutionLines(built.memory)).toEqual([SMALL_WEB_EDGE, SMALL_WEB_LOADS]);
    expect(await carrierLines(built.memory)).toEqual([
      firstImportCarrier('apps/api/src/main.ts', 'no-resolver'),
    ]);
    expect(built.report.warnings).toEqual([]);
  });

  it('apps/api declares @w/u by a plain range: an edge; an unsatisfied one: not linked, never an edge', async () => {
    const root = await tree({
      ...SMALL_WS,
      'bun.lock': bunLock(1),
      'apps/api/package.json': j({ name: 'api', dependencies: { '@w/u': '^1.0.0' } }),
    });
    const built = await indexed(root);
    expect(await resolutionLines(built.memory)).toEqual([
      SMALL_API_EDGE,
      SMALL_WEB_EDGE,
      SMALL_API_LOADS,
      SMALL_WEB_LOADS,
    ]);
    expect(built.report.warnings).toEqual([]);

    const miss = await tree({
      ...SMALL_WS,
      'bun.lock': bunLock(1),
      'apps/api/package.json': j({ name: 'api', dependencies: { '@w/u': '^2.0.0' } }),
    });
    const missed = await indexed(miss);
    expect(await resolutionLines(missed.memory)).toEqual([SMALL_WEB_EDGE, SMALL_WEB_LOADS]);
    // remote, then rule 7: apps/web installs @w/u locally, so it is never external.
    expect(await carrierLines(missed.memory)).toEqual([
      firstImportCarrier('apps/api/src/main.ts', 'no-resolver'),
    ]);
  });
});

describe('round two: a linker file the walk did not read makes the map unknown (decision 349b (a))', () => {
  const BOTH_BARE = [
    firstImportCarrier('apps/api/src/main.ts', 'no-resolver'),
    firstImportCarrier('apps/web/src/main.ts', 'no-resolver'),
  ];

  it('bun.lock ignored by .gitignore', async () => {
    const root = await tree({ ...SMALL_WS, 'bun.lock': bunLock(1), '.gitignore': 'bun.lock\n' });
    const built = await indexed(root);
    expect(await resolutionLines(built.memory)).toEqual([]);
    expect(await carrierLines(built.memory)).toEqual(BOTH_BARE);
    expect(built.report.warnings).toEqual([
      'ts config: bun.lock: present but not read (ignored by .gitignore)',
    ]);
  });

  it('bun.lock over the size limit', async () => {
    const root = await tree({ ...SMALL_WS, 'bun.lock': padTo(bunLock(0), 700) });
    const built = await indexed(root, build(), { maxFileSizeBytes: 600 });
    expect(await resolutionLines(built.memory)).toEqual([]);
    expect(built.report.warnings).toEqual([
      "ts config: bun.lock: present but not read (700 bytes, over the walk's 600-byte limit)",
    ]);
  });

  it('pnpm-workspace.yaml excluded by the config', async () => {
    const { 'package.json': _bunRoot, ...rest } = SMALL_WS;
    const root = await tree({
      ...rest,
      'package.json': j({ name: 'root' }),
      'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - 'apps/*'\n",
    });
    const built = await indexed(root, build(), {
      exclude: ['**/node_modules/**', 'pnpm-workspace.yaml'],
    });
    expect(await resolutionLines(built.memory)).toEqual([]);
    expect(built.report.warnings).toEqual([
      "ts config: pnpm-workspace.yaml: present but not read (excluded by the walk's include or exclude patterns)",
    ]);
  });

  it('a symlinked .npmrc in a pnpm workspace', async () => {
    const { 'package.json': _bunRoot, ...rest } = SMALL_WS;
    const root = await tree({
      ...rest,
      'package.json': j({ name: 'root' }),
      'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - 'apps/*'\n",
      'config/npmrc': 'node-linker=hoisted\n',
    });
    await symlink(join(root, 'config', 'npmrc'), join(root, '.npmrc'));
    const built = await indexed(root);
    expect(await resolutionLines(built.memory)).toEqual([]);
    expect(built.report.warnings).toEqual([
      'ts config: .npmrc: present but not read (a symlink, which the walk does not follow)',
    ]);
  });

  it('a file the walk did not read that does not matter: no warning (an .npmrc beside bun)', async () => {
    const root = await tree({
      ...SMALL_WS,
      '.npmrc': 'node-linker=hoisted\n',
      '.gitignore': '.npmrc\n',
    });
    const built = await indexed(root);
    expect(await resolutionLines(built.memory)).toEqual([
      SMALL_API_EDGE,
      SMALL_WEB_EDGE,
      SMALL_API_LOADS,
      SMALL_WEB_LOADS,
    ]);
    expect(built.report.warnings).toEqual([]);
  });

  it('watch: bun.lock grown past the limit is seen at the next batch; shrunk back, it is read again', async () => {
    const root = await tree({ ...SMALL_WS, 'bun.lock': bunLock(1) });
    const w = await watching(root, {}, { maxFileSizeBytes: 600 });
    // Isolated: apps/api does not declare @w/u.
    expect(await resolutionLines(w.memory)).toEqual([SMALL_WEB_EDGE, SMALL_WEB_LOADS]);

    // The session refuses the too-large bun.lock; the saved importer brings the batch.
    await put(root, {
      'bun.lock': padTo(bunLock(0), 700),
      'apps/api/src/main.ts': "import { x } from '@w/u';\n// saved\n",
    });
    let batch = await w.fire('changed', 'bun.lock', 'apps/api/src/main.ts');
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(warningsAfter(w.events, batch)).toEqual([
      "ts config: bun.lock: present but not read (700 bytes, over the walk's 600-byte limit)",
    ]);
    // The batch's ORIGINS: its extracted file and the configuration path it changed.
    expect(cascadeOf(w.events, batch)?.origins).toEqual(['apps/api/src/main.ts', 'bun.lock']);

    await put(root, { 'bun.lock': bunLock(0) });
    batch = await w.fire('changed', 'bun.lock');
    // Hoisted: both reach @w/u.
    expect(await resolutionLines(w.memory)).toEqual([
      SMALL_API_EDGE,
      SMALL_WEB_EDGE,
      SMALL_API_LOADS,
      SMALL_WEB_LOADS,
    ]);
    expect(warningsAfter(w.events, batch)).toEqual([]);
  });

  // Post-implementation (sabotage survivors: the watch seeded with no unread files, its first tsProject
  // built without them, its .gitignore rule dropped).
  it('watch: a linker file the index did not read stays unread, with no configuration change of its own', async () => {
    const root = await tree({ ...SMALL_WS, 'bun.lock': bunLock(1), '.gitignore': 'bun.lock\n' });
    const w = await watching(root);
    expect(await resolutionLines(w.memory)).toEqual([]);
    await put(root, { 'apps/api/src/main.ts': "import { x } from '@w/u';\n// saved\n" });
    const batch = await w.fire('changed', 'apps/api/src/main.ts');
    // The index's unknown map holds: no edge, and no configuration change, so no warning again.
    expect(await resolutionLines(w.memory)).toEqual([]);
    expect(warningsAfter(w.events, batch)).toEqual([]);
  });

  it('watch: bun.lock grown past the limit, then restored byte for byte: the held text is read again', async () => {
    const root = await tree({ ...SMALL_WS, 'bun.lock': bunLock(1) });
    const w = await watching(root, {}, { maxFileSizeBytes: 600 });
    expect(await resolutionLines(w.memory)).toEqual([SMALL_WEB_EDGE, SMALL_WEB_LOADS]);

    await put(root, {
      'bun.lock': padTo(bunLock(1), 700),
      'apps/api/src/main.ts': "import { x } from '@w/u';\n// saved\n",
    });
    await w.fire('changed', 'bun.lock', 'apps/api/src/main.ts');
    expect(await resolutionLines(w.memory)).toEqual([]);

    // The restore matches the revision the session holds, so it is no change; the save brings the batch.
    await put(root, {
      'bun.lock': bunLock(1),
      'apps/api/src/main.ts': "import { x } from '@w/u';\n// saved again\n",
    });
    const batch = await w.fire('changed', 'bun.lock', 'apps/api/src/main.ts');
    // Isolated again, from the text read before the file was refused.
    expect(await resolutionLines(w.memory)).toEqual([SMALL_WEB_EDGE, SMALL_WEB_LOADS]);
    expect(warningsAfter(w.events, batch)).toEqual([]);
  });
});

// ── sprint 9J (controller decision 407): loose JavaScript. Edges and carriers are J6's examples
// and ts-path's rules applied by hand, never from running the engine. ──

const JS_LAYERED = join(__dirname, '../../../fixtures/resolver/js-layered');

/** J6's createRequire, format, show and path.join. A CALL carrier is status and reason as strings. */
// Decision 444 (sprint 11D) reverses A3: `show(row)` in `rows.map((row) => show(row))` is the
// callback METHOD ItemService.list.map()'s call 0 (decision 416), no longer ItemService.list:2; its
// name is free there, so node:util's `inspect` still answers it external builtin.
const JS_BUILTIN_CALL_IDS = [
  'file:src/api/routes.mjs:CALL:$root:0',
  'file:src/services/item_service.cjs:CALL:ItemService.create:1',
  'file:src/services/item_service.cjs:CALL:ItemService.list.map():0',
  'file:src/services/item_service.cjs:CALL:load:2',
];
const JS_BUILTIN_CALL_CARRIERS = JS_BUILTIN_CALL_IDS.map((id) => `${id} "external" "builtin"`);

const JS_IMPORT_CARRIERS = [
  'file:src/api/routes.mjs:IMPORT:$root:0 ["external"] ["builtin"] [""]',
  'file:src/api/routes.mjs:IMPORT:$root:2 ["unresolved"] ["no-resolver"] [""]',
  'file:src/main.mjs:IMPORT:$root:0 ["unresolved"] ["module-binding"] ["src/api/routes.mjs"]',
  'file:src/main.mjs:IMPORT:$root:2 ["unresolved"] ["no-definition"] ["src/services/item_service.cjs"]',
  'file:src/services/item_service.cjs:IMPORT:$root:0 ["external"] ["builtin"] [""]',
  'file:src/services/item_service.cjs:IMPORT:$root:1 ["external","external"] ["builtin","builtin"] ["",""]',
];

const LOOSE_JS = {
  'package.json': j({ name: 'w', private: true }),
  'tsconfig.json': j({ files: [] }),
  'tools/a.mjs': "import { readFileSync } from 'node:fs';\nimport { f } from './b.mjs';\n",
  'tools/b.mjs': 'export function f() {}\n',
  'web/jsconfig.json': j({ compilerOptions: { baseUrl: 'src' } }),
  'web/src/a.js': "import { B } from 'components/Button';\n",
  'web/src/components/Button.js': 'export function B() {}\n',
  // r2-8: a file with no import and no export. Node runs it as a module of its own, so its call of f
  // runs its own f (BMO-268, decision 520c, amending 407 Q4).
  'tools/c.js': 'function f() {}\nf();\n',
};
const LOOSE_EDGES = [
  'CALLS file:tools/c.js:CALL:$root:0 -> `tools/c.js`/f(). status=resolved',
  'IMPORTS file:tools/a.mjs:IMPORT:$root:1 -> `tools/b.mjs`/f(). status=resolved',
  'LOADS file:tools/a.mjs:IMPORT:$root:1 -> `tools/b.mjs`/',
];
const NODE_FS_CARRIER = 'file:tools/a.mjs:IMPORT:$root:0 ["external"] ["builtin"] [""]';
const BUTTON_BARE = 'file:web/src/a.js:IMPORT:$root:0 ["unresolved"] ["no-resolver"] [""]';
const BUTTON_EXT = 'file:web/src/a.js:IMPORT:$root:0 ["external"] [""] [""]';

describe('sprint 9J: loose JavaScript (decision 407)', () => {
  it("js-layered: the store's resolution lines equal [resolution], and each IMPORT carrier is J6", async () => {
    const { memory } = await indexed(join(JS_LAYERED, 'ws'));
    const got = await resolutionLines(memory);
    const want = sectionOf(join(JS_LAYERED, 'expected.cpg'), 'resolution');
    expect(got).toEqual(want);
    expect([
      got.filter((l) => l.startsWith('IMPORTS ')).length,
      got.filter((l) => l.startsWith('CALLS ')).length,
      got.filter((l) => l.startsWith('INHERITS_FROM ')).length,
      got.filter((l) => l.startsWith('LOADS ')).length,
    ]).toEqual([5, 10, 1, 7]);
    expect((await carrierLines(memory)).filter((l) => l.includes(':IMPORT:'))).toEqual(
      JS_IMPORT_CARRIERS,
    );
    // r2-8: those four CALL nodes carry external builtin, and no other CALL id is in this list.
    const builtinCalls = new Set(JS_BUILTIN_CALL_IDS);
    expect(
      (await carrierLines(memory)).filter((l) => builtinCalls.has(l.slice(0, l.indexOf(' ')))),
    ).toEqual(JS_BUILTIN_CALL_CARRIERS);
  });

  it('a solution-style root leaves node:fs external, and a jsconfig baseUrl declines a bare name', async () => {
    const { memory } = await indexed(await tree(LOOSE_JS));
    expect(await resolutionLines(memory)).toEqual(LOOSE_EDGES);
    expect((await carrierLines(memory)).filter((l) => l.includes(':IMPORT:'))).toEqual([
      NODE_FS_CARRIER,
      BUTTON_BARE,
    ]);
    // r2-8: the script's call has its edge (LOOSE_EDGES), so it carries no reason.
    expect(
      (await carrierLines(memory)).filter((l) => l.startsWith('file:tools/c.js:CALL:')),
    ).toEqual([]);
  });

  it('saving web/jsconfig.json as {} makes components/Button external, and baseUrl returns no-resolver', async () => {
    const root = await tree(LOOSE_JS);
    const w = await watching(root);
    expect(await resolutionLines(w.memory)).toEqual(LOOSE_EDGES);
    expect((await carrierLines(w.memory)).filter((l) => l.includes(':IMPORT:'))).toEqual([
      NODE_FS_CARRIER,
      BUTTON_BARE,
    ]);
    await put(root, { 'web/jsconfig.json': '{}' });
    await w.fire('changed', 'web/jsconfig.json');
    expect(await resolutionLines(w.memory)).toEqual(LOOSE_EDGES);
    expect((await carrierLines(w.memory)).filter((l) => l.includes(':IMPORT:'))).toEqual([
      NODE_FS_CARRIER,
      BUTTON_EXT,
    ]);
    await put(root, { 'web/jsconfig.json': j({ compilerOptions: { baseUrl: 'src' } }) });
    await w.fire('changed', 'web/jsconfig.json');
    expect(await resolutionLines(w.memory)).toEqual(LOOSE_EDGES);
    expect((await carrierLines(w.memory)).filter((l) => l.includes(':IMPORT:'))).toEqual([
      NODE_FS_CARRIER,
      BUTTON_BARE,
    ]);
  });
});

// ── BMO-249 and BMO-267 (controller decision 518): a save that changes what a JavaScript import or a
// `require` reaches. Only the changed file is saved; each expected line is what Node then runs. ──
const callsFrom = async (memory: MemoryStore, file: string): Promise<string[]> =>
  (await resolutionLines(memory)).filter((l) => l.startsWith(`CALLS file:${file}:`));
/** main.js's one call, run as `target`. */
const mainRuns = (target: string): string =>
  `CALLS file:main.js:CALL:$root:0 -> ${target} status=resolved`;

describe('JavaScript module links follow a save (decision 518)', () => {
  it('an extensionless path: its file appears, a folder takes over, its package.json moves it', async () => {
    const root = await tree({
      'main.js': "import { f } from './lib';\nf();\n",
      'lib/real.js': 'export function f() {}\n',
    });
    const w = await watching(root);
    expect(await callsFrom(w.memory, 'main.js')).toEqual([]);

    await put(root, { 'lib.js': 'export function f() {}\n' });
    await w.fire('created', 'lib.js');
    expect(await callsFrom(w.memory, 'main.js')).toEqual([mainRuns('`lib.js`/f().')]);

    await put(root, { 'lib/index.js': 'export function f() {}\n' });
    await w.fire('created', 'lib/index.js');
    expect(await callsFrom(w.memory, 'main.js')).toEqual([mainRuns('`lib.js`/f().')]);
    await rm(join(root, 'lib.js'));
    await w.fire('deleted', 'lib.js');
    expect(await callsFrom(w.memory, 'main.js')).toEqual([mainRuns('`lib/index.js`/f().')]);

    await put(root, { 'lib/package.json': j({ main: './real.js' }) });
    await w.fire('created', 'lib/package.json');
    expect(await callsFrom(w.memory, 'main.js')).toEqual([mainRuns('`lib/real.js`/f().')]);
  });

  it('module.exports given another function, and a module passed on given another one', async () => {
    const root = await tree({
      'main.js': "const run = require('./pass');\nrun();\n",
      'pass.js': "module.exports = require('./lib');\n",
      'lib.js': 'function f() {}\nfunction g() {}\nmodule.exports = f;\n',
      'other.js': 'module.exports = function () {};\n',
    });
    const w = await watching(root);
    expect(await callsFrom(w.memory, 'main.js')).toEqual([mainRuns('`lib.js`/f().')]);

    await put(root, { 'lib.js': 'function f() {}\nfunction g() {}\nmodule.exports = g;\n' });
    await w.fire('changed', 'lib.js');
    expect(await callsFrom(w.memory, 'main.js')).toEqual([mainRuns('`lib.js`/g().')]);

    await put(root, { 'pass.js': "module.exports = require('./other');\n" });
    await w.fire('changed', 'pass.js');
    expect(await callsFrom(w.memory, 'main.js')).toEqual([
      mainRuns('`other.js`/module.exports().'),
    ]);
  });
});

// ── BMO-268 (controller decision 520): a save that changes what a JavaScript receiver holds. ──
/** What main.js's call of `m` runs, `->` its targets. */
const runs = async (memory: MemoryStore): Promise<string[]> =>
  (await callsFrom(memory, 'main.js'))
    .filter((l) => /#m\(\)\./.test(l))
    .map((l) => l.replace(/^CALLS \S+ -> (\S+) status=(\w+)$/, '$1 $2'));
/** c.js: a class whose constructor runs `writes`. */
const holder = (...writes: string[]): string =>
  `import { X, Y } from './x.js';\nexport class C {\n  constructor(v) { ${writes.join(' ')} }\n}\n`;

describe('JavaScript receivers follow a save (decision 520)', () => {
  const X = '`x.js`/X#m(). resolved';

  it("the class's file loses the method, gains a base's, and gets its own back", async () => {
    const root = await tree({
      'main.js': "import { X } from './x.js';\nconst x = new X();\nx.m();\n",
      'x.js': 'export class X { m() {} }\n',
    });
    const w = await watching(root);
    expect(await runs(w.memory)).toEqual([X]);

    await put(root, { 'x.js': 'export class X {}\n' });
    await w.fire('changed', 'x.js');
    expect(await runs(w.memory)).toEqual([]);

    await put(root, { 'x.js': 'class B { m() {} }\nexport class X extends B {}\n' });
    await w.fire('changed', 'x.js');
    expect(await runs(w.memory)).toEqual(['`x.js`/B#m(). resolved']);

    await put(root, { 'x.js': 'export class X { m() {} }\n' });
    await w.fire('changed', 'x.js');
    expect(await runs(w.memory)).toEqual([X]);
  });

  it('a field given another class, two, and a value the file does not tell', async () => {
    const root = await tree({
      'main.js': "import { C } from './c.js';\nconst c = new C();\nc.f.m();\n",
      'c.js': holder('this.f = new X();'),
      'x.js': 'export class X { m() {} }\nexport class Y { m() {} }\n',
    });
    const w = await watching(root);
    const after = async (...writes: string[]): Promise<string[]> => {
      await put(root, { 'c.js': holder(...writes) });
      await w.fire('changed', 'c.js');
      return runs(w.memory);
    };
    expect(await runs(w.memory)).toEqual([X]);
    expect(await after('this.f = new Y();')).toEqual(['`x.js`/Y#m(). resolved']);
    expect(await after('this.f = v ? new X() : new Y();')).toEqual([
      '`x.js`/X#m(). ambiguous',
      '`x.js`/Y#m(). ambiguous',
    ]);
    expect(await after('this.f = new X();', 'this.f = v();')).toEqual([]);
    expect(await after('this.f = new X();')).toEqual([X]);
  });

  it("another file starts to write the field's name on an object it does not tell, and stops", async () => {
    const root = await tree({
      'main.js':
        "import { X } from './x.js';\nclass C { f = new X(); go() { this.f.m(); } }\nnew C().go();\n",
      'x.js': 'export class X { m() {} }\n',
      'set.js': 'export const set = (o, v) => {};\n',
    });
    const w = await watching(root);
    expect(await runs(w.memory)).toEqual([X]);

    const after = async (body: string): Promise<string[]> => {
      await put(root, { 'set.js': `export const set = (o, v) => {${body}};\n` });
      await w.fire('changed', 'set.js');
      return runs(w.memory);
    };
    expect(await after(' o.f = v; ')).toEqual([]);
    expect(await after('')).toEqual([X]);
    expect(await after(' o.f = { m() {} }; ')).toEqual([]);
    expect(await after(' o.f = null; ')).toEqual([X]);
  });

  it('a file gains an import, and loses it: its own call keeps its edge (520c)', async () => {
    const own = 'function f() {}\nf();\n';
    const root = await tree({ 'main.js': own, 'x.js': 'export class X {}\n' });
    const w = await watching(root);
    const want = [mainRuns('`main.js`/f().')];
    expect(await callsFrom(w.memory, 'main.js')).toEqual(want);
    await put(root, { 'main.js': `import './x.js';\n${own}` });
    await w.fire('changed', 'main.js');
    expect(await callsFrom(w.memory, 'main.js')).toEqual(want);
    await put(root, { 'main.js': own });
    await w.fire('changed', 'main.js');
    expect(await callsFrom(w.memory, 'main.js')).toEqual(want);
  });
});

// ── BMO-269 (controller decision 522): a save that changes what a static call or `self.m()` runs. ──
describe('static calls and another name for `this` follow a save (decision 522)', () => {
  const OWN = '`x.js`/C#m(). resolved';
  const CLASS = 'export class C { static m() {} }\n';

  it("an imported class loses the static member, gains a base's, and gets its own back", async () => {
    const root = await tree({
      'main.js': "import { C } from './x.js';\nC.m();\n",
      'x.js': CLASS,
    });
    const w = await watching(root);
    const after = async (text: string): Promise<string[]> => {
      await put(root, { 'x.js': text });
      await w.fire('changed', 'x.js');
      return runs(w.memory);
    };
    expect(await runs(w.memory)).toEqual([OWN]);
    expect(await after('export class C { m() {} }\n')).toEqual([]);
    expect(await after('class B { static m() {} }\nexport class C extends B {}\n')).toEqual([
      '`x.js`/B#m(). resolved',
    ]);
    expect(await after(CLASS)).toEqual([OWN]);
  });

  it('its file starts to give the name another value, and stops', async () => {
    const root = await tree({
      'main.js': "import { C } from './x.js';\nC.m();\n",
      'x.js': CLASS,
    });
    const w = await watching(root);
    expect(await runs(w.memory)).toEqual([OWN]);
    await put(root, { 'x.js': `${CLASS}C = globalThis.wrap(C);\n` });
    await w.fire('changed', 'x.js');
    expect(await runs(w.memory)).toEqual([]);
    await put(root, { 'x.js': CLASS });
    await w.fire('changed', 'x.js');
    expect(await runs(w.memory)).toEqual([OWN]);
  });

  it('the base of the class whose `this` a variable holds loses the method, and gets it back', async () => {
    const BASE = 'export class C { m() {} }\n';
    const root = await tree({
      'main.js':
        "import { C } from './x.js';\nexport class K extends C {\n  go(g) { const self = this; g(function () { self.m(); }); }\n}\n",
      'x.js': BASE,
    });
    const w = await watching(root);
    expect(await runs(w.memory)).toEqual([OWN]);
    await put(root, { 'x.js': 'export class C {}\n' });
    await w.fire('changed', 'x.js');
    expect(await runs(w.memory)).toEqual([]);
    await put(root, { 'x.js': BASE });
    await w.fire('changed', 'x.js');
    expect(await runs(w.memory)).toEqual([OWN]);
  });
});
