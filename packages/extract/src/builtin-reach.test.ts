// BMO-187, sprint B7 (owner decision 346; controller decisions 347e and 347f): a Python bare-name call
// or base whose name is in the builtin table gets the builtin edge, SYMBOL and RefSite.builtin carrier
// only where CPython's lookup of the name at that site reaches the builtins; a module-level wildcard
// import leaves it 'wildcard' (the SYMBOL, no edge); any binding on the lookup chain leaves it bound
// (no edge, no SYMBOL, no carrier). An annotated assignment with no value binds nothing at module or
// class level (347f Q2), and its MEMBER says so (annotation_only); a literal `__all__` the file names
// nowhere else, written directly in the module, is exact (347f Q3 B: all_exact).
//
// Expected values come only from test/fixtures/builtin-reach: cpython-3.12.jsonl and
// cpython-3.14.jsonl, which cpython-oracle.py wrote from ws/ (its header gives the commands), read
// through the verdict rule below; and, for all_exact, the table EXACT written by hand from 347f Q3 B's
// text. Never from our code's output. The verdicts (CPython's symtable plus the compiled code's load at
// the token and its namespace writes; position-blind as 347f Q1 A is):
// - builtin  -> carrier 'certain', the hook 'builtin', I11's CALLS for a call, the builtin SYMBOL;
// - wildcard -> carrier 'wildcard', the hook 'wildcard', the SYMBOL, no edge;
// - module-bound, class-bound, local, free -> no carrier, the hook 'bound', no SYMBOL, no edge.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { BuiltinReach, ExtractedFile, RefSite, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { pythonAdapter } from './python';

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

const FIXTURE = join(__dirname, '../test/fixtures/builtin-reach');
const WS = join(FIXTURE, 'ws');

type Verdict = 'builtin' | 'wildcard' | 'module-bound' | 'class-bound' | 'local' | 'free';
interface UseRow {
  readonly file: string;
  readonly kind: 'call' | 'base';
  readonly line: number;
  readonly col: number;
  readonly name: string;
  readonly verdict: Verdict;
}
interface AnnotationRow {
  readonly file: string;
  readonly kind: 'annotation';
  readonly line: number;
  readonly col: number;
  readonly name: string;
  readonly scope: 'module' | 'class';
  readonly stored: boolean;
}
type Row = UseRow | AnnotationRow;

const get = (row: unknown, field: string): unknown =>
  typeof row === 'object' && row !== null ? Reflect.get(row, field) : undefined;
const VERDICTS: readonly Verdict[] = [
  'builtin',
  'wildcard',
  'module-bound',
  'class-bound',
  'local',
  'free',
];
const verdictOf = (value: unknown): Verdict => {
  const found = VERDICTS.find((v) => v === value);
  if (found === undefined) throw new Error(`not a verdict: ${String(value)}`);
  return found;
};
/** One release's oracle output, every row checked as it is read. */
function read(release: string): Row[] {
  const rows: Row[] = [];
  for (const line of readFileSync(join(FIXTURE, `cpython-${release}.jsonl`), 'utf8').split('\n')) {
    if (line === '') continue;
    const row: unknown = JSON.parse(line);
    const at = {
      file: String(get(row, 'file')),
      line: Number(get(row, 'line')),
      col: Number(get(row, 'col')),
      name: String(get(row, 'name')),
    };
    const kind = get(row, 'kind');
    const scope = get(row, 'scope');
    if (kind === 'annotation' && (scope === 'module' || scope === 'class')) {
      rows.push({ ...at, kind, scope, stored: get(row, 'stored') === true });
    } else if (kind === 'call' || kind === 'base') {
      rows.push({ ...at, kind, verdict: verdictOf(get(row, 'verdict')) });
    } else {
      throw new Error(`not a row: ${line}`);
    }
  }
  return rows;
}
const ROWS_312 = read('3.12');
const ROWS_314 = read('3.14');
const USES = ROWS_314.filter((r): r is UseRow => r.kind !== 'annotation');
const ANNOTATIONS = ROWS_314.filter((r): r is AnnotationRow => r.kind === 'annotation');

/**
 * Rows with no CALL or base site, so Pass B and the graph never see them; the hook test still checks
 * each (decision 347j). Decision 193 (4): a class nested in a function has no base site (b08's).
 * N2 (BMO-196, controller decision 350) took three rows out: s56's class-level default and the bodies
 * of s60's and s61's inner defs are walked now, so each has its call site and CPython's verdict
 * (s56 class-bound: LOAD_NAME finds C's sum; s60 free: LOAD_DEREF, outer's sum; s61 builtin: `global
 * sum` sends the lookup past outer's local to the module, which does not bind it).
 */
const NO_SITE = new Set(['b08_base_func_local.py base 2:12']);
/**
 * Files whose one row order decides (loop 15 decision 764), by hand: the oracle's verdicts do not look at
 * where a name is bound (347f Q1 A), and RefSite.reaches does. Each call reaches the builtin.
 */
const BY_ORDER: ReadonlySet<string> = new Set([
  's13_except.py', // `except E as sum`: the handler deletes its name when it ends
  's25_del.py', // `del sum` raises NameError, so no run gets to the call; the rule has the name unbound there
  's28_type_checking.py', // the import runs for a type checker alone
  's34_class_body_before.py', // the class binds it below the call
  's35_class_self_rebind.py', // `type = type(a)`: the call runs before the name is bound
  's38_module_call_before.py', // the import is below the call
]);
const rowKey = (r: UseRow): string => `${r.file} ${r.kind} ${String(r.line)}:${String(r.col)}`;

const carrierOf = (v: Verdict): RefSite['builtin'] =>
  v === 'builtin' ? 'certain' : v === 'wildcard' ? 'wildcard' : undefined;
const reachOf = (v: Verdict): BuiltinReach =>
  v === 'builtin' ? 'builtin' : v === 'wildcard' ? 'wildcard' : 'bound';
const builtinFqn = (r: Pick<UseRow, 'kind' | 'name'>): string =>
  r.kind === 'base' ? `site:python-stdlib\`${r.name}#` : `site:python-stdlib\`${r.name}().`;

/** 347f Q3 B, by hand: each fixture file's module-level `__all__` MEMBERs, all_exact true or absent. */
const EXACT: Readonly<Record<string, readonly boolean[]>> = {
  'epkg/e01_literal.py': [true],
  'epkg/e02_augmented.py': [false], // `__all__ += [...]` names it again
  'epkg/e03_named_in_function.py': [false], // `return __all__`
  'epkg/e04_tuple.py': [true],
  'epkg/e05_computed.py': [false], // a comprehension: no all_names, so never exact
  'epkg/e06_annotated.py': [true], // `__all__: list[str] = [...]` is the one mention
  'epkg/e07_twice.py': [false, false], // each assignment is the other's second mention
  'epkg/e08_comment_and_string.py': [true], // a comment and a string are no identifier
  'epkg/e09_append.py': [false],
  'epkg/e10_del.py': [false],
  'epkg/e11_global_write.py': [false],
  'epkg/e12_lists_max.py': [true],
  'epkg/e13_conditional.py': [false], // under an if: not a statement directly in the module
  'epkg/e14_try_all.py': [false], // under a try: not directly in the module
  'epkg/e15_with_all.py': [false], // under a with: not directly in the module
  'epkg/e16_attribute_mention.py': [false], // `sys.modules[__name__].__all__.append(...)` names it
  'epkg/e17_empty.py': [true], // `__all__ = []`: exact, and lists nothing
  'epkg/e18_after_assignment.py': [true], // exact, though another assignment comes first
  'wpkg/aug_all.py': [false],
  'wpkg/consts.py': [true],
  'wpkg/defs_all.py': [true],
};

function pythonFiles(dir: string): string[] {
  return readdirSync(dir)
    .toSorted()
    .flatMap((entry) => {
      const abs = join(dir, entry);
      if (statSync(abs).isDirectory()) return pythonFiles(abs);
      return entry.endsWith('.py') ? [relative(WS, abs).split(sep).join('/')] : [];
    });
}
const FILES = pythonFiles(WS);

interface Extracted {
  readonly file: ExtractedFile;
  /** The hook's answer at the identifier `name` whose start is (row, column), 0-based. */
  readonly reach: ((row: number, column: number, name: string) => BuiltinReach) | undefined;
}

function identifierAt(node: SyntaxNode, row: number, column: number): SyntaxNode | undefined {
  if (
    node.type === 'identifier' &&
    node.startPosition.row === row &&
    node.startPosition.column === column
  ) {
    return node;
  }
  for (const child of node.namedChildren) {
    const found = identifierAt(child, row, column);
    if (found !== undefined) return found;
  }
  return undefined;
}

const cache = new Map<string, Promise<Extracted>>();
function extracted(path: string): Promise<Extracted> {
  let found = cache.get(path);
  if (found === undefined) {
    found = extractNow(path);
    cache.set(path, found);
  }
  return found;
}

async function extractNow(path: string): Promise<Extracted> {
  if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
  const text = readFileSync(join(WS, ...path.split('/')), 'utf8');
  const parsed = await service.parse({ key: path, text });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: 'b7'.repeat(32),
      lineCount: text.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    const tree = pythonAdapter.treeFor?.(parsed.handle.root, path) ?? parsed.handle.root;
    const checker = pythonAdapter.builtinReach?.(tree);
    // The hook's answers are read now, while the tree is alive: every row of this file.
    const answers = new Map<string, BuiltinReach>();
    if (checker !== undefined) {
      for (const r of USES.filter((u) => u.file === path)) {
        const node = identifierAt(tree, r.line - 1, r.col);
        if (node === undefined || node.text !== r.name) {
          throw new Error(`${rowKey(r)}: no identifier ${r.name} there`);
        }
        answers.set(`${String(r.line - 1)}:${String(r.col)}:${r.name}`, checker(node, r.name));
      }
    }
    return {
      file: withoutUses(outcome.file),
      reach:
        checker === undefined
          ? undefined
          : (row, column, name) => {
              const answer = answers.get(`${String(row)}:${String(column)}:${name}`);
              if (answer === undefined) throw new Error('not a fixture row');
              return answer;
            },
    };
  } finally {
    parsed.handle.release();
  }
}

/** The one call or base site of the row: its kind, its name token's start, its one name. */
function siteOf(file: ExtractedFile, r: UseRow): RefSite[] {
  return file.refSites.filter(
    (s) =>
      s.kind === r.kind &&
      s.position.row === r.line - 1 &&
      s.position.column === r.col &&
      s.nameParts.length === 1 &&
      s.nameParts[0] === r.name,
  );
}

const builtinCallsFrom = (file: ExtractedFile, nodeId: string): string[] =>
  file.edges
    .filter(
      (e) =>
        e.type === 'CALLS' &&
        e.from.by === 'id' &&
        e.from.key === nodeId &&
        e.to.by === 'fqn' &&
        e.to.key.startsWith('site:python-stdlib`'),
    )
    .map((e) => e.to.key);

/** One line per row: its place, its name and its verdict (or scope and stored). */
const view = (rows: readonly Row[]): string[] =>
  rows.map((r) =>
    r.kind === 'annotation'
      ? `${r.file} ${String(r.line)}:${String(r.col)} ${r.name} ${r.scope} ${String(r.stored)}`
      : `${rowKey(r)} ${r.name} ${r.verdict}`,
  );

describe('the oracle (cpython-3.12.jsonl and cpython-3.14.jsonl)', () => {
  it('both releases give every row the same verdict, and every row names a fixture file', () => {
    expect(view(ROWS_312)).toEqual(view(ROWS_314));
    for (const r of ROWS_314) expect(FILES).toContain(r.file);
  });

  it('covers every verdict for calls, and builtin, wildcard and bound for bases', () => {
    const seen = new Set(USES.map((r) => `${r.kind} ${r.verdict}`));
    for (const v of ['builtin', 'wildcard', 'module-bound', 'class-bound', 'local', 'free']) {
      expect(seen).toContain(`call ${v}`);
    }
    for (const v of ['builtin', 'wildcard', 'module-bound', 'class-bound']) {
      expect(seen).toContain(`base ${v}`);
    }
  });
});

describe('LanguageAdapter.builtinReach: where CPython looks the name up (decisions 347e, 347f)', () => {
  it('Python has the hook', () => {
    expect('builtinReach' in pythonAdapter).toBe(true);
  });

  it.each(USES.map((r) => [`${rowKey(r)} ${r.name}: ${r.verdict}`, r] as const))(
    '%s',
    async (_label, r) => {
      const { reach } = await extracted(r.file);
      expect(reach?.(r.line - 1, r.col, r.name)).toBe(reachOf(r.verdict));
    },
  );
});

describe('Pass B: the carrier, the edge and the SYMBOL follow the reach (decision 347e)', () => {
  const withSite = USES.filter((r) => !NO_SITE.has(rowKey(r)));

  it('every NO_SITE row has no site (decisions 339 and 347j)', async () => {
    for (const r of USES.filter((u) => NO_SITE.has(rowKey(u)))) {
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      expect(siteOf((await extracted(r.file)).file, r)).toEqual([]);
    }
  });

  it.each(withSite.map((r) => [`${rowKey(r)} ${r.name}: ${r.verdict}`, r] as const))(
    '%s',
    async (_label, r) => {
      const { file } = await extracted(r.file);
      const sites = siteOf(file, r);
      expect(sites).toHaveLength(1);
      const [site] = sites;
      // A carried site is never boundLocally; a call's builtin CALLS is I11's, for 'certain' only.
      expect({
        builtin: site?.builtin,
        boundLocally: site?.boundLocally,
        calls: r.kind === 'call' && site !== undefined ? builtinCallsFrom(file, site.nodeId) : '-',
      }).toEqual({
        builtin: carrierOf(r.verdict),
        boundLocally: carrierOf(r.verdict) === undefined ? site?.boundLocally : undefined,
        calls: r.kind === 'call' ? (r.verdict === 'builtin' ? [builtinFqn(r)] : []) : '-',
      });
    },
  );

  it.each(FILES.map((f) => [f] as const))(
    '%s: the builtin SYMBOLs are exactly those of its builtin, wildcard and BY_ORDER rows',
    async (path) => {
      const { file } = await extracted(path);
      const expected = new Set(
        withSite
          .filter(
            (r) =>
              r.file === path &&
              (r.verdict === 'builtin' || r.verdict === 'wildcard' || BY_ORDER.has(path)),
          )
          .map(builtinFqn),
      );
      const minted = file.symbols.filter((s) => s.origin === 'builtin').map((s) => s.fqn);
      expect(new Set(minted)).toEqual(expected);
    },
  );

  it.each(FILES.map((f) => [f] as const))(
    '%s: every site with a carrier is an oracle row with that carrier',
    async (path) => {
      const { file } = await extracted(path);
      const carried = file.refSites
        .filter((s) => s.builtin !== undefined)
        .map(
          (s) =>
            `${s.kind} ${String(s.position.row + 1)}:${String(s.position.column)} ${s.builtin}`,
        )
        .toSorted();
      const expected = withSite
        .filter((r) => r.file === path && carrierOf(r.verdict) !== undefined)
        .map((r) => `${r.kind} ${String(r.line)}:${String(r.col)} ${String(carrierOf(r.verdict))}`)
        .toSorted();
      expect(carried).toEqual(expected);
    },
  );
});

describe('MEMBER.annotation_only: an annotation with no value binds nothing (decision 347f Q2)', () => {
  it.each(FILES.map((f) => [f] as const))(
    '%s: annotation_only is true exactly on the MEMBERs of its annotation rows',
    async (path) => {
      const { file } = await extracted(path);
      const marked = file.nodes
        .filter((n) => n.label === 'MEMBER' && n.properties['annotation_only'] !== undefined)
        .map(
          (n) =>
            `${String(n.properties['name'])} ${String((n.nameRange?.startRow ?? -2) + 1)}:${String(n.nameRange?.startColumn)} ${String(n.properties['annotation_only'])}`,
        )
        .toSorted();
      const expected = ANNOTATIONS.filter((r) => r.file === path)
        .map((r) => `${r.name} ${String(r.line)}:${String(r.col)} true`)
        .toSorted();
      expect(marked).toEqual(expected);
    },
  );
});

describe('MEMBER.all_exact: a literal __all__ the file names nowhere else (decision 347f Q3 B)', () => {
  it.each(FILES.map((f) => [f] as const))('%s', async (path) => {
    const { file } = await extracted(path);
    const alls = file.nodes.filter(
      (n) =>
        n.label === 'MEMBER' &&
        n.properties['name'] === '__all__' &&
        file.edges.some(
          (e) =>
            e.type === 'DECLARES' &&
            e.to.by === 'id' &&
            e.to.key === n.id &&
            e.from.by === 'id' &&
            e.from.key.endsWith(':MODULE:$root'),
        ),
    );
    expect(alls.map((n) => n.properties['all_exact'])).toEqual(
      (EXACT[path] ?? []).map((exact) => (exact ? true : undefined)),
    );
    // all_exact is only ever beside all_names (decision 134's reading is unchanged).
    expect(
      alls.filter(
        (n) => n.properties['all_exact'] === true && !Array.isArray(n.properties['all_names']),
      ),
    ).toEqual([]);
  });
});

/**
 * 347f Q2, 347k and C-EXTRACT (decision 164b as amended), by hand: the one call of `handler` in each
 * file (a name in no builtin table, so it has no oracle row) and whether its site is boundLocally. A
 * class body's annotation with no value never counts; another binding of the name counts from its own
 * position (decision 154(3)). A function's annotation still makes the name local.
 */
const HANDLER_BOUND_LOCALLY: Readonly<Record<string, true | undefined>> = {
  'a10_class_ann_import.py': undefined, // the class's annotation alone: the module's import answers
  'a11_class_ann_and_value.py': true, // the class assigns it before the call
  'a12_func_ann.py': true, // in a function the annotation makes it local
  'a13_class_ann_before_use.py': undefined, // the class assigns it only after the call (347k)
};

describe("boundLocally: a class body's annotation with no value binds nothing (347f Q2, 164b)", () => {
  it.each(Object.entries(HANDLER_BOUND_LOCALLY))('%s: %s', async (path, want) => {
    const { file } = await extracted(path);
    const sites = file.refSites.filter(
      (s) => s.kind === 'call' && s.nameParts.length === 1 && s.nameParts[0] === 'handler',
    );
    expect(sites.map((s) => s.boundLocally)).toEqual([want]);
  });
});
