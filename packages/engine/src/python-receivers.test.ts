// Python's typed receivers, `x.m()` with x's class named by the source (BMO-265, controller decision
// 506), end to end over real parsed files: the Extractor's pythonReceiver and variables, the lookup, and
// python-path's PythonReceiverRule. Expected values are decision 506 (a to d) and the two files' rule
// docs (python-receivers.ts in packages/extract and packages/resolve) applied by hand to the source
// text, with Python's data model (3.3.2 and the method resolution order); never captured from running
// cpg. `=` is a resolved answer, `~` an ambiguous one (the def named first, then, BMO-266, after each `|`
// the other candidates in the answer's order), `-` none (`receiver-unknown`).
import { createHash } from 'node:crypto';
import type { ExtractedFile } from '@cpg/extract';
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

/** Drops the first line break and the common indentation of a program written in a template. */
function dedent(text: string): string {
  const lines = text.replace(/^\n/, '').trimEnd().split('\n');
  const margin = Math.min(
    ...lines.filter((l) => l.trim() !== '').map((l) => l.length - l.trimStart().length),
  );
  return `${lines.map((l) => l.slice(margin)).join('\n')}\n`;
}

type Files = Readonly<Record<string, string>>;

/** The answers of main.py's calls of an attribute, in source order, as `L<line> <call> <answer>`. */
async function answers(files: Files): Promise<string[]> {
  const registry = createLanguageRegistry();
  for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
  registry.freeze();
  const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });
  const out: ExtractedFile[] = [];
  for (const [path, text] of Object.entries(files)) {
    const bytes = new TextEncoder().encode(dedent(text));
    const at = path.lastIndexOf('/');
    const walked = {
      path: wp(path),
      parent: wp(at === -1 ? '.' : path.slice(0, at)),
      language: 'python',
      sizeBytes: bytes.byteLength,
      revision_id: createHash('sha256').update(bytes).digest('hex'),
    };
    // oxlint-disable-next-line no-await-in-loop -- one parse at a time
    const result = await tier.run(walked, bytes);
    if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code} ${result.message}`);
    out.push(result.file);
  }
  const sealed = sealExtractedFiles(out);
  if (sealed.kind !== 'ok') throw new Error('seal failed');
  const resolver = new PythonPathResolver();
  await resolver.open({ rootPath: '/ws', definitions: createDefinitionLookup(sealed.set) });
  const sites = sealed.set.files.get(wp('main.py'))?.refSites ?? [];
  const { resolutions } = await resolver.resolve(wp('main.py'), sites);
  return sites
    .map((s, i) => ({ s, r: resolutions[i] }))
    .filter(({ s }) => s.kind === 'call' && (s.computedReceiver === true || s.nameParts.length > 1))
    .toSorted(
      (a, b) => a.s.position.row - b.s.position.row || a.s.position.column - b.s.position.column,
    )
    .map(({ s, r }) => {
      const call = `${s.computedReceiver === true ? '()' : s.nameParts.slice(0, -1).join('.')}.${s.nameParts.at(-1) ?? ''}`;
      const others = (r?.candidates ?? []).filter((c) => c.fqn !== r?.target?.fqn);
      const target = [plain(r?.target?.fqn ?? ''), ...others.map((c) => plain(c.fqn))].join(' | ');
      const mark = r?.status === 'resolved' ? '=' : r?.status === 'ambiguous' ? '~' : undefined;
      const answer = mark === undefined ? `- ${String(r?.reason)}` : `${mark} ${target}`;
      return `L${String(s.position.row + 1)} ${call} ${answer}`;
    });
}

const MODELS = `
  from abc import ABC, abstractmethod
  from typing import Protocol
  from outside import External
  class Base:
      kind = 1
      def save(self): pass
      def only(self): pass
      @property
      def size(self): return 1
      @staticmethod
      def make(): pass
      @classmethod
      def load(cls): pass
      @External.wraps
      def odd(self): pass
  class Child(Base):
      def save(self): pass
  class Leaf(Base): pass
  class Solo:
      def __init__(self): self.hook = None
      def save(self): pass
      def run(self): pass
      def hook(self): pass
  class Made:
      def __new__(cls): return object.__new__(cls)
      def run(self): pass
      def stay(self): pass
  class SubMade(Made):
      def run(self): pass
  class Meta(type):
      def __call__(cls): return 1
  class Single(metaclass=Meta):
      def run(self): pass
      def stay(self): pass
  class SubSingle(Single):
      def run(self): pass
  class Dyn:
      def real(self): pass
      def __getattr__(self, name): return name
  class Model(External):
      def run(self): pass
  class Quiet:
      def hush(self): pass
  class Mixed(External, Quiet): pass
  class Shape(Protocol):
      def area(self): ...
  class Square(Shape):
      def area(self): return 1
  class Plan(ABC):
      @abstractmethod
      def step(self): pass
      def walk(self): pass
  class DayPlan(Plan):
      def step(self): pass
`;

/** An fqn as these tables write it: no backticks, no trailing `().`. */
const plain = (fqn: string): string => fqn.replaceAll('`', '').replace(/\(\)\.$/, '');

const NONE = '- receiver-unknown';
const IMPORTS =
  'from models import Base, Child, Leaf, Solo, Made, Single, Dyn, Model, Mixed, Shape, Square, Plan, DayPlan';
type Case = readonly [title: string, main: string, expected: readonly string[]];
/** Each case's main.py is IMPORTS as line 1, then its own text from line 2. */
const ask = (main: string, extra: Files = {}): Promise<string[]> =>
  answers({ 'models.py': MODELS, 'main.py': `${IMPORTS}\n${dedent(main)}`, ...extra });

describe('an object built by C(...): the one def its class order finds (506b)', () => {
  it.each<Case>([
    [
      'its own method, an inherited one, and an overriding one',
      `
        def f():
            x = Base()
            x.save()
            y = Leaf()
            y.save()
            y.only()
            z = Child()
            z.save()
            Base().only()`,
      [
        'L4 x.save = models.py/Base#save',
        'L6 y.save = models.py/Base#save',
        'L7 y.only = models.py/Base#only',
        'L9 z.save = models.py/Child#save',
        'L10 ().only = models.py/Base#only',
      ],
    ],
    [
      'a static and a class method; a member that is no plain def is refused',
      `
        def f():
            x = Base()
            x.make()
            x.load()
            x.kind()
            x.size()
            x.odd()
            x.missing()`,
      [
        'L4 x.make = models.py/Base#make',
        'L5 x.load = models.py/Base#load',
        `L6 x.kind ${NONE}`,
        `L7 x.size ${NONE}`,
        `L8 x.odd ${NONE}`,
        `L9 x.missing ${NONE}`,
      ],
    ],
    [
      'a method an instance attribute of the class may hide',
      `
        x = Solo()
        x.hook()
        x.run()`,
      [`L3 x.hook ${NONE}`, 'L4 x.run = models.py/Solo#run'],
    ],
    [
      '__new__ and a metaclass __call__ may build another object: never certain (3.3.1)',
      `
        a = Made()
        a.run()
        a.stay()
        b = Single()
        b.run()
        b.stay()`,
      [
        'L3 a.run ~ models.py/Made#run',
        'L4 a.stay ~ models.py/Made#stay',
        'L6 b.run ~ models.py/Single#run',
        'L7 b.stay ~ models.py/Single#stay',
      ],
    ],
    [
      '__getattr__ answers only what normal lookup does not find (506d)',
      `
        x = Dyn()
        x.real()
        x.other()`,
      ['L3 x.real = models.py/Dyn#real', `L4 x.other ${NONE}`],
    ],
    [
      'a base outside the project hides only what it may define first (506d)',
      `
        x = Model()
        x.run()
        x.fit()
        y = Mixed()
        y.hush()`,
      ['L3 x.run = models.py/Model#run', `L4 x.fit ${NONE}`, `L6 y.hush ${NONE}`],
    ],
  ])('%s', async (_title, main, expected) => {
    expect(await ask(main)).toEqual(expected);
  });
});

describe('an object known by an annotation: the self.m() override rule (506b)', () => {
  it.each<Case>([
    [
      'ambiguous exactly when a project subclass overrides the method',
      `
        def f(a: Base, b: Child, c: 'Base | None', d: Solo = None):
            a.save()
            a.only()
            b.save()
            b.only()
            c.save()
            c.only()
            d.run()`,
      [
        'L3 a.save ~ models.py/Base#save | models.py/Child#save',
        'L4 a.only = models.py/Base#only',
        'L5 b.save = models.py/Child#save',
        'L6 b.only = models.py/Base#only',
        'L7 c.save ~ models.py/Base#save | models.py/Child#save',
        'L8 c.only = models.py/Base#only',
        'L9 d.run = models.py/Solo#run',
      ],
    ],
    // Round two (BMO-266 test review, #8): Single's metaclass already leaves the answer open.
    [
      'a class whose own def is uncertain: its overrides are candidates too',
      `
        def f(s: Single):
            s.run()
            s.stay()`,
      [
        'L3 s.run ~ models.py/Single#run | models.py/SubSingle#run',
        'L4 s.stay ~ models.py/Single#stay',
      ],
    ],
    [
      'an abstract method its subclass defines; one nobody overrides',
      `
        def f(p: Plan, q: DayPlan):
            p.step()
            p.walk()
            q.step()`,
      [
        'L3 p.step ~ models.py/Plan#step | models.py/DayPlan#step',
        'L4 p.walk = models.py/Plan#walk',
        'L5 q.step = models.py/DayPlan#step',
      ],
    ],
    [
      'a Protocol: the object need not derive from it; a class that does is ordinary',
      `
        def f(s: Shape, t: Square):
            s.area()
            t.area()
            Square().area()`,
      [
        'L3 s.area ~ models.py/Shape#area | models.py/Square#area',
        'L4 t.area = models.py/Square#area',
        'L5 ().area = models.py/Square#area',
      ],
    ],
    [
      'a Protocol that no class implements is open all the same, from typing or typing_extensions',
      `
        from typing import Protocol
        import typing_extensions as te
        class Pings(Protocol):
            def ping(self): ...
        class Pongs(te.Protocol):
            def pong(self): ...
        def f(a: Pings, b: Pongs):
            a.ping()
            b.pong()`,
      ['L9 a.ping ~ main.py/Pings#ping', 'L10 b.pong ~ main.py/Pongs#pong'],
    ],
    [
      'a value built under an annotation is exact; one nobody can read is the annotation',
      `
        def f(g):
            x: Base = Child()
            x.save()
            y: Base = g()
            y.save()
            z: Base = undefined()
            z.only()`,
      [
        'L4 x.save = models.py/Child#save',
        'L6 y.save ~ models.py/Base#save | models.py/Child#save',
        'L8 z.only = models.py/Base#only',
      ],
    ],
    [
      'a parameter is the argument only until it is bound again; a declaration stores nothing',
      `
        def f(x: Base, g):
            x = x.only()
            x.save()
            y: Base
            y = Child()
            y.save()
            z = Child()
            z: Base
            z.save()`,
      [
        'L3 x.only = models.py/Base#only',
        `L4 x.save ${NONE}`,
        'L7 y.save = models.py/Child#save',
        'L10 z.save = models.py/Child#save',
      ],
    ],
    [
      'a private name is mangled with the class around the call, not the receiver’s (6.2.1)',
      `
        class Hid:
            def __hid(self): pass
            def __str__(self): return ''
            def same(self, o: 'Hid'): o.__hid()
        class K:
            def go(self, o: Hid): o.__hid()
        def f(o: Hid):
            o.__hid()
            Hid().__str__()`,
      [
        `L5 o.__hid ${NONE}`,
        `L7 o.__hid ${NONE}`,
        `L9 o.__hid ${NONE}`,
        'L10 ().__str__ = main.py/Hid#__str__',
      ],
    ],
    [
      'every typing wrapper: Union, Final, ClassVar; the name written is the one read',
      `
        from typing import ClassVar, Final, Union, Union as U
        def f(a: Union[Base, None], b: Union[Solo, Base], c: U[Base, None]):
            a.only()
            b.save()
            c.only()
            d: Final[Base] = undefined()
            d.only()
            e: ClassVar[Base] = undefined()
            e.only()`,
      [
        'L4 a.only = models.py/Base#only',
        'L5 b.save ~ models.py/Solo#save | models.py/Base#save | models.py/Child#save',
        `L6 c.only ${NONE}`,
        'L8 d.only = models.py/Base#only',
        'L10 e.only = models.py/Base#only',
      ],
    ],
    [
      "the wrappers must be typing's: by name, by module; not bound, refused",
      `
        import typing as t
        from typing import Optional, Union as U
        from typing_extensions import Annotated
        def f(a: Optional[Base], b: t.Optional[Base], c: Annotated[Base, 1], d: Union[Base, None]):
            a.only()
            b.only()
            c.only()
            d.only()`,
      [
        'L6 a.only = models.py/Base#only',
        'L7 b.only = models.py/Base#only',
        'L8 c.only = models.py/Base#only',
        `L9 d.only ${NONE}`,
      ],
    ],
    [
      'a container or type[...] of the class is not the class',
      `
        def f(a: list[Base], b: type[Base], c: dict[str, Base]):
            a.only()
            b.only()
            c.only()`,
      [`L3 a.only ${NONE}`, `L4 b.only ${NONE}`, `L5 c.only ${NONE}`],
    ],
  ])('%s', async (_title, main, expected) => {
    expect(await ask(main)).toEqual(expected);
  });
});

// BMO-266 (controller decision 510): what the call may run when the object is of a subclass. Gen's base is
// outside the project, so nothing proves what `Gen[int]` gives; the source still names Gen. Asked of Gen:
// Named's run and Far's (two levels down, in another file), each once; Same has Named's; Off's is a
// property, and Alike's Gen is the outside module's. CPython 3.12, with a plain class as External: Named,
// Same, Mid and Far are subclasses of Gen, and their objects run Named's, Named's, Named's and Far's.
describe('every override the source names is a candidate (BMO-266)', () => {
  it.each<Case>([
    [
      'through a subscripted base, several levels down, in another file; never a property or a namesake',
      `
        from typing import Generic, TypeVar
        import outside
        T = TypeVar('T')
        class Gen(outside.External, Generic[T]):
            def run(self): pass
            def stop(self): pass
        class Named(Gen[int]):
            def run(self): pass
        class Same(Named): pass
        class Off(Gen[str]):
            @property
            def run(self): return print
        class Alike(outside.Gen):
            def run(self): pass
            def stop(self): pass
        def f(g: Gen, n: Named, o: 'Gen | Solo'):
            g.run()
            n.run()
            g.stop()
            o.run()`,
      [
        'L18 g.run ~ main.py/Gen#run | far.py/Far#run | main.py/Named#run',
        'L19 n.run ~ main.py/Named#run | far.py/Far#run',
        'L20 g.stop ~ main.py/Gen#stop',
        'L21 o.run ~ main.py/Gen#run | far.py/Far#run | main.py/Named#run | models.py/Solo#run',
      ],
    ],
  ])('%s', async (_title, main, expected) => {
    const far = `
      from main import Same
      class Mid(Same): pass
      class Far(Mid):
          def run(self): pass
    `;
    expect(await ask(main, { 'far.py': far })).toEqual(expected);
  });
});

describe('several values in reach (506c)', () => {
  it.each<Case>([
    [
      'one def for every class is that def; different ones are ambiguous, each a candidate, the first named',
      `
        def f(c, u: Solo | Base):
            x = Child() if c else Leaf()
            x.only()
            x.save()
            y = Solo()
            if c:
                y = Base()
            y.save()
            u.save()`,
      [
        'L4 x.only = models.py/Base#only',
        // x and y are built, so no subclass of Leaf or Base is asked; u is only annotated.
        'L5 x.save ~ models.py/Child#save | models.py/Base#save',
        'L9 y.save ~ models.py/Solo#save | models.py/Base#save',
        'L10 u.save ~ models.py/Solo#save | models.py/Base#save | models.py/Child#save',
      ],
    ],
    [
      'a class that has no such method, or one outside the project, leaves it ambiguous',
      `
        from outside import External
        def f(a: Base | Solo, b: Base | str, c: External | Base, d: str | External):
            a.run()
            b.only()
            c.only()
            d.only()`,
      [
        'L4 a.run ~ models.py/Solo#run',
        'L5 b.only ~ models.py/Base#only',
        'L6 c.only ~ models.py/Base#only',
        `L7 d.only ${NONE}`,
      ],
    ],
    [
      'one value nobody can read refuses the call (506d)',
      `
        def make(): return Base()
        def f(c, o):
            x = Base()
            if c:
                x = make()
            x.only()
            y = o or Base()
            y.only()
            z = make()
            z.only()`,
      [`L7 x.only ${NONE}`, `L9 y.only ${NONE}`, `L11 z.only ${NONE}`],
    ],
    [
      'a call of anything outside may give any object of the project (506d)',
      `
        import outside
        from outside import External
        def f(c, it):
            x = next(it) if c else Base()
            x.only()
            y = External() if c else Base()
            y.only()
            z = Base()
            if c:
                z = outside.make()
            z.only()`,
      [
        `L6 x.only ${NONE}`,
        `L8 y.only ${NONE}`,
        `L11 outside.make - module-not-found`,
        `L12 z.only ${NONE}`,
      ],
    ],
  ])('%s', async (_title, main, expected) => {
    expect(await ask(main)).toEqual(expected);
  });
});

describe('which class the name is (506a, 506d)', () => {
  it.each<readonly [title: string, main: string, expected: readonly string[], extra: Files]>([
    [
      'an alias import, a module attribute, a package re-export',
      `
        from models import Base as B
        import models
        import pkg
        from pkg import Again
        B().only()
        models.Base().only()
        pkg.Again().only()
        Again().only()`,
      [
        'L6 ().only = models.py/Base#only',
        'L7 models.Base = models.py/Base#',
        'L7 ().only = models.py/Base#only',
        'L8 pkg.Again = models.py/Base#',
        'L8 ().only = models.py/Base#only',
        'L9 ().only = models.py/Base#only',
      ],
      {
        'pkg/__init__.py': 'from models import Base as Again\n',
      },
    ],
    [
      'an import in the function, and one for type checkers alone',
      `
        from __future__ import annotations
        from typing import TYPE_CHECKING
        if TYPE_CHECKING:
            from late import Late
        def f(x: Late):
            from late import Late as L
            import late as m
            x.go()
            y = L()
            y.go()
            z = m.Late()
            z.go()`,
      [
        'L9 x.go = late.py/Late#go',
        'L11 y.go = late.py/Late#go',
        'L12 m.Late = late.py/Late#',
        'L13 z.go = late.py/Late#go',
      ],
      { 'late.py': 'class Late:\n    def go(self): pass\n' },
    ],
    [
      'a name that is no single class of the project',
      `
        from outside import External
        Wrapped = External.wrap(Base)
        if External:
            class Twice:
                def go(self): pass
        else:
            class Twice:
                def go(self): pass
        def build(): pass
        def f(a: External, b: Wrapped, c: Nowhere):
            a.only()
            b.only()
            c.only()
            Wrapped().only()
            Twice().go()
            build().go()`,
      [
        `L3 External.wrap ${NONE}`,
        `L12 a.only ${NONE}`,
        `L13 b.only ${NONE}`,
        `L14 c.only ${NONE}`,
        `L15 ().only ${NONE}`,
        `L16 ().go ${NONE}`,
        `L17 ().go ${NONE}`,
      ],
      {},
    ],
    [
      'a class whose name the module binds to a call’s result; a fallback import is the try’s (decision 166)',
      `
        class K:
            def go(self): pass
        K = undefined(K)
        Base = undefined(Base)
        try:
            from near import Near
        except ImportError:
            from far import Near
        K().go()
        Base().only()
        Near().go()
        def f(k: K, b: Base, n: Near):
            k.go()
            b.only()
            n.go()`,
      [
        `L10 ().go ${NONE}`,
        `L11 ().only ${NONE}`,
        'L12 ().go = near.py/Near#go',
        `L14 k.go ${NONE}`,
        `L15 b.only ${NONE}`,
        'L16 n.go = near.py/Near#go',
      ],
      {
        'near.py': 'class Near:\n    def go(self): pass\n',
        'far.py': 'class Near:\n    def go(self): pass\n',
      },
    ],
    [
      'a function’s import before the module’s class of that name; a class name a function rebinds',
      `
        class Local:
            def only(self): pass
        def f():
            from models import Solo, Base as Local
            Local().only()
        Local().only()
        def swap():
            global Child
            Child = undefined(Child)
        Child().only()
        Leaf().only()`,
      [
        'L6 ().only = models.py/Base#only',
        'L7 ().only = main.py/Local#only',
        `L11 ().only ${NONE}`,
        'L12 ().only = models.py/Base#only',
      ],
      {},
    ],
    [
      'one name for two classes in two files; a module reached through another import of it',
      `
        from models import Base as Thing
        from state import other
        import pack as p
        import pack.deep
        Thing().save()
        other.save()
        p.deep.Deep().go()`,
      [
        'L6 ().save = models.py/Base#save',
        'L7 other.save = models.py/Solo#save',
        'L8 p.deep.Deep = pack/deep.py/Deep#',
        'L8 ().go = pack/deep.py/Deep#go',
      ],
      {
        'state.py': 'from models import Solo as Thing\nother = Thing()\n',
        'pack/__init__.py': '',
        'pack/deep.py': 'class Deep:\n    def go(self): pass\n',
      },
    ],
    [
      'a name that only `global` writes bind',
      `
        def start():
            global shared
            shared = Base()
        def use():
            shared.only()`,
      ['L6 shared.only = models.py/Base#only'],
      {},
    ],
    [
      'an attribute written on the name, in the same scope',
      `
        def f(x: Base, y: Base):
            x.only = print
            x.only()
            y.only()`,
      [`L4 x.only ${NONE}`, 'L5 y.only = models.py/Base#only'],
      {},
    ],
  ])('%s', async (_title, main, expected, extra) => {
    expect(await ask(main, extra)).toEqual(expected);
  });
});

describe('a module-level variable of another file (506a)', () => {
  const STATE = `
    import models as m
    from typing import Optional
    from models import Base, Child, Solo
    built = Base()
    typed: Base = make()
    maybe: Optional[Base] = None
    late = None
    def start():
        global late
        late = m.Child()
    either = Base()
    either = Solo()
    plain = make()
    half = Base()
    half = make()
    def make(): pass
    shared = Base()
    shared.save = print
    ahead: Base
    ahead = Child()
    inner = None
    def begin():
        global inner
        from models import Solo as Child
        inner = Child()
  `;
  it.each<Case>([
    [
      'built, annotated, set by a global write, rebound',
      `
        from state import built, typed, maybe, late as l, either, plain, half
        built.save()
        typed.save()
        typed.only()
        maybe.only()
        l.save()
        either.save()
        plain.save()
        half.save()
        def f():
            built.only()`,
      [
        'L3 built.save = models.py/Base#save',
        'L4 typed.save ~ models.py/Base#save | models.py/Child#save',
        'L5 typed.only = models.py/Base#only',
        'L6 maybe.only = models.py/Base#only',
        'L7 l.save = models.py/Child#save',
        'L8 either.save ~ models.py/Base#save | models.py/Solo#save',
        `L9 plain.save ${NONE}`,
        `L10 half.save ${NONE}`,
        'L12 built.only = models.py/Base#only',
      ],
    ],
    [
      'an attribute its own file writes, a declaration before the value, a class the writer imports',
      `
        from state import shared, ahead, inner
        shared.save()
        shared.only()
        ahead.save()
        inner.run()
        inner.save()`,
      [
        `L3 shared.save ${NONE}`,
        'L4 shared.only = models.py/Base#only',
        'L5 ahead.save = models.py/Child#save',
        'L6 inner.run = models.py/Solo#run',
        'L7 inner.save = models.py/Solo#save',
      ],
    ],
    [
      'through a package, and in a function of its own',
      `
        from pack import shared
        def f():
            from state import built
            built.only()
            shared.only()`,
      ['L5 built.only = models.py/Base#only', 'L6 shared.only = models.py/Base#only'],
    ],
    [
      'a name the importing file writes an attribute on, or binds again',
      `
        from state import built, typed
        built.save = print
        built.save()
        built.only()
        def f(c, o):
            global typed
            if c:
                typed = o
        typed.only()
        from state import late
        for late in undefined:
            late.only()`,
      [
        `L4 built.save ${NONE}`,
        'L5 built.only = models.py/Base#only',
        `L10 typed.only ${NONE}`,
        `L13 late.only ${NONE}`,
      ],
    ],
  ])('%s', async (_title, main, expected) => {
    const files = { 'state.py': STATE, 'pack/__init__.py': 'from state import built as shared\n' };
    expect(await ask(main, files)).toEqual(expected);
  });
});

describe('the rules that answered before are unchanged', () => {
  it.each<Case>([
    [
      'self.m(), a module function and an untyped receiver',
      `
        import models
        class K(Base):
            def go(self: Solo, o):
                self.only()
                o.only()
        models.nothing()`,
      [
        'L5 self.only = models.py/Base#only',
        `L6 o.only ${NONE}`,
        'L7 models.nothing - name-not-exported',
      ],
    ],
  ])('%s', async (_title, main, expected) => {
    expect(await ask(main)).toEqual(expected);
  });
});
