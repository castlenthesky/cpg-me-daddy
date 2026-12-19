// PythonPathResolver's `boundLocally` rule on `RefSite.localFunction` (BMO-257, controller decision
// 491). Every expected answer is the class doc's rule (as amended), with PythonSelfRule's ALLOWED
// (python-self.ts: the BUILTIN and STDLIB names, allowlists A and B, `lru_cache(..)`) and FIND, applied
// by hand to a hand-built DefinitionLookup that records every read; none is read from running code.
// - A `call` site carrying `boundLocally`, one name part and `localFunction` L is resolved, target
//   { fqn: L, filePath: the site's file }, confidence 0.9, when hasSymbol(L) and every one of its
//   `localFunctionDecorators` calls through; otherwise it is no-definition, as it was.
// - The carrier is read on that site alone.
// - C-RESOLVE INV-1 (one answer per site, same order and ids), INV-13 (a target's fqn satisfies
//   hasSymbol), INV-14 (never no-resolver) and INV-27 (an undecorated def's answer reads only
//   hasSymbol(L); a decorated one's only the lookup).
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  LookupImportBinding,
  LookupPythonDecorator,
  RefSite,
  Resolution,
} from './contract';
import { PythonPathResolver } from './python-path';

const FILE = 'pkg/m.py';
const L = `\`${FILE}\`/outer().f().`;

/** `@a.b` (a dotted name), `@a.b()` (a call of one), `@?` (no dotted name). */
function decoratorOf(text: string): LookupPythonDecorator {
  const call = text.endsWith('()');
  const name = text.slice(1, call ? -2 : undefined);
  return name === '?' ? { call } : { parts: name.split('.'), call };
}

type Marks = Partial<
  Pick<
    RefSite,
    | 'kind'
    | 'nameParts'
    | 'boundLocally'
    | 'computedReceiver'
    | 'localFunction'
    | 'localFunctionDecorators'
    | 'scope'
  >
>;

/** Call n of `f`, bound in an enclosing function, `marks` over it. */
const site = (n: number, marks: Marks = {}): RefSite => ({
  id: `file:${FILE}:CALL:outer:${String(n)}`,
  nodeId: `file:${FILE}:CALL:outer:${String(n)}`,
  filePath: wsPath(FILE),
  kind: 'call',
  scope: `file:${FILE}:METHOD:outer`,
  position: { row: n, column: 4 },
  nameParts: ['f'],
  boundLocally: true,
  ...marks,
});

/** A carrier site whose def has `decorators` (none: undecorated, the field absent). */
const linked = (n: number, ...decorators: readonly string[]): RefSite =>
  site(n, {
    localFunction: L,
    ...(decorators.length === 0 ? {} : { localFunctionDecorators: decorators.map(decoratorOf) }),
  });

interface World {
  readonly imports?: readonly LookupImportBinding[];
  /** The file's module-level definers' names. */
  readonly names?: readonly string[];
  /** The workspace's indexed files. */
  readonly files?: readonly string[];
  readonly symbols?: readonly string[];
}

function recording(world: World): {
  readonly lookup: DefinitionLookup;
  readonly reads: string[];
} {
  const { imports = [], names = [], files = [FILE], symbols = [L] } = world;
  const reads: string[] = [];
  const lookup: DefinitionLookup = {
    symbolAt: (f) => (reads.push(`symbolAt ${f}`), undefined),
    symbolNamed: (f, n) => {
      reads.push(`symbolNamed ${f} ${n}`);
      return f === FILE && names.includes(n) ? `\`${f}\`/${n}().` : undefined;
    },
    hasSymbol: (fqn) => (reads.push(`hasSymbol ${fqn}`), symbols.includes(fqn)),
    isIndexed: (f) => (reads.push(`isIndexed ${f}`), files.includes(f)),
    importBindings: (f) => (reads.push(`importBindings ${f}`), f === FILE ? imports : []),
    dunderAll: (f) => (reads.push(`dunderAll ${f}`), undefined),
  };
  return { lookup, reads };
}

const from = (module: string, imported: string, local = imported): LookupImportBinding => ({
  module,
  relativeDepth: 0,
  imported,
  local,
});
const whole = (module: string, local = module): LookupImportBinding => ({
  module,
  relativeDepth: 0,
  local,
  ...(local === module ? {} : { aliased: true as const }),
});

async function answers(
  sites: readonly RefSite[],
  lookup: DefinitionLookup,
): Promise<readonly Resolution[]> {
  const resolver = new PythonPathResolver({});
  await resolver.open({ rootPath: '/ws', definitions: lookup });
  return (await resolver.resolve(wsPath(FILE), sites)).resolutions;
}

const LINK = `resolved ${L} ${FILE} 0.9`;
const NONE = 'unresolved no-definition';
const show = (r: Resolution): string =>
  r.target === undefined
    ? `${r.status} ${String(r.reason)}`
    : `${r.status} ${r.target.fqn} ${String(r.target.filePath)} ${String(r.confidence)}`;

/** The answer of one carrier site whose def has `decorators`, in `world`. */
const ask = async (decorators: readonly string[], world: World = {}): Promise<string[]> =>
  (await answers([linked(0, ...decorators)], recording(world).lookup)).map(show);

describe('PythonPathResolver: a call to a nested def (BMO-257, decision 491)', () => {
  it('links to L in its own file at 0.9, and reads nothing but hasSymbol(L) (INV-13, INV-27)', async () => {
    const { lookup, reads } = recording({ imports: [from('m', 'f')], names: ['f'] });
    const [answer] = await answers([linked(0)], lookup);
    expect(answer).toEqual({
      refId: `file:${FILE}:CALL:outer:0`,
      status: 'resolved',
      target: { fqn: L, filePath: FILE },
      resolvedBy: 'python-path',
      confidence: 0.9,
    });
    expect(reads).toEqual([`hasSymbol ${L}`]);
  });

  it('an L with no SYMBOL is no-definition, and so is a boundLocally call with no carrier', async () => {
    expect((await answers([linked(0)], recording({ symbols: [] }).lookup)).map(show)).toEqual([
      NONE,
    ]);
    expect((await answers([site(0)], recording({ names: ['f'] }).lookup)).map(show)).toEqual([
      NONE,
    ]);
  });

  it('reads the carrier on a one-name boundLocally call only', async () => {
    const carrier = { localFunction: L } as const;
    const { boundLocally: _b, ...free } = site(0, carrier);
    const out = await answers(
      [
        free,
        site(1, { ...carrier, nameParts: ['f', 'g'] }),
        site(2, { ...carrier, computedReceiver: true }),
        site(3, { ...carrier, kind: 'base' }),
      ],
      recording({}).lookup,
    );
    // A free `f` bound nowhere, a dotted name, an attribute of an expression, a base.
    expect(out.map(show)).toEqual([
      NONE,
      'unresolved receiver-unknown',
      'unresolved receiver-unknown',
      NONE,
    ]);
  });

  it('answers every site once, in order, mixed with the other rules, never no-resolver (INV-1, INV-14)', async () => {
    const { boundLocally: _b, ...free } = site(2, { nameParts: ['top'] });
    const sites = [site(0), linked(1), free, linked(3, '@?'), linked(4)];
    const out = await answers(sites, recording({ names: ['top'] }).lookup);
    expect(out.map((r) => r.refId)).toEqual(sites.map((s) => s.id));
    expect(out.map(show)).toEqual([
      NONE,
      LINK,
      `resolved \`${FILE}\`/top(). ${FILE} 0.9`,
      NONE,
      LINK,
    ]);
  });
});

describe('a decorated def links only when every decorator calls through (decision 491 c)', () => {
  const STDLIB = [
    ['abc', 'abstractmethod'],
    ['typing', 'override'],
    ['typing_extensions', 'override'],
    ['typing', 'final'],
    ['typing_extensions', 'final'],
    ['contextlib', 'contextmanager'],
    ['contextlib', 'asynccontextmanager'],
    ['functools', 'cache'],
    ['functools', 'lru_cache'],
  ] as const;

  it.each(STDLIB)(
    '%s.%s: from-imported, renamed, dotted, and through an aliased module',
    async (module, name) => {
      expect(
        await Promise.all([
          ask([`@${name}`], { imports: [from(module, name)] }),
          ask(['@deco'], { imports: [from(module, name, 'deco')] }),
          ask([`@${module}.${name}`], { imports: [whole(module)] }),
          ask([`@mod.${name}`], { imports: [whole(module, 'mod')] }),
        ]),
      ).toEqual([[LINK], [LINK], [LINK], [LINK]]);
    },
  );

  it('staticmethod, the builtin, links; lru_cache(..) links', async () => {
    expect(await ask(['@staticmethod'])).toEqual([LINK]);
    expect(await ask(['@lru_cache()'], { imports: [from('functools', 'lru_cache')] })).toEqual([
      LINK,
    ]);
    expect(await ask(['@functools.lru_cache()'], { imports: [whole('functools')] })).toEqual([
      LINK,
    ]);
  });

  it('classmethod and abc.abstractclassmethod give an object a bare call cannot call: no-definition', async () => {
    expect(await ask(['@classmethod'])).toEqual([NONE]);
    expect(
      await ask(['@abstractclassmethod'], { imports: [from('abc', 'abstractclassmethod')] }),
    ).toEqual([NONE]);
    // Round two (test review, 1): renamed, so its own text says nothing.
    expect(await ask(['@deco'], { imports: [from('abc', 'abstractclassmethod', 'deco')] })).toEqual(
      [NONE],
    );
    expect(await ask(['@ab.abstractclassmethod'], { imports: [whole('abc', 'ab')] })).toEqual([
      NONE,
    ]);
  });

  it.each<[string, readonly string[], World]>([
    ['no dotted name', ['@?'], {}],
    ['a call of no dotted name', ['@?()'], {}],
    ['another builtin', ['@property'], {}],
    ['a name bound nowhere', ['@unknown'], {}],
    ['another name of an allowed module', ['@wraps'], { imports: [from('functools', 'wraps')] }],
    [
      'another call of an allowed module',
      ['@functools.wraps()'],
      { imports: [whole('functools')] },
    ],
    [
      'a call of an allowed name that is not lru_cache',
      ['@cache()'],
      { imports: [from('functools', 'cache')] },
    ],
    ['a call of staticmethod', ['@staticmethod()'], {}],
    ['the same name from another module', ['@cache'], { imports: [from('mylib', 'cache')] }],
    [
      'a relative import',
      ['@cache'],
      { imports: [{ ...from('functools', 'cache'), relativeDepth: 1 }] },
    ],
    ['a third name part', ['@functools.cache.x'], { imports: [whole('functools')] }],
    ['an imported staticmethod', ['@staticmethod'], { imports: [from('mylib', 'staticmethod')] }],
    ['a module-level staticmethod', ['@staticmethod'], { names: ['staticmethod'] }],
    ['a wildcard import beside it', ['@staticmethod'], { imports: [from('mylib', '*')] }],
    [
      'a wildcard import beside a module',
      ['@functools.cache'],
      { imports: [whole('functools'), from('mylib', '*')] },
    ],
  ])('%s: no-definition', async (_name, decorators, world) => {
    expect(await ask(decorators, world)).toEqual([NONE]);
  });

  it('every decorator counts, the first and the last', async () => {
    const world: World = { imports: [whole('functools'), from('mylib', 'other')] };
    expect(await ask(['@staticmethod', '@functools.cache'], world)).toEqual([LINK]);
    expect(await ask(['@other', '@functools.cache'], world)).toEqual([NONE]);
    expect(await ask(['@functools.cache', '@other'], world)).toEqual([NONE]);
    expect(await ask(['@functools.cache', '@classmethod'], world)).toEqual([NONE]);
  });

  it('a workspace file that shadows the standard library module refuses, by a question the lookup records', async () => {
    const imports = [whole('functools')];
    const { lookup, reads } = recording({ imports, files: [FILE, 'functools.py'] });
    expect((await answers([linked(0, '@functools.cache')], lookup)).map(show)).toEqual([NONE]);
    expect(reads).toContain('isIndexed functools.py');
    // Absent, the same question is asked, so a file added later is seen.
    const absent = recording({ imports });
    expect((await answers([linked(0, '@functools.cache')], absent.lookup)).map(show)).toEqual([
      LINK,
    ]);
    expect(absent.reads).toContain('isIndexed functools.py');
  });

  it('an L with no SYMBOL is no-definition whatever its decorators', async () => {
    expect(await ask(['@staticmethod'], { symbols: [] })).toEqual([NONE]);
  });
});
