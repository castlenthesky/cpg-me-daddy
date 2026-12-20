// BMO-174 (controller decisions 496, 497 and 498): TsPathResolver on `this.N()` and `super.N()` sites
// in JavaScript classes, class fields and static blocks. Every expected answer is worked out by hand
// from rules 5a and 5b of ts-path.ts's class doc and C-RESOLVE's RefSite docs (thisMethod,
// receiverType, receiverStatic), over a hand-built DefinitionLookup; none is read from running code:
// - 5a with a receiverType C beside thisMethod: an instance property N on a base of C hides C's own
//   method (ECMA-262 10.1.8.1 reads an own property before the prototype), so the site refuses; a base
//   the walk does not find hides nothing the graph can see.
// - 5b `super.N()`: the base chain from C's direct base, whatever C declares (13.3.7.3: super is the
//   home object's prototype); never a property; `receiverStatic` asks for a static member.
// - 5b, an inherited `this.N()`: an instance property N on ANY class of the chain hides the method.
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

type Kind = 'method' | 'static' | 'property' | 'static property' | 'accessor' | 'written';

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

function memberOf(file: string, owner: string, name: string, kind: Kind): LookupTypeMember {
  const method = kind === 'method' || kind === 'static';
  return {
    name,
    kind: method ? 'method' : kind === 'accessor' ? 'accessor' : 'property',
    static: kind === 'static' || kind === 'static property',
    // `written`: C-EXTRACT's overwritten-name entry, a property that DEFINES nothing.
    ...(kind === 'written' ? {} : { fqn: `${typeFqn(file, owner)}${name}${method ? '().' : '.'}` }),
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

describe("rule 5a: a base's instance property hides the class's own method (496f, 497)", () => {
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
    ['a field of the direct base', ['property'], [], REFUSED],
    ['a name the direct base writes', ['written'], [], REFUSED],
    ["a field of the base's base", [], ['property'], REFUSED],
    ["a name the base's base writes, under a method", ['method'], ['written'], REFUSED],
    ['a base that overwrites its own method', ['method', 'written'], [], REFUSED],
  ] as const)('%s', async (_label, b, r, want) => {
    expect(await answer(chain(['method'], b, r), A, 'this.m', own)).toBe(want);
  });

  // TypeScript rejects a base's field over a method, but not a base that writes `this.m` (decisions
  // 498 and 499).
  it.each([
    ['no base writes it', ['method'], [], to('src/a.ts', 'C', 'm().')],
    ['the direct base overwrites its own method', ['method', 'written'], [], REFUSED],
    ["the base's base overwrites its own method", ['method'], ['method', 'written'], REFUSED],
    [
      'the base writes the static one',
      ['method'],
      ['static property'],
      to('src/a.ts', 'C', 'm().'),
    ],
  ] as const)('TypeScript alike: %s', async (_label, b, r, want) => {
    const site = { ...own, thisMethod: `${typeFqn('src/a.ts', 'C')}m().` };
    expect(await answer(chain(['method'], b, r, 'ts'), 'src/a.ts', 'this.m', site)).toBe(want);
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

describe('rule 5b: super.N() starts at the direct base (496e)', () => {
  const up = { receiverType: 'C' } as const;
  it.each([
    ["the base's method", [], ['method'], [], to(B, 'B', 'm().')],
    ["the base's method, not C's own override", ['method'], ['method'], [], to(B, 'B', 'm().')],
    ['the nearest of two', [], ['method'], ['method'], to(B, 'B', 'm().')],
    ["the base's base", ['method'], [], ['method'], to('src/r.js', 'R', 'm().')],
    ['C alone declares it', ['method'], [], [], REFUSED],
    ['a field, which is on no prototype', [], ['property'], [], REFUSED],
    ['an accessor', [], ['accessor'], [], REFUSED],
    ['a static method, from an instance', [], ['static'], [], REFUSED],
    ['both placements', [], ['method', 'static'], [], REFUSED],
  ] as const)('%s', async (_label, c, b, r, want) => {
    expect(await answer(chain(c, b, r), A, 'super.m', up)).toBe(want);
  });

  it.each(['js', 'ts'])(
    'a base that overwrites its own method refuses (498, Q6), .%s',
    async (ext) => {
      const ws = chain([], ['method', 'written'], [], ext);
      expect([
        await answer(ws, `src/a.${ext}`, 'super.m', up),
        await answer(ws, `src/a.${ext}`, 'this.m', up),
      ]).toEqual([REFUSED, REFUSED]);
    },
  );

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

describe('rule 5b: receiverStatic asks for a static member (496c, 497)', () => {
  const st = { receiverType: 'C', receiverStatic: true } as const;
  it.each([
    ['super.m', ['static'], to(B, 'B', 'm().')],
    ['this.m', ['static'], to(B, 'B', 'm().')],
    ['super.m', ['method'], REFUSED],
    ['this.m', ['method'], REFUSED],
    ['this.m', ['static', 'method'], REFUSED],
    // A static field is the base's own property: `this` finds it on the chain of constructors.
    ['this.m', ['static property'], to(B, 'B', 'm.')],
    ['super.m', ['static property'], REFUSED],
    ['this.m', ['property'], REFUSED],
  ] as const)('%s, the base declaring %j', async (dotted, b, want) => {
    expect(await answer(chain([], b), A, dotted, st)).toBe(want);
  });

  it("an instance property of the chain does not hide a static method; C's own static override is passed by super", async () => {
    expect([
      await answer(chain([], ['static'], ['property']), A, 'this.m', st),
      await answer(chain(['static'], ['static']), A, 'super.m', st),
    ]).toEqual([to(B, 'B', 'm().'), to(B, 'B', 'm().')]);
  });
});

describe('rule 5b: an inherited this.N() and what hides its method (496d, 496f)', () => {
  const inherit = { receiverType: 'C' } as const;
  it.each([
    ['the nearest method', ['method'], ['method'], to(B, 'B', 'm().')],
    ["the base's base", [], ['method'], to('src/r.js', 'R', 'm().')],
    ['a field alone is its own SYMBOL', ['property'], [], to(B, 'B', 'm.')],
    ['a name the base only writes', ['written'], [], REFUSED],
    ["a field of the base's base hides the nearer method", ['method'], ['property'], REFUSED],
    ["a write of the base's base hides the nearer method", ['method'], ['written'], REFUSED],
    [
      'a static field up the chain hides nothing',
      ['method'],
      ['static property'],
      to(B, 'B', 'm().'),
    ],
  ] as const)('%s', async (_label, b, r, want) => {
    expect(await answer(chain([], b, r), A, 'this.m', inherit)).toBe(want);
    expect(await answer(chain([], b, r, 'ts'), 'src/a.ts', 'this.m', inherit)).toBe(
      want.replaceAll('.js', '.ts'),
    );
  });

  // Rule 5b's hidden-method refusal reads the `this` form alone: a typed receiver `x.m()` keeps the
  // nearest declaration (decision 419, which this unit does not change).
  it('a typed receiver keeps the nearest declaration', async () => {
    const ws = chain([], ['method'], ['property'], 'ts');
    expect(await answer(ws, 'src/a.ts', 'x.m', inherit)).toBe(to('src/b.ts', 'B', 'm().'));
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
    expect(await all(ws(false))).toEqual([
      to(A, 'B', 'm().'),
      to(A, 'B', 'm().'),
      to(A, 'C', 'own().'),
    ]);
  });
});
