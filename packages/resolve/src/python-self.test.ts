// BMO-244 part 2b: PythonSelfRule (python-path's `self.m()` / `cls.m()` rule) driven from `src`
// through PythonPathResolver over a hand-built DefinitionLookup, so the real PythonSelfHost (python-path's
// `baseAnswer` and `moduleFound`) answers every base and module question. Expected values come only
// from the doc comments of PythonSelfHost and PythonSelfRule (python-self.ts) and of PythonPathResolver
// (python-path.ts: FIND, the import, call and base rules, decision 278's dotted rule), worked out by
// hand over the tables below; the scenarios are ported from packages/engine/src/python-self.test.ts,
// whose comments give the same reasoning over real parsed Python. Never captured from running code.
//
// The lookup's fqns are its own spelling (every answer reads them back from it): a module-level class
// C of f.py is `f.py`/C#, its def member m `f.py`/C#m()., a module-level def f `f.py`/f().; a builtin
// type is makeSymbolFqn's external form, the call PythonSelfRule's doc names for `object` and `type`.
import { makeSymbolFqn } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  LookupImportBinding,
  LookupPythonBase,
  LookupPythonClass,
  LookupPythonClasses,
  LookupPythonClassEntry,
  LookupPythonDecorator,
  LookupPythonMember,
  RefSite,
  Resolution,
  ResolutionTarget,
} from './contract';
import { PythonPathResolver } from './python-path';

const classFqn = (file: string, name: string): string => `\`${file}\`/${name}#`;
const memberFqn = (file: string, owner: string, name: string): string =>
  `\`${file}\`/${owner}#${name}().`;
const fnFqn = (file: string, name: string): string => `\`${file}\`/${name}().`;
const builtinType = (name: string): string =>
  makeSymbolFqn({
    form: 'external',
    scheme: 'site',
    package: 'python-stdlib',
    descriptors: [{ kind: 'type', name }],
  });

interface File {
  readonly names: Map<string, string>;
  readonly imports: LookupImportBinding[];
  readonly classes: LookupPythonClass[];
  readonly renames: { readonly imported: string; readonly local: string }[];
  all?: readonly string[];
}
interface Workspace {
  readonly files: ReadonlyMap<string, File>;
  readonly symbols: ReadonlySet<string>;
}

const FROM = /^from (\.*)(\S*) import (\S+)(?: as (\S+))?$/;
const IMPORT = /^import (\S+)(?: as (\S+))?$/;
const CLASS = /^class (\w+)(?:\(([^)]*)\))?((?: \S+)*)$/;
const MEMBER = /^(\w+) (\w+)(?:\((\w*)\))?((?: \S+)*)$/;
const KINDS = ['def', 'assign', 'annotation', 'class', 'del', 'import'] as const;

/** `from ..a import b as c` or `import a.b as c` (aliased, as the real lookup hands it on); else undefined. */
function importOf(spec: string): LookupImportBinding | undefined {
  const from = FROM.exec(spec);
  if (from !== null) {
    const [, dots = '', module = '', imported = '', local] = from;
    return { module, relativeDepth: dots.length, imported, local: local ?? imported };
  }
  const whole = IMPORT.exec(spec);
  if (whole === null) return undefined;
  const [, module = '', local] = whole;
  return local === undefined
    ? { module, relativeDepth: 0, local: module.split('.')[0] ?? module }
    : { module, relativeDepth: 0, local, aliased: true };
}

/** `a.B` (parts), `B[]` (subscript), `~B` (boundLocally), `?` (no parts). */
function baseOf(text: string): LookupPythonBase {
  if (text === '?') return { subscript: false };
  const local = text.startsWith('~');
  const subscript = text.endsWith('[]');
  const dotted = text.slice(local ? 1 : 0, subscript ? -2 : undefined);
  return { parts: dotted.split('.'), subscript, ...(local ? { boundLocally: true as const } : {}) };
}

/** `@a.b` (parts), `@f()` (call), `@?` (no parts). */
function decoratorOf(text: string): LookupPythonDecorator {
  const body = text.slice(1);
  if (body === '?') return { call: false };
  const call = body.endsWith('()');
  return { parts: (call ? body.slice(0, -2) : body).split('.'), call };
}

/** The node of def g nested in method f of class C, `C.f^g`. */
const nodeOfNested = (file: string, scope: string): string => `${file}:${scope}`;

/**
 * A workspace, by indentation. Depth 0: a file path, or `builtins: N...` (each N's builtin type
 * SYMBOL exists). Depth 1, a module-level statement of that file: an import; `def f`; `all a,b` (its
 * `__all__`, exact; `all` alone is empty); `rename X Y` (a `renames` entry); `class C(b1, b2) flags`
 * (flags `in-class`, `in-function`, `damaged`, `dynW`, `dynB`, `writes=a,b`, `meta=<base>`; a
 * module-level class is a module-level name), its members after it (` | `-separated) or at depth 2.
 * A member: `<kind> name`, `(r)` after a def's name for its receiver, then `@decorator`s, `?`
 * (conditional), `-fqn`, `-node` (none), `ghost` (its fqn has no SYMBOL), `^g` (its `captures` hold the
 * node of a def g nested in it; `nodeOfNested`). Every def has the fqn and a node unless told otherwise.
 */
function workspace(text: string): Workspace {
  const files = new Map<string, File>();
  const symbols = new Set<string>();
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  const margin = Math.min(...lines.map((l) => l.length - l.trimStart().length));
  let path = '';
  let file: File | undefined;
  let owner: LookupPythonClass | undefined;
  let members: LookupPythonMember[] = [];
  const member = (spec: string): void => {
    const m = MEMBER.exec(spec);
    const kind = KINDS.find((k) => k === m?.[1]);
    if (m === null || kind === undefined || owner === undefined) throw new Error(spec);
    const [, , name = '', receiver = '', tail = ''] = m;
    const tokens = tail.split(' ').filter(Boolean);
    const decorators = tokens.filter((t) => t.startsWith('@')).map(decoratorOf);
    const fqn = memberFqn(path, owner.name, name);
    const def = kind === 'def';
    const nested = tokens.filter((t) => t.startsWith('^')).map((t) => t.slice(1));
    const ownerName = owner.name;
    if (def && !tokens.includes('ghost')) symbols.add(fqn);
    members.push({
      name,
      kind,
      conditional: tokens.includes('?'),
      ...(decorators.length > 0 ? { decorators } : {}),
      ...(def && !tokens.includes('-fqn') ? { fqn } : {}),
      ...(def && !tokens.includes('-node')
        ? { node: `${path}:${owner.name}.${name}:${String(members.length)}` }
        : {}),
      ...(receiver === '' ? {} : { receiver }),
      ...(nested.length === 0
        ? {}
        : { captures: nested.map((g) => nodeOfNested(path, `${ownerName}.${name}^${g}`)) }),
    });
  };
  for (const raw of lines) {
    const depth = (raw.length - raw.trimStart().length - margin) / 2;
    const [line = '', ...inline] = raw.trim().split(' | ');
    const [word = '', ...rest] = line.split(' ');
    if (depth === 0 && word === 'builtins:') {
      for (const n of rest) symbols.add(builtinType(n));
    } else if (depth === 0) {
      path = line;
      file = { names: new Map(), imports: [], classes: [], renames: [] };
      files.set(path, file);
    } else if (file === undefined) {
      throw new Error(`no file above: ${line}`);
    } else if (depth === 1) {
      const binding = importOf(line);
      const cls = CLASS.exec(line);
      if (binding !== undefined) file.imports.push(binding);
      else if (word === 'def') file.names.set(rest[0] ?? '', fnFqn(path, rest[0] ?? ''));
      else if (word === 'all') file.all = (rest[0] ?? '').split(',').filter(Boolean);
      else if (word === 'rename')
        file.renames.push({ imported: rest[0] ?? '', local: rest[1] ?? '' });
      else if (cls === null) throw new Error(`not a statement: ${line}`);
      else {
        const [, name = '', bases = '', tail = ''] = cls;
        const flags = tail.split(' ').filter(Boolean);
        const value = (key: string) =>
          flags.find((f) => f.startsWith(`${key}=`))?.slice(key.length + 1);
        const container = flags.includes('in-class')
          ? 'class'
          : flags.includes('in-function')
            ? 'function'
            : 'module';
        const meta = value('meta');
        members = [];
        owner = {
          name,
          position: { row: file.classes.length, column: 6 },
          ...(container === 'module' ? { typeFqn: classFqn(path, name) } : {}),
          container,
          ...(flags.includes('damaged') ? { damaged: true as const } : {}),
          decorators: [],
          bases: bases === '' ? [] : bases.split(',').map((b) => baseOf(b.trim())),
          ...(meta === undefined ? {} : { metaclass: baseOf(meta) }),
          members,
          writes: value('writes')?.split(',') ?? [],
          ...(flags.includes('dynW') ? { dynamicWrites: true as const } : {}),
          ...(flags.includes('dynB') ? { dynamicBody: true as const } : {}),
        };
        file.classes.push(owner);
        if (container === 'module') file.names.set(name, classFqn(path, name));
        for (const spec of inline) member(spec);
      }
    } else {
      member(line);
    }
  }
  for (const f of files.values()) for (const fqn of f.names.values()) symbols.add(fqn);
  return { files, symbols };
}

const ends = (b: LookupPythonBase | undefined, name: string): boolean =>
  b?.parts?.[b.parts.length - 1] === name;

type Optional = 'pythonClasses' | 'pythonSubclassCandidates' | 'pythonAliases';

/** The DefinitionLookup over a workspace, each member as contract.ts states it; `drop` left out. */
function lookupOf(ws: Workspace, drop?: Optional): DefinitionLookup {
  const order = [...ws.files.keys()].toSorted();
  const channels = new Map<string, LookupPythonClasses>();
  for (const [p, f] of ws.files) {
    if (f.classes.length > 0 || f.renames.length > 0) {
      channels.set(p, { classes: f.classes, renames: f.renames });
    }
  }
  const entries: LookupPythonClassEntry[] = order.flatMap((p) =>
    (ws.files.get(p)?.classes ?? []).map((pythonClass) => ({ filePath: wsPath(p), pythonClass })),
  );
  const candidates = (name: string): LookupPythonClassEntry[] =>
    entries.filter(
      ({ pythonClass: c }) =>
        c.damaged === true || c.bases.some((b) => ends(b, name)) || ends(c.metaclass, name),
    );
  const aliases = (name: string): string[] => [
    ...new Set(
      order.flatMap((p) =>
        (ws.files.get(p)?.renames ?? []).filter((r) => r.imported === name).map((r) => r.local),
      ),
    ),
  ];
  return {
    symbolAt: () => undefined,
    symbolNamed: (p, name) => ws.files.get(p)?.names.get(name),
    hasSymbol: (fqn) => ws.symbols.has(fqn),
    isIndexed: (p) => ws.files.has(p),
    importBindings: (p) => ws.files.get(p)?.imports ?? [],
    dunderAll: (p) => ws.files.get(p)?.all,
    exactDunderAll: (p) => ws.files.get(p)?.all,
    ...(drop === 'pythonClasses' ? {} : { pythonClasses: (p) => channels.get(p) }),
    ...(drop === 'pythonSubclassCandidates' ? {} : { pythonSubclassCandidates: candidates }),
    ...(drop === 'pythonAliases' ? {} : { pythonAliases: aliases }),
  };
}

/**
 * `resolved f.py C.m 0.8` (a def member), `ambiguous f.py C.m` (0.5; BMO-266: its OVERRIDES after it, each
 * as ` | f.py D.m`, so a row with none says the answer has no `candidates`), `fn f.py m 0.8` (a
 * module-level def), `refused` (the rule's REFUSED: python-path's `receiver-unknown`), `unresolved
 * <reason>`.
 */
function expected(outcome: string): string {
  const [text = '', ...overrides] = outcome.split(' | ');
  const [what = '', a = '', b = '', c = ''] = text.split(' ');
  const [owner = '', name = ''] = b.split('.');
  if (what === 'refused') return 'unresolved receiver-unknown - - 0';
  if (what === 'unresolved') return `unresolved ${a} - - 0`;
  if (what === 'fn') return `resolved - ${fnFqn(a, b)} ${a} ${c}`;
  if (what === 'ambiguous') {
    const target = { fqn: memberFqn(a, owner, name), filePath: wsPath(a) };
    const others = overrides.map((o) => {
      const [file = '', member = ''] = o.split(' ');
      const [cls = '', def = ''] = member.split('.');
      return { fqn: memberFqn(file, cls, def), filePath: wsPath(file) };
    });
    const all = [target, ...others].toSorted((x, y) => (x.fqn < y.fqn ? -1 : 1));
    return `ambiguous - ${target.fqn} ${a} 0.5${others.length === 0 ? '' : setOf(all)}`;
  }
  if (what === 'resolved') return `resolved - ${memberFqn(a, owner, name)} ${a} ${c}`;
  throw new Error(`not an outcome: ${text}`);
}

/** An answer's candidates, in its order. */
const setOf = (all: readonly ResolutionTarget[]): string =>
  all.map((t) => ` | ${t.fqn} ${t.filePath ?? '-'}`).join('');

interface Row {
  readonly text: string;
  readonly file: string;
  readonly scope: string;
  readonly parts: readonly string[];
  readonly computed: boolean;
  readonly want: string;
}

/** `<file> <C.f or $root> <name parts joined by .>[ !computed] => <outcome>`: a call site. */
function rowsOf(text: string): Row[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [site = '', outcome = ''] = line.split(' => ');
      const [file = '', scope = '', dotted = '', mark] = site.split(' ');
      const computed = mark === '!computed';
      const parts = dotted.split('.');
      return { text: line, file, scope, parts, computed, want: expected(outcome) };
    });
}

/**
 * The node of def `f` of the first class `C` of `file` (`C.f`), of def `g` nested in it (`C.f^g`, whether
 * or not `captures` lists it), or `$root`.
 */
function scopeOf(ws: Workspace, file: string, scope: string): string {
  if (scope === '$root') return scope;
  if (scope.includes('^')) return nodeOfNested(file, scope);
  const [owner, fn] = scope.split('.');
  const node = ws.files
    .get(file)
    ?.classes.find((c) => c.name === owner)
    ?.members.find((m) => m.kind === 'def' && m.name === fn)?.node;
  if (node === undefined) throw new Error(`no def ${scope} in ${file}`);
  return node;
}

/** One import site of scope `$root` per element of the file's importBindings, in order. */
function importSites(file: string, bindings: readonly LookupImportBinding[]): RefSite[] {
  return bindings.map(({ aliased, ...importBinding }, i) => ({
    id: `i${String(i)}`,
    nodeId: `${file}:IMPORT:${String(i)}`,
    filePath: wsPath(file),
    kind: 'import',
    scope: '$root',
    position: { row: i, column: 0 },
    nameParts: [importBinding.imported ?? importBinding.local],
    importBinding,
    ...(aliased === true ? { aliased } : {}),
  }));
}

/** Each file's import sites and its rows' call sites (`s<row index>`) in one batch; call answers in row order. */
async function resolveRows(
  ws: Workspace,
  definitions: DefinitionLookup,
  rows: readonly Row[],
): Promise<Resolution[]> {
  const resolver = new PythonPathResolver();
  await resolver.open({ rootPath: '/ws', definitions });
  const got = new Map<string, Resolution>();
  for (const file of new Set(rows.map((r) => r.file))) {
    const calls = rows.flatMap((r, i): RefSite[] =>
      r.file === file
        ? [
            {
              id: `s${String(i)}`,
              nodeId: `${file}:CALL:${String(i)}`,
              filePath: wsPath(file),
              kind: 'call',
              scope: scopeOf(ws, file, r.scope),
              position: { row: 100 + i, column: 8 },
              nameParts: r.parts,
              ...(r.computed ? { computedReceiver: true as const } : {}),
            },
          ]
        : [],
    );
    const imports = importSites(file, ws.files.get(file)?.imports ?? []);
    // oxlint-disable-next-line no-await-in-loop -- one batch per file, as the resolve pass sends them
    const batch = await resolver.resolve(wsPath(file), [...imports, ...calls]);
    for (const r of batch.resolutions) got.set(r.refId, r);
  }
  await resolver.close();
  return rows.flatMap((_, i) => got.get(`s${String(i)}`) ?? []);
}

const summary = (r: Resolution): string =>
  [
    r.status,
    r.reason ?? '-',
    r.target?.fqn ?? '-',
    r.target?.filePath ?? '-',
    String(r.confidence),
  ].join(' ') + (r.candidates === undefined ? '' : setOf(r.candidates));

/**
 * Inside a describe, a workspace, a `---` line, then its rows: one case per row, its site alone in its
 * file's batch; then every row at once (all sites of a file in one batch: one rule instance, whose
 * memos must not change any answer).
 */
function table(text: string, drop?: Optional): void {
  const [wsText = '', rowsText = ''] = text.split('\n---\n');
  const ws = workspace(wsText);
  const definitions = lookupOf(ws, drop);
  const rows = rowsOf(rowsText);
  it.each(rows)(`$text${drop === undefined ? '' : ` (no ${drop})`}`, async (row) => {
    const answers = await resolveRows(ws, definitions, [row]);
    expect(answers.map(summary)).toEqual([row.want]);
  });
  it.runIf(rows.length > 1)('every row at once, one batch per file', async () => {
    const answers = await resolveRows(ws, definitions, rows);
    expect(answers.map(summary)).toEqual(rows.map((r) => r.want));
  });
}

// ── SITE and the precondition: out of scope, python-path answers as before ──

// b.py's module-level m makes python-path's own answer to `b.m()` (decision 278: module b, name m)
// differ from the rule's (C's m), so every row shows which one answered.
const OUT = `
b.py
  def m
a.py
  import b
  class C
    def m(b)
    def run(b)
    def st(b) @staticmethod
    def ast(b) @abc.abstractstaticmethod
    def prop(b) @property
    def anon(b) @?
    def gone(b) -node
    assign attr
`;
describe('SITE: a call [R, m] in a def of C whose receiver is R, F not static', () => {
  table(`${OUT}---
  a.py C.run b.m => resolved a.py C.m 0.8
  a.py C.prop b.m => resolved a.py C.m 0.8
  a.py C.anon b.m => resolved a.py C.m 0.8
  a.py C.st b.m => fn b.py m 0.8
  a.py C.ast b.m => fn b.py m 0.8
  a.py $root b.m => fn b.py m 0.8
  a.py C.run self.m => unresolved receiver-unknown
  a.py C.run b.m !computed => unresolved receiver-unknown
  a.py C.run b.x.m => unresolved receiver-unknown
  a.py C.run m => unresolved no-definition
  a.py C.run b.nothing => refused
  b.py $root b.m => unresolved receiver-unknown
`);
});
// Without the rule, `b.nothing` is decision 278's name-not-exported (b.py binds no `nothing`).
const PRECONDITION = `
  a.py C.run b.m => fn b.py m 0.8
  a.py C.run b.nothing => unresolved name-not-exported
`;
describe('precondition: a lookup without one of the three members answers as python-path did', () => {
  for (const member of ['pythonClasses', 'pythonSubclassCandidates', 'pythonAliases'] as const) {
    table(`${OUT}---${PRECONDITION}`, member);
  }
});

// SITE through `captures` (BMO-256, controller decision 482): a site in a def nested in M is in scope
// exactly when M's captures list it, with M's receiver and M's static check. Every receiver is named b,
// so an out-of-scope site shows python-path's own answer, b.py's m. Kid's nested def asks Kid's MRO;
// `__p` is mangled by the class, C; Sub overrides n, so C's nested `b.n()` is ambiguous as C's own
// would be.
describe('SITE: a def nested in a method, listed in its captures', () => {
  table(`
b.py
  def m
a.py
  import b
  class C
    def m(b)
    def n(b)
    def __p(b)
    def run(b) ^inner ^deep
    def st(b) @staticmethod ^inner
    def other(this) ^inner
    def none(b)
    def bare ^inner
  class Kid(C) | def go(b) ^cb
  class Sub(C) | def n(b)
---
  a.py C.run^inner b.m => resolved a.py C.m 0.8
  a.py C.run^deep b.m => resolved a.py C.m 0.8
  a.py C.run^unlisted b.m => fn b.py m 0.8
  a.py C.none^inner b.m => fn b.py m 0.8
  a.py C.st^inner b.m => fn b.py m 0.8
  a.py C.bare^inner b.m => fn b.py m 0.8
  a.py C.other^inner b.m => fn b.py m 0.8
  a.py C.other^inner this.m => resolved a.py C.m 0.8
  a.py C.run^inner b.__p => resolved a.py C.__p 0.9
  a.py C.run^inner b.n => ambiguous a.py C.n | a.py Sub.n
  a.py C.run^inner b.nothing => refused
  a.py C.run^inner b.m !computed => unresolved receiver-unknown
  a.py Kid.go^cb b.m => resolved a.py C.m 0.8
`);
});

// ── LOOKUP, the walk, MANGLE, confidence ──

// L(D) = C3 = [D, B1, B2, Base, OBJECT] (depth-first would give Base). B1's site: D DERIVES from B1
// and LOOKUP(D, m) gives B2, not Base: ambiguous. Sub's own `__p` is `_Sub__p`, so C stays the definer.
const BASICS = `
a.py
  class C
    def m(self)
    def run(self)
    def make(cls) @classmethod
    def build(cls) @classmethod
    def __p(self)
    def __q__(self)
  class Sub(C) | def __p(self)
  class Base | def m(self)
  class Kid(Base) | def run(self)
  class B1(Base) | def run(self)
  class B2(Base) | def m(self)
  class D(B1, B2) | def run(self)
`;
describe('LOOKUP: own, inherited, C3 order, a mangled own name (0.9), an external member, none', () => {
  table(`${BASICS}---
  a.py C.run self.m => resolved a.py C.m 0.8
  a.py C.make cls.build => resolved a.py C.build 0.8
  a.py C.run self.__p => resolved a.py C.__p 0.9
  a.py C.run self.__q__ => resolved a.py C.__q__ 0.8
  a.py C.run self.__repr__ => refused
  a.py C.run self.nothing => refused
  a.py Kid.run self.m => resolved a.py Base.m 0.8
  a.py D.run self.m => resolved a.py B2.m 0.8
  a.py B1.run self.m => ambiguous a.py Base.m | a.py B2.m
`);
});

describe('ANSWER: the objects the rule states', () => {
  it('RESOLVED, AMBIGUOUS and REFUSED, field for field, in ref order', async () => {
    const ws = workspace(BASICS);
    const rows = rowsOf(`
      a.py C.run self.__p => resolved a.py C.__p 0.9
      a.py B1.run self.m => ambiguous a.py Base.m | a.py B2.m
      a.py C.run self.nothing => refused
    `);
    expect(await resolveRows(ws, lookupOf(ws), rows)).toStrictEqual([
      {
        refId: 's0',
        status: 'resolved',
        target: { fqn: '`a.py`/C#__p().', filePath: 'a.py' },
        resolvedBy: 'python-path',
        confidence: 0.9,
      },
      {
        refId: 's1',
        status: 'ambiguous',
        target: { fqn: '`a.py`/Base#m().', filePath: 'a.py' },
        // BMO-266 (INV-31): D's LOOKUP gives B2's m; '2' (50) sorts before 'a' (97).
        candidates: [
          { fqn: '`a.py`/B2#m().', filePath: 'a.py' },
          { fqn: '`a.py`/Base#m().', filePath: 'a.py' },
        ],
        resolvedBy: 'python-path',
        confidence: 0.5,
      },
      {
        refId: 's2',
        status: 'unresolved',
        resolvedBy: 'python-path',
        confidence: 0,
        reason: 'receiver-unknown',
      },
    ]);
  });
});

// BASES through baseAnswer in another file: a from-import (rule 3), `b.Base` and `bb.Base` (decision
// 278 through `import b` and the aliased `import b as bb`), a package `__init__` re-export (decision
// 130: the target is pkg/impl.py's Impl). C1 and C5 ask the same base question.
describe('BASES: a base resolved in another file, through each import form', () => {
  table(`
b.py
  class Base | def m(self)
pkg/__init__.py
  from .impl import Impl
pkg/impl.py
  class Impl | def m(self)
a.py
  from b import Base
  import b
  import b as bb
  from pkg import Impl
  class C1(Base) | def run(self)
  class C2(b.Base) | def run(self)
  class C3(Impl) | def run(self)
  class C4(bb.Base) | def run(self)
  class C5(Base) | def run(self)
---
  a.py C1.run self.m => resolved b.py Base.m 0.8
  a.py C2.run self.m => resolved b.py Base.m 0.8
  a.py C3.run self.m => resolved pkg/impl.py Impl.m 0.8
  a.py C4.run self.m => resolved b.py Base.m 0.8
  a.py C5.run self.m => resolved b.py Base.m 0.8
`);
});

// KNOWN nodes, OBJECT and TYPE (typing, typing_extensions and abc not found). AS: `abc.ABC[...]` is
// OPAQUE and AS's own base, so it is AFTER AS in L(ASK) too (decision 482). AMB's base is ABCMETA, whose
// linearization holds TYPE; `abc.ABCMeta[...]` is OPAQUE. `object[...]` and `type[...]` are `builtin`
// OPAQUE, not OBJECT or TYPE; `typing.NamedTuple` is a STDLIB name no KNOWN node has. L(GX) =
// [GX, GENERIC, GB, OBJECT]: GENERIC's set holds `__class_getitem__` before GB's def.
describe('KNOWN nodes, OBJECT, TYPE and builtin OPAQUE bases', () => {
  table(`
builtins: object type Exception
a.py
  from typing import Generic
  from typing import Protocol
  from typing_extensions import Protocol as TP
  import abc
  import typing as t
  class O(object) | def m(self)
  class OK(O) | def run(self)
  class G(Generic[]) | def m(self)
  class GK(G) | def run(self)
  class P(Protocol) | def m(self)
  class PK(P) | def run(self)
  class A(abc.ABC) | def m(self)
  class AK(A) | def run(self)
  class T(TP) | def m(self)
  class TK(T) | def run(self)
  class B0 | def m(self)
  class CK(abc.ABC, B0) | def run(self)
  class GB | def __class_getitem__(cls)
  class GX(t.Generic[], GB) | def run(self)
  class Meta(type) | def m(cls) | def run(cls)
  class AMB(abc.ABCMeta) | def m(cls) | def run(cls)
  class AMS(abc.ABCMeta[]) | def m(cls) | def run(cls)
  class AS(abc.ABC[]) | def m(self) | def run(self)
  class ASK(AS) | def run(self)
  class OS(object[]) | def m(self)
  class OSK(OS) | def run(self)
  class TS(type[]) | def m(cls) | def run(cls)
  class E(Exception) | def m(self) | def run(self)
  class NT(t.NamedTuple) | def m(self)
  class NTK(NT) | def run(self)
  class QB | def q(self)
  class ASQ(AS, QB) | def run(self)
  class OSQ(OS, QB) | def run(self)
  class NTQ(NT, QB) | def run(self)
---
  a.py OK.run self.m => resolved a.py O.m 0.8
  a.py GK.run self.m => resolved a.py G.m 0.8
  a.py PK.run self.m => resolved a.py P.m 0.8
  a.py AK.run self.m => resolved a.py A.m 0.8
  a.py TK.run self.m => resolved a.py T.m 0.8
  a.py CK.run self.m => resolved a.py B0.m 0.8
  a.py GX.run self.__class_getitem__ => refused
  a.py Meta.run cls.m => refused
  a.py AMB.run cls.m => refused
  a.py AMS.run cls.m => resolved a.py AMS.m 0.8
  a.py AS.run self.m => resolved a.py AS.m 0.8
  a.py ASK.run self.m => resolved a.py AS.m 0.8
  a.py OSK.run self.m => resolved a.py OS.m 0.8
  a.py TS.run cls.m => resolved a.py TS.m 0.8
  a.py E.run self.m => resolved a.py E.m 0.8
  a.py NTK.run self.m => resolved a.py NT.m 0.8
  a.py ASQ.run self.q => refused
  a.py OSQ.run self.q => refused
  a.py NTQ.run self.q => refused
`);
});

// ALLOWED, each decorator on the definer in b.py (PLAIN; abc, typing, typing_extensions not found from
// it): k1..k7 allowed, r1..r12 not. lib/d.py finds lib/typing.py (its own directory, not a package, is
// searched last), so its `final` is no STDLIB name.
describe('ALLOWED: the decorators of the deciding binding (allowlist A), read through its file', () => {
  table(`
b.py
  from abc import abstractmethod
  from typing import override as ov
  import typing_extensions
  import abc as a
  from typing import final
  from typing import no_type_check
  from .typing import final as rf
  from mylib import final as mf
  from abc import abstractmethod as am2
  def am2
  class Base
    def k1 @staticmethod
    def k2 @classmethod
    def k3 @abstractmethod
    def k4 @ov
    def k5 @typing_extensions.final
    def k6 @a.abstractclassmethod
    def k7 @final @typing_extensions.override
    def r1 @property
    def r2 @no_type_check
    def r3 @final()
    def r4 @?
    def r5 @abc.abstractmethod
    def r6 @x.y.z
    def r7 @typing_extensions
    def r8 @final.x
    def r9 @rf
    def r10 @mf
    def r11 @am2
    def r12 @classmethod @property
lib/typing.py
lib/d.py
  from typing import final
  class LBase | def m @final
a.py
  from b import Base
  from lib.d import LBase
  class C(Base) | def run(self)
  class C2(LBase) | def run(self)
---
  a.py C.run self.k1 => resolved b.py Base.k1 0.8
  a.py C.run self.k2 => resolved b.py Base.k2 0.8
  a.py C.run self.k3 => resolved b.py Base.k3 0.8
  a.py C.run self.k4 => resolved b.py Base.k4 0.8
  a.py C.run self.k5 => resolved b.py Base.k5 0.8
  a.py C.run self.k6 => resolved b.py Base.k6 0.8
  a.py C.run self.k7 => resolved b.py Base.k7 0.8
  a.py C.run self.r1 => refused
  a.py C.run self.r2 => refused
  a.py C.run self.r3 => refused
  a.py C.run self.r4 => refused
  a.py C.run self.r5 => refused
  a.py C.run self.r6 => refused
  a.py C.run self.r7 => refused
  a.py C.run self.r8 => refused
  a.py C.run self.r9 => refused
  a.py C.run self.r10 => refused
  a.py C.run self.r11 => refused
  a.py C.run self.r12 => refused
  a.py C2.run self.m => refused
`);
});

// Allowlist B (BMO-256, controller decision 482): contextmanager and asynccontextmanager,
// functools.cache and lru_cache, bare; lru_cache alone also called. Each gives an object that binds the
// receiver and calls the def. b.py never imports contextlib as a module (r6); mylib's and the
// workspace's own functools.py (lib/functools.py, found from lib/e.py's directory) are not the
// STDLIB's.
describe('ALLOWED: allowlist B, the decorators that wrap the def and call it', () => {
  table(`
b.py
  from contextlib import contextmanager
  from contextlib import asynccontextmanager as acm
  import functools
  from functools import lru_cache
  from functools import cache
  from mylib import cache as mycache
  from .functools import lru_cache as rl
  class Base
    def k1 @contextmanager
    def k2 @acm
    def k3 @functools.cache
    def k4 @functools.lru_cache
    def k5 @lru_cache()
    def k6 @functools.lru_cache()
    def k7 @classmethod @cache
    def r1 @contextmanager()
    def r2 @cache()
    def r3 @functools.cached_property
    def r4 @functools.wraps()
    def r5 @functools.partial
    def r6 @contextlib.contextmanager
    def r7 @mycache
    def r8 @classmethod()
    def r9 @lru_cache() @property
    def r10 @rl()
    def r11 @acm()
    def r12 @lru_cache.cache_clear()
lib/functools.py
lib/e.py
  from functools import cache
  class LBase | def m @cache
a.py
  from b import Base
  from lib.e import LBase
  class C(Base) | def run(self)
  class C2(LBase) | def run(self)
---
  a.py C.run self.k1 => resolved b.py Base.k1 0.8
  a.py C.run self.k2 => resolved b.py Base.k2 0.8
  a.py C.run self.k3 => resolved b.py Base.k3 0.8
  a.py C.run self.k4 => resolved b.py Base.k4 0.8
  a.py C.run self.k5 => resolved b.py Base.k5 0.8
  a.py C.run self.k6 => resolved b.py Base.k6 0.8
  a.py C.run self.k7 => resolved b.py Base.k7 0.8
  a.py C.run self.r1 => refused
  a.py C.run self.r2 => refused
  a.py C.run self.r3 => refused
  a.py C.run self.r4 => refused
  a.py C.run self.r5 => refused
  a.py C.run self.r6 => refused
  a.py C.run self.r7 => refused
  a.py C.run self.r8 => refused
  a.py C.run self.r9 => refused
  a.py C.run self.r10 => refused
  a.py C.run self.r11 => refused
  a.py C.run self.r12 => refused
  a.py C2.run self.m => refused
`);
});

// METACLASS (BMO-256, controller decision 482), each K's own metaclass read from the workspace. NO
// EFFECT: Plain (an unrelated member), PlainA (through abc.ABCMeta), b.py's Far. OPEN: a class of its
// linearization that may put another m in the class (__new__, __init__, __prepare__ of any kind,
// dynamicWrites) or on its instances (__call__), an inherited one too. REFUSING: mro, __getattribute__,
// the name itself (K9's q is another name; K20's and _K20's `__p` are both `_K20__p`), a write of it, a
// dynamic body, an unreadable base, no TYPE, a metaclass with a metaclass, a subscripted one, a name
// bound by something else (`~`, boundLocally), a class whose container is not the module. REFUSING wins
// over OPEN wherever each is in the linearization (R14). N7 defines m itself, below an OPEN one. O4K
// only MAY DERIVE from O4: any metaclass but a PLAIN one is a reason. Mangled by its own class,
// Names2's `__p` is `_Names2__p`, not K19's. `class Sub(K)` takes its base's metaclass.
describe('METACLASS: a workspace metaclass that has no effect, may have one, or refuses', () => {
  table(`
builtins: type
b.py
  class Far(type) | def register(cls)
a.py
  from abc import ABCMeta
  import abc
  from b import Far
  import b
  import ext
  class Plain(type) | def register(cls)
  class PlainA(ABCMeta) | def register(cls)
  class New(type) | def __new__(mcs)
  class Init(type) | def __init__(cls)
  class Prep(type) | def __prepare__(mcs)
  class InitA(type) | assign __init__
  class Call(type) | def __call__(cls)
  class DynM(type) dynW
  class New2(New)
  class Mro(type) | def mro(cls)
  class Gab(type) | def __getattribute__(cls)
  class Names(type) | def m(cls)
  class Names1(Names)
  class Names2(type) | def __p(cls)
  class Writes(type) writes=m
  class DynB(type) dynB
  class Ext(ext.M)
  class ExtT(type, ext.M)
  class NotType
  class MM(type) meta=Plain
  class NewNames(Names) | def __new__(mcs)
  class _K20(type) | def __p(cls)
  class Mro2(Mro)
  class Gab2(Gab)
  class Writes2(Writes)
  class DynB2(DynB)
  class MM2(MM)
  class K1 meta=Plain | def m(self) | def run(self)
  class K2 meta=PlainA | def m(self) | def run(self)
  class K3 meta=Far | def m(self) | def run(self)
  class K4 meta=b.Far | def m(self) | def run(self)
  class N1 meta=New | def m(self) | def run(self)
  class N2 meta=Init | def m(self) | def run(self)
  class N3 meta=Prep | def m(self) | def run(self)
  class N4 meta=InitA | def m(self) | def run(self)
  class N5 meta=DynM | def m(self) | def run(self)
  class N6 meta=New2 | def m(self) | def run(self)
  class R1 meta=Mro | def m(self) | def run(self)
  class R2 meta=Gab | def m(self) | def run(self)
  class R3 meta=Names | def m(self) | def q(self) | def run(self)
  class R4 meta=Names1 | def m(self) | def run(self)
  class R5 meta=Writes | def m(self) | def q(self) | def run(self)
  class R6 meta=DynB | def m(self) | def run(self)
  class R7 meta=Ext | def m(self) | def run(self)
  class R8 meta=ExtT | def m(self) | def run(self)
  class R9 meta=NotType | def m(self) | def run(self)
  class R10 meta=MM | def m(self) | def run(self)
  class R11 meta=Plain[] | def m(self) | def run(self)
  class R12 meta=ext.Meta | def m(self) | def run(self)
  class R13 in-class meta=Plain | def m(self) | def run(self)
  class R14 meta=NewNames | def m(self) | def run(self)
  class R15 meta=~b.Far | def m(self) | def run(self)
  class R16 meta=Mro2 | def m(self) | def run(self)
  class R17 meta=Gab2 | def m(self) | def run(self)
  class R18 meta=Writes2 | def m(self) | def run(self)
  class R19 meta=DynB2 | def m(self) | def run(self)
  class R20 meta=MM2 | def m(self) | def run(self)
  class R21 meta=~abc.ABCMeta | def m(self) | def run(self)
  class N7(N1) | def m(self) | def run(self)
  class N8 meta=Call | def m(self) | def run(self)
  class K19 meta=Names2 | def __p(self) | def run(self)
  class K20 meta=_K20 | def __p(self) | def run(self)
  class SubK(K1) | def go(self)
  class SubN(N1) | def go(self)
  class SubR(R1) | def go(self)
  class O1 | def m(self) | def run(self)
  class O1K(O1) meta=Plain
  class O2 | def m(self) | def run(self)
  class O2K(O2) meta=New
  class O3 | def m(self) | def run(self)
  class O3K(O3) in-function meta=Plain
  class O4 | def m(self) | def run(self)
  class O4K(ext.O4) meta=Plain
---
  a.py K1.run self.m => resolved a.py K1.m 0.8
  a.py K2.run self.m => resolved a.py K2.m 0.8
  a.py K3.run self.m => resolved a.py K3.m 0.8
  a.py K4.run self.m => resolved a.py K4.m 0.8
  a.py N1.run self.m => ambiguous a.py N1.m | a.py N7.m
  a.py N2.run self.m => ambiguous a.py N2.m
  a.py N3.run self.m => ambiguous a.py N3.m
  a.py N4.run self.m => ambiguous a.py N4.m
  a.py N5.run self.m => ambiguous a.py N5.m
  a.py N6.run self.m => ambiguous a.py N6.m
  a.py R1.run self.m => refused
  a.py R2.run self.m => refused
  a.py R3.run self.m => refused
  a.py R3.run self.q => resolved a.py R3.q 0.8
  a.py R4.run self.m => refused
  a.py R5.run self.m => refused
  a.py R5.run self.q => resolved a.py R5.q 0.8
  a.py R6.run self.m => refused
  a.py R7.run self.m => refused
  a.py R8.run self.m => refused
  a.py R9.run self.m => refused
  a.py R10.run self.m => refused
  a.py R11.run self.m => refused
  a.py R12.run self.m => refused
  a.py R13.run self.m => refused
  a.py R14.run self.m => refused
  a.py R15.run self.m => refused
  a.py R16.run self.m => refused
  a.py R17.run self.m => refused
  a.py R18.run self.m => refused
  a.py R19.run self.m => refused
  a.py R20.run self.m => refused
  a.py R21.run self.m => refused
  a.py N7.run self.m => ambiguous a.py N7.m
  a.py N8.run self.m => ambiguous a.py N8.m
  a.py K20.run self.__p => refused
  a.py K19.run self.__p => resolved a.py K19.__p 0.9
  a.py SubK.go self.m => resolved a.py K1.m 0.8
  a.py SubN.go self.m => ambiguous a.py N1.m
  a.py SubR.go self.m => refused
  a.py O1.run self.m => resolved a.py O1.m 0.8
  a.py O2.run self.m => ambiguous a.py O2.m
  a.py O3.run self.m => ambiguous a.py O3.m
  a.py O4.run self.m => ambiguous a.py O4.m
`);
});

// dynamicWrites (BMO-256, controller decision 482, 437 Q1): an attribute the source does not name may
// hide the method, so the definer is OPEN: the same target, ambiguous, wherever in L the write is (D2's
// base, after the definer; D3 itself, before it). A named write of m, a dynamic body, a definer that is
// no plain def and no definer at all still refuse. In the OVERRIDE CHECK an OPEN subclass is a reason.
describe('LOOKUP: dynamicWrites gives ambiguous, never a refusal of its own', () => {
  table(`
a.py
  class D1 dynW | def m(self) | def __p(self) | def run(self)
  class B2 dynW
  class D2(B2) | def m(self) | def run(self)
  class B3 | def m(self)
  class D3(B3) dynW | def run(self)
  class D4 dynW writes=m | def m(self) | def q(self) | def run(self)
  class D5 dynW | def run(self)
  class D6 dynW dynB | def m(self) | def run(self)
  class D7 dynW | def m(self) @property | def run(self)
  class B8 writes=m
  class D8(B8) dynW | def m(self) | def run(self)
  class D9 | def m(self) | def run(self)
  class S9(D9) dynW
---
  a.py D1.run self.m => ambiguous a.py D1.m
  a.py D1.run self.__p => ambiguous a.py D1.__p
  a.py D2.run self.m => ambiguous a.py D2.m
  a.py D3.run self.m => ambiguous a.py B3.m
  a.py D4.run self.m => refused
  a.py D4.run self.q => ambiguous a.py D4.q
  a.py D5.run self.m => refused
  a.py D6.run self.m => refused
  a.py D7.run self.m => refused
  a.py D8.run self.m => refused
  a.py D9.run self.m => ambiguous a.py D9.m
`);
});

// TAKES SUBSCRIPTS (BMO-256, controller decision 482): `G[T]` as a base is G itself when typing.Generic's
// __class_getitem__ is certain to answer. Not: NG (no GENERIC), CG and CA (their own; CB's comes after
// GENERIC), XF, XG and YG (an unreadable base, whose metaclass may answer), MG and MGS (a metaclass that
// is not PLAIN, an inherited one too), Cyc (no linearization), Cs (each other's subscripted base: it must
// end). TG is a metaclass: read as itself, so TYPE refuses `cls.own`. A `Generic[]` before a later
// subscripted base is no base (CPython 3.12: `class GS(Generic[T], GF[T])` has the one base GF), so GS's
// linearization is [GS, GF, GENERIC, OBJECT], and PG's, before `Protocol[]`, [PG, PROTOCOL, GENERIC,
// OBJECT].
describe('BASES: a subscripted workspace base', () => {
  table(`
builtins: type
a.py
  from typing import Generic
  from typing import Protocol
  import abc
  import ext
  class Meta(type)
  class G(Generic[]) | def m(self)
  class GK(G[]) | def run(self)
  class G2(G[])
  class G2K(G2[]) | def run(self)
  class P(Protocol[]) | def m(self)
  class PK(P[]) | def run(self)
  class AG(Generic[], abc.ABC) meta=abc.ABCMeta | def m(self)
  class AGK(AG[]) | def run(self)
  class YG(Generic[], ext.B) | def m(self)
  class YGK(YG[]) | def run(self)
  class YH(Generic[], ext.B[]) | def m(self)
  class YHK(YH[]) | def run(self)
  class GF(Generic[]) | def m(self) | def run(self)
  class GS(Generic[], GF[]) | def own(self) | def go(self)
  class PG(Generic[], Protocol[]) | def own(self) | def go(self)
  class CB | def m(self) | def __class_getitem__(cls)
  class GCB(Generic[], CB)
  class GCBK(GCB[]) | def run(self)
  class TG(type, Generic[]) | def m(cls)
  class TGK(TG[]) | def own(cls) | def run(cls)
  class NG | def m(self)
  class NGK(NG[]) | def run(self)
  class CG(Generic[]) | def m(self) | def __class_getitem__(cls)
  class CGK(CG[]) | def run(self)
  class CA(Generic[]) | def m(self) | assign __class_getitem__
  class CA2(CA)
  class CAK(CA2[]) | def run(self)
  class XF(ext.B, Generic[]) | def m(self)
  class XFK(XF[]) | def run(self)
  class XG(G, ext.B)
  class XGK(XG[]) | def run(self)
  class MG(Generic[]) meta=Meta | def m(self)
  class MGK(MG[]) | def run(self)
  class MGP(MG) | def run(self)
  class MGS(MG)
  class MGSK(MGS[]) | def run(self)
  class Cyc(Cyc2) | def m(self)
  class Cyc2(Cyc)
  class CycK(Cyc[]) | def run(self)
  class Cs(Cs2[]) | def run(self)
  class Cs2(Cs[]) | def m(self)
  class S0(Generic[]) | def m(self) | def run(self)
  class S1(S0[]) | def m(self)
  class S2(Generic[]) | def m(self) | def run(self)
  class S3(S2[])
---
  a.py GK.run self.m => resolved a.py G.m 0.8
  a.py G2K.run self.m => resolved a.py G.m 0.8
  a.py PK.run self.m => resolved a.py P.m 0.8
  a.py AGK.run self.m => resolved a.py AG.m 0.8
  a.py YGK.run self.m => refused
  a.py YHK.run self.m => refused
  a.py GS.go self.own => resolved a.py GS.own 0.8
  a.py GS.go self.m => resolved a.py GF.m 0.8
  a.py PG.go self.own => resolved a.py PG.own 0.8
  a.py GF.run self.m => resolved a.py GF.m 0.8
  a.py GCBK.run self.m => resolved a.py CB.m 0.8
  a.py MGSK.run self.m => refused
  a.py TGK.run cls.own => refused
  a.py NGK.run self.m => refused
  a.py CGK.run self.m => refused
  a.py CAK.run self.m => refused
  a.py XFK.run self.m => refused
  a.py XGK.run self.m => refused
  a.py MGK.run self.m => refused
  a.py MGP.run self.m => resolved a.py MG.m 0.8
  a.py CycK.run self.m => refused
  a.py Cs.run self.m => refused
  a.py S0.run self.m => ambiguous a.py S0.m | a.py S1.m
  a.py S2.run self.m => resolved a.py S2.m 0.8
`);
});

// AFTER (BMO-256, controller decision 482; owner decision 432: "never a target when an unknown class
// could precede the definer"). Resolved: the unreadable class is a base of the definer (A1), follows it
// in a bases list of the site's class (A2), of another class of L (A3's E, A4's S2), or is a base of a
// class that follows it (A5), follows a KNOWN node that follows it (A6), or follows the definer's own
// base in another list (A7). Refused: it comes first (B1), or it follows only a SUBCLASS of the
// definer, so it may itself derive from Base and define m (B2; CPython's order would be Mid, T, Base);
// one shown after does not excuse one that is not (B3). B5: X is after DY, yet were X a subclass of Y,
// CPython's order would be BX, R1, R2, DY: another class that binds the name must be AFTER the definer
// too. B9: the same of a KNOWN one (GENERIC's __init_subclass__), but OBJECT ends every order (OI). A
// `builtin` class counts the same: Final's real order is LoudError, Loud, AppError, ValueError, Codes
// (round three; run in CPython), KE's has Exception, which has an add_note of its own, before MidN
// (controller decision 484), KM's after it. Generic[T]: GQ's and GQ2's T may be a typing alias, so
// CPython may leave Generic out and put T before GD (B4, B8, and B10 with a class between); Exception
// and list[T] are none (B11, Both, whose real order is G1, Items, Generic, B1). O2: a subclass whose
// own lookup refuses so is a reason; O1's is not.
describe('LOOKUP: an unreadable class refuses only where it may precede the definer', () => {
  table(`
builtins: Exception ValueError list
a.py
  from typing import Generic
  import ext
  class Base | def m(self)
  class D(ext.T) | def m(self)
  class Mid(Base)
  class E(Base, ext.T)
  class S1(Base)
  class S2(Base, ext.T)
  class F(ext.T)
  class MidU(Base, ext.U)
  class A1(D) | def run(self)
  class A2(Base, ext.T) | def run(self)
  class A3(E) | def run(self)
  class A4(S1, S2) | def run(self)
  class A5(Base, F) | def run(self)
  class A6(Base, Generic[], ext.T) | def run(self)
  class DB0
  class DB1(DB0) | def m(self)
  class FB(DB0, ext.T)
  class A7(FB, DB1) | def run(self)
  class B1(ext.T, Base) | def run(self)
  class B2(Mid, ext.T) | def run(self)
  class B3(MidU, ext.T) | def run(self)
  class GD(Generic[]) | def m(self)
  class GQ(Generic[], ext.T[])
  class B4(GQ, GD) | def run(self)
  class Y
  class XW(ext.X)
  class R1(Y)
  class R2 | def m(self)
  class DY(Y) | def m(self)
  class BX(R1, R2, XW)
  class B5(BX, DY, XW) | def run(self)
  class B6(Mid, Exception) | def run(self)
  class B7(Mid, Exception, ext.T) | def run(self)
  class AE(Exception)
  class HE(AE) | def m(self)
  class Cat(HE)
  class CE(AE) | def m(self)
  class TE(CE)
  class H1(Cat, TE) | def run(self)
  class AX(ext.E)
  class HX(AX) | def m(self)
  class CatX(HX)
  class CX(AX) | def m(self)
  class TX(CX)
  class H2(CatX, TX) | def run(self)
  class KD | def __init_subclass__(cls)
  class KD1(KD)
  class KO(KD, ext.T)
  class KG(Generic[])
  class B9(KD1, KO, KG) | def run(cls)
  class OD(ext.T) | def __init__(self)
  class OZ(OD)
  class W1
  class OI(OZ, W1) | def run(self)
  class Loud
  class AppError(ValueError) | def m(self)
  class LoudError(Loud, AppError)
  class Codes | def m(self)
  class Final(LoudError, Codes) | def run(self)
  class RR | def m(self)
  class UR(RR)
  class PE(Exception)
  class QV(ValueError) | def m(self)
  class XPQ(PE, QV)
  class ZU(UR, PE, RR)
  class YXZ(XPQ, ZU) | def run(self)
  class MidN | def add_note(self)
  class KE(Exception, MidN) | def run(self)
  class KM(MidN, Exception) | def run(self)
  class GQ2(Generic[], ext.T)
  class B8(GQ2, GD) | def run(self)
  class Pl
  class GN(Generic[], Pl, ext.T[])
  class B10(GN, GD) | def run(self)
  class GI(Generic[], Exception)
  class B11(GI, GD) | def run(self)
  class BB | def m(self)
  class G1(Generic[], BB)
  class Items(Generic[], list[]) | def m(self)
  class Both(G1, Items) | def run(self)
  class O1 | def m(self) | def run(self)
  class O1K(O1, ext.T)
  class O2 | def m(self) | def run(self)
  class O2M(O2)
  class O2K(O2M, ext.T)
---
  a.py A1.run self.m => resolved a.py D.m 0.8
  a.py A2.run self.m => resolved a.py Base.m 0.8
  a.py A3.run self.m => resolved a.py Base.m 0.8
  a.py A4.run self.m => resolved a.py Base.m 0.8
  a.py A5.run self.m => resolved a.py Base.m 0.8
  a.py A6.run self.m => resolved a.py Base.m 0.8
  a.py A7.run self.m => resolved a.py DB1.m 0.8
  a.py B1.run self.m => refused
  a.py B2.run self.m => refused
  a.py B3.run self.m => refused
  a.py B4.run self.m => refused
  a.py B5.run self.m => refused
  a.py B6.run self.m => refused
  a.py B7.run self.m => refused
  a.py H1.run self.m => refused
  a.py H2.run self.m => refused
  a.py B9.run cls.__init_subclass__ => refused
  a.py OI.run self.__init__ => resolved a.py OD.__init__ 0.8
  a.py Final.run self.m => refused
  a.py YXZ.run self.m => refused
  a.py KE.run self.add_note => refused
  a.py KM.run self.add_note => resolved a.py MidN.add_note 0.8
  a.py B8.run self.m => refused
  a.py B10.run self.m => refused
  a.py B11.run self.m => resolved a.py GD.m 0.8
  a.py Both.run self.m => resolved a.py Items.m 0.8
  a.py O1.run self.m => resolved a.py O1.m 0.8
  a.py O2.run self.m => ambiguous a.py O2.m
`);
});

// The host's FIND reads the importing file's own package first (python-path.ts, decision 482): a base
// imported by the package's own name from a package under no root, and from a root that is a package
// (rootPath /ws).
describe('BASES: a base imported through the own package', () => {
  table(`
libs/pkg/__init__.py
libs/pkg/b.py
  class Base | def m(self)
libs/pkg/a.py
  from pkg.b import Base
  class C(Base) | def run(self)
---
  libs/pkg/a.py C.run self.m => resolved libs/pkg/b.py Base.m 0.8
`);
  table(`
__init__.py
b.py
  class Base | def m(self)
sub/__init__.py
sub/a.py
  from ws.b import Base
  class C(Base) | def run(self)
---
  sub/a.py C.run self.m => resolved b.py Base.m 0.8
`);
});

// LOOKUP's metaclass refusals; no `type` SYMBOL here, so Meta's own base is unreadable and Meta
// REFUSING. Plugin is named in User's `metaclass=`; Registry through its alias R (b.py's renamed
// import, NAMES). N's candidates Odd (metaclass Meta, not ending N) and Odd2 (no parts) do not refuse
// LOOKUP(N), but Odd DERIVES from N and its own LOOKUP refuses: ambiguous.
describe('LOOKUP: metaclasses', () => {
  table(`
a.py
  from abc import ABCMeta
  import abc
  class M1 meta=ABCMeta | def m(self) | def run(self)
  class M2 meta=abc.ABCMeta | def m(self) | def run(self)
  class M3 meta=type | def m(self) | def run(self)
  class Meta(type)
  class M4 meta=Meta | def m(self) | def run(self)
  class M5 meta=? | def m(self) | def run(self)
  class Plugin | def m(self) | def run(self)
  class User meta=Plugin
  class Registry | def m(self) | def run(self)
  class N | def m(self) | def run(self)
  class Odd(N) meta=Meta
  class Odd2(N) meta=?
b.py
  from a import Registry as R
  rename Registry R
  class U2 meta=R
---
  a.py M1.run self.m => resolved a.py M1.m 0.8
  a.py M2.run self.m => resolved a.py M2.m 0.8
  a.py M3.run self.m => resolved a.py M3.m 0.8
  a.py M4.run self.m => refused
  a.py M5.run self.m => refused
  a.py Plugin.run self.m => refused
  a.py Registry.run self.m => refused
  a.py N.run self.m => ambiguous a.py N.m
`);
});

// LOOKUP's flags hold for EVERY WORKSPACE node of L, after the definer too: each Ci defines m, the flag
// sits on its base. dynamicWrites makes the definer OPEN (decision 482); the others refuse.
describe('LOOKUP: a flag on a base after the definer counts', () => {
  table(`
a.py
  class Meta(type)
  class B1 dynW
  class C1(B1) | def m(self) | def run(self)
  class B2 dynB
  class C2(B2) | def m(self) | def run(self)
  class B3 | assign __getattribute__
  class C3(B3) | def m(self) | def run(self)
  class B4 writes=m
  class C4(B4) | def m(self) | def run(self)
  class B5 meta=Meta
  class C5(B5) | def m(self) | def run(self)
  class B6
  class C6(B6) | def m(self) | def run(self)
  class User meta=B6
---
  a.py C1.run self.m => ambiguous a.py C1.m
  a.py C2.run self.m => refused
  a.py C3.run self.m => refused
  a.py C4.run self.m => refused
  a.py C5.run self.m => refused
  a.py C6.run self.m => refused
`);
});

// MANGLE: K's A is `_K__m`, _K's `__m` mangles to `_K__m` (leading `_` stripped). `_` strips to empty,
// so A = m. W's write of `__m` is `_W__m` = A; WB's is `_WB__m`, not CW's A. Pre's `_Priv__m` is not
// mangled again. S1 DERIVES from S0 and its LOOKUP refuses (`__getattribute__`): the OVERRIDE CHECK
// runs for a mangled name too.
describe('MANGLE', () => {
  table(`
a.py
  class _K | def __m(self)
  class K(_K) | def run(self)
  class _ | def __m(self) | def run(self)
  class W writes=__m | def __m(self) | def run(self)
  class WB writes=__m
  class CW(WB) | def __m(self) | def run(self)
  class Pre | def _Priv__m(self)
  class _Priv(Pre) | def run(self)
  class Dn | def __call__(self) | def run(self)
  class MB | def __m(self)
  class MC(MB) | def run(self)
  class S0 | def __m(self) | def run(self)
  class S1(S0) | def __getattribute__(self)
---
  a.py K.run self.__m => resolved a.py _K.__m 0.8
  a.py _.run self.__m => resolved a.py _.__m 0.8
  a.py W.run self.__m => refused
  a.py CW.run self.__m => resolved a.py CW.__m 0.9
  a.py _Priv.run self.__m => resolved a.py Pre._Priv__m 0.8
  a.py Dn.run self.__call__ => resolved a.py Dn.__call__ 0.8
  a.py MC.run self.__m => refused
  a.py S0.run self.__m => ambiguous a.py S0.__m
`);
});

// BINDINGS: K is the last binding that is not conditional; none, a conditional one after it, or a
// kind other than def refuses; and RESOLVED needs `fqn` defined with a SYMBOL (INV-13).
describe('BINDINGS, and the fqn of the deciding binding', () => {
  table(`
a.py
  class C
    def run(self)
    def m1(self) ?
    def m1(self)
    def m2(self)
    def m2(self) ?
    def m3(self) ?
    assign m4
    annotation m5
    class m6
    del m7
    import m8
    def m9(self) -fqn
    def m10(self) ghost
---
  a.py C.run self.m1 => resolved a.py C.m1 0.8
  a.py C.run self.m2 => refused
  a.py C.run self.m3 => refused
  a.py C.run self.m4 => refused
  a.py C.run self.m5 => refused
  a.py C.run self.m6 => refused
  a.py C.run self.m7 => refused
  a.py C.run self.m8 => refused
  a.py C.run self.m9 => refused
  a.py C.run self.m10 => refused
`);
});

// OPAQUE bases: L(C1) = [C1, OPAQUE, Base, OBJECT] (OPAQUE before the definer); L(C2) = [C2, Base,
// OBJECT, OPAQUE], the OPAQUE after Base in C2's own bases list (decision 482); a subscripted workspace
// base; two entries of one typeFqn; no parts; boundLocally; a target whose file has no channel; Inner
// sits in a class (decision 458). Own's definer is Own itself, so its OPAQUE base does not refuse.
describe('BASES read OPAQUE', () => {
  table(`
b.py
  class Dup | def m(self)
  class Dup | def m(self)
c.py
  def Thing
a.py
  from b import Dup
  from c import Thing
  import ext
  class Base | def m(self)
  class C1(ext.Thing, Base) | def run(self)
  class C2(Base, ext.Thing) | def run(self)
  class C3(Base[]) | def run(self)
  class C4(Dup) | def run(self)
  class C5(?) | def run(self)
  class C6(~Base) | def run(self)
  class C7(Thing) | def run(self)
  class Own(ext.Thing) | def m(self) | def run(self)
  class Outer
  class Inner(Base) in-class | def run(self)
---
  a.py C1.run self.m => refused
  a.py C2.run self.m => resolved a.py Base.m 0.8
  a.py C3.run self.m => refused
  a.py C4.run self.m => refused
  a.py C5.run self.m => refused
  a.py C6.run self.m => refused
  a.py C7.run self.m => refused
  a.py Own.run self.m => resolved a.py Own.m 0.8
  a.py Inner.run self.m => refused
`);
});

// LINEARIZATION: P = (X, Y) and Q = (Y, X) leave Z's merge no good head; Cy1 and Cy2 are a cycle.
describe('LINEARIZATION: none for an inconsistent order or a cycle', () => {
  table(`
a.py
  class X
  class Y
  class P(X, Y)
  class Q(Y, X)
  class Z(P, Q) | def m(self) | def run(self)
  class Cy1(Cy2) | def m(self) | def run(self)
  class Cy2(Cy1)
---
  a.py Z.run self.m => refused
  a.py Cy1.run self.m => refused
`);
});

// The OVERRIDE CHECK, one hierarchy per row (names unique, so the candidates of one never reach
// another). DERIVES: S1, F1 (b.py), the diamond T* (no override; TB is reached twice), GD (L(GD) gives
// GE), W1 (writes m), L2 (two levels down), KK (its OPAQUE base is AFTER K0: no reason, decision 482).
// RK derives from c.py's R0, not a.py's: skipped. MAY DERIVE (a non-builtin OPAQUE base ending with a
// name of NAMES(Y)): Handler and NS (the name guard through the rename N2) bind m; ML has another
// OPAQUE base; QL binds nothing; YX's only binding is in L(Y0) and XA's other nodes are ABC and OBJECT;
// VD sits below VL; X1..X5 write m, write dynamically, have a dynamic body, `__getattribute__`, a
// refused metaclass; ZX has no linearization. CC's base ends with its own name (C is skipped); GW's
// base reads as a `builtin` OPAQUE (not MAY DERIVE).
// BMO-266, the OVERRIDES: S1's, F1's, GE's (what LOOKUP(GD) gives, though GE does not derive from G0) and
// L2's m. W1 writes m: its LOOKUP refuses. Handler, NS and VD bind m, but no base of a class in a
// function is read, so their source NAMES nothing of P0, N0 or V0.
describe('OVERRIDE CHECK', () => {
  table(`
builtins: Warning
a.py
  import abc
  class Meta(type)
  class S0 | def m(self) | def run(self)
  class S1(S0) | def m(self)
  class F0 | def m(self) | def run(self)
  class R0 | def m(self) | def run(self)
  class T0 | def m(self) | def run(self)
  class TL(T0)
  class TR(T0)
  class TB(TL, TR)
  class G0 | def m(self) | def run(self)
  class GE | def m(self)
  class GD(GE, G0)
  class P0 | def m(self) | def run(self)
  class N0 | def m(self) | def run(self)
  class W0 | def m(self) | def run(self)
  class W1(W0) writes=m
  class L0 | def m(self) | def run(self)
  class L1(L0)
  class L2(L1) | def m(self)
  class M0 | def m(self) | def run(self)
  class Q0 | def m(self) | def run(self)
  class YB | def m(self)
  class Y0(YB) | def run(self)
  class YX(ext.Y0, YB)
  class K0 | def m(self) | def run(self)
  class KK(K0, ext.Thing)
  class V0 | def m(self) | def run(self)
  class U1 | def m(self) | def run(self)
  class X1(U1) in-function writes=m
  class U2 | def m(self) | def run(self)
  class X2(U2) in-function dynW
  class U3 | def m(self) | def run(self)
  class X3(U3) in-function dynB
  class U4 | def m(self) | def run(self)
  class X4(U4) in-function | assign __getattribute__
  class U5 | def m(self) | def run(self)
  class X5(U5) in-function meta=Meta
  class A0 | def m(self) | def run(self)
  class XA(ext.A0, abc.ABC)
  class Z0 | def m(self) | def run(self)
  class Zp(Zq)
  class Zq(Zp)
  class ZX(ext.Z0, Zp)
  class CC(ext.CC) | def m(self) | def run(self)
  class Warning | def m(self) | def run(self)
b.py
  from a import F0
  class F1(F0) | def m(self)
c.py
  class R0
d.py
  from c import R0
  class RK(R0) | def m(self)
e.py
  rename N0 N2
  class Handler(srv.P0) in-function | def m(self)
  class NS(N2) in-function | def m(self)
  class ML(M0, ?) in-function
  class QL(Q0) in-function
  class VL(V0) in-function
  class VD(VL) in-function | def m(self)
g.py
  class GW(Warning) | def m(self)
---
  a.py S0.run self.m => ambiguous a.py S0.m | a.py S1.m
  a.py F0.run self.m => ambiguous a.py F0.m | b.py F1.m
  a.py R0.run self.m => resolved a.py R0.m 0.8
  a.py T0.run self.m => resolved a.py T0.m 0.8
  a.py G0.run self.m => ambiguous a.py G0.m | a.py GE.m
  a.py P0.run self.m => ambiguous a.py P0.m
  a.py N0.run self.m => ambiguous a.py N0.m
  a.py W0.run self.m => ambiguous a.py W0.m
  a.py L0.run self.m => ambiguous a.py L0.m | a.py L2.m
  a.py M0.run self.m => ambiguous a.py M0.m
  a.py Q0.run self.m => resolved a.py Q0.m 0.8
  a.py Y0.run self.m => resolved a.py YB.m 0.8
  a.py K0.run self.m => resolved a.py K0.m 0.8
  a.py V0.run self.m => ambiguous a.py V0.m
  a.py U1.run self.m => ambiguous a.py U1.m
  a.py U2.run self.m => ambiguous a.py U2.m
  a.py U3.run self.m => ambiguous a.py U3.m
  a.py U4.run self.m => ambiguous a.py U4.m
  a.py U5.run self.m => ambiguous a.py U5.m
  a.py A0.run self.m => resolved a.py A0.m 0.8
  a.py Z0.run self.m => ambiguous a.py Z0.m
  a.py CC.run self.m => resolved a.py CC.m 0.8
  a.py Warning.run self.m => resolved a.py Warning.m 0.8
`);
});

// OVERRIDES (BMO-266, controller decision 510), every def that ends up in one set, found in another order
// than their fqns'. The walk goes on past every reason: aa.py's Torn is damaged (the first entry asked
// about: it names Base, but its m is nobody's, nor is UnderTorn's, whose base cannot be read), Prop's m is
// a property (no def), but Under, below Prop, has one. Same finds One's m: one candidate. Dyn's own LOOKUP
// is OPEN, and its def is known all the same. b.py's Mix finds Side's m, in a.py, though Side does not
// derive from Base. Ghost's m has no SYMBOL and Bare's no fqn (INV-13). n has its own set (Two's), o none.
// Mid's site reads downwards from Mid alone: Kid's m, not its siblings'.
describe('OVERRIDES: every def a subclass reaches is a candidate (BMO-266)', () => {
  table(`
aa.py
  from a import Base
  class Torn(Base) damaged | def m(self)
  class UnderTorn(Torn) | def m(self)
a.py
  class Base | def m(self) | def n(self) | def o(self) | def run(self)
  class Prop(Base) | def m(self) @property
  class One(Base) | def m(self)
  class Down(One) | def m(self)
  class Same(One)
  class Two(Base) | def n(self)
  class Deep(Two) | def m(self)
  class Under(Prop) | def m(self)
  class Dyn(Base) dynW | def m(self)
  class Side | def m(self)
  class Ghost(Base) | def m(self) ghost
  class Bare(Base) | def m(self) -fqn
  class Mid(Base) | def go(self)
  class Kid(Mid) | def m(self)
  class Alone | def m(self)
b.py
  from a import Base
  from a import Side
  class Far(Base) | def m(self)
  class Mix(Side, Base)
---
  a.py Base.run self.m => ambiguous a.py Base.m | a.py One.m | a.py Down.m | a.py Deep.m | a.py Under.m | a.py Dyn.m | a.py Side.m | a.py Kid.m | b.py Far.m
  a.py Base.run self.n => ambiguous a.py Base.n | a.py Two.n
  a.py Base.run self.o => ambiguous a.py Base.o
  a.py Mid.go self.m => ambiguous a.py Base.m | a.py Kid.m
`);
});

// A class that is never reached adds nothing: with no damaged entry, one override is the whole set, and
// a private name's set is found by its mangled name (K's `__p` mangles to `_K__p`, _K's own).
describe('OVERRIDES: by mangled name, and nothing from an unrelated class', () => {
  table(`
a.py
  class _K | def __p(self) | def run(self)
  class K(_K) | def __p(self)
  class J(_K) | def __p(self)
  class Other | def __p(self)
---
  a.py _K.run self.__p => ambiguous a.py _K.__p | a.py K.__p
`);
});

// The classes X NAMES (BMO-266; the 510f reading). Gen derives from a class nobody can read, so `Gen[...]`
// does not read as Gen (TAKES SUBSCRIPTS fails) and the classes below it only MAY DERIVE; but the source
// names Gen itself, so Int's m, Deep's (through Plain, which binds none) and b.py's (through a renamed
// import) are candidates. Not one: Like and Below only share Gen's last name with a base of `ext`; Local's
// base name is bound in a function; Inner sits in a function. Each of them binds m, and each is a reason,
// as the second workspace shows of Like alone. Via, which MAY DERIVE too, finds Helper's m before anything
// Gen's could hide (CPython: `Via().run()` runs Helper's).
describe('OVERRIDES: a class whose source names C with a subscript nobody can prove', () => {
  table(`
a.py
  import ext
  class Gen(ext.Model) | def m(self) | def run(self)
  class Int(Gen[]) | def m(self)
  class Plain(Gen[])
  class Deep(Plain) | def m(self)
  class Like(ext.Gen) | def m(self)
  class Below(Like) | def m(self)
  class Local(~Gen[]) | def m(self)
  class Inner(Gen[]) in-function | def m(self)
  class Helper | def m(self)
  class Via(Helper, Gen[])
b.py
  from a import Gen as G
  rename Gen G
  class Far(G[]) | def m(self)
---
  a.py Gen.run self.m => ambiguous a.py Gen.m | a.py Int.m | a.py Deep.m | a.py Helper.m | b.py Far.m
`);
  table(`
a.py
  import ext
  class Gen(ext.Model) | def m(self) | def run(self)
  class Like(ext.Gen) | def m(self)
---
  a.py Gen.run self.m => ambiguous a.py Gen.m
`);
  // Round two (test review, #1): what a class NAMES does not depend on the way the walk came to it. Both is
  // first reached from Like, which names nothing of Gen; its other base, Int, does.
  table(`
a.py
  import ext
  class Gen(ext.Model) | def m(self) | def run(self)
  class Like(ext.Gen)
  class Int(Gen[])
  class Both(Like, Int) | def m(self)
---
  a.py Gen.run self.m => ambiguous a.py Gen.m | a.py Both.m
`);
  // Found by sabotage: B is in Gen's own class order, after A. In every class Python makes from Gen, A's m
  // comes before B's (Y: CPython runs A's), and it refuses X ("Cannot create a consistent method
  // resolution order"). So neither says anything against A's m, and B's is never a candidate.
  table(`
a.py
  import ext
  class A | def m(self)
  class B | def m(self)
  class Gen(A, B, ext.Model) | def run(self)
  class X(B, Gen[])
  class Q(B)
  class Y(Q, Gen[])
---
  a.py Gen.run self.m => resolved a.py A.m 0.8
`);
  table(`
a.py
  import ext
  class A | def m(self)
  class B | def m(self)
  class Gen(A, B, ext.Model) | def run(self)
  class X(B, Gen[])
  class Z(Gen[]) | def m(self)
---
  a.py Gen.run self.m => ambiguous a.py A.m | a.py Z.m
`);
  // Round two (test review, #3): b.py's Gen is its own base (a NameError in CPython, so no object is of
  // it). It shares Gen's last name and binds m: a reason. What it NAMES is itself alone, and that ends.
  table(`
a.py
  import ext
  class Gen(ext.Model) | def m(self) | def run(self)
b.py
  class Gen(Gen[]) | def m(self)
---
  a.py Gen.run self.m => ambiguous a.py Gen.m
`);
});

// NAMES THROUGH A FILE'S IMPORTS and the host's builtin carrier: w.py's only import is a wildcard, so
// its base `object` carries `'wildcard'`; star.py's exact empty `__all__` lets the BUILTIN answer
// stand (OBJECT), star2.py has none (unresolved `wildcard`, and v.py is not PLAIN: OPAQUE). w.py is not
// PLAIN, so `classmethod` names no BUILTIN there.
describe('a file with a wildcard import', () => {
  table(`
builtins: object
star.py
  all
star2.py
w.py
  from star import *
  class C(object) | def m(self) | def run(self) | def make(cls) | def build(cls) @classmethod
  class K(C) | def run(self)
v.py
  from star2 import *
  class D(object) | def m(self)
  class Oth | def q(self)
  class DK(D, Oth) | def run(self)
---
  w.py K.run self.m => resolved w.py C.m 0.8
  w.py C.run self.m => resolved w.py C.m 0.8
  w.py C.make cls.build => refused
  v.py DK.run self.m => resolved v.py D.m 0.8
  v.py DK.run self.q => refused
`);
});

// A damaged entry is asked about for every name and a reason (C), never an OVERRIDE, whatever it binds
// (Bad's m, BMO-266); a site in a damaged class is out of
// scope (Broken); a base whose one entry is damaged reads OPAQUE (Kid).
describe('damaged entries', () => {
  table(`
b.py
  def m
c.py
  class Bad damaged | def m(self)
a.py
  import b
  from c import Bad
  class C | def m(self) | def run(self)
  class Broken damaged | def run(b)
  class Kid(Bad) | def run(self)
---
  a.py C.run self.m => ambiguous a.py C.m
  a.py Broken.run b.m => fn b.py m 0.8
  a.py Kid.run self.m => refused
`);
});
