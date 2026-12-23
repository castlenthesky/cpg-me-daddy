// Declarations nested in a METHOD body (BMO-156 78b, controller decision 193 (4), N1), on real trees (the
// pinned wasm grammar). Expected values come from the spec, never from running the code: C-EXTRACT's
// amended_by entry "controller decision 193 (4)" (a def or class directly in a METHOD body, or in a
// compound statement there, is a nested declaration: ids by the repeat-ordinal rule, nameRange, DECLARES
// from the METHOD, a SYMBOL under the METHOD's descriptors, exported false, nothing inside it walked, one
// visited child at the METHOD's depth plus one, not a Pass B input), walk.ts's container rules, decision 92
// (CALL regions), I3, I7, I17, and interfaceHash (exported declarations only). Rows are 0-based, columns
// UTF-16, counted by hand from the source.
// N2 (BMO-196, controller decision 350 Q1, the C-EXTRACT amendment "controller decision 350"): Python
// declares a def or class at ANY depth of a METHOD body: in a nested METHOD's body (outer.inner.deeper)
// and in the body of a class declared there (outer.Local.m, a method: CPython makes it when Local's body
// runs), never a MEMBER there (Local's y). Each amended pin below says what it was. Nested declarations
// are now Pass B inputs: their decorators and the class body run in outer's region, their bodies are
// nested regions (python-nested-calls.test.ts pins those rules).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, ExtractOutcome, ExtractRequest, SyntaxNode } from './contract';
import { createExtractor } from './extractor';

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
const PATH = wsPath('m.py');

/** Parses `source` as m.py, hands its root to `use`, and releases the tree whatever happens. */
async function withRoot<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

const extractPy = (source: string, budget?: ExtractRequest['budget']): Promise<ExtractOutcome> =>
  withRoot(source, (root) =>
    createExtractor().extract({
      path: PATH,
      grammarId: 'python',
      root,
      revision_id: 'b7'.repeat(32),
      lineCount: source.split('\n').length,
      ...(budget !== undefined ? { budget } : {}),
    }),
  );

async function extractOk(
  source: string,
  budget?: ExtractRequest['budget'],
): Promise<ExtractedFile> {
  const outcome = await extractPy(source, budget);
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return withoutUses(outcome.file);
}

const short = (key: string) => key.replace('file:m.py:', '');
const fmt = (r: { startRow: number; startColumn: number; endRow: number; endColumn: number }) =>
  `${r.startRow}:${r.startColumn}-${r.endRow}:${r.endColumn}`;
/**
 * Pass A's nodes in emission order as `<id without file:m.py:> <range>[ name <range>]`. L2c: the
 * statement tier (tier `cfg`) is not Pass A's; cfg/emit.test.ts pins it.
 */
const passANodes = (file: ExtractedFile) =>
  file.nodes
    .filter((n) => n.tier !== 'cfg' && !['CALL', 'IMPORT'].includes(n.label))
    .map((n) => `${short(n.id)} ${fmt(n.range)}${n.nameRange ? ` name ${fmt(n.nameRange)}` : ''}`);
const edgesOf = (file: ExtractedFile, type: string) =>
  file.edges
    .filter((e) => e.type === type)
    .map((e) => `${short(e.from.key)} -> ${short(e.to.key)}`);
const propsOf = (file: ExtractedFile, id: string) =>
  file.nodes.find((n) => n.id === `file:m.py:${id}`)?.properties;

// The scenario. Rows on the right; what the amendment says about each in the comment.
const SCENARIO = lines(
  'def outer(a, b=1):', // 0
  '    def inner(x):', // 1: nested METHOD outer.inner, PARAM outer.inner.x
  '        def deeper():', // 2: N2: METHOD outer.inner.deeper (was: never walked)
  '            pass', // 3
  '    class Local(Base):', // 4: nested TYPE_DECL outer.Local, no base site
  '        def m(self):', // 5: N2: METHOD outer.Local.m, PARAM self (was: never walked)
  '            pass', // 6
  '        y = 1', // 7
  '    v = 2', // 8: a local: no MEMBER
  '    if a:', // 9: a compound statement: descended, not a scope
  '        def cond():', // 10: nested METHOD outer.cond
  '            pass', // 11
  '    @wrap', // 12: nested METHOD outer.deco, the decorated range; N2: @wrap is CALL:outer:1
  '    def deco():', // 13
  '        pass', // 14
  '    def inner():', // 15: a repeat: METHOD outer.inner:1, the same SYMBOL
  '        pass', // 16
  '    inner(a)', // 17: CALL:outer:0, boundLocally
  'class A:', // 18
  '    def b(self):', // 19: METHOD A.b
  '        def c(z):', // 20: nested in a class's method: METHOD A.b.c, SYMBOL A#b().c().
  '            pass', // 21
  'def A():', // 22: METHOD A (a TYPE_DECL A too: other kind tokens, no collision)
  '    def b():', // 23: METHOD A.b again by name-only frames (ids.ts): METHOD A.b:1
  '        pass', // 24
);

describe('nested declarations (BMO-156 78b, controller decision 193 (4))', () => {
  it("Pass A's nodes, in pre-order: each METHOD's nested declarations right after its PARAMs (I3, I7)", async () => {
    const file = await extractOk(SCENARIO);
    expect(passANodes(file)).toEqual([
      'MODULE:$root 0:0-25:0',
      'METHOD:outer 0:0-17:12 name 0:4-0:9',
      'PARAM:outer.a 0:10-0:11',
      'PARAM:outer.b 0:13-0:16',
      'METHOD:outer.inner 1:4-3:16 name 1:8-1:13',
      'PARAM:outer.inner.x 1:14-1:15',
      'METHOD:outer.inner.deeper 2:8-3:16 name 2:12-2:18',
      'TYPE_DECL:outer.Local 4:4-7:13 name 4:10-4:15',
      'METHOD:outer.Local.m 5:8-6:16 name 5:12-5:13',
      'PARAM:outer.Local.m.self 5:14-5:18',
      'METHOD:outer.cond 10:8-11:16 name 10:12-10:16',
      'METHOD:outer.deco 12:4-14:12 name 13:8-13:12',
      'METHOD:outer.inner:1 15:4-16:12 name 15:8-15:13',
      'TYPE_DECL:A 18:0-21:16 name 18:6-18:7',
      'METHOD:A.b 19:4-21:16 name 19:8-19:9',
      'PARAM:A.b.self 19:10-19:14',
      'METHOD:A.b.c 20:8-21:16 name 20:12-20:13',
      'PARAM:A.b.c.z 20:14-20:15',
      'METHOD:A 22:0-24:12 name 22:4-22:5',
      'METHOD:A.b:1 23:4-24:12 name 23:8-23:9',
    ]);
  });

  it('DECLARES each nested declaration from its METHOD, and HAS_PARAM its PARAMs', async () => {
    const file = await extractOk(SCENARIO);
    expect(edgesOf(file, 'DECLARES')).toEqual([
      'MODULE:$root -> METHOD:outer',
      'METHOD:outer -> METHOD:outer.inner',
      'METHOD:outer.inner -> METHOD:outer.inner.deeper',
      'METHOD:outer -> TYPE_DECL:outer.Local',
      'TYPE_DECL:outer.Local -> METHOD:outer.Local.m',
      'METHOD:outer -> METHOD:outer.cond',
      'METHOD:outer -> METHOD:outer.deco',
      'METHOD:outer -> METHOD:outer.inner:1',
      'MODULE:$root -> TYPE_DECL:A',
      'TYPE_DECL:A -> METHOD:A.b',
      'METHOD:A.b -> METHOD:A.b.c',
      'MODULE:$root -> METHOD:A',
      'METHOD:A -> METHOD:A.b:1',
    ]);
    expect(edgesOf(file, 'HAS_PARAM')).toEqual([
      'METHOD:outer -> PARAM:outer.a',
      'METHOD:outer -> PARAM:outer.b',
      'METHOD:outer.inner -> PARAM:outer.inner.x',
      'METHOD:outer.Local.m -> PARAM:outer.Local.m.self',
      'METHOD:A.b -> PARAM:A.b.self',
      'METHOD:A.b.c -> PARAM:A.b.c.z',
    ]);
  });

  it("a SYMBOL under the METHOD's descriptors (function, class), each once; a repeat DEFINES the same one", async () => {
    const file = await extractOk(SCENARIO);
    expect(file.symbols.map((s) => `${s.fqn} ${String(s.properties['kind'])}`)).toEqual([
      '`m.py`/ module',
      '`m.py`/outer(). function',
      '`m.py`/outer().inner(). function',
      '`m.py`/outer().inner().deeper(). function',
      '`m.py`/outer().Local# class',
      '`m.py`/outer().Local#m(). method',
      '`m.py`/outer().cond(). function',
      '`m.py`/outer().deco(). function',
      '`m.py`/A# class',
      '`m.py`/A#b(). method',
      '`m.py`/A#b().c(). function',
      '`m.py`/A(). function',
      '`m.py`/A().b(). function',
    ]);
    // r2 (review 1-1): every DEFINES, each from the declaration itself, the nested TYPE_DECL's too.
    expect(
      file.edges
        .filter((e) => e.type === 'DEFINES')
        .map((e) => `${short(e.from.key)} -> ${e.to.key}`),
    ).toEqual([
      'MODULE:$root -> `m.py`/',
      'METHOD:outer -> `m.py`/outer().',
      'METHOD:outer.inner -> `m.py`/outer().inner().',
      'METHOD:outer.inner.deeper -> `m.py`/outer().inner().deeper().',
      'TYPE_DECL:outer.Local -> `m.py`/outer().Local#',
      'METHOD:outer.Local.m -> `m.py`/outer().Local#m().',
      'METHOD:outer.cond -> `m.py`/outer().cond().',
      'METHOD:outer.deco -> `m.py`/outer().deco().',
      'METHOD:outer.inner:1 -> `m.py`/outer().inner().',
      'TYPE_DECL:A -> `m.py`/A#',
      'METHOD:A.b -> `m.py`/A#b().',
      'METHOD:A.b.c -> `m.py`/A#b().c().',
      'METHOD:A -> `m.py`/A().',
      'METHOD:A.b:1 -> `m.py`/A().b().',
    ]);
  });

  it('a nested declaration is never exported, whatever its name; the rest keep the rule', async () => {
    const file = await extractOk(SCENARIO);
    // body_hash (BMO-226 U-a) and cyclomatic_complexity (owner request 2026-12-23) left out: their own
    // suites are body-hash.test.ts and cyclomatic.test.ts
    const {
      body_hash: _bodyHash,
      cyclomatic_complexity: _cyclomatic,
      cognitive_complexity: _cognitive,
      max_nesting_depth: _nesting,
      ...innerProps
    } = propsOf(file, 'METHOD:outer.inner') ?? {};
    expect(innerProps).toStrictEqual({
      name: 'inner',
      kind: 'function',
      signature: 'inner(x)',
      params_count: 1,
      exported: false,
      async: false,
      status: 'ready',
    });
    // Sprint 89c (decisions 270 Q4, 272; I27): Pass B reads no base of a class in a METHOD body, so
    // it has no base site: base_names is [] (aligned with the sites) and Base is a base not read.
    expect(propsOf(file, 'TYPE_DECL:outer.Local')).toStrictEqual({
      name: 'Local',
      kind: 'class',
      exported: false,
      status: 'ready',
      structural: true,
      base_names: [],
      bases_complete: false,
    });
    // N2: the deeper declarations too, a class's method included (a public name in a class body).
    expect(
      [
        'METHOD:outer',
        'METHOD:A.b',
        'METHOD:A',
        'METHOD:A.b.c',
        'METHOD:A.b:1',
        'METHOD:outer.inner.deeper',
        'METHOD:outer.Local.m',
      ].map((id) => propsOf(file, id)?.['exported']),
    ).toEqual([true, true, true, false, false, false, false]);
  });

  // N2 (decision 350): was `['CALL:outer:0 17:4-17:12']` and one site, @wrap no CALL. CPython runs the
  // decorator wrap when outer runs `def deco`, so @wrap is a decorator CALL of outer, counted after
  // outer's body (CALL:outer:1, the decorator's range, its site at the name `wrap`, not bound in outer).
  // Base is still no base site (decision 193 (4)), and every nested body here is `pass`.
  it("a Pass B input: inner(a) is outer:0, @wrap outer's decorator CALL after it, no base site for Local", async () => {
    const file = await extractOk(SCENARIO);
    expect(
      file.nodes.filter((n) => n.label === 'CALL').map((n) => `${short(n.id)} ${fmt(n.range)}`),
    ).toEqual(['CALL:outer:0 17:4-17:12', 'CALL:outer:1 12:4-12:9']);
    expect(
      file.refSites.map(
        (s) => `${s.kind} ${short(s.id)} ${short(s.scope)} ${String(s.boundLocally)}`,
      ),
    ).toEqual(['call CALL:outer:0 METHOD:outer true', 'call CALL:outer:1 METHOD:outer undefined']);
    expect(edgesOf(file, 'CALLS')).toEqual([]);
  });
});

describe('interfaceHash: a nested declaration never enters it (exported false)', () => {
  const VARIANT = SCENARIO.replace('    def inner(x):', '    def inner(x, extra):');
  it('changing a nested signature keeps the hash; changing the top-level one does not', async () => {
    const [base, nested, top] = await Promise.all([
      extractOk(SCENARIO),
      extractOk(VARIANT),
      extractOk(SCENARIO.replace('def outer(a, b=1):', 'def outer(a, b=2):')),
    ]);
    expect(VARIANT).not.toBe(SCENARIO);
    expect(nested.interfaceHash).toBe(base.interfaceHash);
    expect(top.interfaceHash).not.toBe(base.interfaceHash);
  });
});

// I17: a nested declaration is one visited child at its METHOD's depth plus one; the root counts 1.
const TWO_NESTED = lines(
  'def f():',
  '    def g():',
  '        pass',
  '    def h():',
  '        pass',
);

describe('the budget (I17) at nested declarations', () => {
  it('maxNodes stops the walk at the nested declaration that would pass it', async () => {
    const outcome = await extractPy(TWO_NESTED, { maxNodes: 3 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.truncation).toEqual({
      limit: 'maxNodes',
      limitValue: 3,
      droppedAtNodeType: 'function_definition',
      droppedRange: { startRow: 3, startColumn: 4, endRow: 4, endColumn: 12 },
    });
    expect(passANodes(outcome.file)).toEqual([
      'MODULE:$root 0:0-5:0',
      'METHOD:f 0:0-4:12 name 0:4-0:5',
      'METHOD:f.g 1:4-2:12 name 1:8-1:9',
    ]);
    expect(outcome.file.stats.astNodesVisited).toBe(3);
  });

  it('maxDepth: a module function is depth 1, its nested def depth 2', async () => {
    const outcome = await extractPy(TWO_NESTED, { maxDepth: 1 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 1,
      droppedAtNodeType: 'function_definition',
      droppedRange: { startRow: 1, startColumn: 4, endRow: 2, endColumn: 12 },
    });
    // r2 (review 1-3): checked before g is emitted or counted.
    expect(passANodes(outcome.file)).toEqual([
      'MODULE:$root 0:0-5:0',
      'METHOD:f 0:0-4:12 name 0:4-0:5',
    ]);
    expect(outcome.file.stats.astNodesVisited).toBe(2);
    const ok = await extractOk(TWO_NESTED, { maxDepth: 2 });
    expect(ok.stats.astNodesVisited).toBe(4);
  });

  // N2 (decision 350 Q1): a declaration in a nested body is one level deeper again, at any depth.
  it('a def in a nested def, and a method of a nested class, are depth 3', async () => {
    const deep = await extractPy(
      lines('def f():', '    def g():', '        def h():', '            pass'),
      { maxDepth: 2 },
    );
    if (deep.kind !== 'truncated') throw new Error(`expected truncated, got ${deep.kind}`);
    expect(deep.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 2,
      droppedAtNodeType: 'function_definition',
      droppedRange: { startRow: 2, startColumn: 8, endRow: 3, endColumn: 16 },
    });
    expect(passANodes(deep.file)).toEqual([
      'MODULE:$root 0:0-4:0',
      'METHOD:f 0:0-3:16 name 0:4-0:5',
      'METHOD:f.g 1:4-3:16 name 1:8-1:9',
    ]);
    expect(deep.file.stats.astNodesVisited).toBe(3);
    const method = await extractPy(
      lines('def f():', '    class C:', '        def m(self):', '            pass'),
      { maxDepth: 2 },
    );
    if (method.kind !== 'truncated') throw new Error(`expected truncated, got ${method.kind}`);
    expect([method.truncation.droppedAtNodeType, method.truncation.droppedRange]).toEqual([
      'function_definition',
      { startRow: 2, startColumn: 8, endRow: 3, endColumn: 16 },
    ]);
    expect(passANodes(method.file)).toEqual([
      'MODULE:$root 0:0-4:0',
      'METHOD:f 0:0-3:16 name 0:4-0:5',
      'TYPE_DECL:f.C 1:4-3:16 name 1:10-1:11',
    ]);
    const whole = await extractOk(
      lines('def f():', '    def g():', '        def h():', '            pass'),
      { maxDepth: 3 },
    );
    expect(whole.stats.astNodesVisited).toBe(4);
  });

  it("a class's method is depth 2, so its nested def is depth 3", async () => {
    const source = lines('class K:', '    def m(self):', '        def n():', '            pass');
    const outcome = await extractPy(source, { maxDepth: 2 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.truncation.droppedRange).toEqual({
      startRow: 2,
      startColumn: 8,
      endRow: 3,
      endColumn: 16,
    });
    // r2 (review 1-3): K, K.m and its PARAM stay; n is neither emitted nor counted.
    expect(passANodes(outcome.file)).toEqual([
      'MODULE:$root 0:0-4:0',
      'TYPE_DECL:K 0:0-3:16 name 0:6-0:7',
      'METHOD:K.m 1:4-3:16 name 1:8-1:9',
      'PARAM:K.m.self 1:10-1:14',
    ]);
    expect(outcome.file.stats.astNodesVisited).toBe(3);
    expect((await extractOk(source, { maxDepth: 3 })).nodes.map((n) => short(n.id))).toContain(
      'METHOD:K.m.n',
    );
  });

  it('compound statements in a body add no depth and are not counted; nor is any other statement', async () => {
    const source = lines(
      'def f():',
      '    v = 1',
      '    w()',
      '    if x:',
      '        while y:',
      '            def g():',
      '                pass',
    );
    const file = await extractOk(source, { maxDepth: 2 });
    expect(passANodes(file)).toEqual([
      'MODULE:$root 0:0-7:0',
      'METHOD:f 0:0-6:20 name 0:4-0:5',
      'METHOD:f.g 5:12-6:20 name 5:16-5:17',
    ]);
    expect(file.stats.astNodesVisited).toBe(3);
  });

  // r2 (review 1-2, 1-5): a hit inside a compound statement of a body stops the WHOLE walk: k, the
  // module function after f, is never reached.
  const THEN_K = lines(
    'def f():',
    '    if x:',
    '        def g():',
    '            pass',
    'def k():',
    '    pass',
  );
  it.each([
    ['maxNodes', { maxNodes: 2 }, 2],
    ['maxDepth', { maxDepth: 1 }, 1],
  ] as const)(
    '%s: a hit at a nested def inside a compound statement stops the whole walk',
    async (limit, budget, limitValue) => {
      const outcome = await extractPy(THEN_K, budget);
      if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
      expect(outcome.truncation).toEqual({
        limit,
        limitValue,
        droppedAtNodeType: 'function_definition',
        droppedRange: { startRow: 2, startColumn: 8, endRow: 3, endColumn: 16 },
      });
      expect(passANodes(outcome.file)).toEqual([
        'MODULE:$root 0:0-6:0',
        'METHOD:f 0:0-3:16 name 0:4-0:5',
      ]);
      expect(outcome.file.stats.astNodesVisited).toBe(2);
    },
  );

  // r2 (review 1-4): with no nested declaration, no body statement meets the budget: not a local, a
  // call or a compound statement, at a maxDepth and a maxNodes any of them would pass.
  it('a body with no nested declaration never meets the budget', async () => {
    const source = lines('def f():', '    v = 1', '    w()', '    if x:', '        y = 2');
    const file = await extractOk(source, { maxDepth: 1, maxNodes: 2 });
    expect(passANodes(file)).toEqual(['MODULE:$root 0:0-5:0', 'METHOD:f 0:0-4:13 name 0:4-0:5']);
    expect(file.stats.astNodesVisited).toBe(2);
  });

  // r2 (review 1-6): maxDepth is checked before maxNodes at a nested declaration, as at any child.
  it('maxDepth before maxNodes when a nested def passes both', async () => {
    const outcome = await extractPy(lines('def f():', '    def g():', '        pass'), {
      maxDepth: 1,
      maxNodes: 2,
    });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect([outcome.truncation.limit, outcome.truncation.limitValue]).toEqual(['maxDepth', 1]);
  });

  // r2 (review 1-7): a nested class meets the budget as a nested def does.
  it.each([
    ['maxNodes', { maxNodes: 2 }, 2],
    ['maxDepth', { maxDepth: 1 }, 1],
  ] as const)(
    '%s: a nested class is checked and dropped like a nested def',
    async (limit, budget, limitValue) => {
      const outcome = await extractPy(lines('def f():', '    class C:', '        pass'), budget);
      if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
      expect(outcome.truncation).toEqual({
        limit,
        limitValue,
        droppedAtNodeType: 'class_definition',
        droppedRange: { startRow: 1, startColumn: 4, endRow: 2, endColumn: 12 },
      });
      expect(passANodes(outcome.file)).toEqual([
        'MODULE:$root 0:0-3:0',
        'METHOD:f 0:0-2:12 name 0:4-0:5',
      ]);
    },
  );
});
