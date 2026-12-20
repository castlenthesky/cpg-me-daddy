// BMO-263 and BMO-250 (controller decision 514): TsPathResolver's rule 5e, a call that reads a function
// the code stores on an object, a prototype, a class or the module. Every expected answer is worked out
// by hand from ts-path.ts's class doc (rules 5b and 5e), C-RESOLVE (RefSite.receiverObject,
// Resolution.candidates and INV-31) and ECMA-262, over a hand-built DefinitionLookup; none is read from
// running code. 10.1.8.1 (OrdinaryGet): an own property is read before any prototype.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, LookupTypeMember, RefSite } from './contract';
import { TsPathResolver } from './ts-path';

const FILE = 'src/app.js';
const fqn = (rest: string, file = FILE): string => `\`${file}\`/${rest}`;

/**
 * One entry, as `<owner> [own ]<name> -> <target>`: the target a method's or a field's fqn less the
 * file, or `?` for a name with an unknown value. The owner is an fqn less the file, or `*`.
 */
interface Entry {
  readonly owner: string;
  readonly name: string;
  readonly member: LookupTypeMember;
}
function entryOf(text: string): Entry {
  const [target = '', left = ''] = text.split(' -> ').toReversed();
  const words = left.split(' ');
  const [owner = '', name = ''] = [words[0], words.at(-1)];
  const isMethod = target.endsWith('().');
  return {
    owner: owner === '*' ? owner : fqn(owner === 'MODULE' ? '' : owner),
    name,
    member: {
      name,
      kind: isMethod ? 'method' : 'property',
      static: words.length === 3,
      filePath: wsPath(FILE),
      ...(target === '?' ? { overwritten: true as const } : { fqn: fqn(target) }),
    },
  };
}

interface World {
  readonly entries: readonly string[];
  /** Fqns, less the file, that no file defines any more. */
  readonly gone?: readonly string[];
  /** A file with no import and no export. */
  readonly script?: true;
  readonly file?: string;
}

function lookupOf({ entries, gone = [], script }: World): DefinitionLookup {
  const held = entries.map(entryOf);
  const missing = new Set(gone.map((g) => fqn(g)));
  return {
    symbolAt: () => undefined,
    symbolNamed: () => undefined,
    hasSymbol: (f) => !missing.has(f) && held.some((e) => e.member.fqn === f || e.owner === f),
    isIndexed: () => true,
    importBindings: () => [],
    dunderAll: () => undefined,
    moduleExports: () => ({ entries: [], complete: script === true }),
    definerExported: () => undefined,
    symbolsNamed: () => [],
    typeMembers: (owner, name) =>
      held.filter((e) => e.owner === owner && e.name === name).map((e) => e.member),
    declaredReturns: () => [],
    typeBases: () => [],
  };
}

type Extra = Partial<RefSite>;

/** `<status> <reason or target fqn less the file> <confidence>[ of <candidates>]` of one call. */
async function answer(
  world: World,
  dotted: string,
  owner: string,
  extra: Extra = {},
): Promise<string> {
  const file = wsPath(world.file ?? FILE);
  const r = new TsPathResolver({
    tsProject: { tsconfigs: new Map(), packageJsons: new Map(), workspacePackages: new Map() },
  });
  await r.open({ rootPath: '/ws', definitions: lookupOf(world) });
  const site: RefSite = {
    id: `file:${file}:CALL:$root:0#0`,
    nodeId: `file:${file}:CALL:$root:0`,
    filePath: file,
    kind: 'call',
    scope: `file:${file}:MODULE:$root`,
    position: { row: 1, column: 4 },
    nameParts: dotted.split('.'),
    receiverObject: fqn(owner === 'MODULE' ? '' : owner),
    ...extra,
  };
  const [x, more] = (await r.resolve(file, [site])).resolutions;
  if (x === undefined || more !== undefined) throw new Error('expected 1 resolution');
  const less = (f: string | undefined): string => f?.replace(`\`${FILE}\`/`, '') ?? '-';
  if (x.target !== undefined && x.target.filePath !== FILE) throw new Error(x.target.filePath);
  return [
    x.status,
    x.reason ?? less(x.target?.fqn),
    String(x.confidence),
    ...(x.candidates === undefined ? [] : ['of', ...x.candidates.map((c) => less(c.fqn))]),
  ].join(' ');
}

const OWN = { receiverStatic: true } as const;
const REFUSED = 'unresolved receiver-unknown 0';

describe('rule 5e: the functions the code stores under the name (514c, 514e)', () => {
  it('one function: resolved at 0.8, for an object, a prototype, the module and `this`', async () => {
    const entries = [
      'app. own m -> app.m().',
      'View(). m -> View.prototype.m().',
      'MODULE own m -> exports.m().',
    ];
    expect(await answer({ entries }, 'app.m', 'app.', OWN)).toBe('resolved app.m(). 0.8');
    expect(await answer({ entries }, 'this.m', 'app.', OWN)).toBe('resolved app.m(). 0.8');
    expect(await answer({ entries }, 'm', 'View().', { computedReceiver: true })).toBe(
      'resolved View.prototype.m(). 0.8',
    );
    expect(await answer({ entries }, 'this.m', 'View().')).toBe('resolved View.prototype.m(). 0.8');
    expect(await answer({ entries }, 'exports.m', 'MODULE', OWN)).toBe('resolved exports.m(). 0.8');
  });

  it("an object's own members and its prototype's are apart", async () => {
    const entries = ['View(). own m -> View.m().', 'View(). m -> View.prototype.m().'];
    expect(await answer({ entries }, 'View.m', 'View().', OWN)).toBe('resolved View.m(). 0.8');
    expect(await answer({ entries }, 'this.m', 'View().')).toBe('resolved View.prototype.m(). 0.8');
    const [own = '', proto = ''] = entries;
    expect(await answer({ entries: [proto] }, 'View.m', 'View().', OWN)).toBe(REFUSED);
    expect(await answer({ entries: [own] }, 'this.m', 'View().')).toBe(REFUSED);
  });

  it('several functions: ambiguous at 0.5 with each once, the first written as the target', async () => {
    const entries = ['app. own m -> b().', 'app. own m -> app.m().', 'app. own m -> b().'];
    expect(await answer({ entries }, 'app.m', 'app.', OWN)).toBe(
      'ambiguous b(). 0.5 of app.m(). b().',
    );
    expect(await answer({ entries }, 'this.m', 'app.', OWN)).toBe(
      'ambiguous b(). 0.5 of app.m(). b().',
    );
  });

  it('one function listed twice is one answer', async () => {
    const entries = ['app. own m -> app.m().', 'app. own m -> app.m().'];
    expect(await answer({ entries }, 'app.m', 'app.', OWN)).toBe('resolved app.m(). 0.8');
  });

  it.each<[string, World]>([
    ['nothing is stored under the name', { entries: ['app. own n -> app.n().'] }],
    ['the value is unknown', { entries: ['app. own m -> ?'] }],
    ['one of several is unknown', { entries: ['app. own m -> app.m().', 'app. own m -> ?'] }],
    ['the function has no SYMBOL', { entries: ['app. own m -> app.m().'], gone: ['app.m().'] }],
    [
      'one of several has no SYMBOL',
      { entries: ['app. own m -> app.m().', 'app. own m -> b().'], gone: ['b().'] },
    ],
  ])('refuses: %s', async (_name, world) => {
    expect(await answer(world, 'app.m', 'app.', OWN)).toBe(REFUSED);
  });

  it('a file with no import or export answers alike (BMO-268, decision 520c)', async () => {
    const one = { entries: ['app. own m -> app.m().'], script: true } as const;
    const two = { ...one, entries: [...one.entries, 'app. own m -> b().'] };
    expect([
      await answer(one, 'app.m', 'app.', OWN),
      await answer(two, 'app.m', 'app.', OWN),
    ]).toEqual(['resolved app.m(). 0.8', 'ambiguous app.m(). 0.5 of app.m(). b().']);
  });

  it('comes before the rules for a built-in, a local and a computed receiver, and its answer is final', async () => {
    const world = { entries: ['app. own map -> app.map().'] };
    for (const extra of [
      { receiverBuiltin: 'Array' },
      { boundLocally: true },
      { computedReceiver: true },
    ] satisfies Extra[]) {
      expect(await answer(world, 'app.map', 'app.', { ...OWN, ...extra })).toBe(
        'resolved app.map(). 0.8',
      );
      expect(await answer({ entries: [] }, 'app.map', 'app.', { ...OWN, ...extra })).toBe(REFUSED);
    }
  });
});

describe('rule 5e: `this` may be another object (514d)', () => {
  const M = 'app. own m -> app.m().';
  const at = (file: string, name: string): World => ({ entries: [M, `* ${name} -> ?`], file });

  it('a name some file writes on an object it does not tell refuses this.m(), and app.m() stands', async () => {
    expect(await answer(at(FILE, 'm'), 'this.m', 'app.', OWN)).toBe(REFUSED);
    expect(await answer(at(FILE, 'm'), 'app.m', 'app.', OWN)).toBe('resolved app.m(). 0.8');
    expect(await answer(at(FILE, 'n'), 'this.m', 'app.', OWN)).toBe('resolved app.m(). 0.8');
  });

  it('refuses alike when `this` is what a constructor makes, and when it is the module', async () => {
    const entries = ['View(). m -> View.prototype.m().', 'MODULE own m -> exports.m().'];
    for (const listed of ['* m -> ?', '* ./src/app -> ?']) {
      const world = { entries: [...entries, listed] };
      expect(await answer(world, 'this.m', 'View().')).toBe(REFUSED);
      expect(await answer(world, 'this.m', 'MODULE', OWN)).toBe(REFUSED);
      expect(await answer(world, 'm', 'View().', { computedReceiver: true })).toBe(
        'resolved View.prototype.m(). 0.8',
      );
      expect(await answer(world, 'exports.m', 'MODULE', OWN)).toBe('resolved exports.m(). 0.8');
    }
    expect(await answer({ entries }, 'this.m', 'MODULE', OWN)).toBe('resolved exports.m(). 0.8');
  });

  it('refuses before several functions are weighed', async () => {
    const entries = [M, 'app. own m -> b().', '* m -> ?'];
    expect(await answer({ entries }, 'this.m', 'app.', OWN)).toBe(REFUSED);
  });

  it.each([
    ['src/app.js', './src/app', REFUSED],
    ['src/app.mts', './src/app', REFUSED],
    ['src/app.jsx', './src/app', REFUSED],
    ['src/app.conf.ts', './src/app.conf', REFUSED],
    ['src/app/index.js', './src/app', REFUSED],
    ['src/app/index.ts', './src/app/index', REFUSED],
    ['index.js', '.', REFUSED],
    ['index.js', './index', REFUSED],
    ['src/app.js', './app', 'resolved app.m(). 0.8'],
    ['src/app.js', './src/ap', 'resolved app.m(). 0.8'],
    ['src/app.js', './src', 'resolved app.m(). 0.8'],
    ['src/myindex.js', './src', 'resolved app.m(). 0.8'],
    ['src/myindex.js', './src/my', 'resolved app.m(). 0.8'],
  ])('in %s, a copied module spelled %s: %s', async (file, copied, want) => {
    expect(await answer(at(file, copied), 'this.m', 'app.', OWN)).toBe(want);
    expect(await answer(at(file, copied), 'app.m', 'app.', OWN)).toBe('resolved app.m(). 0.8');
  });
});

describe('a class whose prototype code writes (rules 5b and 5e, 514e)', () => {
  const DECLARED = 'Box# m -> Box#m().';
  const STORED = 'Box# m -> Box#`m~1`().';

  it('a function stored on a class prototype answers as a method; with a declared one, both may run', async () => {
    const both = 'ambiguous Box#m(). 0.5 of Box#`m~1`(). Box#m().';
    expect(await answer({ entries: [DECLARED] }, 'this.m', 'Box#')).toBe('resolved Box#m(). 0.8');
    expect(await answer({ entries: [DECLARED, STORED] }, 'this.m', 'Box#')).toBe(both);
    expect(await answer({ entries: [DECLARED, 'Box# m -> ?'] }, 'this.m', 'Box#')).toBe(REFUSED);
  });

  it('a static member and an instance one never answer for each other', async () => {
    const own = 'Box# own m -> Box#`m~1`().';
    expect(await answer({ entries: [DECLARED, own] }, 'this.m', 'Box#')).toBe(
      'resolved Box#m(). 0.8',
    );
    expect(await answer({ entries: [DECLARED, own] }, 'this.m', 'Box#', OWN)).toBe(
      'resolved Box#`m~1`(). 0.8',
    );
  });

  it('a name written elsewhere does not touch a class: its `this` is an instance (rule 5b)', async () => {
    expect(await answer({ entries: [DECLARED, '* m -> ?'] }, 'this.m', 'Box#')).toBe(
      'resolved Box#m(). 0.8',
    );
  });

  it('a receiver typed Box reads the same entries', async () => {
    const typed = async (...entries: string[]): Promise<string> => {
      const world = { entries };
      const definitions: DefinitionLookup = {
        ...lookupOf(world),
        symbolNamed: (_f, n) => (n === 'Box' ? fqn('Box#') : undefined),
        symbolsNamed: (_f, n) => (n === 'Box' ? [fqn('Box#')] : []),
      };
      const r = new TsPathResolver({
        tsProject: { tsconfigs: new Map(), packageJsons: new Map(), workspacePackages: new Map() },
      });
      await r.open({ rootPath: '/ws', definitions });
      const site: RefSite = {
        id: 'r#0',
        nodeId: 'r',
        filePath: wsPath(FILE),
        kind: 'call',
        scope: 's',
        position: { row: 1, column: 4 },
        nameParts: ['box', 'm'],
        boundLocally: true,
        receiverType: 'Box',
      };
      const [x] = (await r.resolve(wsPath(FILE), [site])).resolutions;
      const names = x?.candidates?.map((c) => c.fqn) ?? [];
      return [x?.status, x?.target?.fqn ?? x?.reason, x?.confidence, ...names].join(' ');
    };
    expect(await typed(STORED)).toBe(`resolved ${fqn('Box#`m~1`().')} 0.8`);
    expect(await typed(DECLARED, STORED)).toBe(
      `ambiguous ${fqn('Box#m().')} 0.5 ${fqn('Box#`m~1`().')} ${fqn('Box#m().')}`,
    );
    expect(await typed(DECLARED, 'Box# m -> ?')).toBe('unresolved receiver-unknown 0');
    // A static function of its own SYMBOL is not on the instance; one that shares the SYMBOL names both.
    expect(await typed(DECLARED, 'Box# own m -> Box#`m~1`().')).toBe(
      `resolved ${fqn('Box#m().')} 0.8`,
    );
    expect(await typed(DECLARED, 'Box# own m -> Box#m().')).toBe('unresolved receiver-unknown 0');
    expect(await typed('Box# own m -> Box#`m~1`().')).toBe('unresolved receiver-unknown 0');
  });
});
