// BMO-174 (controller decisions 496 to 503): TsPathResolver on `this.N()` and `super.N()` sites in
// JavaScript and TypeScript classes, class fields and static blocks. Every expected answer is worked
// out by hand from rules 5a and 5b of ts-path.ts's class doc, C-RESOLVE's RefSite docs (thisMethod,
// receiverType, receiverStatic) and ECMA-262, over a hand-built DefinitionLookup; none is read from
// running code:
// - 10.1.8.1 (OrdinaryGet): an own property is read before any prototype. A class field (15.7.14) and a
//   `this.N = ..` are own properties of the instance, whichever class of the chain makes them, so an
//   instance `this.N()` reads a field N of the chain, then a written N, and a method only when there is
//   neither. Two fields N are one property, which the nearer class's initializer sets last.
// - 13.3.7.3 (MakeSuperPropertyReference): `super.N` reads the home object's prototype: from an
//   instance region Base.prototype, which holds methods and accessors and never an instance field or a
//   write; from a static region the constructor Base, whose own properties static fields and writes are.
// - 15.7.14: a class's static methods are defined before its static fields, so a static field N wins.
// - a SYMBOL that a static and an instance member of one class share names both: refused.
// - a class or a base named in a classic script is refused, as rule 6 refuses it for `new X()`.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeBases,
  LookupTypeMember,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';
import type { TsProjectConfig } from './ts-project';

type Kind =
  | 'method'
  | 'static'
  | 'property'
  | 'static property'
  | 'accessor'
  | 'static accessor'
  // A TypeScript parameter property: an instance property with no SYMBOL.
  | 'parameter'
  // C-EXTRACT's overwritten names, which no declaration makes.
  | 'written'
  | 'static written';

/** A class of a file: its bases (undefined: no `extends`; `?`: an incomplete entry) and members. */
interface ClassSpec {
  readonly bases?: string;
  readonly members?: Readonly<Record<string, readonly Kind[]>>;
}
interface FileSpec {
  readonly classes: Readonly<Record<string, ClassSpec>>;
  /** `<local> from <module>`; a relative specifier names its file, as Node reads one. */
  readonly imports?: readonly string[];
  /** A classic script: no export entry. */
  readonly script?: true;
}
type Workspace = Readonly<Record<string, FileSpec>>;

const typeFqn = (file: string, name: string): string => `\`${file}\`/${name}#`;

function memberOf(file: string, owner: string, name: string, given: Kind): LookupTypeMember {
  const kind = given.replace('static ', '');
  const method = kind === 'method' || kind === 'static';
  const overwritten = kind === 'written';
  return {
    name,
    kind: method ? 'method' : kind === 'accessor' ? 'accessor' : 'property',
    static: given.startsWith('static'),
    ...(overwritten || kind === 'parameter'
      ? {}
      : { fqn: `${typeFqn(file, owner)}${name}${kind === 'property' ? '.' : '().'}` }),
    ...(overwritten ? { overwritten: true as const } : {}),
    filePath: wsPath(file),
  };
}

function lookupOf(ws: Workspace): DefinitionLookup {
  const members = new Map<string, readonly LookupTypeMember[]>();
  const bases = new Map<string, readonly LookupTypeBases[]>();
  const symbols = new Set<string>();
  for (const [file, spec] of Object.entries(ws)) {
    for (const [name, cls] of Object.entries(spec.classes)) {
      const fqn = typeFqn(file, name);
      symbols.add(fqn);
      for (const [n, kinds] of Object.entries(cls.members ?? {})) {
        const entries = kinds.map((k) => memberOf(file, name, n, k));
        members.set(`${fqn}\0${n}`, entries);
        for (const e of entries) if (e.fqn !== undefined) symbols.add(e.fqn);
      }
      if (cls.bases !== undefined) {
        bases.set(fqn, [
          {
            filePath: wsPath(file),
            bases: cls.bases === '?' ? [] : [cls.bases],
            complete: cls.bases !== '?',
          },
        ]);
      }
    }
  }
  const fqnsOf = (f: string, n: string): string[] =>
    Object.hasOwn(ws[f]?.classes ?? {}, n) ? [typeFqn(f, n)] : [];
  return {
    symbolAt: () => undefined,
    symbolNamed: (f, n) => fqnsOf(f, n)[0],
    hasSymbol: (fqn) => symbols.has(fqn),
    isIndexed: (f) => Object.hasOwn(ws, f),
    importBindings: (f) =>
      (ws[f]?.imports ?? []).map((i): ImportBindingRef => {
        const [local = '', module = ''] = i.split(' from ');
        return { module, relativeDepth: 0, local, imported: local };
      }),
    dunderAll: () => undefined,
    moduleExports: (f) => {
      const spec = ws[f];
      if (spec === undefined) return undefined;
      const names = spec.script === true ? [] : Object.keys(spec.classes);
      return { entries: names.map((n) => ({ name: n, local: n })), complete: true };
    },
    definerExported: (f, n) => (fqnsOf(f, n).length > 0 ? true : undefined),
    symbolsNamed: (f, n) => fqnsOf(f, n),
    typeMembers: (t, n) => members.get(`${t}\0${n}`) ?? [],
    declaredReturns: () => [],
    typeBases: (t) => bases.get(t) ?? [],
  };
}

const PROJECT: TsProjectConfig = {
  tsconfigs: new Map(),
  packageJsons: new Map(),
  workspacePackages: new Map(),
};

type Extra = Partial<
  Pick<RefSite, 'thisMethod' | 'thisMethodOpen' | 'receiverType' | 'receiverStatic'>
>;

/** `<status> <reason or -> <target fqn or -> <target file or -> <confidence>` of one call in `file`. */
async function answer(ws: Workspace, file: string, dotted: string, extra: Extra): Promise<string> {
  const r = new TsPathResolver({ tsProject: PROJECT });
  await r.open({ rootPath: '/ws', definitions: lookupOf(ws) });
  const site: RefSite = {
    id: `file:${file}:CALL:C.a:0#0`,
    nodeId: `file:${file}:CALL:C.a:0`,
    filePath: wsPath(file),
    kind: 'call',
    scope: `file:${file}:METHOD:C.a`,
    position: { row: 1, column: 4 },
    nameParts: dotted.split('.'),
    ...extra,
  };
  const [x, more] = (await r.resolve(wsPath(file), [site])).resolutions;
  if (x === undefined || more !== undefined) throw new Error('expected 1 resolution');
  return `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'} ${x.target?.filePath ?? '-'} ${String(x.confidence)}`;
}

const REFUSED = 'unresolved receiver-unknown - - 0';
const to = (file: string, owner: string, member: string, confidence = 0.8): string =>
  `resolved - ${typeFqn(file, owner)}${member} ${file} ${String(confidence)}`;

const A = 'src/a.js';
const B = 'src/b.js';
const R = 'src/r.js';
/** C in a.js extends B of b.js, which extends R of r.js; `m` as each row gives it. */
const chain = (
  c: readonly Kind[],
  b: readonly Kind[],
  r: readonly Kind[] = [],
  ext = 'js',
): Workspace => {
  const of = (kinds: readonly Kind[]): Pick<ClassSpec, 'members'> =>
    kinds.length === 0 ? {} : { members: { m: kinds } };
  return {
    [`src/a.${ext}`]: {
      classes: { C: { bases: 'B', ...of(c) } },
      imports: ['B from ./b.js'],
    },
    [`src/b.${ext}`]: { classes: { B: { bases: 'R', ...of(b) } }, imports: ['R from ./r.js'] },
    [`src/r.${ext}`]: { classes: { R: of(r) } },
  };
};

/** The same answer in the TypeScript files of `chain(.., 'ts')`. */
const inTs = (want: string): string => want.replaceAll('.js', '.ts');

/** C of a.js extends C1, which extends C2 and so on up to C`n`, all of a.js; the last declares `top`. */
const deep = (n: number, own: readonly Kind[], top: readonly Kind[]): Workspace => {
  const classes: Record<string, ClassSpec> = {
    C: { bases: 'C1', ...(own.length > 0 ? { members: { m: own } } : {}) },
  };
  for (let i = 1; i < n; i++) classes[`C${String(i)}`] = { bases: `C${String(i + 1)}` };
  classes[`C${String(n)}`] = { members: { m: top } };
  return { [A]: { classes } };
};

describe("rule 5a: a base's instance property hides the class's own method (496f, 497, 502, 503)", () => {
  const own = {
    thisMethod: `${typeFqn(A, 'C')}m().`,
    thisMethodOpen: true,
    receiverType: 'C',
  } as const;
  const KEPT = to(A, 'C', 'm().');

  it.each([
    ['no base declares it', [], [], KEPT],
    ['a method of the base: overridden here', ['method'], [], KEPT],
    ['an accessor of the base: overridden here', ['accessor'], [], KEPT],
    ['a static method or field of the base', ['static'], ['static property'], KEPT],
    ['a static name the base writes', ['static written'], [], KEPT],
    ['a field of the direct base', ['property'], [], to(B, 'B', 'm.')],
    ["a field of the base's base", [], ['property'], to(R, 'R', 'm.')],
    ['a field beside a method of the base', ['method', 'property'], [], to(B, 'B', 'm.')],
    ['the nearer of two fields', ['property'], ['property'], to(B, 'B', 'm.')],
    [
      'a field one base declares and a nearer one writes',
      ['written'],
      ['property'],
      to(R, 'R', 'm.'),
    ],
    ['a name the direct base writes', ['written'], [], REFUSED],
    ["a name the base's base writes, under a method", ['method'], ['written'], REFUSED],
    ['a base that overwrites its own method', ['method', 'written'], [], REFUSED],
    ["a static field shares the field's SYMBOL", ['property', 'static property'], [], REFUSED],
    ['a parameter property has no SYMBOL', ['parameter'], [], REFUSED],
  ] as const)('%s', async (_label, b, r, want) => {
    expect(await answer(chain(['method'], b, r), A, 'this.m', own)).toBe(want);
    const site = { ...own, thisMethod: `${typeFqn('src/a.ts', 'C')}m().` };
    expect(await answer(chain(['method'], b, r, 'ts'), 'src/a.ts', 'this.m', site)).toBe(
      inTs(want),
    );
  });

  // C-EXTRACT keeps thisMethod on a call that runs before every write of C's own, so C's own entry is
  // not asked again; a base's write ran before any code of C.
  it("a name C itself writes is the extractor's to judge; a base's write still hides", async () => {
    expect([
      await answer(chain(['method', 'written'], ['method']), A, 'this.m', own),
      await answer(chain(['method', 'written'], ['written']), A, 'this.m', own),
    ]).toEqual([KEPT, REFUSED]);
  });

  it.each([3, 5, 7])('a field or a write %i classes up hides it', async (n) => {
    expect([
      await answer(deep(n, ['method'], ['property']), A, 'this.m', own),
      await answer(deep(n, ['method'], ['written']), A, 'this.m', own),
      await answer(deep(n, ['method'], ['method']), A, 'this.m', own),
    ]).toEqual([to(A, `C${String(n)}`, 'm.'), REFUSED, KEPT]);
  });

  it('a base the walk does not find, an incomplete entry and a cycle hide nothing', async () => {
    const members = { m: ['method'] } as const;
    const unknown: Workspace = {
      [A]: { classes: { C: { bases: 'Gone', members } }, imports: ['X from ./x.js'] },
    };
    const incomplete: Workspace = {
      [A]: { classes: { C: { bases: '?', members } }, imports: ['X from ./x.js'] },
    };
    const cycle: Workspace = {
      [A]: { classes: { C: { bases: 'D', members }, D: { bases: 'C' } } },
    };
    expect([
      await answer(unknown, A, 'this.m', own),
      await answer(incomplete, A, 'this.m', own),
      await answer(cycle, A, 'this.m', own),
    ]).toEqual([KEPT, KEPT, KEPT]);
  });

  it('a missing symbol refuses; without receiverType the bases are not asked (a field, a # or static name)', async () => {
    const gone = { ...own, thisMethod: `${typeFqn(A, 'C')}gone().` };
    const { receiverType: _receiverType, ...alone } = own;
    expect([
      await answer(chain(['method'], []), A, 'this.gone', gone),
      await answer(chain(['method'], ['property']), A, 'this.m', alone),
      await answer(chain(['method'], ['property']), A, 'this.m', { thisMethod: alone.thisMethod }),
    ]).toEqual([REFUSED, KEPT, to(A, 'C', 'm().', 0.9)]);
  });
});

describe('rule 5b: super.N() reads the prototype of the direct base (496e, 501, 503)', () => {
  const up = { receiverType: 'C' } as const;
  it.each([
    ["the base's method", [], ['method'], [], to(B, 'B', 'm().')],
    ["the base's method, not C's own override", ['method'], ['method'], [], to(B, 'B', 'm().')],
    ["the base's method, not C's field", ['property'], ['method'], [], to(B, 'B', 'm().')],
    ['a name C writes', ['written'], ['method'], [], to(B, 'B', 'm().')],
    ['the nearest of two', [], ['method'], ['method'], to(B, 'B', 'm().')],
    ["the base's base", ['method'], [], ['method'], to(R, 'R', 'm().')],
    ['C alone declares it', ['method'], [], [], REFUSED],
    // An instance field or write is no property of a prototype.
    ['a field alone', [], ['property'], [], REFUSED],
    ['a name the base only writes', [], ['written'], [], REFUSED],
    ['a base that overwrites its own method', [], ['method', 'written'], [], to(B, 'B', 'm().')],
    ['a write two classes up', [], ['method'], ['written'], to(B, 'B', 'm().')],
    ['a field beside the method', [], ['method', 'property'], [], to(B, 'B', 'm().')],
    ['a field two classes up', [], ['method'], ['property'], to(B, 'B', 'm().')],
    ["a field below the base's base's method", [], ['property'], ['method'], to(R, 'R', 'm().')],
    ["a write below the base's base's method", [], ['written'], ['method'], to(R, 'R', 'm().')],
    // A getter's value is called, and no source says which function it is.
    ['an accessor', [], ['accessor'], [], REFUSED],
    ["an accessor over the base's base's method", [], ['accessor'], ['method'], REFUSED],
    ['a static method, from an instance', [], ['static'], [], REFUSED],
    [
      "a static method below the base's base's method",
      [],
      ['static'],
      ['method'],
      to(R, 'R', 'm().'),
    ],
    ['both placements: one SYMBOL names both', [], ['method', 'static'], [], REFUSED],
  ] as const)('%s', async (_label, c, b, r, want) => {
    expect(await answer(chain(c, b, r), A, 'super.m', up)).toBe(want);
    expect(await answer(chain(c, b, r, 'ts'), 'src/a.ts', 'super.m', up)).toBe(inTs(want));
  });

  it('a base that is no plain identifier, is not found, or is external: refused, never a built-in', async () => {
    const at = (bases: string, imports: readonly string[]): Workspace => ({
      [A]: { classes: { C: { bases } }, imports },
    });
    expect([
      await answer(at('?', ['B from ./b.js']), A, 'super.m', up),
      await answer(at('B', ['B from ./gone.js']), A, 'super.m', up),
      await answer(at('EventEmitter', ['EventEmitter from events']), A, 'super.emit', up),
      await answer(at('Array', ['X from ./x.js']), A, 'super.push', up),
    ]).toEqual([REFUSED, REFUSED, REFUSED, REFUSED]);
  });

  it('a super.N() with no receiverType stays receiver-unknown', async () => {
    expect(await answer(chain([], ['method']), A, 'super.m', {})).toBe(REFUSED);
  });
});

describe('rule 5b: receiverStatic reads the chain of constructors (496c, 497, 503)', () => {
  const st = { receiverType: 'C', receiverStatic: true } as const;
  it.each([
    ['a static method', ['static'], [], to(B, 'B', 'm().')],
    ['the nearest of two', ['static'], ['static property'], to(B, 'B', 'm().')],
    ["the base's base", [], ['static'], to(R, 'R', 'm().')],
    ['a static field', ['static property'], ['static'], to(B, 'B', 'm.')],
    ['a static field beside a static method', ['static', 'static property'], [], to(B, 'B', 'm.')],
    ['a static field the base writes', ['static property', 'static written'], [], to(B, 'B', 'm.')],
    ['an instance method', ['method'], [], REFUSED],
    ['an instance field', ['property'], [], REFUSED],
    [
      "an instance method below the base's base's static one",
      ['method'],
      ['static'],
      to(R, 'R', 'm().'),
    ],
    [
      'an instance field or write hides no static method',
      ['static', 'written'],
      ['property'],
      to(B, 'B', 'm().'),
    ],
    ['both placements: one SYMBOL names both', ['static', 'method'], [], REFUSED],
    ['a static accessor', ['static accessor'], ['static'], REFUSED],
    ['a static method the base overwrites', ['static', 'static written'], [], REFUSED],
    [
      'a static name the base writes over an inherited method',
      ['static written'],
      ['static'],
      REFUSED,
    ],
  ] as const)('%s: super.m() and the inherited this.m() alike', async (_label, b, r, want) => {
    expect([
      await answer(chain([], b, r), A, 'super.m', st),
      await answer(chain([], b, r), A, 'this.m', st),
      await answer(chain([], b, r, 'ts'), 'src/a.ts', 'this.m', st),
    ]).toEqual([want, want, inTs(want)]);
  });

  it("C's own static override or write is passed by super; C's write hides from this", async () => {
    expect([
      await answer(chain(['static'], ['static']), A, 'super.m', st),
      await answer(chain(['static written'], ['static']), A, 'super.m', st),
      await answer(chain(['static written'], ['static']), A, 'this.m', st),
      // C declares an instance m only: a static region's `this.m` passes it.
      await answer(chain(['method'], ['static']), A, 'this.m', st),
    ]).toEqual([to(B, 'B', 'm().'), to(B, 'B', 'm().'), REFUSED, to(B, 'B', 'm().')]);
  });
});

describe('rule 5b: an inherited this.N() and what hides its method (496d, 496f, 502, 503)', () => {
  const inherit = { receiverType: 'C' } as const;
  it.each([
    ['the nearest method', [], ['method'], ['method'], to(B, 'B', 'm().')],
    ["the base's base", [], [], ['method'], to(R, 'R', 'm().')],
    ['a field alone is its own SYMBOL', [], ['property'], [], to(B, 'B', 'm.')],
    ["a field over the base's base's method", [], ['property'], ['method'], to(B, 'B', 'm.')],
    [
      "a field of the base's base hides the nearer method",
      [],
      ['method'],
      ['property'],
      to(R, 'R', 'm.'),
    ],
    ['a field beside a method', [], ['method', 'property'], [], to(B, 'B', 'm.')],
    [
      "a field of the base's base hides the nearer accessor",
      [],
      ['accessor'],
      ['property'],
      to(R, 'R', 'm.'),
    ],
    [
      'a field one base declares and a nearer one writes',
      [],
      ['written'],
      ['property'],
      to(R, 'R', 'm.'),
    ],
    ['a field C writes', ['written'], ['property'], [], to(B, 'B', 'm.')],
    ['a name the base only writes', [], ['written'], [], REFUSED],
    ['a name C writes over an inherited method', ['written'], ['method'], [], REFUSED],
    ["a write of the base's base hides the nearer method", [], ['method'], ['written'], REFUSED],
    [
      'a static field up the chain hides nothing',
      [],
      ['method'],
      ['static property'],
      to(B, 'B', 'm().'),
    ],
    [
      'a static method of C or the base is passed',
      ['static'],
      ['static'],
      ['method'],
      to(R, 'R', 'm().'),
    ],
    ["an accessor over the base's base's method", [], ['accessor'], ['method'], REFUSED],
    [
      'a static and an instance field share a SYMBOL',
      [],
      ['property', 'static property'],
      [],
      REFUSED,
    ],
    ['a parameter property has no SYMBOL', [], ['parameter'], ['method'], REFUSED],
  ] as const)('%s', async (_label, c, b, r, want) => {
    expect(await answer(chain(c, b, r), A, 'this.m', inherit)).toBe(want);
    expect(await answer(chain(c, b, r, 'ts'), 'src/a.ts', 'this.m', inherit)).toBe(inTs(want));
  });

  // Nothing the graph holds says what `Gone` or a mixin declares; B's own method is what the
  // prototype chain finds first either way.
  it.each(['Gone', '?'])('a base whose own base is unknown (%s) still answers', async (bases) => {
    const ws: Workspace = {
      [A]: { classes: { C: { bases: 'B' } }, imports: ['B from ./b.js'] },
      [B]: { classes: { B: { bases, members: { m: ['method'] } } } },
    };
    expect([
      await answer(ws, A, 'this.m', inherit),
      await answer(ws, A, 'super.m', inherit),
      await answer(ws, A, 'this.gone', inherit),
    ]).toEqual([to(B, 'B', 'm().'), to(B, 'B', 'm().'), REFUSED]);
  });

  // A typed receiver `x.m()` keeps the nearest declaration (decision 419), and is an instance too: a
  // method that a class of the chain overwrites is not what it runs (decision 498, Q6).
  it.each([
    ['a field two classes up', [], ['method'], ['property'], to('src/b.ts', 'B', 'm().')],
    ['a name its own class writes', ['written'], ['method'], [], REFUSED],
    ['a method the base declares and writes', [], ['method', 'written'], [], REFUSED],
    ["a name the base's base writes", [], ['method'], ['written'], REFUSED],
    ['a static write', [], ['method', 'static written'], [], to('src/b.ts', 'B', 'm().')],
    ['a field its own class writes', ['written'], ['property'], [], to('src/b.ts', 'B', 'm.')],
  ] as const)('a typed receiver: %s', async (_label, c, b, r, want) => {
    expect(await answer(chain(c, b, r, 'ts'), 'src/a.ts', 'x.m', inherit)).toBe(want);
  });

  it('a JavaScript class of a TypeScript base answers in the TypeScript file, its hidden method refused', async () => {
    const ws = (b: readonly Kind[], r: readonly Kind[]): Workspace => ({
      ...chain([], b, r, 'ts'),
      [A]: { classes: { C: { bases: 'B' } }, imports: ['B from ./b.ts'] },
    });
    expect([
      await answer(ws(['method'], []), A, 'this.m', inherit),
      await answer(ws(['method'], ['written']), A, 'this.m', inherit),
    ]).toEqual([to('src/b.ts', 'B', 'm().'), REFUSED]);
  });
});

describe('a classic script names no base (496d: rule 6 for `new X()`)', () => {
  it('a class and its base in one script: the inherited and super calls refuse, its own method answers', async () => {
    const members = { m: ['method'] } as const;
    const ws = (script: boolean): Workspace => ({
      [A]: {
        classes: { B: { members }, C: { bases: 'B', members: { own: ['method'] } } },
        ...(script ? { script: true as const } : {}),
      },
    });
    const own = {
      thisMethod: `${typeFqn(A, 'C')}own().`,
      thisMethodOpen: true,
      receiverType: 'C',
    } as const;
    const all = async (w: Workspace): Promise<string[]> => [
      await answer(w, A, 'this.m', { receiverType: 'C' }),
      await answer(w, A, 'super.m', { receiverType: 'C' }),
      await answer(w, A, 'this.own', own),
    ];
    expect(await all(ws(true))).toEqual([REFUSED, REFUSED, to(A, 'C', 'own().')]);
    // The script's own class is enough to see that the method is hidden, and not what runs instead.
    const hidden = (kind: Kind): Workspace => ({
      [A]: {
        classes: {
          B: { members: { own: [kind] } },
          C: { bases: 'B', members: { own: ['method'] } },
        },
        script: true,
      },
    });
    expect([
      await answer(hidden('written'), A, 'this.own', own),
      await answer(hidden('property'), A, 'this.own', own),
      await answer(hidden('method'), A, 'this.own', own),
    ]).toEqual([REFUSED, REFUSED, to(A, 'C', 'own().')]);
    expect(await all(ws(false))).toEqual([
      to(A, 'B', 'm().'),
      to(A, 'B', 'm().'),
      to(A, 'C', 'own().'),
    ]);
  });
});
