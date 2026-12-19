// BMO-244 part 2b (owner decision 432 option B; controller decisions 432a-h, 437, 447, 457, 458):
// python-path's `self.m()` / `cls.m()` rule (PythonSelfRule) over real parsed files through
// PythonPathResolver, no checker. Expected values: the doc comments of PythonSelfHost and
// PythonSelfRule (packages/resolve/src/python-self.ts) and of PythonPathResolver (python-path.ts:
// imports, re-exports, the call and base rules, decision 278's dotted rule) applied by hand to the
// Python source below; never captured from running cpg. Each workspace's comment names the clause it
// exercises.
//
// Target fqns are makeSymbolFqn's local form (packages/model symbols.ts): `` `<file>`/ `` then one
// descriptor per lexical link, a class `<Name>#`, a function or method `<name>().`; so a method m of
// a module-level class C in a.py is `` `a.py`/C#m(). ``. A name-mangled method keeps its source name
// (`` `a.py`/C#__m(). ``): the fqn is the deciding binding's own (the member's METHOD SYMBOL), and
// MANGLE only decides which binding that is. Two defs of one name share one fqn (python-classes.ts).
import { createHash } from 'node:crypto';
import type { ExtractedFile, ExtractedFileSet } from '@cpg/extract';
import { createExtractor, sealExtractedFiles } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { createDefinitionLookup, PythonPathResolver } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { createCodeTier } from './code-tier';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
// One code tier (one ParseService) for the whole file.
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

async function extractAll(files: Readonly<Record<string, string>>): Promise<ExtractedFileSet> {
  const out: ExtractedFile[] = [];
  for (const [path, text] of Object.entries(files)) {
    const bytes = new TextEncoder().encode(text);
    const at = path.lastIndexOf('/');
    const walked = {
      path: wp(path),
      parent: wp(at === -1 ? '.' : path.slice(0, at)),
      language: 'python',
      sizeBytes: bytes.byteLength,
      revision_id: createHash('sha256').update(bytes).digest('hex'),
    };
    // oxlint-disable-next-line no-await-in-loop -- one file after the other, as the walk hands them
    const result = await tier.run(walked, bytes);
    if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code} ${result.message}`);
    out.push(result.file);
  }
  const sealed = sealExtractedFiles(out);
  if (sealed.kind !== 'ok') throw new Error('seal failed');
  return sealed.set;
}

/** Source lines joined, with the final newline. */
const py = (...lines: string[]): string => `${lines.join('\n')}\n`;

/**
 * Every `call` site of two or more name parts in the workspace, each file of the set through one
 * PythonPathResolver, one line per site, sorted: `<file>:<1-based row> <name parts joined by .>:
 * <status> <reason or -> <target fqn or -> <target filePath or -> <confidence>`. Comparing the whole
 * list makes a wrong extra answer fail too.
 */
async function answered(files: Readonly<Record<string, string>>) {
  const set = await extractAll(files);
  const resolver = new PythonPathResolver();
  await resolver.open({ rootPath: '/ws', definitions: createDefinitionLookup(set) });
  const lines: string[] = [];
  for (const [path, file] of set.files) {
    // oxlint-disable-next-line no-await-in-loop -- one batch per file, in set order
    const batch = await resolver.resolve(path, file.refSites);
    for (const r of batch.resolutions) {
      const site = file.refSites.find((s) => s.id === r.refId);
      if (site?.kind !== 'call' || site.nameParts.length < 2) continue;
      lines.push(
        `${path}:${String(site.position.row + 1)} ${site.nameParts.join('.')}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${r.target?.filePath ?? '-'} ${String(r.confidence)}`,
      );
    }
  }
  await resolver.close();
  return { set, lines: lines.toSorted() };
}

/** A REFUSED site, and every out-of-scope dotted call: python-path's own `receiver-unknown`. */
const refused = (site: string): string => `${site}: unresolved receiver-unknown - - 0`;

/** a.py's `self.<name>()` at `row`, resolved to b.py's Base#<name>() (the allowlist-A workspace). */
const onBase = (row: number, name: string): string =>
  `a.py:${String(row)} self.${name}: resolved - \`b.py\`/Base#${name}(). b.py 0.8`;

// ── RESOLVED ──

describe('RESOLVED: LOOKUP finds the definer and the OVERRIDE CHECK finds no reason', () => {
  // SITE + ANSWER: the definer is C itself (A = m, so 0.8); `cls.m()` in a @classmethod F, the
  // definer's @classmethod the BUILTIN (a.py is PLAIN: no import at all).
  it('own def in C, and cls.m() in a @classmethod', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class C:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):', // 5
        '        self.m()', // 6
        '',
        '    @classmethod',
        '    def make(cls):', // 9
        '        return cls.build()', // 10
        '',
        '    @classmethod',
        '    def build(cls):',
        '        return 1',
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:6 self.m: resolved - `a.py`/C#m(). a.py 0.8',
        'a.py:10 cls.build: resolved - `a.py`/C#build(). a.py 0.8',
      ].toSorted(),
    );
  });

  // BASES (a base resolved in the same file, rule 2) and the walk of L = [C, Base, OBJECT].
  it('inherited from a base in the same file', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class C(Base):', // 6
        '    def run(self):',
        '        self.m()', // 8
      ),
    });
    expect(lines).toEqual(['a.py:8 self.m: resolved - `a.py`/Base#m(). a.py 0.8']);
  });

  // BASES through host.baseAnswer in another file: `from b import Base` (rule 3, the import's
  // target), `import b` + `b.Base` (decision 278's dotted rule: module b.py, name Base in it), and a
  // package `__init__.py` re-export (decision 130: the target is the defining file pkg/impl.py).
  it('from a base in another file: a from-import, a whole-module import, a package re-export', async () => {
    const { lines } = await answered({
      'b.py': py('class Base:', '    def m(self):', '        return 1'),
      'pkg/__init__.py': py('from .impl import Shape'),
      'pkg/impl.py': py('class Shape:', '    def area(self):', '        return 0'),
      'a.py': py(
        'import b', // 1
        'from b import Base',
        'from pkg import Shape',
        '',
        '',
        'class C1(Base):', // 6
        '    def run(self):',
        '        self.m()', // 8
        '',
        '',
        'class C2(b.Base):', // 11
        '    def run(self):',
        '        self.m()', // 13
        '',
        '',
        'class C3(Shape):', // 16
        '    def run(self):',
        '        self.area()', // 18
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:8 self.m: resolved - `b.py`/Base#m(). b.py 0.8',
        'a.py:13 self.m: resolved - `b.py`/Base#m(). b.py 0.8',
        'a.py:18 self.area: resolved - `pkg/impl.py`/Shape#area(). pkg/impl.py 0.8',
      ].toSorted(),
    );
  });

  // LINEARIZATION is C3: L(C) = [C, B1, B2, Base, OBJECT], so B2's m is found before Base's (a
  // depth-first walk would give Base).
  it('C3 order, not depth-first: B1(Base), B2(Base), C(B1, B2), m in Base and B2 only', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class B1(Base):', // 6
        '    pass',
        '',
        '',
        'class B2(Base):', // 10
        '    def m(self):',
        '        return 2',
        '',
        '',
        'class C(B1, B2):', // 15
        '    def run(self):',
        '        self.m()', // 17
      ),
    });
    expect(lines).toEqual(['a.py:17 self.m: resolved - `a.py`/B2#m(). a.py 0.8']);
  });

  // OVERRIDE CHECK through a diamond: from Top, Left and Right DERIVE and their LOOKUP gives Top;
  // Bottom DERIVES from Left (and is visited once) with LOOKUP Top too. No reason: resolved.
  it('a diamond with one definer, no override anywhere', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Top:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):', // 5
        '        self.m()', // 6
        '',
        '',
        'class Left(Top):', // 9
        '    pass',
        '',
        '',
        'class Right(Top):', // 13
        '    pass',
        '',
        '',
        'class Bottom(Left, Right):', // 17
        '    def go(self):',
        '        self.m()', // 19
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:6 self.m: resolved - `a.py`/Top#m(). a.py 0.8',
        'a.py:19 self.m: resolved - `a.py`/Top#m(). a.py 0.8',
      ].toSorted(),
    );
  });

  // MANGLE: A = MANGLE(C, `__m`) = `_C__m`; the definer is C and A differs from m, so 0.9. Sub's own
  // `__m` is `_Sub__m`, so LOOKUP(Sub, A) still finds C: no reason.
  it('a name-mangled self.__m() defined in C: 0.9; a subclass with its own __m changes nothing', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class C:', // 1
        '    def __m(self):',
        '        return 1',
        '',
        '    def run(self):', // 5
        '        self.__m()', // 6
        '',
        '',
        'class Sub(C):', // 9
        '    def __m(self):',
        '        return 2',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.__m: resolved - `a.py`/C#__m(). a.py 0.9']);
  });

  // KNOWN nodes and OBJECT are not OPAQUE: each base below is the definer of m inherited by a
  // subclass, so an OPAQUE reading would refuse it (the strict rule, definer not C). `object` is the
  // BUILTIN answer's type SYMBOL; `Generic[T]` and `Protocol` name the STDLIB typing names through
  // `from typing import ...` ([L], typing not found); `abc.ABC` through `import abc` ([L, name]).
  it('object, Generic[T], abc.ABC and Protocol bases are readable: their subclasses resolve', async () => {
    const { lines } = await answered({
      'a.py': py(
        'import abc', // 1
        'from typing import Generic, Protocol, TypeVar',
        '',
        'T = TypeVar("T")',
        '',
        '',
        'class O(object):', // 7
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class G(Generic[T]):', // 12
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class A(abc.ABC):', // 17
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class P(Protocol):', // 22
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CO(O):', // 27
        '    def run(self):',
        '        self.m()', // 29
        '',
        '',
        'class CG(G):', // 32
        '    def run(self):',
        '        self.m()', // 34
        '',
        '',
        'class CA(A):', // 37
        '    def run(self):',
        '        self.m()', // 39
        '',
        '',
        'class CP(P):', // 42
        '    def run(self):',
        '        self.m()', // 44
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:29 self.m: resolved - `a.py`/O#m(). a.py 0.8',
        'a.py:34 self.m: resolved - `a.py`/G#m(). a.py 0.8',
        'a.py:39 self.m: resolved - `a.py`/A#m(). a.py 0.8',
        'a.py:44 self.m: resolved - `a.py`/P#m(). a.py 0.8',
      ].toSorted(),
    );
  });

  // ALLOWED (allowlist A, decision 437 Q3), each decorator in b.py (PLAIN; abc, typing and
  // typing_extensions not found): BUILTIN staticmethod and classmethod; STDLIB names through a
  // from-import ([L]), an aliased from-import ([L] whose last binding imports the name) and a
  // whole-module import, plain or aliased ([L, name]); two allowed decorators stacked.
  it('every allowlist-A decorator on the definer, through each import form', async () => {
    const { lines } = await answered({
      'b.py': py(
        'import abc',
        'import typing',
        'import typing_extensions as te',
        'from abc import abstractclassmethod, abstractmethod',
        'from typing import final, override',
        'from typing_extensions import final as te_final',
        '',
        '',
        'class Base:', // 9
        '    @staticmethod',
        '    def s1():',
        '        return 1',
        '',
        '    @classmethod',
        '    def s2(cls):',
        '        return 2',
        '',
        '    @abstractmethod',
        '    def s3(self):',
        '        return 3',
        '',
        '    @abc.abstractmethod', // 22
        '    def s4(self):',
        '        return 4',
        '',
        '    @abstractclassmethod',
        '    def s5(cls):',
        '        return 5',
        '',
        '    @final',
        '    def s6(self):',
        '        return 6',
        '',
        '    @typing.final', // 34
        '    def s7(self):',
        '        return 7',
        '',
        '    @override',
        '    def s8(self):',
        '        return 8',
        '',
        '    @te.override', // 42
        '    def s9(self):',
        '        return 9',
        '',
        '    @te_final',
        '    def s10(self):',
        '        return 10',
        '',
        '    @classmethod',
        '    @abstractmethod',
        '    def s11(cls):',
        '        return 11',
      ),
      'a.py': py(
        'from b import Base', // 1
        '',
        '',
        'class C(Base):', // 4
        '    def run(self):',
        '        self.s1()', // 6
        '        self.s2()',
        '        self.s3()',
        '        self.s4()',
        '        self.s5()', // 10
        '        self.s6()',
        '        self.s7()',
        '        self.s8()',
        '        self.s9()',
        '        self.s10()', // 15
        '        self.s11()', // 16
      ),
    });
    expect(lines).toEqual(
      [
        onBase(6, 's1'),
        onBase(7, 's2'),
        onBase(8, 's3'),
        onBase(9, 's4'),
        onBase(10, 's5'),
        onBase(11, 's6'),
        onBase(12, 's7'),
        onBase(13, 's8'),
        onBase(14, 's9'),
        onBase(15, 's10'),
        onBase(16, 's11'),
        // A dotted decorator is a call site too, in Base's body (not a member's scope): python-path's
        // dotted rule (decision 278) reads a whole-module import of a module the workspace does not
        // hold (te is `typing_extensions`) as module-not-found, as before.
        'b.py:22 abc.abstractmethod: unresolved module-not-found - - 0',
        'b.py:34 typing.final: unresolved module-not-found - - 0',
        'b.py:42 te.override: unresolved module-not-found - - 0',
      ].toSorted(),
    );
  });

  // SITE: only a staticmethod or abstractstaticmethod decorator on F takes a site out of scope; a
  // @property F and a @contextmanager F stay in scope.
  it('an enclosing F with a non-static decorator (@property, @contextmanager) is still in scope', async () => {
    const { lines } = await answered({
      'a.py': py(
        'from contextlib import contextmanager', // 1
        '',
        '',
        'class C:', // 4
        '    def m(self):',
        '        return 1',
        '',
        '    @property',
        '    def value(self):',
        '        return self.m()', // 10
        '',
        '    @contextmanager',
        '    def scope(self):',
        '        yield self.m()', // 14
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:10 self.m: resolved - `a.py`/C#m(). a.py 0.8',
        'a.py:14 self.m: resolved - `a.py`/C#m(). a.py 0.8',
      ].toSorted(),
    );
  });

  // LOOKUP's metaclass refusal spares `metaclass=` naming the STDLIB abc.ABCMeta ([L] from-import
  // and [L, name] whole-module) and the BUILTIN `type`.
  it('metaclass=ABCMeta, metaclass=abc.ABCMeta and metaclass=type do not refuse', async () => {
    const { lines } = await answered({
      'a.py': py(
        'import abc', // 1
        'from abc import ABCMeta',
        '',
        '',
        'class A(metaclass=ABCMeta):', // 5
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 10
        '',
        '',
        'class B(metaclass=abc.ABCMeta):', // 13
        '    def m(self):',
        '        return 2',
        '',
        '',
        'class CB(B):', // 18
        '    def run(self):',
        '        self.m()', // 20
        '',
        '',
        'class Ty(metaclass=type):', // 23
        '    def m(self):',
        '        return 3',
        '',
        '    def run(self):',
        '        self.m()', // 28
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:10 self.m: resolved - `a.py`/A#m(). a.py 0.8',
        'a.py:20 self.m: resolved - `a.py`/B#m(). a.py 0.8',
        'a.py:28 self.m: resolved - `a.py`/Ty#m(). a.py 0.8',
      ].toSorted(),
    );
  });

  // BINDINGS: K is the last binding that is not conditional, and no conditional one follows it.
  it('a conditional def followed by an unconditional one: the last unconditional decides', async () => {
    const { lines } = await answered({
      'a.py': py(
        'import sys', // 1
        '',
        '',
        'class C:', // 4
        '    if sys.version_info >= (3, 8):',
        '        def m(self):',
        '            return 1',
        '',
        '    def m(self):', // 9
        '        return 2',
        '',
        '    def run(self):',
        '        self.m()', // 13
      ),
    });
    expect(lines).toEqual(['a.py:13 self.m: resolved - `a.py`/C#m(). a.py 0.8']);
  });

  // OVERRIDE CHECK does not over-reach: Kid DERIVES and its LOOKUP gives Base; Local is in a
  // function (its base OPAQUE, decision 458) and MAY DERIVE through `Base`, but its linearization
  // holds no other OPAQUE node and Local binds no m, writes none, has no dynamic body.
  it('a readable subclass that does not override, and a function-local MAY-DERIVE subclass that binds nothing', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
        '',
        '',
        'class Kid(Base):',
        '    def other(self):',
        '        return 2',
      ),
      'b.py': py(
        'from a import Base',
        '',
        '',
        'def factory():',
        '    class Local(Base):',
        '        def extra(self):',
        '            return 3',
        '',
        '    return Local',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: resolved - `a.py`/Base#m(). a.py 0.8']);
  });

  // The strict rule (decision 432c) refuses only when the definer is not Y: C's own m resolves
  // though C's linearization holds an OPAQUE node (`ext.Thing`, module not found; `Exception`, a
  // `builtin` OPAQUE).
  it('the definer is C itself while C also has an unreadable base', async () => {
    const { lines } = await answered({
      'a.py': py(
        'import ext', // 1
        '',
        '',
        'class C(ext.Thing):', // 4
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 9
        '',
        '',
        'class E(Exception):', // 12
        '    def m(self):',
        '        return 2',
        '',
        '    def run(self):',
        '        self.m()', // 17
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:9 self.m: resolved - `a.py`/C#m(). a.py 0.8',
        'a.py:17 self.m: resolved - `a.py`/E#m(). a.py 0.8',
      ].toSorted(),
    );
  });
});

// ── REFUSED: `unresolved receiver-unknown`, the line an out-of-scope site gets (decision 437 Q1) ──

describe('REFUSED: LOOKUP refuses, so the site reads receiver-unknown as before', () => {
  // ALLOWED: property (BUILTIN, not in allowlist A), cached_property, an unknown decorator, and a
  // called decorator (`d.call` true) refuse.
  it('a @property, a @cached_property, an unknown decorator, a called decorator @final()', async () => {
    const { lines } = await answered({
      'a.py': py(
        'from functools import cached_property', // 1
        'from typing import final',
        'from deco import trace',
        '',
        '',
        'class C:', // 6
        '    @property',
        '    def p(self):',
        '        return 1',
        '',
        '    @cached_property',
        '    def cp(self):',
        '        return 2',
        '',
        '    @trace',
        '    def t(self):',
        '        return 3',
        '',
        '    @final()',
        '    def f(self):',
        '        return 4',
        '',
        '    def run(self):',
        '        self.p()', // 24
        '        self.cp()',
        '        self.t()',
        '        self.f()', // 27
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:24 self.p'),
        refused('a.py:25 self.cp'),
        refused('a.py:26 self.t'),
        refused('a.py:27 self.f'),
      ].toSorted(),
    );
  });

  // LOOKUP: a `writes` element equal to A anywhere in L refuses (an instance attribute hides the
  // method): A's own __init__; Base's __init__ under B's def n; D's own def k beside its write.
  it('an instance attribute only; a def m while some class of L writes self.m (a base __init__ included)', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class A:', // 1
        '    def __init__(self, f):',
        '        self.m = f',
        '',
        '    def run(self):',
        '        self.m()', // 6
        '',
        '',
        'class Base:', // 9
        '    def __init__(self):',
        '        self.n = None',
        '',
        '',
        'class B(Base):', // 14
        '    def n(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.n()', // 19
        '',
        '',
        'class D:', // 22
        '    def __init__(self):',
        '        self.k = 0',
        '',
        '    def k(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.k()', // 30
      ),
    });
    expect(lines).toEqual(
      [refused('a.py:6 self.m'), refused('a.py:19 self.n'), refused('a.py:30 self.k')].toSorted(),
    );
  });

  // BINDINGS: K's kind must be def (assign, annotation, class, del refuse); no K (only a conditional
  // def) refuses; a conditional binding after K refuses.
  it('an assignment, an annotation-only name, a nested class, del m, only a conditional def, a def followed by a conditional one', async () => {
    const { lines } = await answered({
      'a.py': py(
        'import sys', // 1
        '',
        '',
        'def helper(self):',
        '    return 0',
        '',
        '',
        'class C:', // 8
        '    a = helper',
        '    b: int',
        '',
        '    class n:',
        '        pass',
        '',
        '    def d(self):',
        '        return 1',
        '',
        '    del d',
        '',
        '    if sys.platform == "linux":',
        '        def only(self):',
        '            return 2',
        '',
        '    def last(self):',
        '        return 3',
        '',
        '    if sys.platform == "linux":',
        '        def last(self):',
        '            return 4',
        '',
        '    def run(self):',
        '        self.a()', // 32
        '        self.b()',
        '        self.n()',
        '        self.d()',
        '        self.only()',
        '        self.last()', // 37
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:32 self.a'),
        refused('a.py:33 self.b'),
        refused('a.py:34 self.n'),
        refused('a.py:35 self.d'),
        refused('a.py:36 self.only'),
        refused('a.py:37 self.last'),
      ].toSorted(),
    );
  });

  // The walk meets an OPAQUE node before the definer (C1: L = [C1, OPAQUE, B, OBJECT]); the strict
  // rule (C2: L = [C2, B, OBJECT, OPAQUE], definer B is not C2); a subscripted workspace base reads
  // as OPAQUE (C3: `Base[int]`, though Base is the definer).
  it('an unreadable base before the definer refuses, one after it does not; a subscripted Generic workspace base is read', async () => {
    const { lines } = await answered({
      'a.py': py(
        'import ext', // 1
        'from typing import Generic, TypeVar',
        '',
        'T = TypeVar("T")',
        '',
        '',
        'class B:', // 7
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class C1(ext.Thing, B):', // 12
        '    def run(self):',
        '        self.m()', // 14
        '',
        '',
        'class C2(B, ext.Thing):', // 17
        '    def run(self):',
        '        self.m()', // 19
        '',
        '',
        'class Base(Generic[T]):', // 22
        '    def m(self):',
        '        return 2',
        '',
        '',
        'class C3(Base[int]):', // 27
        '    def run(self):',
        '        self.m()', // 29
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:14 self.m'),
        'a.py:19 self.m: resolved - `a.py`/B#m(). a.py 0.8',
        'a.py:29 self.m: resolved - `a.py`/Base#m(). a.py 0.8',
      ].toSorted(),
    );
  });

  // LOOKUP refuses for a WORKSPACE node of L with a `__getattribute__` member, `dynamicBody` (exec in
  // the class body), and, decision 447, eval in a member def's parameter default (it runs in the class
  // scope). `dynamicWrites` (setattr with a name the source does not spell) makes the definer OPEN, so
  // the answer is ambiguous (decision 482).
  it('__getattribute__, exec(...) in the body, and the 447 header gap in a base; setattr(self, name, v) is ambiguous', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class G:', // 1
        '    def __getattribute__(self, name):',
        '        return 1',
        '',
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CG(G):', // 9
        '    def run(self):',
        '        self.m()', // 11
        '',
        '',
        'class S:', // 14
        '    def put(self, name, v):',
        '        setattr(self, name, v)',
        '',
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CS(S):', // 22
        '    def run(self):',
        '        self.m()', // 24
        '',
        '',
        'class X:', // 27
        '    exec("y = 1")',
        '',
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CX(X):', // 34
        '    def run(self):',
        '        self.m()', // 36
        '',
        '',
        'class H:', // 39
        '    def run(self, key=eval("k")):',
        '        return key',
        '',
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CH(H):', // 47
        '    def go(self):',
        '        self.m()', // 49
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:11 self.m'),
        'a.py:24 self.m: ambiguous - `a.py`/S#m(). a.py 0.5',
        refused('a.py:36 self.m'),
        refused('a.py:49 self.m'),
      ].toSorted(),
    );
  });

  // M's `metaclass=Meta` derives from type alone and binds nothing: NO EFFECT (decision 482). LOOKUP's
  // metaclass refusals: Kind's linearization
  // holds TYPE (decision 437: `cls.m()` in a metaclass); decision 457b: Plugin is named in User's
  // `metaclass=`, and b.py's Registry through the alias R (`from b import Registry as R`, NAMES).
  it('builtin type in L, and a class named in a metaclass= keyword (also renamed); metaclass=Meta of no effect does not', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Meta(type):', // 1
        '    pass',
        '',
        '',
        'class M(metaclass=Meta):', // 5
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 10
        '',
        '',
        'class Kind(type):', // 13
        '    def build(cls):',
        '        return 1',
        '',
        '    def make(cls):',
        '        return cls.build()', // 18
        '',
        '',
        'class Plugin:', // 21
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 26
        '',
        '',
        'class User(metaclass=Plugin):', // 29
        '    pass',
      ),
      'b.py': py(
        'class Registry:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'c.py': py('from b import Registry as R', '', '', 'class Thing(metaclass=R):', '    pass'),
    });
    expect(lines).toEqual(
      [
        'a.py:10 self.m: resolved - `a.py`/M#m(). a.py 0.8',
        refused('a.py:18 cls.build'),
        refused('a.py:26 self.m'),
        refused('b.py:6 self.m'),
      ].toSorted(),
    );
  });

  // The walk: OBJECT's member set holds `__repr__` (an external member); a name defined nowhere.
  it('an external member (self.__repr__()), and a name defined nowhere', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class C:', // 1
        '    def run(self):',
        '        self.__repr__()', // 3
        '        self.nothing()', // 4
      ),
    });
    expect(lines).toEqual([refused('a.py:3 self.__repr__'), refused('a.py:4 self.nothing')]);
  });

  // LINEARIZATION: C3 over X = (A, B) and Y = (B, A) has no good head, so Z has none.
  it('an inconsistent MRO', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class A:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class B:', // 6
        '    pass',
        '',
        '',
        'class X(A, B):', // 10
        '    pass',
        '',
        '',
        'class Y(B, A):', // 14
        '    pass',
        '',
        '',
        'class Z(X, Y):', // 18
        '    def run(self):',
        '        self.m()', // 20
      ),
    });
    expect(lines).toEqual([refused('a.py:20 self.m')]);
  });

  // NAMES THROUGH A FILE'S IMPORTS: the definer's file b.py has a wildcard import, so it is not
  // PLAIN and `classmethod` names no BUILTIN there: the decorator is not ALLOWED.
  it("a definer's @classmethod in a file with a wildcard import", async () => {
    const { lines } = await answered({
      'b.py': py(
        'from helpers import *',
        '',
        '',
        'class Base:',
        '    @classmethod',
        '    def make(cls):',
        '        return 1',
      ),
      'a.py': py(
        'from b import Base', // 1
        '',
        '',
        'class C(Base):', // 4
        '    @classmethod',
        '    def run(cls):',
        '        return cls.make()', // 7
      ),
    });
    expect(lines).toEqual([refused('a.py:7 cls.make')]);
  });

  // MANGLE: A = `_C__m`; Base's `__m` is `_Base__m`, so no definer.
  it('a name-mangled self.__m() in C where only a base defines __m', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def __m(self):',
        '        return 1',
        '',
        '',
        'class C(Base):', // 6
        '    def run(self):',
        '        self.__m()', // 8
      ),
    });
    expect(lines).toEqual([refused('a.py:8 self.__m')]);
  });
});

// ── OUT OF SCOPE: python-path answers as before (a dotted call: receiver-unknown) ──

describe('OUT OF SCOPE: the rule declines, python-path answers as before', () => {
  // SITE: M's `receiver` is absent when F rebinds it (`self = other`), or (decision 457a) a lambda
  // parameter or a comprehension target is named `self`; a staticmethod or abstractstaticmethod F;
  // three name parts; a call in a function nested in F that has its own `self` (`captures` omits it). C
  // defines m and get, so a rule that took any of these in scope would answer resolved.
  it('a rebound receiver, a lambda parameter, a comprehension target, a static F, three name parts, a nested function of its own self', async () => {
    const { lines } = await answered({
      'a.py': py(
        'from abc import abstractstaticmethod', // 1
        '',
        '',
        'class C:', // 4
        '    def m(self):',
        '        return 1',
        '',
        '    def get(self):',
        '        return 2',
        '',
        '    def rebind(self, other):',
        '        self = other',
        '        self.m()', // 13
        '',
        '    def lam(self):',
        '        f = lambda self: self.m()', // 16
        '        return f',
        '',
        '    def comp(self, items):',
        '        return [self.m() for self in items]', // 20
        '',
        '    @staticmethod',
        '    def stat(self):',
        '        self.m()', // 24
        '',
        '    @abstractstaticmethod',
        '    def astat(self):',
        '        self.m()', // 28
        '',
        '    def three(self):',
        '        self.data.get()', // 31
        '',
        '    def nested(self):',
        '        def inner(self):',
        '            self.m()', // 35
        '',
        '        return inner',
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:13 self.m'),
        refused('a.py:16 self.m'),
        refused('a.py:20 self.m'),
        refused('a.py:24 self.m'),
        refused('a.py:28 self.m'),
        refused('a.py:31 self.data.get'),
        refused('a.py:35 self.m'),
      ].toSorted(),
    );
  });
});

// ── AMBIGUOUS: the OVERRIDE CHECK finds a reason (decision 432d, the name guard of 437 Q0) ──

describe('AMBIGUOUS: the same target as resolved would give, confidence 0.5', () => {
  // X DERIVES from C and LOOKUP(X, A) gives another definer: Sub in the same file, Far in b.py.
  it('an override in a subclass in the same file, and in another file', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
        '',
        '',
        'class Sub(Base):',
        '    def m(self):',
        '        return 2',
        '',
        '',
        'class Other:', // 14
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 19
      ),
      'b.py': py(
        'from a import Other',
        '',
        '',
        'class Far(Other):',
        '    def m(self):',
        '        return 3',
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:6 self.m: ambiguous - `a.py`/Base#m(). a.py 0.5',
        'a.py:19 self.m: ambiguous - `a.py`/Other#m(). a.py 0.5',
      ].toSorted(),
    );
  });

  // D DERIVES from C; L(D) = [D, E, C, OBJECT], so LOOKUP(D, m) finds E, not C.
  it('a diamond D(E, C) where E defines m and C resolves to its own m', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class C:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
        '',
        '',
        'class E:',
        '    def m(self):',
        '        return 2',
        '',
        '',
        'class D(E, C):',
        '    pass',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: ambiguous - `a.py`/C#m(). a.py 0.5']);
  });

  // The pydoc shape (decision 437 Q0): Handler sits in a function, so its base `server.Base` is
  // OPAQUE (decision 458, not builtin) whose last part is Base: it MAY DERIVE, and binds log.
  it('the pydoc shape: a class in a function of another file, dotted base server.Base, overriding m', async () => {
    const { lines } = await answered({
      'server.py': py(
        'class Base:', // 1
        '    def log(self):',
        '        return 1',
        '',
        '    def handle(self):',
        '        self.log()', // 6
      ),
      'doc.py': py(
        'import server',
        '',
        '',
        'def serve():',
        '    class Handler(server.Base):',
        '        def log(self):',
        '            return 2',
        '',
        '    return Handler',
      ),
    });
    expect(lines).toEqual([
      'server.py:6 self.log: ambiguous - `server.py`/Base#log(). server.py 0.5',
    ]);
  });

  // NAMES(Base) = {Base, B2} through pythonAliases; S's OPAQUE base ends with B2: MAY DERIVE.
  it('the name guard through a renamed import: a function-local S(B2) overriding m', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'b.py': py(
        'from a import Base as B2',
        '',
        '',
        'def make():',
        '    class S(B2):',
        '        def m(self):',
        '            return 2',
        '',
        '    return S',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: ambiguous - `a.py`/Base#m(). a.py 0.5']);
  });

  // Sub DERIVES and its own LOOKUP refuses (it writes self.m); Low overrides two levels down (Mid
  // DERIVES and gives Top, so the walk goes on from Mid to Low).
  it('a subclass whose own lookup refuses; an override two levels down', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
        '',
        '',
        'class Sub(Base):',
        '    def __init__(self):',
        '        self.m = None',
        '',
        '',
        'class Top:', // 14
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 19
        '',
        '',
        'class Mid(Top):',
        '    pass',
        '',
        '',
        'class Low(Mid):',
        '    def m(self):',
        '        return 2',
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:6 self.m: ambiguous - `a.py`/Base#m(). a.py 0.5',
        'a.py:19 self.m: ambiguous - `a.py`/Top#m(). a.py 0.5',
      ].toSorted(),
    );
  });

  // Local MAY DERIVE through its OPAQUE `Base`; its other OPAQUE base (`ext.Mixin`) is not in C's
  // linearization and is not a base that makes it MAY DERIVE: a reason, though Local binds no m.
  it('a function-local MAY-DERIVE subclass with another unreadable base and no binding of m', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'b.py': py(
        'import ext',
        'from a import Base',
        '',
        '',
        'def factory():',
        '    class Local(ext.Mixin, Base):',
        '        def extra(self):',
        '            return 2',
        '',
        '    return Local',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: ambiguous - `a.py`/Base#m(). a.py 0.5']);
  });

  // pythonSubclassCandidates answers every damaged entry whatever it names, and a damaged E is a
  // reason. broken.py is python-classes.test.ts's DAMAGED shape.
  it('a damaged class anywhere in the workspace', async () => {
    const { set, lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'broken.py': py(
        'class Broken:',
        '    class Inner:',
        '        x = (1 +',
        '',
        '    class Kept:',
        '        pass',
      ),
    });
    // The precondition: the channel marks Broken (and Inner) damaged.
    expect(
      set.files
        .get(wp('broken.py'))
        ?.pythonClasses?.classes.map((c) => `${c.name} ${String(c.damaged === true)}`),
    ).toEqual(['Broken true', 'Inner true', 'Kept false']);
    expect(lines).toEqual(['a.py:6 self.m: ambiguous - `a.py`/Base#m(). a.py 0.5']);
  });
});

// ── Round two (test review 1, RED 21e6a46): each case names the wrong implementation it kills ──

describe('round two: names read through imports, refusals over the whole linearization', () => {
  // NAMES THROUGH A FILE'S IMPORTS (review 1 #1; wrong: match a decorator, a KNOWN base or a
  // metaclass by its last name part only). b.py: `final` and `Protocol` and `ABCMeta` come from
  // mylib (no STDLIB name); `override` comes from typing, but the workspace holds typing.py, so
  // `host.moduleFound(b.py, 'typing')` is true; `abstractmethod` is imported from abc and then
  // redefined by b.py's own def (symbolNamed(b.py, 'abstractmethod') is defined; review 2 #3).
  // So m1, m2, m3 have a decorator outside the allowlists; Protocol reads OPAQUE: AFTER P in L(CP), so m
  // resolves (decision 482), and before D in L(CD) = [CD, P, OPAQUE, D, OBJECT], so q does not; K's
  // metaclass names no BUILTIN type or abc.ABCMeta.
  it('a decorator, a base and a metaclass whose names are not the STDLIB ones are not read as them', async () => {
    const { lines } = await answered({
      'typing.py': py('X = 1'),
      'b.py': py(
        'from mylib import final, Protocol, ABCMeta', // 1
        'from typing import override',
        'from abc import abstractmethod',
        '',
        '',
        'def abstractmethod(f):', // 6
        '    return f',
        '',
        '',
        'class Base:', // 10
        '    @final',
        '    def m1(self):',
        '        return 1',
        '',
        '    @override',
        '    def m2(self):',
        '        return 2',
        '',
        '    @abstractmethod',
        '    def m3(self):',
        '        return 3',
        '',
        '    def run(self):',
        '        self.m1()', // 24
        '        self.m2()',
        '        self.m3()', // 26
        '',
        '',
        'class P(Protocol):', // 29
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CP(P):', // 34
        '    def run(self):',
        '        self.m()', // 36
        '',
        '',
        'class K(metaclass=ABCMeta):', // 39
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 44
        '',
        '',
        'class D:', // 47
        '    def q(self):',
        '        return 1',
        '',
        '',
        'class CD(P, D):', // 52
        '    def run(self):',
        '        self.q()', // 54
      ),
    });
    expect(lines).toEqual(
      [
        refused('b.py:24 self.m1'),
        refused('b.py:25 self.m2'),
        refused('b.py:26 self.m3'),
        'b.py:36 self.m: resolved - `b.py`/P#m(). b.py 0.8',
        refused('b.py:44 self.m'),
        refused('b.py:54 self.q'),
      ].toSorted(),
    );
  });

  // LOOKUP's flags hold for EVERY WORKSPACE node of L, after the definer too (review 1 #2; wrong:
  // check only C, or only up to the definer). Each Ci defines m itself; the flag sits on its base:
  // MB's metaclass=Meta (it defines m, so it is REFUSING for m), GB's __getattribute__, SB's setattr
  // (dynamicWrites: OPEN, so ambiguous, decision 482), XB's exec (dynamicBody), Plug named in U's
  // metaclass= (457b). Sub's L = [Sub, Kind, TYPE] holds TYPE.
  it('a flag on a base after the definer C counts', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Meta(type):', // 1
        '    m = None',
        '',
        '',
        'class MB(metaclass=Meta):', // 5
        '    pass',
        '',
        '',
        'class C1(MB):', // 9
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 14
        '',
        '',
        'class GB:', // 17
        '    def __getattribute__(self, name):',
        '        return 1',
        '',
        '',
        'class C2(GB):', // 22
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 27
        '',
        '',
        'class SB:', // 30
        '    def put(self, n, v):',
        '        setattr(self, n, v)',
        '',
        '',
        'class C3(SB):', // 35
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 40
        '',
        '',
        'class XB:', // 43
        '    exec("y = 1")',
        '',
        '',
        'class C4(XB):', // 47
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 52
        '',
        '',
        'class Plug:', // 55
        '    pass',
        '',
        '',
        'class U(metaclass=Plug):', // 59
        '    pass',
        '',
        '',
        'class C5(Plug):', // 63
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 68
        '',
        '',
        'class Kind(type):', // 71
        '    pass',
        '',
        '',
        'class Sub(Kind):', // 75
        '    def build(cls):',
        '        return 1',
        '',
        '    def make(cls):',
        '        return cls.build()', // 80
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:14 self.m'),
        refused('a.py:27 self.m'),
        'a.py:40 self.m: ambiguous - `a.py`/C3#m(). a.py 0.5',
        refused('a.py:52 self.m'),
        refused('a.py:68 self.m'),
        refused('a.py:80 cls.build'),
      ].toSorted(),
    );
  });

  // OPAQUE nodes (review 1 #3, #4, #11; wrong: skip a `builtin` OPAQUE; read a function-local
  // class's bases like module-level ones (decision 458); drop a base with no `parts`; take the
  // first or last of two entries with one typeFqn). C4: L = [C4, B, OBJECT, OPAQUE builtin], the
  // OPAQUE AFTER B in C4's bases (decision 482: resolved). C6: the same two bases the other way round,
  // the OPAQUE before B. C2: `make()` has no parts, OPAQUE before B. CD: two entries of a.py carry
  // typeFqn `a.py`/Dup#, so Dup reads OPAQUE. Lo sits in f(): its base is OPAQUE, L = [Lo, OPAQUE], and
  // Lo binds no m.
  it('a builtin OPAQUE base, a base with no parts, two classes of one fqn, a function-local class', async () => {
    const { set, lines } = await answered({
      'a.py': py(
        'def make():', // 1
        '    return object',
        '',
        '',
        'class B:', // 5
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class C4(B, Exception):', // 10
        '    def run(self):',
        '        self.m()', // 12
        '',
        '',
        'class C2(make(), B):', // 15
        '    def run(self):',
        '        self.m()', // 17
        '',
        '',
        'class Dup:', // 20
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class Dup:', // 25
        '    pass',
        '',
        '',
        'class CD(Dup):', // 29
        '    def run(self):',
        '        self.m()', // 31
        '',
        '',
        'def f():', // 34
        '    class Lo(B):',
        '        def run(self):',
        '            self.m()', // 37
        '',
        '    return Lo',
        '',
        '',
        'class C6(Exception, B):', // 42
        '    def run(self):',
        '        self.m()', // 44
      ),
    });
    // The precondition: both Dup entries carry the one typeFqn.
    expect(
      set.files
        .get(wp('a.py'))
        ?.pythonClasses?.classes.filter((c) => c.name === 'Dup')
        .map((c) => c.typeFqn),
    ).toEqual(['`a.py`/Dup#', '`a.py`/Dup#']);
    expect(lines).toEqual(
      [
        'a.py:12 self.m: resolved - `a.py`/B#m(). a.py 0.8',
        refused('a.py:17 self.m'),
        refused('a.py:31 self.m'),
        refused('a.py:37 self.m'),
        refused('a.py:44 self.m'),
      ].toSorted(),
    );
  });

  // MANGLE (review 1 #9; wrong: 0.9 for any `__m`; no `_` strip; mangle a dunder; compare writes
  // unmangled). K: A = `_K__m`, and _K's `__m` mangles to `_` + `K` + `__m` = `_K__m`: definer _K, not
  // C, so 0.8. Dn: `__call__` ends with `__`, so A = m and 0.8. W writes `self.__m` (MANGLE(W, `__m`)
  // = `_W__m` = A): an instance attribute hides the method.
  it('a mangled name through a base with a leading underscore, a dunder, a mangled write', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class _K:', // 1
        '    def __m(self):',
        '        return 1',
        '',
        '',
        'class K(_K):', // 6
        '    def run(self):',
        '        self.__m()', // 8
        '',
        '',
        'class Dn:', // 11
        '    def __call__(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.__call__()', // 16
        '',
        '',
        'class W:', // 19
        '    def __init__(self):',
        '        self.__m = 1',
        '',
        '    def __m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.__m()', // 27
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:8 self.__m: resolved - `a.py`/_K#__m(). a.py 0.8',
        'a.py:16 self.__call__: resolved - `a.py`/Dn#__call__(). a.py 0.8',
        refused('a.py:27 self.__m'),
      ].toSorted(),
    );
  });

  // SITE: R is M's receiver, whatever its name (review 1 #10, review 2 #12; wrong: any receiver,
  // only `self`/`cls`, or a staticmethod decorator compared by its whole parts). `other.m()` is not on
  // foreign's receiver; `this` is run's and two's first parameter, so two's `self.m()` is not on it;
  // astat2's decorator's parts end with abstractstaticmethod. The dotted decorator is a call site in
  // C's body: decision 278 reads `abc` (not in the workspace) as module-not-found, as before.
  it("the receiver is the first parameter's own name", async () => {
    const { lines } = await answered({
      'a.py': py(
        'import abc', // 1
        '',
        '',
        'class C:', // 4
        '    def m(self):',
        '        return 1',
        '',
        '    def foreign(self, other):',
        '        other.m()', // 9
        '',
        '    def run(this):',
        '        this.m()', // 12
        '',
        '    def two(this, self):',
        '        this.m()', // 15
        '        self.m()', // 16
        '',
        '    @abc.abstractstaticmethod', // 18
        '    def astat2(self):',
        '        self.m()', // 20
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:9 other.m'),
        'a.py:12 this.m: resolved - `a.py`/C#m(). a.py 0.8',
        'a.py:15 this.m: resolved - `a.py`/C#m(). a.py 0.8',
        refused('a.py:16 self.m'),
        'a.py:18 abc.abstractstaticmethod: unresolved module-not-found - - 0',
        refused('a.py:20 self.m'),
      ].toSorted(),
    );
  });

  // KNOWN nodes are walked past (review 1 #12; wrong: refuse at any KNOWN node), and TE_PROTOCOL
  // through an aliased from-import. CK: L = [CK, ABC, B, OBJECT], ABC's set has no m. TPr: TP names
  // typing_extensions.Protocol ([L] whose last binding imports Protocol from typing_extensions).
  it('a KNOWN base before the definer; typing_extensions.Protocol through an alias', async () => {
    const { lines } = await answered({
      'a.py': py(
        'import abc', // 1
        'from typing_extensions import Protocol as TP',
        '',
        '',
        'class B:', // 5
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CK(abc.ABC, B):', // 10
        '    def run(self):',
        '        self.m()', // 12
        '',
        '',
        'class TPr(TP):', // 15
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CT(TPr):', // 20
        '    def run(self):',
        '        self.m()', // 22
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:12 self.m: resolved - `a.py`/B#m(). a.py 0.8',
        'a.py:22 self.m: resolved - `a.py`/TPr#m(). a.py 0.8',
      ].toSorted(),
    );
  });

  // SITE: C must not be `damaged` (review 1 #15; wrong: ignore C's own damage, then the damaged
  // Inner makes the answer ambiguous). The site in Broken is out of scope: receiver-unknown.
  it('a site in a damaged class is out of scope', async () => {
    const { set, lines } = await answered({
      'broken.py': py(
        'class Broken:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
        '',
        '    class Inner:',
        '        x = (1 +',
        '',
        '    class Kept:',
        '        pass',
      ),
    });
    expect(
      set.files
        .get(wp('broken.py'))
        ?.pythonClasses?.classes.map((c) => `${c.name} ${String(c.damaged === true)}`),
    ).toEqual(['Broken true', 'Inner true', 'Kept false']);
    expect(lines).toEqual([refused('broken.py:6 self.m')]);
  });
});

describe('round two: the OVERRIDE CHECK', () => {
  // Review 1 #5 (wrong: every class whose base ends with the name is a subclass). d.py's Kid derives
  // from c.py's Base (its base reads as that node), neither DERIVES from nor MAY DERIVE from a.py's
  // Base: skipped, so a.py's answer stays resolved.
  it("another file's class of the same name, overridden, changes nothing", async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'c.py': py('class Base:', '    def m(self):', '        return 9'),
      'd.py': py(
        'from c import Base',
        '',
        '',
        'class Kid(Base):',
        '    def m(self):',
        '        return 2',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: resolved - `a.py`/Base#m(). a.py 0.8']);
  });

  // Review 1 #6a (wrong: the MAY DERIVE check tests only "binds m" and "another OPAQUE"). Each Li sits
  // in factory(), so it MAY DERIVE from Bi; Li itself is not in L(Bi) and writes self.m, has
  // dynamicWrites, dynamicBody, a __getattribute__ member, or a metaclass LOOKUP refuses (Meta).
  it('a MAY-DERIVE subclass that writes m, writes dynamically, has a dynamic body, __getattribute__, or a refusing metaclass', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Meta(type):', // 1
        '    pass',
        '',
        '',
        'class B1:', // 5
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 10
        '',
        '',
        'class B2:', // 13
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 18
        '',
        '',
        'class B3:', // 21
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 26
        '',
        '',
        'class B4:', // 29
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 34
        '',
        '',
        'class B5:', // 37
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 42
      ),
      'b.py': py(
        'from a import B1, B2, B3, B4, B5, Meta',
        '',
        '',
        'def factory():',
        '    class L1(B1):',
        '        def __init__(self):',
        '            self.m = 1',
        '',
        '    class L2(B2):',
        '        def put(self, n, v):',
        '            setattr(self, n, v)',
        '',
        '    class L3(B3):',
        '        exec("y = 1")',
        '',
        '    class L4(B4):',
        '        def __getattribute__(self, name):',
        '            return 1',
        '',
        '    class L5(B5, metaclass=Meta):',
        '        pass',
        '',
        '    return L1, L2, L3, L4, L5',
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:10 self.m: ambiguous - `a.py`/B1#m(). a.py 0.5',
        'a.py:18 self.m: ambiguous - `a.py`/B2#m(). a.py 0.5',
        'a.py:26 self.m: ambiguous - `a.py`/B3#m(). a.py 0.5',
        'a.py:34 self.m: ambiguous - `a.py`/B4#m(). a.py 0.5',
        'a.py:42 self.m: ambiguous - `a.py`/B5#m(). a.py 0.5',
      ].toSorted(),
    );
  });

  // Review 1 #6b (wrong: keep the nodes of X's linearization that are in C's). X's base `ext.C` is
  // OPAQUE and ends with C, so X MAY DERIVE from C; L(X) = [X, OPAQUE, Base, OBJECT]; Base binds m
  // but is in L(C), the OPAQUE is the base that makes X MAY DERIVE, X binds nothing: no reason.
  it('a MAY-DERIVE subclass whose only binding of m is in C’s own linearization', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class C(Base):', // 6
        '    def run(self):',
        '        self.m()', // 8
      ),
      'b.py': py('import ext', 'from a import Base', '', '', 'class X(ext.C, Base):', '    pass'),
    });
    expect(lines).toEqual(['a.py:8 self.m: resolved - `a.py`/Base#m(). a.py 0.8']);
  });

  // Review 1 #7 (wrong: the strict rule only in LOOKUP(C)). Kid DERIVES from Base; L(Kid) = [Kid,
  // Base, OBJECT, OPAQUE]: its definer Base is not Kid and L holds an OPAQUE node, so LOOKUP(Kid)
  // refuses: a reason.
  it('a subclass whose own lookup refuses: its unreadable base may precede the definer', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'b.py': py(
        'import ext',
        'from a import Base',
        '',
        '',
        'class Mid(Base):',
        '    pass',
        '',
        '',
        'class Kid(Mid, ext.Mixin):',
        '    pass',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: ambiguous - `a.py`/Base#m(). a.py 0.5']);
  });

  // Decision 482: in Kid's bases ext.Mixin follows Base, the definer, so CPython reads Base's m first
  // whatever Mixin derives from: no reason.
  it('a subclass whose unreadable base follows the definer is no reason', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'b.py': py(
        'import ext',
        'from a import Base',
        '',
        '',
        'class Kid(Base, ext.Mixin):',
        '    pass',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: resolved - `a.py`/Base#m(). a.py 0.8']);
  });

  // Review 1 #8 (wrong: queue only DERIVES subclasses). Local MAY DERIVE from Base and gives no
  // reason; it is queued; Deeper's OPAQUE base ends with Local, so Deeper MAY DERIVE from Local and
  // binds m: a reason.
  it('an override below a MAY-DERIVE subclass', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'b.py': py(
        'from a import Base',
        '',
        '',
        'def factory():',
        '    class Local(Base):',
        '        pass',
        '',
        '    class Deeper(Local):',
        '        def m(self):',
        '            return 2',
        '',
        '    return Deeper',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: ambiguous - `a.py`/Base#m(). a.py 0.5']);
  });
});

// ── Round two (test review 2, RED 21e6a46) ──

describe('round two (review 2): names, member sets, mangling, bases', () => {
  // Review 2 #3 (wrong: a KNOWN base by its last name; a metaclass with no parts read as allowed).
  // `Generic` comes from mylib: G's base reads OPAQUE, so CG's definer G is not CG with an OPAQUE
  // node in L (strict rule). K's `metaclass=make()` has no parts: LOOKUP refuses.
  it('a Generic that is not typing.Generic, and a metaclass with no parts', async () => {
    const { lines } = await answered({
      'a.py': py(
        'from mylib import Generic', // 1
        '',
        'T = 0',
        '',
        '',
        'def make():', // 6
        '    return type',
        '',
        '',
        'class G(Generic[T]):', // 10
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class CG(G):', // 15
        '    def run(self):',
        '        self.m()', // 17
        '',
        '',
        'class K(metaclass=make()):', // 20
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 25
        '',
        '',
        'class B:', // 28
        '    def q(self):',
        '        return 1',
        '',
        '',
        'class CB(G, B):', // 33
        '    def run(self):',
        '        self.q()', // 35
        '',
        '',
        'class CS(G[int]):', // 38
        '    def run(self):',
        '        self.m()', // 40
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:17 self.m: resolved - `a.py`/G#m(). a.py 0.8',
        refused('a.py:25 self.m'),
        refused('a.py:35 self.q'),
        refused('a.py:40 self.m'),
      ].toSorted(),
    );
  });

  // Review 2 #4 (wrong: no KNOWN member sets). L(C) = [C, GENERIC, Base, OBJECT]: GENERIC's set holds
  // `__class_getitem__`, so the walk refuses at it before Base.
  it("a KNOWN node's member set refuses before a workspace definer", async () => {
    const { lines } = await answered({
      'a.py': py(
        'from typing import Generic, TypeVar', // 1
        '',
        'T = TypeVar("T")',
        '',
        '',
        'class Base:', // 6
        '    def __class_getitem__(cls, item):',
        '        return cls',
        '',
        '',
        'class C(Generic[T], Base):', // 11
        '    def run(self):',
        '        self.__class_getitem__(int)', // 13
      ),
    });
    expect(lines).toEqual([refused('a.py:13 self.__class_getitem__')]);
  });

  // Review 2 #5 and #6 (wrong: 0.9 for any mangled site; mangle a member written pre-mangled; mangle
  // under an empty stripped name; skip the OVERRIDE CHECK for a mangled name; compare writes
  // unmangled). _Priv: A = `_Priv__m`, Base's member `_Priv__m` (no leading `__`) is A: definer Base,
  // 0.8. `_`: the stripped name is empty, so A = m, 0.8. C: Sub2 DERIVES and its LOOKUP refuses
  // (`__getattribute__`): ambiguous. CW: WB writes `_WB__m`, not A = `_CW__m`: 0.9.
  it('mangling: a pre-mangled member, an empty stripped name, an override check, a base write', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def _Priv__m(self):',
        '        return 1',
        '',
        '',
        'class _Priv(Base):', // 6
        '    def run(self):',
        '        self.__m()', // 8
        '',
        '',
        'class _:', // 11
        '    def __m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.__m()', // 16
        '',
        '',
        'class C:', // 19
        '    def __m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.__m()', // 24
        '',
        '',
        'class Sub2(C):', // 27
        '    def __getattribute__(self, name):',
        '        return 1',
        '',
        '',
        'class WB:', // 32
        '    def __init__(self):',
        '        self.__m = 1',
        '',
        '',
        'class CW(WB):', // 37
        '    def __m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.__m()', // 42
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:8 self.__m: resolved - `a.py`/Base#_Priv__m(). a.py 0.8',
        'a.py:16 self.__m: resolved - `a.py`/_#__m(). a.py 0.8',
        'a.py:24 self.__m: ambiguous - `a.py`/C#__m(). a.py 0.5',
        'a.py:42 self.__m: resolved - `a.py`/CW#__m(). a.py 0.9',
      ].toSorted(),
    );
  });

  // Review 2 #7 (wrong: read the bases of C itself through baseAnswer when C is not module-level,
  // decision 458). Inner sits in Outer: its base is OPAQUE, L = [Inner, OPAQUE], Inner binds no m.
  it('a site in a class nested in a class', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class Outer:', // 6
        '    class Inner(Base):',
        '        def run(self):',
        '            self.m()', // 9
      ),
    });
    expect(lines).toEqual([refused('a.py:9 self.m')]);
  });

  // Review 2 #13 (wrong: take the first or the last entry of one typeFqn). Both of b.py's Base
  // entries carry `b.py`/Base# and both define m: not exactly one entry, so C's base reads OPAQUE.
  it("two classes of one fqn in the base's file", async () => {
    const { set, lines } = await answered({
      'b.py': py(
        'import sys',
        '',
        'if sys.version_info >= (3, 8):',
        '    class Base:',
        '        def m(self):',
        '            return 1',
        'else:',
        '    class Base:',
        '        def m(self):',
        '            return 2',
      ),
      'a.py': py(
        'from b import Base',
        '',
        '',
        'class C(Base):',
        '    def run(self):',
        '        self.m()',
      ),
    });
    // The precondition: both Base entries carry the one typeFqn.
    expect(
      set.files
        .get(wp('b.py'))
        ?.pythonClasses?.classes.filter((c) => c.name === 'Base')
        .map((c) => c.typeFqn),
    ).toEqual(['`b.py`/Base#', '`b.py`/Base#']);
    expect(lines).toEqual([refused('a.py:6 self.m')]);
  });

  // Review 2 #14 (LINEARIZATION: a node reached again while its own is computed has none). A's
  // base is b.py's B, whose base is A: no linearization, LOOKUP refuses.
  it('a base cycle across two files', async () => {
    const { lines } = await answered({
      'a.py': py(
        'from b import B', // 1
        '',
        '',
        'class A(B):', // 4
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 9
      ),
      'b.py': py('from a import A', '', '', 'class B(A):', '    pass'),
    });
    expect(lines).toEqual([refused('a.py:9 self.m')]);
  });

  // Review 2 #11 (NAMES is closed under pythonAliases: wrong, one alias level only). NAMES(Base) =
  // {Base, B2, B3}; S's OPAQUE base ends with B3, so S MAY DERIVE, and it binds m.
  it('the name guard through two renamed imports', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Base:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 6
      ),
      'b.py': py('from a import Base as B2'),
      'c.py': py(
        'from b import B2 as B3',
        '',
        '',
        'def f():',
        '    class S(B3):',
        '        def m(self):',
        '            return 2',
        '',
        '    return S',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: ambiguous - `a.py`/Base#m(). a.py 0.5']);
  });
});

// ── Post-implementation (sabotage, sprint 11A-2b): each case kills a named surviving mutant ──

describe('post-implementation: sabotage gaps', () => {
  // LINEARIZATION's merge includes the bases list (survivor: C3 over the bases' linearizations
  // alone): C(A, B) with B(A) has no good head (A precedes B in the bases, B precedes A in L(B)), so
  // C has no linearization. BINDINGS: two unconditional defs, the LAST decides (survivor: the first
  // unconditional one). MANGLE strips EVERY leading `_` (survivor: one): in K, A = `_K__m`, and
  // `__K`'s `__m` mangles to `_K__m` too, so `__K` is the definer, not C: 0.8.
  it('an MRO with no good head, two unconditional defs, a class name with two leading underscores', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class A:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '',
        'class B(A):', // 6
        '    pass',
        '',
        '',
        'class C(A, B):', // 10
        '    def run(self):',
        '        self.m()', // 12
        '',
        '',
        'class Twice:', // 15
        '    def m(self):',
        '        return 1',
        '',
        '    def m(self):',
        '        return 2',
        '',
        '    def run(self):',
        '        self.m()', // 23
        '',
        '',
        'class __K:', // 26
        '    def __m(self):',
        '        return 1',
        '',
        '',
        'class K(__K):', // 31
        '    def run(self):',
        '        self.__m()', // 33
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:12 self.m'),
        'a.py:23 self.m: resolved - `a.py`/Twice#m(). a.py 0.8',
        'a.py:33 self.__m: resolved - `a.py`/__K#__m(). a.py 0.8',
      ].toSorted(),
    );
  });

  // PythonSelfHost.baseAnswer's batch carries `builtin` 'wildcard' in a file with a wildcard import
  // (survivor: always 'certain'). b.py's `object` base: python-path's rule 4 finds helpers nowhere,
  // so unresolved wildcard, OPAQUE; C's definer Base is not C: the strict rule refuses.
  it('a base `object` in a file with a wildcard import', async () => {
    const { lines } = await answered({
      'b.py': py(
        'from helpers import *',
        '',
        '',
        'class Base(object):',
        '    def m(self):',
        '        return 1',
      ),
      'a.py': py(
        'from b import Base',
        '',
        '',
        'class Other:', // 4
        '    def q(self):',
        '        return 1',
        '',
        '',
        'class C(Base, Other):', // 9
        '    def run(self):',
        '        self.m()', // 11
        '        self.q()',
      ),
    });
    expect(lines).toEqual([
      'a.py:11 self.m: resolved - `b.py`/Base#m(). b.py 0.8',
      refused('a.py:12 self.q'),
    ]);
  });

  // The batch's import sites carry `aliased` (survivor: dropped): `import pkg.impl as m` reads
  // `m.Shape` through module pkg.impl (decision 278), so the base is pkg/impl.py's Shape.
  it('a dotted base through an aliased whole-module import', async () => {
    const { lines } = await answered({
      'pkg/__init__.py': py('X = 1'),
      'pkg/impl.py': py('class Shape:', '    def area(self):', '        return 0'),
      'a.py': py(
        'import pkg.impl as m',
        '',
        '',
        'class C(m.Shape):',
        '    def run(self):',
        '        self.area()',
      ),
    });
    expect(lines).toEqual([
      'a.py:6 self.area: resolved - `pkg/impl.py`/Shape#area(). pkg/impl.py 0.8',
    ]);
  });

  // A base answer is per file (survivor: a memo keyed by the parts alone). In a.py's one batch, C's
  // site reads b.py's `Base` (c.py's) first; K's site then reads a.py's own `Base` (d.py's).
  it('two files whose bases spell the same name', async () => {
    const { lines } = await answered({
      'c.py': py('class Base:', '    def m(self):', '        return 1'),
      'd.py': py('class Base:', '    def m(self):', '        return 2'),
      'b.py': py('from c import Base', '', '', 'class Mid(Base):', '    pass'),
      'a.py': py(
        'from b import Mid', // 1
        'from d import Base',
        '',
        '',
        'class C(Mid):', // 5
        '    def run(self):',
        '        self.m()', // 7
        '',
        '',
        'class K(Base):', // 10
        '    def run(self):',
        '        self.m()', // 12
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:7 self.m: resolved - `c.py`/Base#m(). c.py 0.8',
        'a.py:12 self.m: resolved - `d.py`/Base#m(). d.py 0.8',
      ].toSorted(),
    );
  });

  // The batch's sites have scope `$root` (survivor: another scope, where an import binding answers
  // before symbolNamed): b.py imports Base and then defines its own, so Mid's base is b.py's Base
  // (python-path's rule 2 at $root), as in Python, where the class statement rebinds the name.
  it("a base name a file both imports and defines: the file's own class", async () => {
    const { lines } = await answered({
      'c.py': py('class Base:', '    def m(self):', '        return 1'),
      'b.py': py(
        'from c import Base',
        '',
        '',
        'class Base:',
        '    def m(self):',
        '        return 2',
        '',
        '',
        'class Mid(Base):',
        '    pass',
      ),
      'a.py': py(
        'from b import Mid',
        '',
        '',
        'class C(Mid):',
        '    def run(self):',
        '        self.m()',
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: resolved - `b.py`/Base#m(). b.py 0.8']);
  });

  // moduleFound is FIND of an ABSOLUTE module (survivor: relative depth 1). lib/b.py's `typing`
  // is the workspace's root typing.py (FIND: the importing directory, then the root), so `override`
  // names no STDLIB name and the decorator is not ALLOWED.
  it('a workspace typing.py found from a file in a package', async () => {
    const { lines } = await answered({
      'typing.py': py('X = 1'),
      'lib/__init__.py': py('X = 1'),
      'lib/b.py': py(
        'from typing import override',
        '',
        '',
        'class Base:',
        '    @override',
        '    def m(self):',
        '        return 1',
      ),
      'a.py': py(
        'from lib.b import Base',
        '',
        '',
        'class C(Base):',
        '    def run(self):',
        '        self.m()',
      ),
    });
    expect(lines).toEqual([refused('a.py:6 self.m')]);
  });

  // The base site carries every name part (survivor: the last one only). With `import b` alone,
  // `b.Base` is b.py's Base through decision 278; a bare `Base` is bound nowhere in a.py.
  it('a dotted base with only the whole-module import', async () => {
    const { lines } = await answered({
      'b.py': py('class Base:', '    def m(self):', '        return 1'),
      'a.py': py('import b', '', '', 'class C(b.Base):', '    def run(self):', '        self.m()'),
    });
    expect(lines).toEqual(['a.py:6 self.m: resolved - `b.py`/Base#m(). b.py 0.8']);
  });
});

// ── BMO-256 (controller decision 482): the nine widenings, over real Python. Expected values: CPython
// 3.12's data model applied by hand to each source (what the call runs when nothing outside the file
// changes the class), then python-self.ts's ANSWER for the confidence. ──

/** A class whose metaclass is `meta`, with a classmethod m that its classmethod run calls, on its 8th line. */
const metaUser = (meta: string): string[] => [
  `class ${meta}User(metaclass=${meta}):`,
  '    @classmethod',
  '    def m(cls):',
  '        return 1',
  '',
  '    @classmethod',
  '    def run(cls):',
  '        cls.m()',
];
/** `<name>.py`'s cls.m(), on row 11, answered by its own class's m at confidence `how`. */
const ownMeta = (name: string, how: string): string =>
  `${name}.py:11 cls.m: ${how === '0.5' ? 'ambiguous' : 'resolved'} - \`${name}.py\`/${name}User#m(). ${name}.py ${how}`;

describe('decision 482: calls the rule reads now', () => {
  // C-EXTRACT's WRITES and RECEIVER as the rule sees them. Lit writes other names through literal keys:
  // no effect. Own writes `m` so: the instance attribute hides the method, refused. Var's key is a
  // variable: dynamicWrites, ambiguous. Del deletes `self` after the call: still the parameter there.
  it('literal and computed __dict__ keys; a receiver deleted at the end', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class Lit:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.__dict__["x"] = 1',
        '        vars(self)["y"] = 2',
        '        self.m()', // 8
        '',
        '',
        'class Own:', // 11
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.__dict__["m"] = 1',
        '        self.m()', // 17
        '',
        '',
        'class Var:', // 20
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self, key):',
        '        self.__dict__[key] = 1',
        '        self.m()', // 26
        '',
        '',
        'class Del:', // 29
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 34
        '        del self',
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:8 self.m: resolved - `a.py`/Lit#m(). a.py 0.8',
        refused('a.py:17 self.m'),
        'a.py:26 self.m: ambiguous - `a.py`/Var#m(). a.py 0.5',
        'a.py:34 self.m: resolved - `a.py`/Del#m(). a.py 0.8',
      ].toSorted(),
    );
  });

  // SITE through `captures`: inner and deep close over run's self; own has its own self; Local's method
  // has Local's (Local binds no m); a nested def in a @staticmethod F is out of scope; make's cls is
  // closed over too. Base.n is overridden by Kid, so the closure's self.n() is ambiguous.
  it('a closure over self or cls', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class C:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def n(self):',
        '        return 1',
        '',
        '    @classmethod',
        '    def k(cls):',
        '        return 1',
        '',
        '    def run(self):', // 12
        '        def inner():',
        '            self.m()', // 14
        '',
        '            async def deep():',
        '                self.n()', // 17
        '',
        '            return deep',
        '',
        '        def own(self):',
        '            self.m()', // 22
        '',
        '        class Local:',
        '            def go(self):',
        '                self.m()', // 26
        '',
        '        return inner, own, Local',
        '',
        '    @classmethod',
        '    def make(cls):', // 31
        '        def inner():',
        '            cls.k()', // 33
        '',
        '        return inner',
        '',
        '    @staticmethod',
        '    def st(self):', // 38
        '        def inner():',
        '            self.m()', // 40
        '',
        '        return inner',
        '',
        '',
        'class Kid(C):', // 45
        '    def n(self):',
        '        return 2',
      ),
    });
    expect(lines).toEqual(
      [
        'a.py:14 self.m: resolved - `a.py`/C#m(). a.py 0.8',
        'a.py:17 self.n: ambiguous - `a.py`/C#n(). a.py 0.5',
        refused('a.py:22 self.m'),
        refused('a.py:26 self.m'),
        'a.py:33 cls.k: resolved - `a.py`/C#k(). a.py 0.8',
        refused('a.py:40 self.m'),
      ].toSorted(),
    );
  });

  // Allowlist B: each wraps the def and calls it (contextlib and functools give descriptors that bind
  // the receiver). cached_property is read, not called; wraps(g) returns whatever its argument gives.
  it('allowlist B on the definer, bare and called; cached_property and wraps refuse', async () => {
    const { lines } = await answered({
      'a.py': py(
        'import functools', // 1
        'from contextlib import asynccontextmanager, contextmanager',
        'from functools import cache, cached_property, lru_cache',
        '',
        '',
        'def g():', // 6
        '    return 1',
        '',
        '',
        'class C:', // 10
        '    @contextmanager',
        '    def a(self):',
        '        yield 1',
        '',
        '    @asynccontextmanager',
        '    async def b(self):',
        '        yield 1',
        '',
        '    @cache',
        '    def c(self):',
        '        return 1',
        '',
        '    @lru_cache',
        '    def d(self):',
        '        return 1',
        '',
        '    @functools.lru_cache(maxsize=None)',
        '    def e(self):',
        '        return 1',
        '',
        '    @cached_property',
        '    def f(self):',
        '        return g',
        '',
        '    @functools.wraps(g)',
        '    def h(self):',
        '        return 1',
        '',
        '    def run(self):', // 39
        '        self.a()',
        '        self.b()',
        '        self.c()',
        '        self.d()',
        '        self.e()',
        '        self.f()',
        '        self.h()', // 46
      ),
    });
    // The decorator calls are dotted call sites too; only the self sites are asked about here.
    expect(lines.filter((l) => l.includes(' self.'))).toEqual(
      [
        'a.py:40 self.a: resolved - `a.py`/C#a(). a.py 0.8',
        'a.py:41 self.b: resolved - `a.py`/C#b(). a.py 0.8',
        'a.py:42 self.c: resolved - `a.py`/C#c(). a.py 0.8',
        'a.py:43 self.d: resolved - `a.py`/C#d(). a.py 0.8',
        'a.py:44 self.e: resolved - `a.py`/C#e(). a.py 0.8',
        refused('a.py:45 self.f'),
        refused('a.py:46 self.h'),
      ].toSorted(),
    );
  });

  // METACLASS, one metaclass per shape, each on its own class. The five that still refuse: an mro()
  // (the bases' order is its choice), a __getattribute__ (it answers cls.m), a binding of the name, a
  // dynamic class body, an unreadable base. __new__ may add or replace attributes, __call__ may set
  // them on the instance: ambiguous. Reg binds nothing that type's own class building or lookup calls:
  // no effect. c.py reads its metaclass by import.
  it('a metaclass: no effect, ambiguous, and the five shapes that refuse', async () => {
    const shapes: readonly (readonly [string, readonly string[]])[] = [
      ['Reg(type)', ['    def register(cls):', '        return 1']],
      [
        'New(type)',
        ['    def __new__(mcs, n, b, ns):', '        return type.__new__(mcs, n, b, ns)'],
      ],
      ['Cal(type)', ['    def __call__(cls):', '        return type.__call__(cls)']],
      ['Mro(type)', ['    def mro(cls):', '        return type.mro(cls)']],
      ['Gab(type)', ['    def __getattribute__(cls, n):', '        return None']],
      ['Nam(type)', ['    def m(cls):', '        return 1']],
      ['Dyn(type)', ['    exec("m = 1")', '    x = 1']],
      ['Ext(ext.Meta)', ['    def register(cls):', '        return 1']],
    ];
    const files: Record<string, string> = {
      'metas.py': py(
        'import ext',
        ...shapes.flatMap(([head, body]) => ['', '', `class ${head}:`, ...body]),
      ),
      'c.py': py('from metas import Reg as R', '', '', ...metaUser('R')),
    };
    for (const [head] of shapes) {
      const name = head.slice(0, 3);
      files[`${name}.py`] = py(`from metas import ${name}`, '', '', ...metaUser(name));
    }
    const { lines } = await answered(files);
    expect(lines.filter((l) => l.includes('cls.m:'))).toEqual(
      [
        'c.py:11 cls.m: resolved - `c.py`/RUser#m(). c.py 0.8',
        ownMeta('Reg', '0.8'),
        ownMeta('New', '0.5'),
        ownMeta('Cal', '0.5'),
        refused('Mro.py:11 cls.m'),
        refused('Gab.py:11 cls.m'),
        refused('Nam.py:11 cls.m'),
        refused('Dyn.py:11 cls.m'),
        refused('Ext.py:11 cls.m'),
      ].toSorted(),
    );
  });

  // `Box[int]` is typing.Generic's alias of Box, whose __mro_entries__ gives Box. Reg2 answers the
  // subscript itself, so its value is unknown. Sub overrides get below Box[str]: Box's own site is
  // ambiguous.
  it('a subscripted Generic base: the class itself, and its subclasses count as overrides', async () => {
    const { lines } = await answered({
      'box.py': py(
        'from typing import Generic, TypeVar', // 1
        '',
        'T = TypeVar("T")',
        '',
        '',
        'class Box(Generic[T]):', // 6
        '    def get(self):',
        '        return 1',
        '',
        '    def put(self):',
        '        self.get()', // 11
        '',
        '',
        'class Reg2(Generic[T]):', // 14
        '    def __class_getitem__(cls, item):',
        '        return object',
        '',
        '    def get(self):',
        '        return 1',
      ),
      'use.py': py(
        'from box import Box, Reg2', // 1
        '',
        '',
        'class Ints(Box[int]):', // 4
        '    def run(self):',
        '        self.get()', // 6
        '',
        '',
        'class Strs(Box[str]):', // 9
        '    def get(self):',
        '        return 2',
        '',
        '',
        'class Own(Reg2[int]):', // 14
        '    def run(self):',
        '        self.get()', // 16
      ),
    });
    expect(lines).toEqual(
      [
        'box.py:11 self.get: ambiguous - `box.py`/Box#get(). box.py 0.5',
        'use.py:6 self.get: resolved - `box.py`/Box#get(). box.py 0.8',
        refused('use.py:16 self.get'),
      ].toSorted(),
    );
  });

  // The own package first: libs/ is no search root and no package, so `pkg` is a top-level package
  // whose directory is libs/pkg. The base's import and the dotted call both go through it.
  it('an absolute import of the own package, from a package under no search root', async () => {
    const { lines } = await answered({
      'libs/pkg/__init__.py': py('X = 1'),
      'libs/pkg/util.py': py('def helper():', '    return 1'),
      'libs/pkg/base.py': py('class Base:', '    def m(self):', '        return 1'),
      'libs/pkg/sub/__init__.py': py('Y = 1'),
      'libs/pkg/sub/a.py': py(
        'import pkg.util', // 1
        'from pkg.base import Base',
        '',
        '',
        'class C(Base):', // 5
        '    def run(self):',
        '        self.m()', // 7
        '        pkg.util.helper()',
      ),
    });
    expect(lines).toEqual([
      'libs/pkg/sub/a.py:7 self.m: resolved - `libs/pkg/base.py`/Base#m(). libs/pkg/base.py 0.8',
      'libs/pkg/sub/a.py:8 pkg.util.helper: resolved - `libs/pkg/util.py`/helper(). libs/pkg/util.py 0.8',
    ]);
  });

  // The workspace root /ws holds an __init__.py: its package is named by its directory, ws.
  it('the workspace root is itself the package', async () => {
    const { lines } = await answered({
      '__init__.py': py('X = 1'),
      'base.py': py('class Base:', '    def m(self):', '        return 1'),
      'a.py': py(
        'from ws.base import Base',
        '',
        '',
        'class C(Base):',
        '    def run(self):',
        '        self.m()', // 6
      ),
    });
    expect(lines).toEqual(['a.py:6 self.m: resolved - `base.py`/Base#m(). base.py 0.8']);
  });

  // Rounds two and three (test reviews): a call in a lambda of a class in the method has the method's
  // scope, but CPython calls Local's m through the lambda's own `self` (rows 7 and 14), an item's
  // through the comprehension's (22), and `_Local__p`, not `_C__p`, through the class's mangling (31).
  it('a lambda naming self in the body of a class in the method is out of scope', async () => {
    const { lines } = await answered({
      'a.py': py(
        'class C:', // 1
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        class Local:',
        '            f = lambda self: self.m()', // 7
        '',
        '        return Local',
        '',
        '    def deep(self):', // 11
        '        def inner():',
        '            class Local:',
        '                f = lambda self: self.m()', // 14
        '',
        '            return Local',
        '',
        '        return inner',
        '',
        '    def each(self, items):', // 20
        '        class Local:',
        '            f = [lambda: self.m() for self in items]', // 22
        '',
        '        return Local',
        '',
        '    def __p(self):', // 26
        '        return 1',
        '',
        '    def mangled(self):', // 29
        '        class Local:',
        '            f = lambda: self.__p()', // 31
        '',
        '        return Local',
      ),
    });
    expect(lines).toEqual(
      [
        refused('a.py:7 self.m'),
        refused('a.py:14 self.m'),
        refused('a.py:22 self.m'),
        refused('a.py:31 self.__p'),
      ].toSorted(),
    );
  });

  // Round two: decision 278's dotted-site rule on a metaclass. b.py's `metas` is bound by the loop too,
  // so `metas.Reg` there may be any object; a.py's is the import alone, and Reg has no effect.
  it('a dotted metaclass whose first name something else binds refuses', async () => {
    const user = [
      'class K(metaclass=metas.Reg):',
      '    def m(self):',
      '        return 1',
      '',
      '    def run(self):',
      '        self.m()',
    ];
    const { lines } = await answered({
      'metas.py': py('class Reg(type):', '    def register(cls):', '        return 1'),
      'a.py': py('import metas', '', '', ...user), // self.m() on row 9
      'b.py': py('import metas', '', 'for metas in fake():', '    pass', '', '', ...user), // row 12
    });
    expect(lines).toEqual([
      'a.py:9 self.m: resolved - `a.py`/K#m(). a.py 0.8',
      refused('b.py:12 self.m'),
    ]);
  });

  // Round two: CPython drops `Generic[T]` before a subscripted base, so Both's one base is Foo, and Foo's
  // own self site still resolves (Both's lookup agrees).
  it('Generic[T] written before a subscripted base', async () => {
    const { lines } = await answered({
      'a.py': py(
        'from typing import Generic, TypeVar', // 1
        '',
        'T = TypeVar("T")',
        '',
        '',
        'class Foo(Generic[T]):', // 6
        '    def m(self):',
        '        return 1',
        '',
        '    def run(self):',
        '        self.m()', // 11
        '',
        '',
        'class Both(Generic[T], Foo[T]):', // 14
        '    def own(self):',
        '        return 1',
        '',
        '    def go(self):',
        '        self.own()', // 19
        '        self.m()',
      ),
    });
    expect(lines).toEqual([
      'a.py:11 self.m: resolved - `a.py`/Foo#m(). a.py 0.8',
      'a.py:19 self.own: resolved - `a.py`/Both#own(). a.py 0.8',
      'a.py:20 self.m: resolved - `a.py`/Foo#m(). a.py 0.8',
    ]);
  });
});
