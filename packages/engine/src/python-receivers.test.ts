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
      'a container of the class is not the class; type[...] is the class itself (BMO-271)',
      `
        def f(a: list[Base], b: type[Base], c: dict[str, Base]):
            a.only()
            b.only(1)
            c.only()`,
      [`L3 a.only ${NONE}`, 'L4 b.only = models.py/Base#only', `L5 c.only ${NONE}`],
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

// BMO-271 (controller decision 526): `C.m()`, the class itself as the receiver. Expected values are
// decision 526 (b, c) applied by hand with Python's data model: an attribute of a class is looked up on a
// data descriptor of its metaclass, then on the class's own method resolution order, then on the metaclass
// (reference 3.3.2.3 and 3.3.3), and nothing a subclass or an object holds takes part.
describe('C.m(): the def the class’s own order finds (BMO-271, 526b)', () => {
  it.each<readonly [title: string, main: string, expected: readonly string[], extra: Files]>([
    [
      'a class method, a static one and a plain def; inherited; an override on the class, never below it',
      `
        Base.load()
        Base.make()
        Base.save(1)
        Leaf.load()
        Child.save(1)
        Child.only(1)
        Plan.step(1)
        Shape.area(1)`,
      [
        'L2 Base.load = models.py/Base#load',
        'L3 Base.make = models.py/Base#make',
        'L4 Base.save = models.py/Base#save',
        'L5 Leaf.load = models.py/Base#load',
        'L6 Child.save = models.py/Child#save',
        'L7 Child.only = models.py/Base#only',
        'L8 Plan.step = models.py/Plan#step',
        'L9 Shape.area = models.py/Shape#area',
      ],
      {},
    ],
    [
      'no call target: a property, a value, an unknown decorator, no such name; a name an outside base may hold',
      `
        Base.size()
        Base.kind()
        Base.odd()
        Base.missing()
        Base.mro()
        Mixed.hush(1)
        Model.fit()
        Model.run(1)`,
      [
        `L2 Base.size ${NONE}`,
        `L3 Base.kind ${NONE}`,
        `L4 Base.odd ${NONE}`,
        `L5 Base.missing ${NONE}`,
        `L6 Base.mro ${NONE}`,
        `L7 Mixed.hush ${NONE}`,
        `L8 Model.fit ${NONE}`,
        'L9 Model.run = models.py/Model#run',
      ],
      {},
    ],
    [
      'every way to name the class: an alias, a module, a re-export, this file, a function, a nested class',
      `
        from models import Base as B
        import models
        import pkg
        class Here:
            def go(self): pass
            class Inner:
                def run(self): pass
        def f():
            from late import Late
            import late as l
            class Own:
                def run(self): pass
            Late.go(1)
            l.Late.go(1)
            Own.run(1)
            Here.go(1)
        B.load()
        models.Base.load()
        pkg.Again.load()
        Here.go(1)
        Here.Inner.run(1)
        Here.Inner()`,
      [
        'L14 Late.go = late.py/Late#go',
        'L15 l.Late.go = late.py/Late#go',
        'L16 Own.run = main.py/f().Own#run',
        'L17 Here.go = main.py/Here#go',
        'L18 B.load = models.py/Base#load',
        'L19 models.Base.load = models.py/Base#load',
        'L20 pkg.Again.load = models.py/Base#load',
        'L21 Here.go = main.py/Here#go',
        'L22 Here.Inner.run = main.py/Here#Inner#run',
        'L23 Here.Inner = main.py/Here#Inner#',
      ],
      {
        'pkg/__init__.py': 'from models import Base as Again\n',
        'late.py': 'class Late:\n    def go(self): pass\n',
      },
    ],
    [
      'a name that holds the class: an alias here or in another file, of one class or of either of two',
      `
        import models
        import state
        from state import Alias, Either, Half
        _S = Base
        T = models.Child
        def f():
            s = _S
            s.load()
            T.save(1)
        _S.load()
        Alias.load()
        state.Alias.load()
        Either.save(1)
        Half.save(1)
        state.Deep.Inner.run(1)`,
      [
        'L9 s.load = models.py/Base#load',
        'L10 T.save = models.py/Child#save',
        'L11 _S.load = models.py/Base#load',
        'L12 Alias.load = models.py/Base#load',
        'L13 state.Alias.load = models.py/Base#load',
        'L14 Either.save ~ models.py/Base#save | models.py/Solo#save',
        `L15 Half.save ${NONE}`,
        'L16 state.Deep.Inner.run = state.py/Outer#Inner#run',
      ],
      {
        'state.py': `
          from models import Base, Solo
          Alias = Base
          Either = Base
          Either = Solo
          Half = Base
          Half = make()
          class Outer:
              class Inner:
                  def run(self): pass
          Deep = Outer
        `,
      },
    ],
    [
      'one class that a function imports twice; either of two classes under one name',
      `
        def f(c):
            if c:
                from models import Base as X
                from models import Base as Y
            else:
                from pkg import Again as X
                from models import Solo as Y
            X.load()
            Y.save(1)`,
      ['L9 X.load = models.py/Base#load', 'L10 Y.save ~ models.py/Base#save | models.py/Solo#save'],
      { 'pkg/__init__.py': 'from models import Base as Again\n' },
    ],
    [
      'type[C] and typing’s Type[C]: the class or one below it, so the override rule; never another Type',
      `
        from typing import Type
        from outside import Type as Other
        def f(a: type[Base], b: Type[Child], c: 'type[Base] | None', d: Other[Base], e: type[type[Base]]):
            a.load()
            a.save(1)
            b.save(1)
            c.load()
            d.load()
            e.load()`,
      [
        'L5 a.load = models.py/Base#load',
        'L6 a.save ~ models.py/Base#save | models.py/Child#save',
        'L7 b.save = models.py/Child#save',
        'L8 c.load = models.py/Base#load',
        `L9 d.load ${NONE}`,
        `L10 e.load ${NONE}`,
      ],
      {},
    ],
    [
      'a private name is mangled with the class around the call (6.2.1); a special name is not',
      `
        class Hid(Solo):
            def __init__(self): Solo.__init__(self)
            def __mk(self): pass
            def go(self): Hid.__mk(self)
        class Other:
            def go(self): Hid.__mk(self)
        Hid.__mk(1)`,
      [
        'L3 Solo.__init__ = models.py/Solo#__init__',
        'L5 Hid.__mk = main.py/Hid#__mk',
        `L7 Hid.__mk ${NONE}`,
        `L8 Hid.__mk ${NONE}`,
      ],
      {},
    ],
    [
      'a classmethod whose own class changes nothing; one that gives something else',
      `
        class same(classmethod):
            def __get__(self, obj, cls=None):
                if obj is not None:
                    raise AttributeError
                return super().__get__(obj, cls)
        class still(same): pass
        class changed(classmethod):
            def __get__(self, obj, cls=None):
                return print
        class V:
            @same
            def a(cls): pass
            @still
            def b(cls): pass
            @changed
            def c(cls): pass
        V.a()
        V.b()
        V.c()`,
      [
        'L6 ().__get__ - receiver-unknown',
        'L18 V.a = main.py/V#a',
        'L19 V.b = main.py/V#b',
        `L20 V.c ${NONE}`,
      ],
      {},
    ],
    [
      'a name that two imports of the module may bind, itself and through an alias; one a function around imports',
      `
        if undefined: from near import Here
        else: from models import Solo as Here
        Here.save(1)
        S = Here
        S.save(1)
        def f():
            from models import Leaf as Near
            def g(): Near.load()`,
      [
        'L4 Here.save ~ near.py/Here#save | models.py/Solo#save',
        'L6 S.save ~ near.py/Here#save | models.py/Solo#save',
        'L9 Near.load = models.py/Base#load',
      ],
      { 'near.py': 'class Here:\n    def save(self): pass\n' },
    ],
    [
      'a descriptor class counts as the one builtin it derives from, and only as these two',
      `
        from outside import External
        class prop(property):
            def __get__(self, obj, cls=None): return super().__get__(obj, cls)
        class mix(classmethod, External):
            def __get__(self, obj, cls=None): return super().__get__(obj, cls)
        class stat(staticmethod):
            def __get__(self, obj, cls=None): return super().__get__(obj, cls)
        class V:
            @prop
            def a(self): pass
            @mix
            def b(cls): pass
            @stat
            def c(): pass
        V.a()
        V.b()
        V.c()`,
      [
        ...[4, 6, 8].map((row) => `L${String(row)} ().__get__ ${NONE}`),
        `L16 V.a ${NONE}`,
        `L17 V.b ${NONE}`,
        'L18 V.c = main.py/V#c',
      ],
      {},
    ],
    [
      'a parameter, a loop target or a nested def hides the class of that name',
      `
        def g(Base): Base.load()
        class Here:
            def go(self): pass
        def h(Here): Here.go(1)
        def k():
            for Solo in undefined: Solo.run(1)
        def v():
            def Child(): pass
            Child.save(1)
        Here.go(1)`,
      [
        `L2 Base.load ${NONE}`,
        `L5 Here.go ${NONE}`,
        `L7 Solo.run ${NONE}`,
        `L10 Child.save ${NONE}`,
        'L11 Here.go = main.py/Here#go',
      ],
      {},
    ],
    [
      'a Protocol: what is annotated type[P] need not derive from it; P itself is P',
      `
        from typing import Protocol
        class Pings(Protocol):
            def ping(self): pass
        def f(p: type[Pings]): p.ping(1)
        Pings.ping(1)`,
      ['L5 p.ping ~ main.py/Pings#ping', 'L6 Pings.ping = main.py/Pings#ping'],
      {},
    ],
  ])('%s', async (_title, main, expected, extra) => {
    expect(await ask(main, extra)).toEqual(expected);
  });
});

describe('C.m(): what may put another value under the name (BMO-271, 526c)', () => {
  const DECO = `
    from typing import Any, Callable, Optional, Type, TypeVar, Union, overload
    T = TypeVar('T')
    def keep(cls: Type[T]) -> Type[T]: return cls
    def keeping(n: int) -> Callable[[T], T]: return lambda cls: cls
    def both(cls: Optional[Type[T]] = None) -> Union[Type[T], Callable[[Type[T]], Type[T]]]: return cls
    @overload
    def over(cls: None) -> Callable[[T], T]: ...
    @overload
    def over(cls: T) -> T: ...
    def over(cls): return cls
    def silent(cls): return cls
    def anything(cls: Any) -> Any: return cls
    def made(cls: Type[T]) -> T: return cls()
    def rebound(cls: T) -> T: return cls
    rebound = silent
    class Made:
        def __init__(self, cls: T) -> T: pass
  `;
  it.each<readonly [title: string, main: string, expected: readonly string[], extra: Files]>([
    [
      'the name bound again: refused from a function; at module level the binding that reaches the call counts',
      `
        class K:
            def go(self): pass
        def before(): K.go(1)
        K.go(1)
        K = undefined(K)
        K.go(1)
        def swap():
            global Child
            Child = undefined(Child)
        Child.save(1)
        for Leaf in undefined: pass
        Leaf.save(1)
        with undefined as Solo: pass
        Solo.run(1)
        Base.save(1)
        del Base
        def late(): Base.save(1)`,
      [
        `L4 K.go ${NONE}`,
        'L5 K.go = main.py/K#go',
        `L7 K.go ${NONE}`,
        `L11 Child.save ${NONE}`,
        `L13 Leaf.save ${NONE}`,
        `L15 Solo.run ${NONE}`,
        'L16 Base.save = models.py/Base#save',
        'L18 Base.save = models.py/Base#save',
      ],
      {},
    ],
    [
      'a class its own file binds again, asked from another file; a fallback (decision 166); either of two',
      `
        from state import Swapped, Near, Mid
        Swapped.go(1)
        Near.go(1)
        Mid.go(1)
        if undefined:
            from near import Here
        else:
            class Here:
                def go(self): pass
        Here.go(1)`,
      [
        `L3 Swapped.go ${NONE}`,
        'L4 Near.go = near.py/Near#go',
        'L5 Mid.go ~ near.py/Mid#go | state.py/Mid#go',
        'L11 Here.go ~ near.py/Here#go | main.py/Here#go',
      ],
      {
        'near.py': `
          class Near:
              def go(self): pass
          class Mid(Near):
              def go(self): pass
          class Here:
              def go(self): pass
        `,
        'state.py': `
          class Swapped:
              def go(self): pass
          Swapped = undefined(Swapped)
          try:
              from near import Near
          except ImportError:
              class Near:
                  def go(self): pass
          if undefined:
              from near import Mid
          else:
              class Mid:
                  def go(self): pass
        `,
      },
    ],
    [
      'an import fallback in the file itself (decision 166), at module level and from a function',
      `
        try:
            from near import Near
        except ImportError:
            class Near:
                def go(self): pass
        Near.go(1)
        def f(): Near.go(1)`,
      ['L7 Near.go = near.py/Near#go', 'L8 Near.go = near.py/Near#go'],
      { 'near.py': 'class Near:\n    def go(self): pass\n' },
    ],
    [
      'a write on a base reaches the derived class, one on the derived class never the base',
      `
        class W:
            def h(self): pass
            def b(self): pass
        class S(W): pass
        W.h = print
        S.b = print
        S.h(1)
        S.b(1)
        W.b(1)`,
      [`L8 S.h ${NONE}`, `L9 S.b ${NONE}`, 'L10 W.b = main.py/W#b'],
      {},
    ],
    [
      'a write on the class hides the name: from its module, a class method, a subclass hook; not one on an object',
      `
        from state import Far
        class W:
            def a(self): self.b = 1
            def b(self): pass
            @property
            def c(self): self.d = 1
            def d(self): pass
            @classmethod
            def e(cls): cls.f = print
            def f(self): pass
            def __init_subclass__(cls): cls.g = print
            def g(self): pass
            def h(self): pass
        class S(W): pass
        W.h = print
        W.b(1)
        W.d(1)
        W.f(1)
        S.g(1)
        W.h(1)
        Far.go(1)
        Far.stay(1)`,
      [
        'L17 W.b = main.py/W#b',
        'L18 W.d = main.py/W#d',
        `L19 W.f ${NONE}`,
        `L20 S.g ${NONE}`,
        `L21 W.h ${NONE}`,
        `L22 Far.go ${NONE}`,
        'L23 Far.stay = state.py/Far#stay',
      ],
      {
        'state.py':
          'class Far:\n    def go(self): pass\n    def stay(self): pass\nFar.go = print\n',
      },
    ],
    [
      'a write whose name the source does not spell: never certain on the class, no matter on an object',
      `
        class A:
            @classmethod
            def fill(cls, n): setattr(cls, n, 1)
            def run(self): pass
        class B:
            def fill(self, n): setattr(self, n, 1)
            def run(self): pass
        A.run(1)
        B.run(1)`,
      ['L9 A.run ~ main.py/A#run', 'L10 B.run = main.py/B#run'],
      {},
    ],
    [
      'a metaclass: its __getattr__, its own defs and its __call__ come after the class; the rest before',
      `
        class Late(type):
            def __getattr__(cls, n): return print
            def __call__(cls): return 1
            def run(cls): pass
        class Early(type):
            def __getattribute__(cls, n): return print
        class Prop(type):
            @property
            def run(cls): return print
        class Builds(type):
            def __new__(m, *a): return type.__new__(m, *a)
        class A(metaclass=Late):
            def run(self): pass
        class B(metaclass=Early):
            def run(self): pass
        class C(metaclass=Prop):
            def run(self): pass
            def stay(self): pass
        class D(metaclass=Builds):
            def run(self): pass
        A.run(1)
        A.other()
        B.run(1)
        C.run(1)
        C.stay(1)
        D.run(1)`,
      [
        `L12 type.__new__ ${NONE}`,
        'L22 A.run = main.py/A#run',
        `L23 A.other ${NONE}`,
        `L24 B.run ${NONE}`,
        `L25 C.run ${NONE}`,
        'L26 C.stay = main.py/C#stay',
        'L27 D.run ~ main.py/D#run',
      ],
      {},
    ],
    [
      'a metaclass of a base counts; a value on it may come first; one that builds the class is not certain',
      `
        class Prop(type):
            @property
            def run(cls): return print
        class Value(type):
            run = undefined
        class Starts(type):
            def __init__(cls, *a): pass
        class Prepares(type):
            @classmethod
            def __prepare__(m, *a): return {}
        class A(metaclass=Prop):
            def run(self): pass
        class B(A): pass
        class C(metaclass=Value):
            def run(self): pass
        class D(metaclass=Starts):
            def run(self): pass
        class E(metaclass=Prepares):
            def run(self): pass
        B.run(1)
        C.run(1)
        D.run(1)
        E.run(1)`,
      [
        `L21 B.run ${NONE}`,
        `L22 C.run ${NONE}`,
        'L23 D.run ~ main.py/D#run',
        'L24 E.run ~ main.py/E#run',
      ],
      {},
    ],
    [
      'a standard class decorator is known by its import, never by its name alone',
      `
        from outside import dataclass
        def final(c): return undefined
        @dataclass
        class P:
            def run(self): pass
        @final
        class Q:
            def run(self): pass
        P.run(1)
        Q.run(1)`,
      [`L10 P.run ${NONE}`, `L11 Q.run ${NONE}`],
      {},
    ],
    [
      'every decorator of a class counts, whatever its place; one of the same file too',
      `
        from typing import TypeVar
        from deco import keep, silent
        T = TypeVar('T')
        def here(c: T) -> T: return c
        @keep
        @silent
        class A:
            def run(self): pass
        @silent
        @keep
        class B:
            def run(self): pass
        @here
        class C:
            def run(self): pass
        A.run(1)
        B.run(1)
        C.run(1)`,
      [`L17 A.run ${NONE}`, `L18 B.run ${NONE}`, 'L19 C.run = main.py/C#run'],
      { 'deco.py': DECO },
    ],
    [
      'a standard class decorator gives the class back; the methods it writes itself are no def of the source',
      `
        import dataclasses
        import functools
        from dataclasses import dataclass
        from typing import final
        @dataclass
        class A(Solo):
            def run(self): pass
        @dataclasses.dataclass(frozen=True)
        class B:
            def __init__(self): pass
        @final
        @functools.total_ordering
        class C:
            def run(self): pass
        A.run(1)
        A.__init__(1)
        B.__init__(1)
        C.run(1)`,
      [
        'L9 dataclasses.dataclass - module-not-found',
        'L13 functools.total_ordering - module-not-found',
        'L16 A.run = main.py/A#run',
        `L17 A.__init__ ${NONE}`,
        'L18 B.__init__ = main.py/B#__init__',
        'L19 C.run = main.py/C#run',
      ],
      {},
    ],
    [
      'a decorator of the project typed to give back what it is given, called or not (C3)',
      `
        import deco
        from deco import both, keep, keeping, over
        from state import Far
        @keep
        class A:
            def run(self): pass
        @keeping(1)
        class B:
            def run(self): pass
        @both
        class C:
            def run(self): pass
        @deco.over()
        @keep
        class D:
            def run(self): pass
        class E(D): pass
        A.run(1)
        B.run(1)
        C.run(1)
        D.run(1)
        E.run(1)
        Far.run(1)`,
      [
        'L14 deco.over = deco.py/over',
        'L19 A.run = main.py/A#run',
        'L20 B.run = main.py/B#run',
        'L21 C.run = main.py/C#run',
        'L22 D.run = main.py/D#run',
        'L23 E.run = main.py/D#run',
        'L24 Far.run = state.py/Far#run',
      ],
      {
        'deco.py': DECO,
        'state.py': 'from deco import keep\n@keep\nclass Far:\n    def run(self): pass\n',
      },
    ],
    [
      'any other decorator may give another class: refused, and through a derived class (C2, C3)',
      `
        from outside import thing
        from deco import anything, keep, keeping, Made, made, rebound, silent
        @silent
        class K0(Base):
            def run(self): pass
        @anything
        class K1(Base):
            def run(self): pass
        @made
        class K2(Base):
            def run(self): pass
        @rebound
        class K3(Base):
            def run(self): pass
        @keep()
        class K4(Base):
            def run(self): pass
        @keeping
        class K5(Base):
            def run(self): pass
        @Made
        class K6(Base):
            def run(self): pass
        @thing
        class K7(Base):
            def run(self): pass
        @thing()
        class K8(Base):
            def run(self): pass
        @missing
        class K9(Base):
            def run(self): pass
        @keep[0]
        class K10(Base):
            def run(self): pass
        class Sub(K0):
            def own(self): pass
        K0.run(1)
        K1.run(1)
        K2.run(1)
        K3.run(1)
        K4.run(1)
        K5.run(1)
        K6.run(1)
        K7.run(1)
        K8.run(1)
        K9.run(1)
        K10.run(1)
        K0.load()
        Sub.run(1)
        Sub.load()
        Sub.own(1)`,
      [
        ...Array.from({ length: 11 }, (_, i) => `L${String(39 + i)} K${String(i)}.run ${NONE}`),
        `L50 K0.load ${NONE}`,
        `L51 Sub.run ${NONE}`,
        `L52 Sub.load ${NONE}`,
        'L53 Sub.own = main.py/Sub#own',
      ],
      { 'deco.py': DECO },
    ],
    [
      'a special name a decorator may write: sure only in the body of a class under dataclass or a marker',
      `
        from dataclasses import dataclass
        from typing import final
        from deco import keep
        @keep
        class A:
            def __init__(self): pass
        @final
        class B(A):
            def __enter__(self): pass
        @final
        class C(Solo): pass
        @dataclass
        class D:
            def __init__(self): pass
        class E(D): pass
        A.__init__(1)
        B.__enter__(1)
        B.__init__(1)
        C.__init__(1)
        D.__init__(1)
        E.__init__(1)`,
      [
        `L17 A.__init__ ${NONE}`,
        'L18 B.__enter__ = main.py/B#__enter__',
        `L19 B.__init__ ${NONE}`,
        'L20 C.__init__ = models.py/Solo#__init__',
        'L21 D.__init__ = main.py/D#__init__',
        'L22 E.__init__ = main.py/D#__init__',
      ],
      { 'deco.py': DECO },
    ],
  ])('%s', async (_title, main, expected, extra) => {
    expect(await ask(main, extra)).toEqual(expected);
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
