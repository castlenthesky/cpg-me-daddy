// BMO-187, sprint B7 (owner decision 346: never write an edge you cannot stand behind; controller
// decisions 347e and 347f): the whole pipeline over extract's builtin-reach fixture workspace. A bare
// call or base of a builtin-table name ends with the builtin CALLS or INHERITS_FROM edge only where
// CPython reaches the builtins: everywhere the oracle says builtin, and behind a wildcard only where
// every wildcard module's __all__ is exact and does not list the name (347f Q3 B). Every other such
// site has no builtin edge, and a wildcard one is unresolved with reason wildcard. An annotation with
// no value binds nothing (347f Q2): python-path's rule 2 passes over its MEMBER.
//
// Expected values: the oracle rows of packages/extract/test/fixtures/builtin-reach/cpython-3.14.jsonl
// (and 3.12's, the same verdicts), the table WILDCARD written by hand from 347f Q3 B and the fixture's
// files, and ANNOTATED by hand from 347f Q2 and C-RESOLVE's rules. Never from running the code.
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const FIXTURE = join(__dirname, '../../extract/test/fixtures/builtin-reach');
const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

interface UseRow {
  readonly file: string;
  readonly kind: 'call' | 'base';
  readonly line: number;
  readonly col: number;
  readonly name: string;
  readonly verdict: string;
  readonly truth?: 'exported' | 'not-exported' | 'unknown';
}
const get = (row: unknown, field: string): unknown =>
  typeof row === 'object' && row !== null ? Reflect.get(row, field) : undefined;
const TRUTHS = ['exported', 'not-exported', 'unknown'] as const;
const truthOf = (value: unknown): UseRow['truth'] => TRUTHS.find((t) => t === value);
/** The call and base rows of one release's oracle output (annotation rows aside). */
function rowsOf(release: string): UseRow[] {
  const rows: UseRow[] = [];
  for (const line of readFileSync(join(FIXTURE, `cpython-${release}.jsonl`), 'utf8').split('\n')) {
    if (line === '') continue;
    const row: unknown = JSON.parse(line);
    const kind = get(row, 'kind');
    if (kind !== 'call' && kind !== 'base') continue;
    const truth = truthOf(get(row, 'truth'));
    rows.push({
      file: String(get(row, 'file')),
      kind,
      line: Number(get(row, 'line')),
      col: Number(get(row, 'col')),
      name: String(get(row, 'name')),
      verdict: String(get(row, 'verdict')),
      ...(truth === undefined ? {} : { truth }),
    });
  }
  return rows;
}
const ROWS = rowsOf('3.14');
const ROWS_312 = rowsOf('3.12');
const key = (r: UseRow) => `${r.file} ${r.kind} ${String(r.line)}:${String(r.col)}`;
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

/**
 * 347f Q3 B, by hand: each wildcard row's file, and whether every module its wildcard imports names
 * is in the workspace with an exact `__all__` that does not list the name (builtin), or not (wildcard).
 */
const WILDCARD: Readonly<Record<string, 'builtin' | 'wildcard'>> = {
  'b04_base_wildcard.py': 'wildcard', // `from numpy import *`: numpy is not in the workspace
  's39_wildcard_external.py': 'wildcard',
  'epkg/u01_literal.py': 'builtin', // e01: exact ['a']
  'epkg/u02_augmented.py': 'wildcard', // e02: `__all__ +=`
  'epkg/u06_annotated.py': 'builtin', // e06: `__all__: list[str] = ['a']`
  'epkg/u07_twice.py': 'wildcard', // e07: assigned twice
  'epkg/u08_comment.py': 'builtin', // e08: a comment and a string are no mention
  'epkg/u10_two_wildcards.py': 'builtin', // e01 and e04, both exact
  'epkg/u11_two_one_inexact.py': 'wildcard', // e09: `.append`
  'epkg/u12_exact_lists_name.py': 'wildcard', // e12 lists max
  'epkg/u13_base_exact.py': 'builtin',
  'epkg/u14_base_inexact.py': 'wildcard',
  'epkg/u15_conditional_wildcard.py': 'builtin', // a try at module level is still $root
  'epkg/u16_conditional_all.py': 'wildcard', // e13: its __all__ is under an if
  'epkg/u18_wildcard_after_use.py': 'wildcard', // e01 exact, then e02 inexact after the use
  'epkg/u19_try_all.py': 'wildcard', // e14: its __all__ is under a try
  'epkg/u20_with_all.py': 'wildcard', // e15: its __all__ is under a with
  'epkg/u21_attribute_mention.py': 'wildcard', // e16 appends max through an attribute
  'epkg/u22_empty.py': 'builtin', // e17: `__all__ = []`, exact
  'epkg/u23_after_assignment.py': 'builtin', // e18: exact after `__version__ = ...`, without max
  'wpkg/w1_consts.py': 'builtin', // consts: exact ['A']
  'wpkg/w2_defs.py': 'wildcard', // defs: no __all__
  'wpkg/w3_defs_all.py': 'wildcard', // defs_all lists max
  'wpkg/w4_noall.py': 'wildcard',
  'wpkg/w5_aug_all.py': 'wildcard',
  'wpkg/w6_forbind.py': 'wildcard',
  'wpkg/w7_relative_consts.py': 'builtin',
  'wpkg/w8_external_then_consts.py': 'wildcard', // numpy is not in the workspace
  'wpkg/w9_unfound_relative.py': 'wildcard',
  'wpkg/w10_wildcard_after_use.py': 'wildcard', // the wildcard after the use: defs_all lists max
};

/**
 * 347f Q2, by hand: the one call of `handler` in each a-file, and the CALL's answer: `-> <fqn>` for
 * resolved, else `unresolved <reason>`.
 */
const ANNOTATED: Readonly<Record<string, string>> = {
  // `handler: object` alone: it binds nothing, so nothing answers
  'a01_ann_only_other_name.py': 'unresolved no-definition',
  // a def, then the annotation: the def
  'a02_ann_after_def.py': '-> `a02_ann_after_def.py`/handler().',
  // an import, then the annotation: the import's target (rule 3), never the MEMBER
  'a03_ann_and_import.py': '-> `wpkg/defs.py`/max().',
  // at module level, the annotation alone
  'a04_ann_only_module_call.py': 'unresolved no-definition',
  // imported from a module where it is only annotated: its import finds nothing to bind
  'a05_import_ann_only.py': 'unresolved no-definition',
  // the annotation, then a value: the assignment's MEMBER
  'a08_ann_then_value.py': '-> `a08_ann_then_value.py`/handler.',
  // a class body's annotation alone binds nothing: the module's import answers (rule 3)
  'a10_class_ann_import.py': '-> `wpkg/defs.py`/max().',
  // the class body assigns it before the call: bound in the class (boundLocally, decision 164b)
  'a11_class_ann_and_value.py': 'unresolved no-definition',
  // in a function the annotation makes it local (boundLocally)
  'a12_func_ann.py': 'unresolved no-definition',
  // 347k: the class assigns it only after the call, and the annotation stores nothing, so CPython's
  // LOAD_NAME finds the module's import (rule 3)
  'a13_class_ann_before_use.py': '-> `wpkg/defs.py`/max().',
};

const BUILTIN = 'site:python-stdlib`';
const callFqn = (name: string) => `${BUILTIN}${name}().`;
const typeFqn = (name: string) => `${BUILTIN}${name}#`;

type Graph = Awaited<ReturnType<MemoryStore['readAll']>>;

let root = '';
let graph: Graph;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'cpg-builtin-reach-'));
  await cp(join(FIXTURE, 'ws'), root, { recursive: true });
  const memory: MemoryStore = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  graph = await memory.readAll();
}, 120_000);
afterAll(async () => {
  if (root !== '') await rm(root, { recursive: true, force: true });
});

/** `<start line>:<start col>` of a node's `range` data (1-based line, 0-based column). */
const startOf = (range: unknown): string =>
  typeof range === 'string' ? (range.split('-')[0] ?? '') : '';
/** A list-valued node property, `[]` when it is no list. */
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The CALL of a call row: its file, its callee, its start (a decorator's starts at the `@`). */
function callOf(r: Pick<UseRow, 'file' | 'line' | 'col' | 'name'>) {
  const found = graph.nodes.filter(
    (n) =>
      n.type === 'CALL' &&
      n.data?.['file'] === r.file &&
      n.data['callee_name'] === r.name &&
      n.data['receiver_text'] === undefined &&
      [`${String(r.line)}:${String(r.col)}`, `${String(r.line)}:${String(r.col - 1)}`].includes(
        startOf(n.data['range']),
      ),
  );
  const [call] = found;
  if (found.length !== 1 || call === undefined) {
    throw new Error(`${r.file} ${String(r.line)}: ${String(found.length)} CALLs`);
  }
  return call;
}

/** The TYPE_DECL of a base row, and the row's base index: its file, its name line, its base name. */
function baseOf(r: UseRow) {
  const found = graph.nodes.filter(
    (n) =>
      n.type === 'TYPE_DECL' &&
      n.data?.['file'] === r.file &&
      startOf(n.data['name_range']).startsWith(`${String(r.line)}:`) &&
      listOf(n.data['base_names']).includes(r.name),
  );
  const [node] = found;
  if (found.length !== 1 || node === undefined) {
    throw new Error(`${key(r)}: ${String(found.length)} TYPE_DECLs`);
  }
  return { node, k: listOf(node.data?.['base_names']).indexOf(r.name) };
}

const edgesFrom = (id: string, type: string) =>
  graph.edges.filter((e) => e.type === type && e.source === id);

/** What the graph says of a row: `builtin` (its builtin edge), `unresolved <reason>`, or `other <...>`. */
function answerOf(r: UseRow): string {
  if (r.kind === 'call') {
    const call = callOf(r);
    const calls = edgesFrom(call.id, 'CALLS');
    if (calls.length === 1 && calls[0]?.target === callFqn(r.name)) {
      return `builtin ${String(calls[0].data?.['status'])} ${String(calls[0].data?.['reason'])}`;
    }
    if (calls.some((e) => e.target.startsWith(BUILTIN))) return 'other builtin edge';
    if (calls.length > 0) return `other ${calls.map((e) => e.target).join(',')}`;
    return `unresolved ${String(call.data?.['resolution_reason'])}`;
  }
  const { node, k } = baseOf(r);
  const inherits = edgesFrom(node.id, 'INHERITS_FROM').map((e) => e.target);
  const status = listOf(node.data?.['base_resolution_status'])[k];
  const reason = listOf(node.data?.['base_resolution_reason'])[k];
  if (inherits.includes(typeFqn(r.name))) return `builtin ${String(status)} ${String(reason)}`;
  return `unresolved ${String(reason)}`;
}

const reachesBuiltin = (r: UseRow): boolean =>
  r.verdict === 'builtin' ||
  (r.verdict === 'wildcard' && WILDCARD[r.file] === 'builtin') ||
  BY_ORDER.has(r.file);
/** builtin or BY_ORDER: the edge; wildcard: WILDCARD's answer; any other verdict: no builtin answer at all. */
const wanted = (r: UseRow): string =>
  reachesBuiltin(r)
    ? 'builtin external builtin'
    : r.verdict === 'wildcard'
      ? 'unresolved wildcard'
      : 'no builtin answer';

describe('the fixture workspace indexed: builtin edges where CPython reaches the builtins (347e)', () => {
  it('the oracle rows agree across releases on every verdict', () => {
    expect(ROWS.map((r) => `${key(r)} ${r.verdict}`)).toEqual(
      ROWS_312.map((r) => `${key(r)} ${r.verdict}`),
    );
  });

  it('every wildcard row has a WILDCARD entry, and no other file does', () => {
    expect(
      [...new Set(ROWS.filter((r) => r.verdict === 'wildcard').map((r) => r.file))].toSorted(),
    ).toEqual(Object.keys(WILDCARD).toSorted());
  });

  const rows = ROWS.filter((r) => !NO_SITE.has(key(r)));
  it.each(rows.map((r) => [`${key(r)} ${r.name}: ${r.verdict}`, r] as const))('%s', (_l, r) => {
    const answer = answerOf(r);
    const read =
      wanted(r) === 'no builtin answer' && !answer.includes('builtin')
        ? 'no builtin answer'
        : answer;
    expect(read).toBe(wanted(r));
  });

  it('owner decision 346: no builtin edge where CPython may not reach the builtin', () => {
    // A wildcard row answered builtin is one whose name no wildcard module exports, in both
    // releases' imports of the fixture (cpython-oracle.py's `truth`).
    const truth312 = new Map(ROWS_312.map((r) => [key(r), r.truth]));
    for (const r of rows) {
      if (!answerOf(r).startsWith('builtin')) continue;
      if (r.verdict === 'builtin' || BY_ORDER.has(r.file)) continue;
      expect([r.verdict, r.truth, truth312.get(key(r))]).toEqual([
        'wildcard',
        'not-exported',
        'not-exported',
      ]);
    }
  });

  it('every builtin CALLS and INHERITS_FROM edge in the graph comes from an oracle builtin, exact-wildcard or BY_ORDER row', () => {
    const allowed = new Set(
      rows
        .filter(reachesBuiltin)
        .map((r) => (r.kind === 'call' ? callOf(r).id : baseOf(r).node.id)),
    );
    const builtinEdges = graph.edges.filter(
      (e) => (e.type === 'CALLS' || e.type === 'INHERITS_FROM') && e.target.startsWith(BUILTIN),
    );
    expect(builtinEdges.length).toBeGreaterThan(0);
    for (const e of builtinEdges) expect(allowed).toContain(e.source);
  });
});

describe('an annotation with no value binds nothing (347f Q2)', () => {
  it.each(Object.entries(ANNOTATED))('%s: %s', (file, want) => {
    const text = readFileSync(join(FIXTURE, 'ws', file), 'utf8').split('\n');
    // the call, not a def named handler
    const line = text.findIndex((l) => l.includes('handler(') && !l.includes('def handler(')) + 1;
    const col = (text[line - 1] ?? '').indexOf('handler(');
    const call = callOf({ file, line, col, name: 'handler' });
    const calls = edgesFrom(call.id, 'CALLS').map((e) => `-> ${e.target}`);
    expect(
      calls.length > 0 ? calls.join(' ') : `unresolved ${String(call.data?.['resolution_reason'])}`,
    ).toBe(want);
  });
});
