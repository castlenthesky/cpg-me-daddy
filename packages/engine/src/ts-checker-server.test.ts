// The TypeScript checker's server (U9.1.2, decision 546), run for real: `node -e TS_CHECKER_SOURCE
// <typescript>` through the production ProcessHost, asked through @cpg/resolve's TsCheckerResolver as the engine's createTsChecker builds it
// and, for the protocol itself, over raw stdio. Expected values come from ts-checker-server.ts's doc
// comment and from TypeScript's own semantics for each fixture (which declaration a call reaches),
// written by hand; a definer's point is found by its name token in the fixture text (symbolAt's
// rule), never by asking the server. Nothing is captured from running it.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isRecord, toWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  createFrameDecoder,
  encodeMessage,
  type DefinitionLookup,
  type RefKind,
  type RefSite,
  type Resolution,
  type Resolver,
} from '@cpg/resolve';
import { afterEach, describe, expect, it } from 'vitest';
import { createTsChecker, nodeProcessHost } from './checker';
import { TS_CHECKER_SOURCE } from './ts-checker-server';

const TYPESCRIPT = join(__dirname, '../../../node_modules/typescript');
const BUDGET = { perSiteMs: 20_000, perFileMs: 60_000, warmupMs: 30_000 };
const OPTIONS = {
  strict: true,
  target: 'ES2022',
  module: 'ESNext',
  moduleResolution: 'Bundler',
  noEmit: true,
};

const SERVICE = `export class ItemService {
  get(id: string): string {
    return id;
  }
  list(): string[] {
    return [];
  }
}
export class Base {
  inherited(): number {
    return 1;
  }
}
export class Child extends Base {}
export class Made {
  constructor(readonly n: number) {}
}
export class Plain {}
export function over(a: string): string;
export function over(a: number): number;
export function over(a: unknown): unknown {
  return a;
}
`;
const API = `import { Child, ItemService } from './service';
export class Api {
  readonly items: ItemService;
  readonly child = new Child();
  constructor() {
    this.items = new ItemService();
  }
}
`;
const USE = `import type { Api } from './api';
import { Made, Plain, over } from './service';
export function run(client: Api): void {
  /* 𝒳 */ client.items.get('1');
  client.child.inherited();
  new Made(1);
  new Plain();
  over('x');
}
`;
const UNION = `import type { ItemService, Plain } from './service';
export function pick(u: ItemService | Plain): void {
  u.toString();
}
`;
const LIB = `export class Lib {
  go(): void {}
}
`;
const MAIN = `import { Lib } from '../../a/dist/lib';
new Lib().go();
`;
const LOOSE = `export function helper(): number {
  return 1;
}
helper();
`;
const LOOSE_JS = `export function fromJs() {
  return 1;
}
`;
const LOOSE_USE = `import { fromJs } from './j';
fromJs();
`;
const HIDDEN = `import { helper } from 'alias';
helper();
`;

/** The fixture's files, by workspace path. */
const FILES: Readonly<Record<string, string>> = {
  'app/tsconfig.json': JSON.stringify({ compilerOptions: OPTIONS, include: ['src'] }),
  'app/src/service.ts': SERVICE,
  'app/src/api.ts': API,
  'app/src/use.ts': USE,
  'app/src/union.ts': UNION,
  'refs/a/tsconfig.json': JSON.stringify({
    compilerOptions: { ...OPTIONS, noEmit: false, composite: true, outDir: 'dist', rootDir: 'src' },
    include: ['src'],
  }),
  'refs/a/src/lib.ts': LIB,
  'refs/b/tsconfig.json': JSON.stringify({
    compilerOptions: OPTIONS,
    include: ['src'],
    references: [{ path: '../a' }],
  }),
  'refs/b/src/main.ts': MAIN,
  'loose/x.ts': LOOSE,
  'loose/j.js': LOOSE_JS,
  'loose/y.ts': LOOSE_USE,
  // Would map 'alias' to loose/x.ts, were either a project: neither is (a dot directory, node_modules).
  '.hidden/tsconfig.json': JSON.stringify({
    compilerOptions: { ...OPTIONS, baseUrl: '.', paths: { alias: ['../loose/x.ts'] } },
  }),
  '.hidden/h.ts': HIDDEN,
  'node_modules/pkg/tsconfig.json': JSON.stringify({
    compilerOptions: { ...OPTIONS, baseUrl: '.', paths: { alias: ['../../loose/x.ts'] } },
  }),
  'node_modules/pkg/h.ts': HIDDEN,
};

/** 0-based point of the `nth` occurrence of `needle` in `text`, plus `shift` columns. */
function at(text: string, needle: string, nth = 0, shift = 0): { row: number; column: number } {
  let index = -1;
  for (let i = 0; i <= nth; i++) {
    index = text.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`no ${needle} #${String(nth)}`);
  }
  const before = text.slice(0, index);
  const row = before.split('\n').length - 1;
  return { row, column: index - before.lastIndexOf('\n') - 1 + shift };
}

/** A workspace path from its spelling (toWorkspacePath under a stand-in root). */
const ws = (file: string): WorkspacePath => toWorkspacePath('/w', `/w/${file}`);
const fqn = (file: string, descriptor: string) => `\`${file}\`/${descriptor}`;
const S = 'app/src/service.ts';
const A = 'app/src/api.ts';
const GET = fqn(S, 'ItemService#get().');
const LIST = fqn(S, 'ItemService#list().');
const INHERITED = fqn(S, 'Base#inherited().');
const MADE = fqn(S, 'Made#');
const PLAIN = fqn(S, 'Plain#');
const OVER = fqn(S, 'over().');
const API_TYPE = fqn(A, 'Api#');
const GO = fqn('refs/a/src/lib.ts', 'Lib#go().');
const HELPER = fqn('loose/x.ts', 'helper().');

/** Every definer of the fixture at its name token (C-RESOLVE symbolAt, decision 193). */
const DEFINERS: readonly (readonly [string, string, string, number?])[] = [
  [S, 'ItemService {', fqn(S, 'ItemService#')],
  [S, 'get(', GET],
  [S, 'list(', LIST],
  [S, 'Base {', fqn(S, 'Base#')],
  [S, 'inherited(', INHERITED],
  [S, 'Child extends', fqn(S, 'Child#')],
  [S, 'Made {', MADE],
  [S, 'constructor(', fqn(S, 'Made#constructor().')],
  [S, 'Plain {', PLAIN],
  [S, 'over(', OVER, 0],
  [S, 'over(', OVER, 1],
  [S, 'over(', OVER, 2],
  [A, 'Api {', API_TYPE],
  [A, 'items:', fqn(A, 'Api#items.')],
  [A, 'child =', fqn(A, 'Api#child.')],
  [A, 'constructor()', fqn(A, 'Api#constructor().')],
  ['app/src/use.ts', 'run(', fqn('app/src/use.ts', 'run().')],
  ['refs/a/src/lib.ts', 'Lib {', fqn('refs/a/src/lib.ts', 'Lib#')],
  ['refs/a/src/lib.ts', 'go(', GO],
  ['loose/x.ts', 'helper(', HELPER],
];

function lookup(files: Readonly<Record<string, string>> = FILES): DefinitionLookup {
  const points = new Map<string, string>();
  for (const [file, needle, name, nth] of DEFINERS) {
    const p = at(files[file] ?? '', needle, nth ?? 0);
    points.set(`${file} ${String(p.row)}:${String(p.column)}`, name);
  }
  const symbols = new Set(points.values());
  return {
    symbolAt: (p, row, column) => points.get(`${p} ${String(row)}:${String(column)}`),
    symbolNamed: () => undefined,
    hasSymbol: (f) => symbols.has(f),
    isIndexed: (p) => p.endsWith('.ts') && files[p] !== undefined,
    importBindings: () => [],
    dunderAll: () => undefined,
    exactDunderAll: () => undefined,
  };
}

const roots: string[] = [];
const resolvers: Resolver[] = [];
afterEach(async () => {
  for (const r of resolvers.splice(0)) await r.close();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function workspace(extra: Readonly<Record<string, string>> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg ts checker '));
  roots.push(root);
  for (const [file, text] of Object.entries({ ...FILES, ...extra })) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return root;
}

async function opened(
  root: string,
  files: Readonly<Record<string, string>> = FILES,
  typescript = TYPESCRIPT,
): Promise<Resolver> {
  // The engine's own factory: [process.execPath, -e, TS_CHECKER_SOURCE, typescript], node:fs reads.
  const r = createTsChecker({
    host: nodeProcessHost(),
    command: typescript,
    budget: BUDGET,
    onWarning: () => {},
  });
  resolvers.push(r);
  await r.open({ rootPath: root, definitions: lookup(files) });
  return r;
}

function site(
  file: string,
  needle: string,
  kind: RefKind = 'call',
  nth = 0,
  text?: string,
): RefSite {
  const position = at(text ?? FILES[file] ?? '', needle, nth);
  const id = `${kind}@${file}:${needle}#${String(nth)}`;
  return {
    id,
    nodeId: id,
    filePath: ws(file),
    kind,
    scope: '$root',
    position,
    nameParts: ['x'],
  };
}

const line = (r: Resolution): string =>
  `${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'}${r.candidates === undefined ? '' : ` [${r.candidates.map((c) => c.fqn).join(' ')}]`}`;

async function answers(r: Resolver, file: string, sites: RefSite[]): Promise<string[]> {
  const batch = await r.resolve(ws(file), sites);
  expect(batch.diagnostics.timedOutSites).toBe(0);
  return batch.resolutions.map(line);
}

describe('ts-checker server: definitions through TsCheckerResolver', { timeout: 60_000 }, () => {
  it('links typed receivers, inherited members, new and overloads to their declarations', async () => {
    const r = await opened(await workspace());
    const U = 'app/src/use.ts';
    expect(
      await answers(r, U, [
        site(U, 'get('),
        site(U, 'inherited('),
        site(U, 'Made(1)'),
        site(U, 'Plain()'),
        site(U, "over('x')"),
      ]),
    ).toEqual([
      `resolved - ${GET}`,
      `resolved - ${INHERITED}`,
      // the class alone: its constructor's definition is dropped (decision 546)
      `resolved - ${MADE}`,
      `resolved - ${PLAIN}`,
      // TypeScript names the overload the call picks (one location); merging several is the link's
      `resolved - ${OVER}`,
    ]);
  });

  it("reads a referenced project's source, never its built declarations", async () => {
    const r = await opened(await workspace());
    const B = 'refs/b/src/main.ts';
    expect(await answers(r, B, [site(B, 'go()'), site(B, 'Lib()')])).toEqual([
      `resolved - ${GO}`,
      `resolved - ${fqn('refs/a/src/lib.ts', 'Lib#')}`,
    ]);
  });

  it('puts a file under no tsconfig in the inferred project', async () => {
    const r = await opened(await workspace());
    expect(await answers(r, 'loose/x.ts', [site('loose/x.ts', 'helper()', 'call', 1)])).toEqual([
      `resolved - ${HELPER}`,
    ]);
  });

  it("adds a file its nearest tsconfig leaves out to that project, though the client's text is the disk's", async () => {
    // app/tsconfig.json includes only src; opening app/extra.ts with its disk text moves no edit,
    // so only the project's grown file set may make the program take it (decision 546)
    const extra = { 'app/extra.ts': "import { helper } from '../loose/x';\nhelper();\n" };
    const files = { ...FILES, ...extra };
    const r = await opened(await workspace(extra), files);
    const E = 'app/extra.ts';
    expect(await answers(r, E, [site(E, 'helper()', 'call', 0, files[E])])).toEqual([
      `resolved - ${HELPER}`,
    ]);
  });

  it('makes no project of a tsconfig in a dot directory or under node_modules', async () => {
    const r = await opened(await workspace());
    // were either tsconfig a project, its paths would map 'alias' to loose/x.ts and link helper
    expect(await answers(r, '.hidden/h.ts', [site('.hidden/h.ts', 'helper()', 'call', 0)])).toEqual(
      ['unresolved no-definition -'],
    );
    expect(
      await answers(r, 'node_modules/pkg/h.ts', [
        site('node_modules/pkg/h.ts', 'helper()', 'call', 0),
      ]),
    ).toEqual(['unresolved no-definition -']);
  });

  it("reads a file's text from the client over the disk's, including a file the disk lacks", async () => {
    const root = await workspace();
    const r = await opened(root);
    const U = 'app/src/use.ts';
    // the first ask opens use.ts with the disk's text, once the server is ready
    expect(await answers(r, U, [site(U, 'get(')])).toEqual([`resolved - ${GET}`]);
    // one line more at the top: a didChange; on disk that point is another line
    const shifted = `// moved\n${USE}`;
    await r.fileChanged(ws(U), shifted);
    expect(await answers(r, U, [site(U, 'get(', 'call', 0, shifted)])).toEqual([
      `resolved - ${GET}`,
    ]);
    const F = 'app/src/fresh.ts';
    const fresh = `import type { Api } from './api';\nexport function f(client: Api): void {\n  client.items.list();\n}\n`;
    await r.fileChanged(ws(F), fresh);
    expect(await answers(r, F, [site(F, 'list(', 'call', 0, fresh)])).toEqual([
      `resolved - ${LIST}`,
    ]);
  });

  it("answers from the disk again once the client's text is dropped", async () => {
    const root = await workspace();
    const r = await opened(root);
    const U = 'app/src/use.ts';
    expect(await answers(r, U, [site(U, 'get(')])).toEqual([`resolved - ${GET}`]);
    const shifted = `// moved\n${USE}`;
    await r.fileChanged(ws(U), shifted);
    // at the disk's point, the client's text holds no call: the server reads the client's
    expect(await answers(r, U, [site(U, 'get(')])).not.toEqual([`resolved - ${GET}`]);
    await r.fileChanged(ws(U), null);
    await r.fileChanged(ws(U), USE);
    await r.fileChanged(ws(U), null);
    expect(await answers(r, U, [site(U, 'get(')])).toEqual([`resolved - ${GET}`]);
  });

  it("reads the client's text of a file in another project", async () => {
    const root = await workspace();
    const r = await opened(root);
    const B = 'refs/b/src/main.ts';
    expect(await answers(r, B, [site(B, 'go()')])).toEqual([`resolved - ${GO}`]);
    // go moves down one line in a's source: b's project must read the client's text of a's file
    await r.fileChanged(
      ws('refs/a/src/lib.ts'),
      'export class Lib {\n  went(): void {}\n  go(): void {}\n}\n',
    );
    expect(await answers(r, B, [site(B, 'go()')])).toEqual(['unresolved no-definition -']);
    // closed: b's project reads the disk's text of a's file again (nothing re-opens it)
    await r.fileChanged(ws('refs/a/src/lib.ts'), null);
    expect(await answers(r, B, [site(B, 'go()')])).toEqual([`resolved - ${GO}`]);
  });

  it('takes the nearest tsconfig, one at the root included, and loads past a malformed one', async () => {
    const extra = {
      'tsconfig.json': JSON.stringify({
        compilerOptions: { ...OPTIONS, baseUrl: '.', paths: { alias: ['loose/x.ts'] } },
        include: ['top'],
      }),
      'top/t.ts': HIDDEN,
      'app/src/inner/tsconfig.json': JSON.stringify({
        compilerOptions: { ...OPTIONS, baseUrl: '.', paths: { inner: ['../../../loose/x.ts'] } },
        include: ['.'],
      }),
      'app/src/inner/n.ts': "import { helper } from 'inner';\nhelper();\n",
      'bad/tsconfig.json': '{',
    };
    const files = { ...FILES, ...extra };
    const r = await opened(await workspace(extra), files);
    expect(
      await answers(r, 'top/t.ts', [site('top/t.ts', 'helper()', 'call', 0, files['top/t.ts'])]),
    ).toEqual([`resolved - ${HELPER}`]);
    // app/tsconfig.json includes inner/n.ts too, but inner's own tsconfig is nearer
    const n = 'app/src/inner/n.ts';
    expect(await answers(r, n, [site(n, 'helper()', 'call', 0, files[n])])).toEqual([
      `resolved - ${HELPER}`,
    ]);
    const U = 'app/src/use.ts';
    expect(await answers(r, U, [site(U, 'get(')])).toEqual([`resolved - ${GET}`]);
  });

  it('loads typescript from its lib/typescript.js as well as its package directory', async () => {
    const r = await opened(await workspace(), FILES, join(TYPESCRIPT, 'lib/typescript.js'));
    const U = 'app/src/use.ts';
    expect(await answers(r, U, [site(U, 'get(')])).toEqual([`resolved - ${GET}`]);
  });
});

// ── The protocol itself, over raw stdio ──

interface Raw {
  readonly send: (message: unknown) => void;
  readonly next: (
    match: (m: Record<string, unknown>) => boolean,
  ) => Promise<Record<string, unknown>>;
  readonly received: Record<string, unknown>[];
  readonly exited: Promise<number | null>;
  readonly kill: () => void;
}

const raws: Raw[] = [];
afterEach(() => {
  for (const r of raws.splice(0)) r.kill();
});

function raw(tsPath: string): Raw {
  const child = spawn(process.execPath, ['-e', TS_CHECKER_SOURCE, tsPath], {
    cwd: tmpdir(),
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const decoder = createFrameDecoder();
  const received: Record<string, unknown>[] = [];
  const waiting: {
    match: (m: Record<string, unknown>) => boolean;
    done: (m: Record<string, unknown>) => void;
  }[] = [];
  child.stdout.on('data', (chunk: Uint8Array) => {
    for (const event of decoder.push(chunk)) {
      if (event.kind !== 'message') throw new Error(`malformed frame: ${event.reason}`);
      const m = event.message;
      if (!isRecord(m)) throw new Error('not an object');
      received.push(m);
      for (const w of waiting.slice())
        if (w.match(m)) {
          waiting.splice(waiting.indexOf(w), 1);
          w.done(m);
        }
    }
  });
  child.stdin.on('error', () => {});
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
  const r: Raw = {
    send: (message) => child.stdin.write(encodeMessage(message)),
    next: (match) =>
      new Promise((done) => {
        const seen = received.find(match);
        if (seen !== undefined) done(seen);
        else waiting.push({ match, done });
      }),
    received,
    exited,
    kill: () => child.kill(),
  };
  raws.push(r);
  return r;
}

const reply = (id: number) => (m: Record<string, unknown>) => m['id'] === id && !('method' in m);
const progress = (kind: string) => (m: Record<string, unknown>) =>
  m['method'] === '$/progress' &&
  JSON.stringify(m['params']) ===
    JSON.stringify(
      kind === 'begin'
        ? { token: 'cpg-ts-load', value: { kind: 'begin', title: 'loading TypeScript projects' } }
        : { token: 'cpg-ts-load', value: { kind: 'end' } },
    );

const codeOf = (m: Record<string, unknown>): unknown =>
  isRecord(m['error']) ? m['error']['code'] : undefined;

async function started(root: string): Promise<Raw> {
  const r = raw(TYPESCRIPT);
  r.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { rootUri: pathToFileURL(root).href },
  });
  await r.next(reply(1));
  r.send({ jsonrpc: '2.0', method: 'initialized', params: {} });
  await r.next(progress('end'));
  return r;
}

describe('ts-checker server: the protocol', { timeout: 60_000 }, () => {
  it('answers initialize with its capabilities, opening the load progress token just before it and closing it after the load', async () => {
    const root = await workspace();
    const r = raw(TYPESCRIPT);
    r.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { rootUri: pathToFileURL(root).href },
    });
    expect(await r.next(reply(1))).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        capabilities: {
          textDocumentSync: 1,
          definitionProvider: true,
          typeDefinitionProvider: true,
        },
      },
    });
    await r.next(progress('begin'));
    r.send({ jsonrpc: '2.0', method: 'initialized', params: {} });
    await r.next(progress('end'));
    const order = r.received.map((m) =>
      'id' in m && !('method' in m)
        ? 'reply'
        : progress('begin')(m)
          ? 'begin'
          : progress('end')(m)
            ? 'end'
            : 'other',
    );
    // begin before the answer: the client counts the token while starting (decision 542)
    expect(order).toEqual(['begin', 'reply', 'end']);
  });

  it("answers a definition as Locations over the declaration's name span", async () => {
    const root = await workspace();
    const r = await started(root);
    const use = join(root, 'app/src/use.ts');
    const p = at(USE, 'client.items');
    r.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'textDocument/typeDefinition',
      params: {
        textDocument: { uri: pathToFileURL(use).href },
        position: { line: p.row, character: p.column },
      },
    });
    const start = at(API, 'Api {');
    const answer = await r.next(reply(2));
    const result = answer['result'];
    if (!Array.isArray(result) || !isRecord(result[0])) throw new Error('no location');
    const uri = result[0]['uri'];
    if (typeof uri !== 'string') throw new Error('no uri');
    expect(result).toHaveLength(1);
    expect(toWorkspacePath(await realpath(root), await realpath(fileURLToPath(uri)))).toBe(A);
    expect(result[0]['range']).toEqual({
      start: { line: start.row, character: start.column },
      end: { line: start.row, character: start.column + 'Api'.length },
    });
  });

  it('keeps every location in the order TypeScript gives (a union type)', async () => {
    // asked raw: the link asks no receiver-type site (decision 544)
    const root = await workspace();
    const r = await started(root);
    const p = at(UNION, 'u.toString');
    r.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'textDocument/typeDefinition',
      params: {
        textDocument: { uri: pathToFileURL(join(root, 'app/src/union.ts')).href },
        position: { line: p.row, character: p.column },
      },
    });
    const result = (await r.next(reply(2)))['result'];
    const starts = (Array.isArray(result) ? result : []).map((l: unknown) =>
      isRecord(l) && isRecord(l['range']) ? l['range']['start'] : undefined,
    );
    const point = (needle: string) => {
      const q = at(SERVICE, needle);
      return { line: q.row, character: q.column };
    };
    expect(starts).toEqual([point('ItemService {'), point('Plain {')]);
  });

  it('answers [] where TypeScript has no definition', async () => {
    const root = await workspace();
    const r = await started(root);
    const use = join(root, 'app/src/use.ts');
    r.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'textDocument/definition',
      params: {
        textDocument: { uri: pathToFileURL(use).href },
        position: { line: 0, character: 0 },
      },
    });
    expect((await r.next(reply(3)))['result']).toEqual([]);
  });

  it("answers [] for a point past the end of a line's file", async () => {
    const root = await workspace();
    const r = await started(root);
    const use = pathToFileURL(join(root, 'app/src/use.ts')).href;
    const last = USE.split('\n').length - 1;
    r.send({
      jsonrpc: '2.0',
      id: 8,
      method: 'textDocument/definition',
      params: { textDocument: { uri: use }, position: { line: last, character: 9999 } },
    });
    expect(await r.next(reply(8))).toEqual({ jsonrpc: '2.0', id: 8, result: [] });
  });

  it('ends the load whatever it found, no tsconfig at all included', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg ts empty '));
    roots.push(root);
    await writeFile(join(root, 'x.ts'), LOOSE);
    const r = await started(root);
    expect(r.received.filter(progress('end'))).toHaveLength(1);
  });

  it('allows no JavaScript in the inferred project: an import of a .js file stays at the import', async () => {
    const root = await workspace();
    const r = await started(root);
    const y = join(root, 'loose/y.ts');
    const p = at(LOOSE_USE, 'fromJs()');
    r.send({
      jsonrpc: '2.0',
      id: 9,
      method: 'textDocument/definition',
      params: {
        textDocument: { uri: pathToFileURL(y).href },
        position: { line: p.row, character: p.column },
      },
    });
    const result = (await r.next(reply(9)))['result'];
    if (!Array.isArray(result)) throw new Error('no array');
    const uris = await Promise.all(
      result.map(async (l: unknown) =>
        isRecord(l) && typeof l['uri'] === 'string' ? realpath(fileURLToPath(l['uri'])) : '',
      ),
    );
    expect(uris).toEqual([await realpath(y)]);
  });

  it('answers [] for a file that is not in the program', async () => {
    const root = await workspace();
    const r = await started(root);
    const gone = pathToFileURL(join(root, 'app/src/gone.ts')).href;
    r.send({
      jsonrpc: '2.0',
      id: 7,
      method: 'textDocument/definition',
      params: { textDocument: { uri: gone }, position: { line: 0, character: 0 } },
    });
    expect((await r.next(reply(7)))['result']).toEqual([]);
  });

  it('answers shutdown null, an unknown request -32601, a failing handler -32603, and exits 0 on exit', async () => {
    const root = await workspace();
    const r = await started(root);
    r.send({ jsonrpc: '2.0', id: 4, method: 'workspace/symbol', params: { query: 'x' } });
    expect(codeOf(await r.next(reply(4)))).toBe(-32601);
    r.send({ jsonrpc: '2.0', id: 5, method: 'textDocument/definition', params: {} });
    const failed = await r.next(reply(5));
    expect(codeOf(failed)).toBe(-32603);
    expect(isRecord(failed['error']) ? failed['error']['message'] : undefined).toMatch(
      /textDocument/,
    );
    // a notification it does not know is ignored: the server still answers
    r.send({
      jsonrpc: '2.0',
      method: 'workspace/didChangeConfiguration',
      params: { settings: {} },
    });
    r.send({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id: 99 } });
    r.send({ jsonrpc: '2.0', id: 6, method: 'shutdown', params: null });
    expect(await r.next(reply(6))).toEqual({ jsonrpc: '2.0', id: 6, result: null });
    r.send({ jsonrpc: '2.0', method: 'exit' });
    expect(await r.exited).toBe(0);
  });

  it('exits 3 when typescript cannot be loaded', async () => {
    const root = await workspace();
    const r = raw(join(root, 'no-such-typescript'));
    expect(await r.exited).toBe(3);
    expect(r.received).toEqual([]);
  });
});
