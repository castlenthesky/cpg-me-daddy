// L1's stability operation table (packages/model/src/schema/ids.test.ts, 'statement-tier identity',
// decision 220 §3) run against the real extractor (L2c, decision 231): the same edits made to real
// Python source, the statement tier's ids compared before and after. Each tier node is keyed by the
// marker comment that ends its first line (`# s0`), a METHOD_RETURN by its METHOD's marker plus `:exit`,
// so a node keeps its key when its text, place or METHOD name changes. Expected ids and churn are
// derived by hand from the rule: per-label ordinals in the METHOD's scope in source order, continuing
// across a repeated METHOD, the exit taking the METHOD's repeat ordinal.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from '../contract';
import { createExtractor } from '../extractor';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}
const PATH = wsPath('src/box.py');

async function extractOk(source: string): Promise<ExtractedFile> {
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path: PATH,
      grammarId: 'python',
      root: parsed.handle.root,
      revision_id: 'a9'.repeat(32),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const TIER_EDGES = new Set(['CONTAINS', 'CFG', 'HAS_CALL']);

/** The tier of one source: key -> id, key -> range, and its edges (sorted, by id). */
async function tierOf(source: string) {
  const file = await extractOk(source);
  const rows = source.split('\n');
  const ids = new Map<string, string>();
  const ranges = new Map<string, string>();
  const tier = file.nodes.filter((n) => n.tier === 'cfg');
  for (const n of tier) {
    const marker = /#\s*(\w+)\s*$/.exec(rows[n.range.startRow] ?? '')?.[1];
    if (marker === undefined) throw new Error(`no marker on the line of ${n.id}`);
    const key = n.label === 'METHOD_RETURN' ? `${marker}:exit` : marker;
    if (ids.has(key)) throw new Error(`marker ${key} twice`);
    ids.set(key, n.id);
    ranges.set(key, formatRange(n.range));
  }
  const edges = file.edges
    .filter((e) => TIER_EDGES.has(e.type))
    .map((e) => `${e.type} ${e.from.key} -> ${e.to.key} ${JSON.stringify(e.properties)}`)
    .toSorted();
  return { ids, ranges, edges, count: tier.length };
}

/** The keys whose id differs, or that exist on one side only. */
const churn = (before: Map<string, string>, after: Map<string, string>): string[] =>
  [...new Set([...before.keys(), ...after.keys()])]
    .filter((k) => before.get(k) !== after.get(k))
    .toSorted();

const GROW = [
  '    def grow(self, by):  # F1',
  '        x = by  # s0',
  '        if x:  # c0',
  '            y = 1  # s1',
  '        y = 2  # s2',
  '        for i in x:  # c1',
  '            pass  # s3',
  '        return y  # r0',
];
const HELPER = [
  'def helper(n):  # F2',
  '    z = n  # t0',
  '    while z:  # t1',
  '        z -= 1  # t2',
  '    return z  # t3',
];
const BASE = lines('class Box:', ...GROW, '', '', ...HELPER);

const edit = (rows: readonly string[], at: number, row: string) =>
  rows.map((r, i) => (i === at ? row : r));

describe("L1's operation table on the real extractor (decision 220 §3)", () => {
  it('mints the base file per label and scope, in source order', async () => {
    const { ids, count } = await tierOf(BASE);
    expect(count).toBe(13);
    expect(Object.fromEntries(ids)).toEqual({
      'F1:exit': 'file:src/box.py:METHOD_RETURN:Box.grow',
      s0: 'file:src/box.py:STATEMENT:Box.grow:0',
      c0: 'file:src/box.py:CONTROL_STRUCTURE:Box.grow:0',
      s1: 'file:src/box.py:STATEMENT:Box.grow:1',
      s2: 'file:src/box.py:STATEMENT:Box.grow:2',
      c1: 'file:src/box.py:CONTROL_STRUCTURE:Box.grow:1',
      s3: 'file:src/box.py:STATEMENT:Box.grow:3',
      r0: 'file:src/box.py:RETURN:Box.grow:0',
      'F2:exit': 'file:src/box.py:METHOD_RETURN:helper',
      t0: 'file:src/box.py:STATEMENT:helper:0',
      t1: 'file:src/box.py:CONTROL_STRUCTURE:helper:0',
      t2: 'file:src/box.py:STATEMENT:helper:1',
      t3: 'file:src/box.py:RETURN:helper:0',
    });
  });

  // Each edit leaves every id unchanged; each moves some range, so the row is not vacuous, and every
  // tier edge is unchanged with the ids.
  it.each([
    [
      'lines inserted above every function',
      lines('# header', 'LIMIT = 3', '', 'class Box:', ...GROW, '', '', ...HELPER),
    ],
    [
      'a function reformatted (offsets move, order kept)',
      lines(
        'class Box:',
        '    def grow( self ,  by ):  # F1',
        '        x   =   by  # s0',
        '',
        '        if (x):  # c0',
        '            y = 1  # s1',
        '        y = 2  # s2',
        '',
        '        for i in (x):  # c1',
        '            pass  # s3',
        '        return (y)  # r0',
        '',
        '',
        ...HELPER,
      ),
    ],
    ['a function moved above another', lines(...HELPER, '', '', 'class Box:', ...GROW)],
    [
      'a docstring added to a function',
      lines(
        'class Box:',
        GROW[0] ?? '',
        '        """Grow the box."""',
        ...GROW.slice(1),
        '',
        '',
        ...HELPER,
      ),
    ],
  ])('%s changes no id', async (_edit, after) => {
    const before = await tierOf(BASE);
    const now = await tierOf(after);
    expect(churn(before.ids, now.ids)).toEqual([]);
    expect(now.edges).toEqual(before.edges);
    expect([...now.ranges].filter(([k, r]) => before.ranges.get(k) !== r).length).toBeGreaterThan(
      0,
    );
  });

  it.each([
    [
      'a STATEMENT inserted in a function: only its later STATEMENTs',
      lines(
        'class Box:',
        ...GROW.slice(0, 2),
        '        w = 0  # n0',
        ...GROW.slice(2),
        '',
        '',
        ...HELPER,
      ),
      ['n0', 's1', 's2', 's3'],
    ],
    [
      'a STATEMENT becomes a CONTROL_STRUCTURE: the later nodes of both labels',
      lines('class Box:', ...edit(GROW, 3, '            raise E  # s1'), '', '', ...HELPER),
      ['c1', 's1', 's2', 's3'],
    ],
    [
      'a function renamed: exactly its own body and exit',
      lines('class Box:', ...edit(GROW, 0, '    def enlarge(self, by):  # F1'), '', '', ...HELPER),
      ['F1:exit', 'c0', 'c1', 'r0', 's0', 's1', 's2', 's3'],
    ],
  ] as const)('%s changes exactly %j', async (_edit, after, expected) => {
    expect(churn((await tierOf(BASE)).ids, (await tierOf(after)).ids)).toEqual(expected);
  });

  it('the insert and relabel rows give the new ids the rule says', async () => {
    const inserted = await tierOf(
      lines(
        'class Box:',
        ...GROW.slice(0, 2),
        '        w = 0  # n0',
        ...GROW.slice(2),
        '',
        '',
        ...HELPER,
      ),
    );
    expect(['n0', 's1', 's2', 's3'].map((k) => inserted.ids.get(k))).toEqual([
      'file:src/box.py:STATEMENT:Box.grow:1',
      'file:src/box.py:STATEMENT:Box.grow:2',
      'file:src/box.py:STATEMENT:Box.grow:3',
      'file:src/box.py:STATEMENT:Box.grow:4',
    ]);
    const relabelled = await tierOf(
      lines('class Box:', ...edit(GROW, 3, '            raise E  # s1'), '', '', ...HELPER),
    );
    expect(['s1', 'c1', 's2', 's3'].map((k) => relabelled.ids.get(k))).toEqual([
      'file:src/box.py:CONTROL_STRUCTURE:Box.grow:1',
      'file:src/box.py:CONTROL_STRUCTURE:Box.grow:2',
      'file:src/box.py:STATEMENT:Box.grow:1',
      'file:src/box.py:STATEMENT:Box.grow:2',
    ]);
  });

  const FIRST = ['    def grow(self):  # M0', '        pass  # a0', '        return 1  # a1'];
  const SECOND = ['    def grow(self):  # M1', '        pass  # b0', '        return 2  # b1'];

  it('a repeated METHOD continues its scope count, and its exit takes the repeat ordinal', async () => {
    const base = await tierOf(lines('class Box:', ...FIRST, ...SECOND));
    expect(Object.fromEntries(base.ids)).toEqual({
      'M0:exit': 'file:src/box.py:METHOD_RETURN:Box.grow',
      a0: 'file:src/box.py:STATEMENT:Box.grow:0',
      a1: 'file:src/box.py:RETURN:Box.grow:0',
      'M1:exit': 'file:src/box.py:METHOD_RETURN:Box.grow:1',
      b0: 'file:src/box.py:STATEMENT:Box.grow:1',
      b1: 'file:src/box.py:RETURN:Box.grow:1',
    });
    const shifted = await tierOf(lines('', '', 'class Box:', ...FIRST, ...SECOND));
    expect(churn(base.ids, shifted.ids)).toEqual([]);
    // A move that swaps two same-scope repeats churns both bodies and both exits (the METHOD and CALL
    // rule's stated cost, decision 220 §3).
    const swapped = await tierOf(lines('class Box:', ...SECOND, ...FIRST));
    expect(churn(base.ids, swapped.ids)).toEqual(['M0:exit', 'M1:exit', 'a0', 'a1', 'b0', 'b1']);
  });
});
