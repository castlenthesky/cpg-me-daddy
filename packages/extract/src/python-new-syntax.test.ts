// BMO-165, sprint Y1t (owner decision 343d, controller decision 343e): the Python 3.13-3.15 forms, and the
// splat operands, judged on our pinned tree-sitter-python 0.25.0 against CPython's own ast. Expected values
// come only from test/fixtures/python-new-syntax: forms.tsv (one row per form) and cpython-3.14.jsonl and
// cpython-3.15.jsonl (cpython-truth.py there wrote them; its header says how to regenerate them). Never
// from our parser's output. Each row is judged by the release its `python` column names. A row's class:
// - A: read right. The FILE is clean, and the tree has CPython's shape (span agreement and the except rule).
// - B: misread with a parse error. The FILE is damaged (decision 327), at a point inside the CPython span of
//   the new construct, so the misreading is never silent.
// - C: the tree is misread with NO error (Y1t S1's stop item: `*` before a dotted, called or subscripted
//   operand binds only its first atom, `[*a.b]` read as `(*a).b`); since BMO-184 (sprint D1) the extract
//   reads the Python adapter's view, which reads it as CPython does (python-splat.test.ts). A plain test pins that the
//   FILE is clean and that the tree has CPython's shape outside the starred operand; an it.fails test holds
//   CPython's shape inside it (the Starred and its operand). When a grammar fixes the form, its it.fails
//   test starts failing: move the row to class A then.
// A row with graph `call` also checks its CALL nodes against CPython's Calls (C-EXTRACT's CALL rule); a
// class C row's CALLs read the Python adapter's view of the tree (BMO-184, sprint D1), so they hold.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { ExtractedFile, SyntaxNode } from './contract';
import { createExtractor } from './extractor';

const FIXTURE = join(__dirname, '../test/fixtures/python-new-syntax');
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

const REV = '5d'.repeat(32);
const RELEASES = { '3.14': '3.14.2', '3.15': '3.15.2' } as const;
type Release = keyof typeof RELEASES;

interface FormRow {
  readonly id: string;
  readonly python: Release;
  readonly pep: string;
  readonly cls: 'A' | 'B' | 'C';
  readonly graph: boolean;
  readonly source: string;
}

/** `v[key]` when `v` is an object that has it. */
const field = (v: unknown, key: string): unknown =>
  typeof v === 'object' && v !== null && key in v ? Reflect.get(v, key) : undefined;
const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string') throw new Error(`${what} is not a string`);
  return v;
};
const astType = (v: unknown): string | undefined => {
  const t = field(v, '_type');
  return typeof t === 'string' ? t : undefined;
};
const num = (n: unknown, key: string): number => {
  const v = field(n, key);
  if (typeof v !== 'number') throw new Error(`${String(astType(n))} has no ${key}`);
  return v;
};

const isRelease = (v: unknown): v is Release => v === '3.14' || v === '3.15';
const isClass = (v: unknown): v is FormRow['cls'] => v === 'A' || v === 'B' || v === 'C';

function readRows(): FormRow[] {
  const [header, ...lines] = readFileSync(join(FIXTURE, 'forms.tsv'), 'utf8').split('\n');
  if (header !== 'id\tpython\tpep\tclass\tgraph\tsource') throw new Error('forms.tsv header');
  return lines
    .filter((line) => line !== '')
    .map((line) => {
      const [id, python, pep, cls, graph, source, ...rest] = line.split('\t');
      const decoded: unknown = JSON.parse(str(source, `${str(id, 'id')}: source`));
      if (
        rest.length > 0 ||
        !isRelease(python) ||
        !isClass(cls) ||
        (graph !== '-' && graph !== 'call')
      )
        throw new Error(`bad row ${line}`);
      const row = { id: str(id, 'id'), python, pep: str(pep, 'pep'), cls, graph: graph === 'call' };
      return { ...row, source: str(decoded, `${row.id}: source`) };
    });
}

function readTruth(release: Release): Map<string, unknown> {
  const text = readFileSync(join(FIXTURE, `cpython-${release}.jsonl`), 'utf8');
  const rows = text
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line));
  return new Map(rows.map((row) => [str(field(row, 'id'), 'truth id'), row]));
}

const ROWS = readRows();
const TRUTH = { '3.14': readTruth('3.14'), '3.15': readTruth('3.15') };
const truthOf = (row: FormRow): unknown => TRUTH[row.python].get(row.id);
const astOf = (row: FormRow): unknown => field(truthOf(row), 'ast');
const ofClass = (cls: FormRow['cls']): FormRow[] => ROWS.filter((row) => row.cls === cls);
const isAscii = (text: string): boolean => Buffer.byteLength(text, 'utf8') === text.length;
/** The stop item's region: each Starred of an Attribute, a Call or a Subscript, with every node under it. */
const stopRegion = (module: unknown): Set<unknown> =>
  new Set(
    astNodes(module)
      .filter(
        (n) =>
          astType(n) === 'Starred' &&
          ['Attribute', 'Call', 'Subscript'].includes(astType(field(n, 'value')) ?? ''),
      )
      .flatMap((n) => astNodes(n)),
  );
const starsOperand = (row: FormRow): boolean => stopRegion(astOf(row)).size > 0;
/** Runs `f`; a harness error gives `undefined`, so an it.fails test can return instead of throwing. */
const settle = async <T>(f: () => Promise<T>): Promise<T | undefined> => f().catch(() => undefined);

/** Every AST node under `v` (a node, a list or a value), parents first. */
function astNodes(v: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(v)) for (const item of v) astNodes(item, out);
  else if (astType(v) !== undefined && typeof v === 'object' && v !== null) {
    out.push(v);
    for (const child of Object.values(v)) astNodes(child, out);
  }
  return out;
}

/** A CPython node's span, `<line>:<column>-<line>:<column>`, lines 1-based (every source is ASCII). */
const spanOf = (n: unknown): string =>
  `${String(num(n, 'lineno'))}:${String(num(n, 'col_offset'))}-${String(num(n, 'end_lineno'))}:${String(num(n, 'end_col_offset'))}`;
const treeSpan = (n: SyntaxNode): string =>
  `${String(n.startPosition.row + 1)}:${String(n.startPosition.column)}-${String(n.endPosition.row + 1)}:${String(n.endPosition.column)}`;

/** The tree-sitter-python node kind each CPython expression node is read as. */
const KIND_OF: Readonly<Record<string, string>> = {
  Name: 'identifier',
  Attribute: 'attribute',
  Subscript: 'subscript',
  Call: 'call',
  Starred: 'list_splat',
  ListComp: 'list_comprehension',
  SetComp: 'set_comprehension',
  GeneratorExp: 'generator_expression',
};

/** Every named node of the tree by its span. */
function bySpan(root: SyntaxNode): Map<string, SyntaxNode[]> {
  const out = new Map<string, SyntaxNode[]>();
  const visit = (n: SyntaxNode): void => {
    out.set(treeSpan(n), [...(out.get(treeSpan(n)) ?? []), n]);
    for (const child of n.namedChildren) visit(child);
  };
  visit(root);
  return out;
}

/**
 * Span agreement: each CPython node KIND_OF names, among those `keep` accepts, has a tree node of that kind
 * at its exact span.
 */
function spanProblems(
  module: unknown,
  at: Map<string, SyntaxNode[]>,
  keep: (n: unknown) => boolean,
): string[] {
  return astNodes(module).flatMap((n) => {
    const kind = KIND_OF[astType(n) ?? ''];
    if (kind === undefined || !keep(n) || at.get(spanOf(n))?.some((t) => t.type === kind) === true)
      return [];
    const found = (at.get(spanOf(n)) ?? []).map((t) => t.type).join(',') || 'nothing';
    return [`${String(astType(n))} ${spanOf(n)}: no ${kind} (found ${found})`];
  });
}

/**
 * The except rule (PEP 758): a handler is an except_clause at the handler's span. When it has a type and
 * no name, the clause's named children before its block are, kind for kind and span for span, the elements
 * of an unparenthesized Tuple (one `value` each, no alias), else the one type node (a parenthesized Tuple
 * is a `tuple`). A named handler's name is the text of an as_pattern_target in the clause.
 */
function exceptProblems(module: unknown, at: Map<string, SyntaxNode[]>): string[] {
  const problems: string[] = [];
  for (const h of astNodes(module).filter((n) => astType(n) === 'ExceptHandler')) {
    const clause = at.get(spanOf(h))?.find((t) => t.type === 'except_clause');
    if (clause === undefined) {
      problems.push(`ExceptHandler ${spanOf(h)}: no except_clause`);
      continue;
    }
    const [type, name, elts] = [
      field(h, 'type'),
      field(h, 'name'),
      field(field(h, 'type'), 'elts'),
    ];
    const bare = Array.isArray(elts) && num(type, 'col_offset') === num(elts[0], 'col_offset');
    if (type !== null && name === null) {
      const values: unknown[] =
        astType(type) === 'Tuple' && Array.isArray(elts) && bare ? elts : [type];
      const kindOf = (e: unknown): string =>
        astType(e) === 'Tuple' ? 'tuple' : (KIND_OF[astType(e) ?? ''] ?? '?');
      const want = values.map((e) => `${kindOf(e)}@${spanOf(e)}`);
      const kids = clause.namedChildren;
      const got = kids.slice(0, -1).map((t) => `${t.type}@${treeSpan(t)}`);
      if (kids.at(-1)?.type !== 'block' || got.join(' ') !== want.join(' '))
        problems.push(
          `except_clause ${spanOf(h)}: [${got.join(' ')}], CPython [${want.join(' ')}]`,
        );
    }
    const targets: string[] = [];
    const visit = (t: SyntaxNode): void => {
      if (t.type === 'as_pattern_target') targets.push(t.text);
      for (const child of t.namedChildren) visit(child);
    };
    visit(clause);
    const wantTargets = typeof name === 'string' ? [name] : [];
    if (targets.join() !== wantTargets.join())
      problems.push(
        `except_clause ${spanOf(h)}: as targets [${targets.join()}], CPython name ${String(name)}`,
      );
  }
  return problems;
}

/** The new construct of a class B row: a lazy import, a `**` dict comprehension, a type parameter default. */
function isNewConstruct(n: unknown): boolean {
  const type = astType(n) ?? '';
  const preset = field(n, 'default_value');
  if (['Import', 'ImportFrom'].includes(type)) return field(n, 'is_lazy') === 1;
  if (type === 'DictComp') return field(n, 'value') === null;
  return (
    ['TypeVar', 'ParamSpec', 'TypeVarTuple'].includes(type) &&
    preset !== null &&
    preset !== undefined
  );
}

/** (l1, c1) is at or before (l2, c2). */
const notAfter = (l1: number, c1: number, l2: number, c2: number): boolean =>
  l1 < l2 || (l1 === l2 && c1 <= c2);

/** The FILE's damage point lies inside the new construct's CPython span (start inclusive, end exclusive). */
function damageProblems(row: FormRow, syntaxError: string | undefined): string[] {
  const constructs = astNodes(astOf(row)).filter(isNewConstruct);
  const m = /^(\d+):(\d+) (?:error|missing|missing-token)$/.exec(syntaxError ?? '');
  if (m === null) return [`syntax_error ${String(syntaxError)}`];
  const [line, col] = [Number(m[1]), Number(m[2])];
  const inside = constructs.some(
    (n) =>
      notAfter(num(n, 'lineno'), num(n, 'col_offset'), line, col) &&
      notAfter(line, col, num(n, 'end_lineno'), num(n, 'end_col_offset')) &&
      !(line === num(n, 'end_lineno') && col === num(n, 'end_col_offset')),
  );
  return inside
    ? []
    : [`syntax_error ${syntaxError ?? ''} outside ${constructs.map(spanOf).join()}`];
}

/** A one-line CPython node's source text. */
function textOf(source: string, n: unknown): string {
  if (num(n, 'lineno') !== num(n, 'end_lineno')) throw new Error('multi-line receiver');
  const line = source.split('\n')[num(n, 'lineno') - 1] ?? '';
  return line.slice(num(n, 'col_offset'), num(n, 'end_col_offset'));
}

/** CPython Calls whose func is a Name or an Attribute: CALL.callee_name and receiver_text, by range. */
function expectedCalls(row: FormRow): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const call of astNodes(astOf(row)).filter((n) => astType(n) === 'Call')) {
    const func = field(call, 'func');
    const key = spanOf(call);
    if (astType(func) === 'Name') out.set(key, { callee_name: str(field(func, 'id'), 'id') });
    if (astType(func) === 'Attribute')
      out.set(key, {
        callee_name: str(field(func, 'attr'), 'attr'),
        receiver_text: textOf(row.source, field(func, 'value')),
      });
  }
  return out;
}

/** A NodeElement's range as spanOf writes a CPython span. */
const rangeSpan = (c: ExtractedFile['nodes'][number]): string =>
  `${String(c.range.startRow + 1)}:${String(c.range.startColumn)}-${String(c.range.endRow + 1)}:${String(c.range.endColumn)}`;

/** Every CPython Call has its CALL (range, callee_name, receiver_text), and there are no other CALLs. */
function callProblems(row: FormRow, file: ExtractedFile): string[] {
  const calls = file.nodes.filter((n) => n.label === 'CALL');
  const r = rangeSpan;
  const total = astNodes(astOf(row)).filter((n) => astType(n) === 'Call').length;
  const count =
    calls.length === total ? [] : [`${String(calls.length)} CALLs, CPython ${String(total)} Calls`];
  return [
    ...count,
    ...[...expectedCalls(row)].flatMap(([key, want]) => {
      const got = calls.find((c) => r(c) === key);
      if (got === undefined)
        return [`Call ${key}: no CALL (CALLs at ${calls.map(r).join() || 'none'})`];
      const { callee_name: callee, receiver_text: receiver } = got.properties;
      const have = {
        callee_name: callee,
        ...(receiver !== undefined ? { receiver_text: receiver } : {}),
      };
      return JSON.stringify(have) === JSON.stringify(want)
        ? []
        : [`CALL ${key}: ${JSON.stringify(have)}, CPython ${JSON.stringify(want)}`];
    }),
  ];
}

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}

/**
 * Parses and extracts `row.source`. While the tree lives: `shape`, span agreement plus the except rule;
 * `inside`, span agreement on the stop item's region only; `outside`, `shape` without that region.
 */
async function judge(
  row: FormRow,
): Promise<{ file: ExtractedFile; shape: string[]; inside: string[]; outside: string[] }> {
  const parsed = await service.parse({ key: wsPath('m.py'), text: row.source, language: 'python' });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const root = parsed.handle.root;
    const outcome = createExtractor().extract({
      path: wsPath('m.py'),
      grammarId: 'python',
      root,
      revision_id: REV,
      lineCount: row.source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`${row.id}: extract ${outcome.kind}`);
    const [at, module, region] = [bySpan(root), astOf(row), stopRegion(astOf(row))];
    const except = exceptProblems(module, at);
    return {
      file: outcome.file,
      shape: [...spanProblems(module, at, () => true), ...except],
      inside: spanProblems(module, at, (n) => region.has(n)),
      outside: [...spanProblems(module, at, (n) => !region.has(n)), ...except],
    };
  } finally {
    parsed.handle.release();
  }
}

describe('the fixture: forms.tsv and CPython truth', () => {
  it('both truth files hold every row once, with its source, from CPython 3.14.2 and 3.15.2', () => {
    for (const release of ['3.14', '3.15'] as const) {
      expect([...TRUTH[release].keys()]).toEqual(ROWS.map((row) => row.id));
      for (const row of ROWS) {
        const truth = TRUTH[release].get(row.id);
        expect([field(truth, 'source'), field(truth, 'python')]).toEqual([
          row.source,
          RELEASES[release],
        ]);
      }
    }
  });

  it('every source is ASCII, so CPython byte columns are our UTF-16 columns', () => {
    expect(ROWS.filter((row) => !isAscii(row.source)).map((row) => row.id)).toEqual([]);
  });

  it('every row parses and compiles on the CPython release it names', () => {
    const bad = ROWS.filter(
      (row) => field(truthOf(row), 'parse') !== 'ok' || field(truthOf(row), 'compile') !== 'ok',
    );
    expect(bad.map((row) => row.id)).toEqual([]);
  });

  it('every class B row holds exactly one new construct', () => {
    const counts = ofClass('B').map((row) => [
      row.id,
      astNodes(astOf(row)).filter(isNewConstruct).length,
    ]);
    expect(counts).toEqual(ofClass('B').map((row) => [row.id, 1]));
  });

  it('every class C row stars a dotted, called or subscripted operand (the stop item)', () => {
    expect(
      ofClass('C')
        .filter((row) => !starsOperand(row))
        .map((row) => row.id),
    ).toEqual([]);
  });

  it('every graph row has a Call on a name or an attribute', () => {
    const none = ROWS.filter((row) => row.graph && expectedCalls(row).size === 0);
    expect(none.map((row) => row.id)).toEqual([]);
  });
});

describe('class A: read right (a clean FILE with CPython shape)', () => {
  for (const row of ofClass('A'))
    it(`${row.id} (PEP ${row.pep}): ${JSON.stringify(row.source)}`, async () => {
      const { file, shape } = await judge(row);
      expect(file.syntaxError).toBeUndefined();
      expect(shape).toEqual([]);
    });
});

describe('class B: misread with an error (the FILE is damaged inside the new construct)', () => {
  for (const row of ofClass('B'))
    it(`${row.id} (PEP ${row.pep}): ${JSON.stringify(row.source)}`, async () => {
      const { file } = await judge(row);
      expect(damageProblems(row, file.syntaxError)).toEqual([]);
    });
});

describe('class C: the tree is misread with NO error (Y1t S1; the extract reads the view, BMO-184)', () => {
  for (const row of ofClass('C')) {
    it(`${row.id} (PEP ${row.pep}): silent (a clean FILE), CPython shape outside the operand`, async () => {
      const { file, outside } = await judge(row);
      expect(file.syntaxError).toBeUndefined();
      expect(outside).toEqual([]);
    });
    // KNOWN GAP (stop item): `*` binds only the operand's first atom in this form; CPython binds the whole
    // primary (a Starred of the Attribute, Call or Subscript). Upstream tree-sitter-python PR #365. A
    // harness error returns, so this test then fails instead of passing as the misread.
    it.fails(`${row.id}: ${JSON.stringify(row.source)} has CPython shape`, async () => {
      const inside = await settle(async () => (await judge(row)).inside);
      if (inside === undefined) return;
      expect(inside).toEqual([]);
    });
  }
});

describe('CALL nodes against CPython Calls (graph rows)', () => {
  for (const row of ROWS.filter((r) => r.graph && r.cls === 'A'))
    it(`${row.id}: ${JSON.stringify(row.source)}`, async () => {
      expect(callProblems(row, (await judge(row)).file)).toEqual([]);
    });
  for (const row of ROWS.filter((r) => r.graph && r.cls === 'C'))
    // BMO-184 (sprint D1, decision 346c Q6): the tree stays misread (class C above), but the extract reads
    // the Python adapter's view (treeFor, python-splat.ts), so its CALLs are CPython's.
    it(`${row.id} (the extract reads the view): ${JSON.stringify(row.source)}`, async () => {
      expect(callProblems(row, (await judge(row)).file)).toEqual([]);
    });
});
