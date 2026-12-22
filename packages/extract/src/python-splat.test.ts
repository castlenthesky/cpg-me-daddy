// BMO-184, sprint D1 (owner decision 346, controller decision 346c): Python's splat-operand misread,
// read as CPython reads it. Expected values come only from test/fixtures/python-splat: forms.tsv and
// cpython-3.14.jsonl / cpython-3.15.jsonl, which ../python-new-syntax/cpython-truth.py wrote (from the
// fixture directory: `python3.14 -I ../python-new-syntax/cpython-truth.py forms.tsv > cpython-3.14.jsonl`,
// and the 3.15 line of that script's header with /f/python-splat/forms.tsv over the parent directory),
// from the rule in python-splat.ts's doc, and from the grammar's own reading of a row's control (the same
// operand where the grammar reads it right). Never from our code's output. A row's class:
// - R: the grammar misreads it with no error; the view (repairSplats) agrees with CPython span for span.
// - A: no site; the view is the parse tree itself.
// - D: a misread chain that holds a parse error; it stays as parsed, and the FILE is damaged.
// - N: a star annotation on an attribute, misread inside the grammar's type nodes (member_type of a
//   splat_type), not by the chain shape; no fact reads it (346c Q4). On a call or a subscript the
//   annotation has the chain shape, and its row is an R row.
// graph `call`: CALL, IN_SCOPE, HAS_CALL and REACHING_DEF against CPython's Calls; `floor`: pythonFloor.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, LanguageAdapter, SyntaxNode } from './contract';
import { createExtractor, extractFile } from './extractor';
import { pythonAdapter } from './python';
import { repairSplats } from './python-splat';
import { syntaxErrorOf } from './syntax-error';

const FIXTURE = join(__dirname, '../test/fixtures/python-splat');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
afterAll(() => service.dispose());

const REV = '5d'.repeat(32);
const RELEASES = { '3.14': '3.14.2', '3.15': '3.15.2' } as const;
type Release = keyof typeof RELEASES;
type Cls = 'R' | 'A' | 'D' | 'N';

interface Row {
  readonly id: string;
  readonly python: Release;
  readonly cls: Cls;
  readonly graph: '-' | 'call' | 'floor';
  readonly control: string | undefined;
  readonly source: string;
}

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
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isRelease = (v: unknown): v is Release => v === '3.14' || v === '3.15';
const isCls = (v: unknown): v is Cls => v === 'R' || v === 'A' || v === 'D' || v === 'N';
const isGraph = (v: unknown): v is Row['graph'] => v === '-' || v === 'call' || v === 'floor';

function readRows(): Row[] {
  const [header, ...lines] = readFileSync(join(FIXTURE, 'forms.tsv'), 'utf8').split('\n');
  if (header !== 'id\tpython\tclass\tgraph\tcontrol\tsource') throw new Error('forms.tsv header');
  return lines
    .filter((line) => line !== '')
    .map((line) => {
      const [id, python, cls, graph, control, source, ...rest] = line.split('\t');
      if (rest.length > 0 || !isRelease(python) || !isCls(cls) || !isGraph(graph))
        throw new Error(`bad row ${line}`);
      const decode = (cell: string | undefined): string => {
        const v: unknown = JSON.parse(str(cell, `${id}: cell`));
        return str(v, `${id}: cell`);
      };
      const ctl = control === '-' ? undefined : decode(control);
      return { id: str(id, 'id'), python, cls, graph, control: ctl, source: decode(source) };
    });
}

function readTruth(release: Release): Map<string, unknown> {
  const lines = readFileSync(join(FIXTURE, `cpython-${release}.jsonl`), 'utf8').split('\n');
  const rows = lines.filter((line) => line !== '').map((line): unknown => JSON.parse(line));
  return new Map(rows.map((row) => [str(field(row, 'id'), 'truth id'), row]));
}

const ROWS = readRows();
const TRUTH = { '3.14': readTruth('3.14'), '3.15': readTruth('3.15') };
const truthOf = (row: Row): unknown => TRUTH[row.python].get(row.id);
const astOf = (row: Row): unknown => field(truthOf(row), 'ast');
const ofClass = (cls: Cls): Row[] => ROWS.filter((row) => row.cls === cls);

/** Every AST node under `v`, parents first. */
function astNodes(v: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(v)) for (const item of v) astNodes(item, out);
  else if (astType(v) !== undefined && typeof v === 'object' && v !== null) {
    out.push(v);
    for (const child of Object.values(v)) astNodes(child, out);
  }
  return out;
}

/** A CPython column (UTF-8 bytes into its line) in UTF-16 code units, SyntaxPoint's unit. */
function col16(source: string, line: number, bytes: number): number {
  const text = source.split('\n')[line - 1] ?? '';
  return Buffer.from(text, 'utf8').subarray(0, bytes).toString('utf8').length;
}
/** A CPython node's span, `<line>:<column>-<line>:<column>`, lines 1-based, columns UTF-16. */
function spanOf(source: string, n: unknown): string {
  const [l1, l2] = [num(n, 'lineno'), num(n, 'end_lineno')];
  const [c1, c2] = [
    col16(source, l1, num(n, 'col_offset')),
    col16(source, l2, num(n, 'end_col_offset')),
  ];
  return `${String(l1)}:${String(c1)}-${String(l2)}:${String(c2)}`;
}
const treeSpan = (n: SyntaxNode): string =>
  `${String(n.startPosition.row + 1)}:${String(n.startPosition.column)}-${String(n.endPosition.row + 1)}:${String(n.endPosition.column)}`;
/** A CPython node's source text. */
function textOf(source: string, n: unknown): string {
  const lines = source.split('\n');
  const [l1, l2] = [num(n, 'lineno'), num(n, 'end_lineno')];
  const start = lines.slice(0, l1 - 1).join('\n').length + (l1 > 1 ? 1 : 0);
  const end = lines.slice(0, l2 - 1).join('\n').length + (l2 > 1 ? 1 : 0);
  return source.slice(
    start + col16(source, l1, num(n, 'col_offset')),
    end + col16(source, l2, num(n, 'end_col_offset')),
  );
}

/** The tree-sitter kinds each CPython expression node may be read as. */
const KINDS: Readonly<Record<string, readonly string[]>> = {
  Name: ['identifier'],
  Attribute: ['attribute'],
  Subscript: ['subscript'],
  Call: ['call'],
  Starred: ['list_splat', 'list_splat_pattern'],
  BinOp: ['binary_operator'],
  BoolOp: ['boolean_operator'],
  Compare: ['comparison_operator'],
  IfExp: ['conditional_expression'],
  UnaryOp: ['unary_operator', 'not_operator'],
  Await: ['await'],
  Lambda: ['lambda'],
  NamedExpr: ['named_expression'],
  ListComp: ['list_comprehension'],
  SetComp: ['set_comprehension'],
  GeneratorExp: ['generator_expression'],
};
/** The CPython node each chain kind and star kind is read from (the reverse direction). */
const READ_FROM: Readonly<Record<string, string>> = {
  list_splat: 'Starred',
  attribute: 'Attribute',
  subscript: 'Subscript',
  call: 'Call',
  binary_operator: 'BinOp',
  boolean_operator: 'BoolOp',
  comparison_operator: 'Compare',
  conditional_expression: 'IfExp',
};
const PATTERNS = new Set(['pattern_list', 'list_pattern', 'tuple_pattern']);
const FIELDS = [
  'object',
  'attribute',
  'value',
  'subscript',
  'function',
  'arguments',
  'left',
  'right',
  'body',
  // round two (review finding 4b): the fields that hold a site in a match subject, an annotation, an
  // f-string field, a class's bases, a default, a lambda and a dict pair, among others
  'subject',
  'type',
  'expression',
  'superclasses',
  'name',
  'parameters',
  'key',
  'argument',
  'condition',
  'consequence',
  'definition',
];
/** Round two (finding 4c): the fields whose answer is a token, not a named child, per node kind. */
const TOKEN_FIELDS: Readonly<Record<string, string>> = {
  binary_operator: 'operator',
  boolean_operator: 'operator',
  unary_operator: 'operator',
  augmented_assignment: 'operator',
  comparison_operator: 'operators',
};

/** Every node under `root` with its parent, parents first. */
function treeNodes(root: SyntaxNode): Array<[SyntaxNode, SyntaxNode | undefined]> {
  const out: Array<[SyntaxNode, SyntaxNode | undefined]> = [];
  const visit = (n: SyntaxNode, parent: SyntaxNode | undefined): void => {
    out.push([n, parent]);
    for (const child of n.namedChildren) visit(child, n);
  };
  visit(root, undefined);
  return out;
}

/**
 * Span agreement both ways: each CPython node KINDS names has a tree node of its kind at its span; each
 * tree node READ_FROM names (and each list_splat_pattern in a target pattern) sits at a CPython node of
 * the kind it is read from.
 */
function agreement(row: Row, root: SyntaxNode): string[] {
  const nodes = treeNodes(root);
  const at = new Map<string, string[]>();
  for (const [n] of nodes) at.set(treeSpan(n), [...(at.get(treeSpan(n)) ?? []), n.type]);
  const cpy = new Set<string>();
  const problems: string[] = [];
  for (const n of astNodes(astOf(row))) {
    const kinds = KINDS[astType(n) ?? ''];
    if (kinds === undefined) continue;
    const span = spanOf(row.source, n);
    cpy.add(`${String(astType(n))}@${span}`);
    if (!kinds.some((k) => at.get(span)?.includes(k) === true))
      problems.push(
        `-${String(astType(n))}@${span} (tree: ${(at.get(span) ?? []).join(',') || 'nothing'})`,
      );
  }
  for (const [n, parent] of nodes) {
    const from =
      n.type === 'list_splat_pattern' && parent !== undefined && PATTERNS.has(parent.type)
        ? 'Starred'
        : READ_FROM[n.type];
    if (from !== undefined && !cpy.has(`${from}@${treeSpan(n)}`))
      problems.push(`+${n.type}@${treeSpan(n)}`);
  }
  return problems;
}

/** Where `index` (UTF-16) falls in `source`. */
function pointAt(source: string, index: number): string {
  const before = source.slice(0, index);
  return `${String(before.split('\n').length - 1)}:${String(index - (before.lastIndexOf('\n') + 1))}`;
}
const sameAs = (a: SyntaxNode, b: SyntaxNode): boolean =>
  a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;

/**
 * Every node of a clean file's view: its text is its source slice, its positions are its indices', it
 * holds no error, its named children lie in order inside it, and each field answer is one of them.
 */
function shapeProblems(source: string, root: SyntaxNode): string[] {
  const problems: string[] = [];
  for (const [n] of treeNodes(root)) {
    const where = `${n.type}@${treeSpan(n)}`;
    if (n.text !== source.slice(n.startIndex, n.endIndex)) problems.push(`${where}: text`);
    const pos = `${String(n.startPosition.row)}:${String(n.startPosition.column)}-${String(n.endPosition.row)}:${String(n.endPosition.column)}`;
    if (pos !== `${pointAt(source, n.startIndex)}-${pointAt(source, n.endIndex)}`)
      problems.push(`${where}: positions`);
    if (n.hasError !== false) problems.push(`${where}: hasError ${String(n.hasError)}`);
    let last = n.startIndex;
    for (const c of n.namedChildren) {
      if (c.startIndex < last || c.endIndex > n.endIndex)
        problems.push(`${where}: child ${c.type} out of place`);
      last = c.endIndex;
    }
    for (const name of FIELDS) {
      const c = n.childForFieldName(name);
      if (c !== null && !n.namedChildren.some((k) => sameAs(k, c)))
        problems.push(`${where}: field ${name} answers ${c.type}@${treeSpan(c)}, not a child`);
    }
    // round two (finding 4c): a token field answers the original's token, inside the node
    const token = TOKEN_FIELDS[n.type];
    const t = token === undefined ? undefined : n.childForFieldName(token);
    if (
      t === null ||
      (t !== undefined &&
        (t.startIndex < n.startIndex ||
          t.endIndex > n.endIndex ||
          t.text.trim() === '' ||
          t.text !== source.slice(t.startIndex, t.endIndex)))
    )
      problems.push(`${where}: field ${token} answers ${t === null ? 'null' : t.text}`);
  }
  return problems;
}

/**
 * Round two (findings 4a and 5): a plain-object copy of the tree under `n`, made while the tree lives,
 * whose nodes keep their identity across reads (a native node is a fresh object on every read). Each
 * answers childForFieldName for FIELDS and TOKEN_FIELDS as its original did: with its own copied named
 * child, or with a copied token.
 */
function stableCopy(n: SyntaxNode): SyntaxNode {
  const namedChildren = n.namedChildren.map(stableCopy);
  const fields = new Map<string, SyntaxNode>();
  for (const name of [...FIELDS, ...Object.values(TOKEN_FIELDS)]) {
    const c = n.childForFieldName(name);
    if (c !== null) fields.set(name, namedChildren.find((k) => sameAs(k, c)) ?? stableCopy(c));
  }
  const { type, startPosition, endPosition, startIndex, endIndex, text } = n;
  const hasError = n.hasError === true;
  const childForFieldName = (name: string): SyntaxNode | null => fields.get(name) ?? null;
  return {
    type,
    startPosition,
    endPosition,
    startIndex,
    endIndex,
    text,
    hasError,
    namedChildren,
    childForFieldName,
  };
}

/** Round two (finding 4a): each field answer that is one of the node's named children is that object. */
function fieldIdentity(root: SyntaxNode): string[] {
  return treeNodes(root).flatMap(([n]) =>
    FIELDS.flatMap((name) => {
      const c = n.childForFieldName(name);
      const kid = c === null ? undefined : n.namedChildren.find((k) => sameAs(k, c));
      return kid === undefined || kid === c ? [] : [`${n.type}@${treeSpan(n)}: field ${name}`];
    }),
  );
}

/** A node as types, fields and ranges relative to `base`, with its children. */
function shape(n: SyntaxNode, base: number): string {
  const kids = n.namedChildren.map((c) => {
    const name = FIELDS.find((f) => {
      const answer = n.childForFieldName(f);
      return answer !== null && sameAs(answer, c);
    });
    return `${name === undefined ? '' : `${name}:`}${shape(c, base)}`;
  });
  return `(${n.type} ${String(n.startIndex - base)}-${String(n.endIndex - base)}${kids.map((k) => ` ${k}`).join('')})`;
}
const isStar = (n: SyntaxNode): boolean =>
  n.type === 'list_splat' || n.type === 'list_splat_pattern';

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}

let parses = 0;
/** Parses `text` (under a key of its own) and runs `f` on the tree while it lives, until `f` settles. */
async function withTree<T>(text: string, f: (root: SyntaxNode) => T | Promise<T>): Promise<T> {
  parses += 1;
  const parsed = await service.parse({
    key: wsPath(`t${String(parses)}.py`),
    text,
    language: 'python',
  });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return await f(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

const requestOf = (root: SyntaxNode, text: string) => ({
  path: wsPath('m.py'),
  grammarId: 'python' as const,
  root,
  revision_id: REV,
  lineCount: text.split('\n').length,
});

async function extracted(text: string): Promise<ExtractedFile> {
  return withTree(text, (root) => {
    const outcome = createExtractor().extract(requestOf(root, text));
    if (outcome.kind !== 'ok') throw new Error(`extract ${outcome.kind}`);
    return outcome.file;
  });
}

describe('the fixture: forms.tsv and CPython truth', () => {
  it('both truth files hold every row once, with its source, from CPython 3.14.2 and 3.15.2', () => {
    for (const release of ['3.14', '3.15'] as const) {
      expect([...TRUTH[release].keys()]).toEqual(ROWS.map((row) => row.id));
      const got = ROWS.map((row) => [
        field(TRUTH[release].get(row.id), 'source'),
        field(TRUTH[release].get(row.id), 'python'),
      ]);
      expect(got).toEqual(ROWS.map((row) => [row.source, RELEASES[release]]));
    }
  });

  it('every row parses and compiles on the CPython release it names', () => {
    const bad = ROWS.filter(
      (row) => field(truthOf(row), 'parse') !== 'ok' || field(truthOf(row), 'compile') !== 'ok',
    );
    expect(bad.map((row) => row.id)).toEqual([]);
  });

  it('every R row stars a chain: an Attribute, Subscript, Call, BinOp, BoolOp, Compare or IfExp', () => {
    const chain = new Set([
      'Attribute',
      'Subscript',
      'Call',
      'BinOp',
      'BoolOp',
      'Compare',
      'IfExp',
    ]);
    const starsChain = (row: Row): boolean =>
      astNodes(astOf(row)).some(
        (n) => astType(n) === 'Starred' && chain.has(astType(field(n, 'value')) ?? ''),
      );
    expect(
      ofClass('R')
        .filter((row) => !starsChain(row))
        .map((r) => r.id),
    ).toEqual([]);
  });

  it('every graph row is a def with a Call on a name or an attribute', () => {
    const none = ROWS.filter(
      (row) =>
        row.graph === 'call' &&
        !astNodes(astOf(row)).some(
          (n) =>
            astType(n) === 'Call' &&
            ['Name', 'Attribute'].includes(astType(field(n, 'func')) ?? ''),
        ),
    );
    expect(none.map((row) => row.id)).toEqual([]);
  });
});

describe('R: the grammar misreads it silently; the view reads it as CPython does', () => {
  for (const row of ofClass('R'))
    it(`${row.id}: ${JSON.stringify(row.source)}`, async () => {
      const { raw, view } = await withTree(row.source, (root) => {
        const repaired = repairSplats(root);
        return {
          raw: { clean: root.hasError === false, agreement: agreement(row, root) },
          view: {
            agreement: agreement(row, repaired),
            shape: shapeProblems(row.source, repaired),
            identity: fieldIdentity(repairSplats(stableCopy(root))),
          },
        };
      });
      // the precondition: a clean parse that CPython disagrees with (the misread is real and silent)
      expect(raw.clean).toBe(true);
      expect(raw.agreement).not.toEqual([]);
      expect(view).toEqual({ agreement: [], shape: [], identity: [] });
    });
});

describe("R: each repaired star is the grammar's own reading of its operand (the row's control)", () => {
  for (const row of ofClass('R').filter((r) => r.control !== undefined))
    it(`${row.id}: ${JSON.stringify(row.source)} reads as ${JSON.stringify(row.control)}`, async () => {
      const control = row.control ?? '';
      const want = await withTree(control, (root) => {
        const star = treeNodes(root).find(([n]) => isStar(n))?.[0];
        if (root.hasError !== false || star === undefined)
          throw new Error('the control does not read clean');
        return { text: star.text, shape: shape(star, star.startIndex) };
      });
      const got = await withTree(row.source, (root) =>
        treeNodes(repairSplats(root))
          .map(([n]) => n)
          .filter((n) => isStar(n) && n.text === want.text)
          .map((n) => shape(n, n.startIndex)),
      );
      expect(got.length).toBeGreaterThan(0);
      expect(got).toEqual(got.map(() => want.shape));
    });
});

describe('the view copies only the paths to its sites (round two)', () => {
  it("copies only the nodes on a path to a site; every other node is the parse tree's own (finding 5)", async () => {
    const got = await withTree('y = 1\nx = [*a.b]\n', (root) => {
      const tree = stableCopy(root);
      const own = new Set(treeNodes(tree).map(([n]) => n));
      return treeNodes(repairSplats(tree)).map(
        ([n]) => `${own.has(n) ? 'own' : 'new'} ${n.type}@${treeSpan(n)}`,
      );
    });
    expect(got).toEqual([
      'new module@1:0-3:0',
      'own expression_statement@1:0-1:5',
      'own assignment@1:0-1:5',
      'own identifier@1:0-1:1',
      'own integer@1:4-1:5',
      'new expression_statement@2:0-2:10',
      'new assignment@2:0-2:10',
      'own identifier@2:0-2:1',
      'new list@2:4-2:10',
      'new list_splat@2:5-2:9',
      'new attribute@2:6-2:9',
      'own identifier@2:6-2:7',
      'own identifier@2:8-2:9',
    ]);
  });

  it('repairs a clean site in a FILE damaged elsewhere; a path copy keeps its hasError (finding 2)', async () => {
    // valid Python 3.15 (PEP 798); the grammar reads its second line as an ERROR
    const source = 'x = [*a.b]\ny = {**d for d in e}\n';
    const want = await withTree('f(*a.b)\n', (root) => {
      const star = treeNodes(root).find(([n]) => isStar(n))?.[0];
      return star === undefined ? 'no star' : shape(star, star.startIndex);
    });
    const got = await withTree(source, (root) => {
      const view = repairSplats(root);
      const star = treeNodes(view).find(([n]) => isStar(n))?.[0];
      return {
        hasError: [root.hasError, view.hasError, ...view.namedChildren.map((n) => n.hasError)],
        star: star === undefined ? 'no star' : shape(star, star.startIndex),
      };
    });
    expect(got).toEqual({ hasError: [true, true, false, true], star: want });
  });

  // Post-implementation (sabotage gaps #7 and #8): a damaged chain stays as parsed even when the same
  // FILE holds a clean site, so the view is built: neither its damaged outermost link nor its clean
  // inner links `*c.d.e` are rebuilt.
  it('in a FILE with a clean site, a damaged chain stays as parsed, inner links included', async () => {
    // valid Python 3.15 (PEP 798); the grammar reads the dict comprehension in line 2's call as an ERROR
    const got = await withTree('x = [*a.b]\ny = [*c.d.e({**f for f in g})]\n', (root) => {
      const tree = stableCopy(root);
      const view = repairSplats(tree);
      const [first, second] = view.namedChildren;
      return {
        firstRepaired: first !== tree.namedChildren[0],
        secondAsParsed: second === tree.namedChildren[1],
        hasError: [view.hasError, first?.hasError, second?.hasError],
      };
    });
    expect(got).toEqual({
      firstRepaired: true,
      secondAsParsed: true,
      hasError: [true, false, true],
    });
  });
});

describe('A: no site; the view is the parse tree itself', () => {
  for (const row of ofClass('A'))
    it(`${row.id}: ${JSON.stringify(row.source)}`, async () => {
      const got = await withTree(row.source, (root) => ({
        same: repairSplats(root) === root,
        agreement: agreement(row, root),
      }));
      expect(got).toEqual({ same: true, agreement: [] });
    });
});

describe('D: a misread chain holding a parse error stays as parsed; the FILE is damaged', () => {
  for (const row of ofClass('D'))
    it(`${row.id}: ${JSON.stringify(row.source)}`, async () => {
      const got = await withTree(row.source, (root) => ({
        damaged: root.hasError === true,
        // the shape is there, under the error: a chain kind whose left slot is a list_splat
        shapeThere: treeNodes(root).some(([n]) => {
          const left = ['call', 'attribute', 'subscript'].includes(n.type)
            ? n.childForFieldName(
                n.type === 'call' ? 'function' : n.type === 'attribute' ? 'object' : 'value',
              )
            : null;
          return left?.type === 'list_splat';
        }),
        same: repairSplats(root) === root,
      }));
      expect(got).toEqual({ damaged: true, shapeThere: true, same: true });
      expect((await extracted(row.source)).syntaxError).toBeDefined();
    });
});

describe('N: a star annotation (346c Q4): a known misread no fact reads', () => {
  for (const row of ofClass('N'))
    it(`${row.id}: PARAM type_text and the signature are CPython's annotation text`, async () => {
      const ann = astNodes(astOf(row)).find(
        (n) => astType(n) === 'arg' && field(n, 'arg') === 'args',
      );
      const text = textOf(row.source, field(ann, 'annotation'));
      const file = await extracted(row.source);
      const param = file.nodes.find((n) => n.label === 'PARAM');
      const method = file.nodes.find((n) => n.label === 'METHOD');
      expect([file.syntaxError, param?.properties.type_text, method?.properties.signature]).toEqual(
        [undefined, text, `g(*args: ${text})`],
      );
      expect(await withTree(row.source, (root) => repairSplats(root) === root)).toBe(true);
    });
});

/** A NodeElement's range as spanOf writes a CPython span. */
const rangeSpan = (c: ExtractedFile['nodes'][number]): string =>
  `${String(c.range.startRow + 1)}:${String(c.range.startColumn)}-${String(c.range.endRow + 1)}:${String(c.range.endColumn)}`;

/**
 * C-EXTRACT's call facts for each CPython Call on a name or an attribute: its CALL (range, callee_name,
 * receiver_text: the attribute value's source), one IN_SCOPE to METHOD g, one HAS_CALL from the
 * statement-tier node at the span of the innermost statement holding it, and a REACHING_DEF {variable}
 * from PARAM g.<n> for each positional argument that is a bare name n of g's parameters, and no other
 * from a PARAM. There are as many CALLs as Calls.
 */
function callProblems(row: Row, file: ExtractedFile): string[] {
  const src = row.source;
  const calls = file.nodes.filter((n) => n.label === 'CALL');
  const all = astNodes(astOf(row));
  const def = all.find((n) => astType(n) === 'FunctionDef');
  const params = new Set(
    list(field(field(def, 'args'), 'args')).map((a) => str(field(a, 'arg'), 'arg')),
  );
  const stmts = astNodes(field(def, 'body')).filter((n) =>
    /^(Assign|AugAssign|AnnAssign|Return|Expr|Match)$/.test(astType(n) ?? ''),
  );
  const cpyCalls = all.filter((n) => astType(n) === 'Call');
  const problems =
    calls.length === cpyCalls.length
      ? []
      : [`${String(calls.length)} CALLs, CPython ${String(cpyCalls.length)}`];
  const edgesTo = (type: string, id: string) =>
    file.edges.filter((e) => e.type === type && e.to.key === id);
  for (const call of cpyCalls) {
    const func = field(call, 'func');
    const key = spanOf(src, call);
    const got = calls.find((c) => rangeSpan(c) === key);
    if (got === undefined) {
      problems.push(`Call ${key}: no CALL`);
      continue;
    }
    const want =
      astType(func) === 'Name'
        ? { callee_name: field(func, 'id') }
        : { callee_name: field(func, 'attr'), receiver_text: textOf(src, field(func, 'value')) };
    const have = {
      callee_name: got.properties.callee_name,
      ...(got.properties.receiver_text === undefined
        ? {}
        : { receiver_text: got.properties.receiver_text }),
    };
    if (JSON.stringify(have) !== JSON.stringify(want))
      problems.push(`CALL ${key}: ${JSON.stringify(have)}`);
    const outScope = file.edges
      .filter((e) => e.type === 'IN_SCOPE' && e.from.key === got.id)
      .map((e) => e.to.key);
    if (JSON.stringify(outScope) !== JSON.stringify(['file:m.py:METHOD:g']))
      problems.push(`CALL ${key}: IN_SCOPE ${JSON.stringify(outScope)}`);
    const holder = stmts.filter((s) => astNodes(s).includes(call)).at(-1);
    const has = edgesTo('HAS_CALL', got.id).map((e) => file.nodes.find((n) => n.id === e.from.key));
    if (
      has.length !== 1 ||
      holder === undefined ||
      has[0] === undefined ||
      rangeSpan(has[0]) !== spanOf(src, holder)
    )
      problems.push(
        `CALL ${key}: HAS_CALL from ${has.map((n) => (n === undefined ? '?' : `${n.label}@${rangeSpan(n)}`)).join()}`,
      );
    const args = list(field(call, 'args'));
    const reach = [
      ...new Set(
        args
          .filter((a) => astType(a) === 'Name' && params.has(str(field(a, 'id'), 'id')))
          .map((a) => str(field(a, 'id'), 'id')),
      ),
    ];
    const fromParams = edgesTo('REACHING_DEF', got.id)
      .filter((e) => e.from.key.startsWith('file:m.py:PARAM:'))
      .map((e) => `${e.from.key} ${String(e.properties.variable)}`);
    if (
      JSON.stringify(fromParams.toSorted()) !==
      JSON.stringify(reach.map((n) => `file:m.py:PARAM:g.${n} ${n}`).toSorted())
    )
      problems.push(`CALL ${key}: REACHING_DEF from ${fromParams.join() || 'no PARAM'}`);
  }
  return problems;
}

describe('graph rows: call facts against CPython Calls', () => {
  for (const row of ROWS.filter((r) => r.graph === 'call'))
    it(`${row.id} (${row.cls}): ${JSON.stringify(row.source)}`, async () => {
      expect(callProblems(row, await extracted(row.source))).toEqual([]);
    });
});

describe('pythonFloor reads the view (python-floor.ts comprehension-unpacking)', () => {
  for (const row of ROWS.filter((r) => r.graph === 'floor'))
    it(`${row.id}: ${JSON.stringify(row.source)}`, async () => {
      const comp = astNodes(astOf(row)).find((n) =>
        /^(ListComp|SetComp|GeneratorExp)$/.test(astType(n) ?? ''),
      );
      const at = `${String(num(comp, 'lineno'))}:${String(col16(row.source, num(comp, 'lineno'), num(comp, 'col_offset')))}`;
      expect((await extracted(row.source)).pythonFloor).toEqual({
        release: '3.15',
        form: 'comprehension-unpacking',
        at,
      });
    });
});

/** Extracts `requestText`'s tree through Python's adapter whose `treeFor` answers `viewText`'s tree. */
async function throughView(requestText: string, viewText: string): Promise<ExtractedFile> {
  const out = await withTree(requestText, (root) =>
    withTree(viewText, (view) =>
      extractFile(requestOf(root, requestText), { ...pythonAdapter, treeFor: () => view }),
    ),
  );
  if (out.kind !== 'ok') throw new Error(`extract ${out.kind}`);
  return out.file;
}

describe('extractFile and LanguageAdapter.treeFor (decision 346c)', () => {
  it('asks treeFor once with the request root; forFile, Pass A, Pass B and the per-file hooks read its answer', async () => {
    const asked: SyntaxNode[] = [];
    const read: string[] = [];
    const outcome = await withTree('x = 1\n', (root) =>
      withTree('def h():\n    import os\n    f(os)\n', (view) => {
        const adapter: LanguageAdapter = {
          ...pythonAdapter,
          treeFor: (r) => {
            asked.push(r);
            return view;
          },
          forFile: (r) => {
            read.push(`forFile ${String(r === view)}`);
            return adapter;
          },
          typeCheckingBlocks: (r) => {
            read.push(`typeCheckingBlocks ${String(r === view)}`);
            return [];
          },
          moduleExports: (r) => {
            read.push(`moduleExports ${String(r === view)}`);
            return undefined;
          },
          // round two (finding 6): the other per-file hooks
          importFallbacks: (r) => {
            read.push(`importFallbacks ${String(r === view)}`);
            return [];
          },
          exportedNames: (r) => {
            read.push(`exportedNames ${String(r === view)}`);
            return [];
          },
          mainBlocks: (r) => {
            read.push(`mainBlocks ${String(r === view)}`);
            return [];
          },
          dottedFirstPartBound: (r) => {
            read.push(`dottedFirstPartBound ${String(r === view)}`);
            return () => false;
          },
        };
        const out = extractFile(requestOf(root, 'x = 1\n'), adapter);
        return { out, askedRoot: asked.length === 1 && asked[0] === root };
      }),
    );
    if (outcome.out.kind !== 'ok') throw new Error(outcome.out.kind);
    // the view's declarations and calls, not the request root's MEMBER x
    const labels = outcome.out.file.nodes
      .map((n) => n.label)
      .filter((l) => ['METHOD', 'MEMBER', 'CALL', 'IMPORT'].includes(l))
      .toSorted();
    expect({ askedRoot: outcome.askedRoot, read: [...new Set(read)].toSorted(), labels }).toEqual({
      askedRoot: true,
      read: [
        'dottedFirstPartBound true',
        'exportedNames true',
        'forFile true',
        'importFallbacks true',
        'mainBlocks true',
        'moduleExports true',
        'typeCheckingBlocks true',
      ],
      labels: ['CALL', 'IMPORT', 'METHOD'],
    });
  });

  it('pythonFloor reads the view', async () => {
    expect((await throughView('x = 1\n', 'type A = int\n')).pythonFloor).toEqual({
      release: '3.12',
      form: 'type-alias',
      at: '1:0',
    });
    expect((await throughView('type A = int\n', 'x = 1\n')).pythonFloor).toBeUndefined();
  });

  it("syntaxError reads the request's own root, never the view", async () => {
    const expected = await withTree('x = (\n', (root) => syntaxErrorOf(root));
    expect(expected).toBeDefined();
    const damaged = await throughView('x = (\n', 'x = 1\n');
    const clean = await throughView('x = 1\n', 'x = (\n');
    expect([damaged.syntaxError, clean.syntaxError]).toEqual([expected, undefined]);
  });

  it("checks the request root's type before asking treeFor; a throw in treeFor is internal", async () => {
    let asked = 0;
    const mismatch = await withTree('x = 1\n', (root) => {
      const statement = root.namedChildren[0];
      if (statement === undefined) throw new Error('no statement');
      return extractFile(requestOf(statement, 'x = 1\n'), {
        ...pythonAdapter,
        treeFor: (r) => {
          asked += 1;
          return r;
        },
      });
    });
    const thrown = await withTree('x = 1\n', (root) =>
      extractFile(requestOf(root, 'x = 1\n'), {
        ...pythonAdapter,
        treeFor: () => {
          throw new Error('boom in treeFor');
        },
      }),
    );
    expect([
      mismatch.kind === 'failed' ? mismatch.error.code : mismatch.kind,
      asked,
      thrown,
    ]).toEqual([
      'root-type-mismatch',
      0,
      { kind: 'failed', error: { code: 'internal', message: 'boom in treeFor', path: 'm.py' } },
    ]);
  });

  it("Python's adapter reads its tree through repairSplats", async () => {
    const got = await withTree('x = [*f(a)]\n', (root) => {
      const view = pythonAdapter.treeFor?.(root, wsPath('m.py'));
      return view === undefined
        ? 'no treeFor'
        : treeNodes(view).some(([n]) => n.type === 'list_splat' && n.text === '*f(a)');
    });
    expect(got).toBe(true);
  });
});
