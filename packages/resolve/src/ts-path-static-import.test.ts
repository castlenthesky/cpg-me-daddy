// BMO-269 (controller decision 522b and 522d): what ts-path answers for `C.m()` with C an imported class.
// Every expected answer is worked out by hand from decision 522, C-RESOLVE's rules 5b, 5e and 7, and ECMA-262,
// over a hand-built DefinitionLookup, never from running the resolver:
// - 16.2.1.6: a named or default import binds what the module exports under that name, through every
//   re-export, and `NS.C` is the export C of the module NS names;
// - 15.7.14, 10.1.8.1: a static member is the class's own, else the nearest base's that has one; an instance
//   member is on the prototype, which `C.m` never reads;
// - an imported class is the value its own file gives the name: where that file writes the name again
//   (typeMembers `*`), the file does not tell which value an importer reads, and there is no answer (502).
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeBases,
  LookupTypeMember,
  ModuleExport,
  ModuleExports,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

interface FileSpec {
  /** The module-level SYMBOLs less the file: `f().`, `C#`, `x.`. */
  readonly symbols?: string;
  /** The entries of the file's export table. */
  readonly exports?: readonly ModuleExport[];
  readonly isCommonJs?: true;
  /**
   * `<local> = <module>` for the whole module, `<local> = <module> <imported>` for one name of it, with
   * `re-exported` for `export { <imported> as <local> } from <module>`.
   */
  readonly imports?: readonly string[];
  /** `<class> [static ]<method|accessor|field|own> <name>[ -> <SYMBOL or ?>]`; `own` is a written name. */
  readonly members?: readonly string[];
  /** `C < B`, or `C < ?` for a base the file does not tell. */
  readonly bases?: readonly string[];
}
type Files = Readonly<Record<string, FileSpec>>;

const fqn = (file: string, rest: string): string => `\`${file}\`/${rest}`;
const words = (text = ''): string[] => text.split(' ').filter(Boolean);
const own = (...names: string[]): ModuleExport[] => names.map((name) => ({ name, local: name }));

function bindingOf(text: string): ImportBindingRef {
  const [local = '', , module = '', imported, reexport] = words(text);
  return {
    module,
    relativeDepth: 0,
    local,
    ...(imported === undefined ? {} : { imported }),
    ...(reexport === undefined ? {} : { reexport: true as const }),
  };
}

const MEMBER = /^(\S+) (static )?(method|accessor|field|own) (\S+)(?: -> (\S+))?$/;

function memberOf(file: string, text: string): { owner: string; member: LookupTypeMember } {
  const [, owner = '', isStatic, kind = '', name = '', target] = MEMBER.exec(text) ?? [];
  if (kind === '') throw new Error(`no member: ${text}`);
  const symbol = target ?? `${owner}${name}${kind === 'field' ? '.' : '().'}`;
  return {
    owner: fqn(file, owner),
    member: {
      name,
      kind: kind === 'method' || kind === 'accessor' ? kind : 'property',
      static: isStatic !== undefined,
      filePath: wsPath(file),
      ...(symbol === '?' ? {} : { fqn: fqn(file, symbol) }),
      ...(kind === 'own' ? { overwritten: true as const } : {}),
    },
  };
}

function lookup(files: Files): DefinitionLookup {
  const named = (file: string, name: string): string[] =>
    words(files[file]?.symbols)
      .filter((symbol) => symbol.replace(/(?:\(\))?[.#]$/, '') === name)
      .map((symbol) => fqn(file, symbol));
  const members = Object.entries(files).flatMap(([file, spec]) =>
    (spec.members ?? []).map((text) => memberOf(file, text)),
  );
  const bases = Object.entries(files).flatMap(([file, spec]) =>
    (spec.bases ?? []).map((text): { owner: string; entry: LookupTypeBases } => {
      const [name = '', , base = ''] = words(text);
      const complete = base !== '?';
      return {
        owner: fqn(file, `${name}#`),
        entry: { filePath: wsPath(file), bases: complete ? [base] : [], complete },
      };
    }),
  );
  const tableOf = (file: string): ModuleExports | undefined => {
    const spec = files[file];
    if (spec === undefined) return undefined;
    const entries = spec.exports ?? [];
    return spec.isCommonJs === true
      ? { entries, complete: false, commonJs: true }
      : { entries, complete: true };
  };
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => named(file, name)[0],
    symbolsNamed: named,
    hasSymbol: () => true,
    isIndexed: (file) => Object.hasOwn(files, file),
    importBindings: (file) => (files[file]?.imports ?? []).map(bindingOf),
    dunderAll: () => undefined,
    moduleExports: tableOf,
    definerExported: (file, name) =>
      (files[file]?.exports ?? []).some((entry) => entry.local === name),
    typeMembers: (owner, name) =>
      members.filter((m) => m.owner === owner && m.member.name === name).map((m) => m.member),
    typeBases: (owner) => bases.filter((b) => b.owner === owner).map((b) => b.entry),
    declaredReturns: () => [],
  };
}

const less = (text: string): string => text.replaceAll('`', '');

/** The answer for one call of `from`: `<target>[ | <candidate>..] <confidence>`, else its reason. */
async function answer(
  files: Files,
  dotted: string,
  extra: Partial<RefSite> = {},
  from = A,
): Promise<string> {
  const resolver = new TsPathResolver({
    tsProject: { tsconfigs: new Map(), packageJsons: new Map(), workspacePackages: new Map() },
  });
  await resolver.open({ rootPath: '/ws', definitions: lookup(files) });
  const nodeId = `file:${from}:CALL:$root:0`;
  const site: RefSite = {
    id: `${nodeId}#0`,
    nodeId,
    filePath: wsPath(from),
    kind: 'call',
    scope: `file:${from}:MODULE`,
    position: { row: 1, column: 4 },
    nameParts: dotted.split('.'),
    ...extra,
  };
  const [got, more] = (await resolver.resolve(wsPath(from), [site])).resolutions;
  if (got === undefined || more !== undefined) throw new Error('expected 1 resolution');
  const { status, target, candidates, reason, confidence } = got;
  if (target === undefined) return `${status} ${reason ?? 'no reason'}`;
  const others = (candidates ?? [])
    .map((c) => less(c.fqn))
    .filter((text) => text !== less(target.fqn))
    .toSorted();
  return `${status} ${[less(target.fqn), ...others].join(' | ')} ${String(confidence)}`;
}

const A = 'src/a.ts';
const REFUSED = 'unresolved receiver-unknown';
const CM = 'resolved src/c.ts/C#m(). 0.8';
/** c.ts: the class C, with a static m, and what else a test gives it. */
const lib = (spec: FileSpec = {}): FileSpec => ({
  symbols: 'C#',
  exports: own('C'),
  members: ['C# static method m'],
  ...spec,
});
/** a.ts importing `C` from c.ts. */
const importing = (spec: FileSpec, others: Files = {}): Files => ({
  [A]: { imports: ['C = ./c C'] },
  'src/c.ts': spec,
  ...others,
});

describe('`C.m()` on an imported class: the static member it names (522d)', () => {
  it.each<readonly [string, FileSpec, string]>([
    ['its own', lib(), CM],
    ['no such member', lib({ members: ['C# static method n'] }), REFUSED],
    ['only an instance method', lib({ members: ['C# method m'] }), REFUSED],
    [
      'both: the static one',
      lib({ members: ['C# method m -> C#m(1).', 'C# static method m'] }),
      CM,
    ],
    [
      'its own, with an unknown value written over it',
      lib({ members: ['C# static method m', 'C# static own m -> ?'] }),
      REFUSED,
    ],
    [
      'its own and one stored',
      lib({ members: ['C# static method m', 'C# static own m -> C#m~1().'] }),
      'ambiguous src/c.ts/C#m(). | src/c.ts/C#m~1(). 0.5',
    ],
    ['a static field', lib({ members: ['C# static field m'] }), 'resolved src/c.ts/C#m. 0.8'],
    [
      'no class but an object of that name (528b)',
      lib({ symbols: 'C.', members: ['C. static own m -> C.m().'] }),
      'resolved src/c.ts/C.m(). 0.8',
    ],
    ['a static accessor', lib({ members: ['C# static accessor m'] }), REFUSED],
    ['one stored by an assignment', lib({ members: ['C# static own m -> C#m().'] }), CM],
    ['one stored, of an unknown value', lib({ members: ['C# static own m -> ?'] }), REFUSED],
    [
      'two stored',
      lib({ members: ['C# static own m -> C#m().', 'C# static own m -> g().'] }),
      'ambiguous src/c.ts/C#m(). | src/c.ts/g(). 0.5',
    ],
    [
      "a base's",
      lib({ symbols: 'C# B#', members: ['B# static method m'], bases: ['C < B'] }),
      'resolved src/c.ts/B#m(). 0.8',
    ],
    [
      "its own before a base's",
      lib({
        symbols: 'C# B#',
        members: ['C# static method m', 'B# static method m'],
        bases: ['C < B'],
      }),
      CM,
    ],
    [
      "a base's instance method",
      lib({ symbols: 'C# B#', members: ['B# method m'], bases: ['C < B'] }),
      REFUSED,
    ],
    ['a base the file does not tell', lib({ members: [], bases: ['C < ?'] }), REFUSED],
    ['its own, whatever the base', lib({ bases: ['C < ?'] }), CM],
    [
      'a name its file gives another value',
      lib({ members: ['C# static method m', 'C# static own * -> ?'] }),
      REFUSED,
    ],
  ])('%s', async (_what, spec, want) => {
    expect(await answer(importing(spec), 'C.m')).toBe(want);
  });

  it('a base in another file is found from there', async () => {
    const files = importing(lib({ members: [], bases: ['C < B'], imports: ['B = ./b B'] }), {
      'src/b.ts': { symbols: 'B#', exports: own('B'), members: ['B# static method m'] },
    });
    expect(await answer(files, 'C.m')).toBe('resolved src/b.ts/B#m(). 0.8');
  });
});

describe('the class an import names (522d)', () => {
  const C = lib();
  it.each<readonly [string, Files, string, string]>([
    ['renamed here', { [A]: { imports: ['D = ./c C'] }, 'src/c.ts': C }, 'D.m', CM],
    [
      'renamed there',
      {
        [A]: { imports: ['D = ./c D'] },
        'src/c.ts': lib({ exports: [{ name: 'D', local: 'C' }] }),
      },
      'D.m',
      CM,
    ],
    [
      'the default export',
      {
        [A]: { imports: ['C = ./c default'] },
        'src/c.ts': lib({ exports: [{ name: 'default', local: 'C' }] }),
      },
      'C.m',
      CM,
    ],
    [
      'through another file',
      {
        [A]: { imports: ['C = ./index C'] },
        'src/index.ts': { imports: ['C = ./c C re-exported'] },
        'src/c.ts': C,
      },
      'C.m',
      CM,
    ],
    ['of a namespace import', { [A]: { imports: ['NS = ./c'] }, 'src/c.ts': C }, 'NS.C.m', CM],
    [
      'of a namespace import, a name it has not',
      { [A]: { imports: ['NS = ./c'] }, 'src/c.ts': C },
      'NS.D.m',
      REFUSED,
    ],
    [
      'of a namespace import, through another file',
      {
        [A]: { imports: ['NS = ./index'] },
        'src/index.ts': { imports: ['C = ./c C re-exported'] },
        'src/c.ts': C,
      },
      'NS.C.m',
      CM,
    ],
    [
      'of a namespace import, renamed there',
      {
        [A]: { imports: ['NS = ./c'] },
        'src/c.ts': lib({ exports: [{ name: 'D', local: 'C' }] }),
      },
      'NS.D.m',
      CM,
    ],
    [
      'of a namespace import, not exported',
      { [A]: { imports: ['NS = ./c'] }, 'src/c.ts': lib({ exports: [] }) },
      'NS.C.m',
      REFUSED,
    ],
    [
      'of a namespace import, a member of a member',
      {
        [A]: { imports: ['NS = ./c'] },
        'src/c.ts': lib({ members: ['C# static method m', 'C# static method x'] }),
      },
      'NS.C.x.m',
      REFUSED,
    ],
    [
      'of a namespace import, given another value there',
      {
        [A]: { imports: ['NS = ./c'] },
        'src/c.ts': lib({ members: ['C# static method m', 'C# static own * -> ?'] }),
      },
      'NS.C.m',
      REFUSED,
    ],
    [
      'a name that is not exported',
      { [A]: { imports: ['D = ./c D'] }, 'src/c.ts': C },
      'D.m',
      REFUSED,
    ],
    ['a file that is not there', { [A]: { imports: ['C = ./gone C'] } }, 'C.m', REFUSED],
    [
      'a member of a named import',
      { [A]: { imports: ['O = ./c C'] }, 'src/c.ts': C },
      'O.C.m',
      REFUSED,
    ],
    [
      'two imports of one name',
      { [A]: { imports: ['C = ./c C', 'C = ./d C'] }, 'src/c.ts': C, 'src/d.ts': C },
      'C.m',
      REFUSED,
    ],
  ])('%s', async (_what, files, call, want) => {
    expect(await answer(files, call)).toBe(want);
  });

  it('a local of that name is no import', async () => {
    expect([
      await answer(importing(C), 'C.m', { boundLocally: true }),
      await answer({ [A]: { imports: ['NS = ./c'] }, 'src/c.ts': C }, 'NS.C.m', {
        boundLocally: true,
      }),
    ]).toEqual([REFUSED, REFUSED]);
  });

  it('a base clause of two names is no static call', async () => {
    const files = importing(lib({ members: ['C# static own m -> C#m().'] }));
    expect(await answer(files, 'C.m', { kind: 'base' })).toBe(REFUSED);
  });

  it("the `*` entry is for importers: the class's own file reads its own member", async () => {
    const files: Files = {
      [A]: { symbols: 'C#', members: ['C# static method m', 'C# static own * -> ?'] },
    };
    const site = { receiverObject: fqn(A, 'C#'), receiverStatic: true } as const;
    expect(await answer(files, 'C.m', site)).toBe('resolved src/a.ts/C#m(). 0.8');
  });

  it('a class of a CommonJS file: a name of its exports, a member of them, and all of them', async () => {
    const of = (binding: string, spec: FileSpec): Files => ({
      'src/a.js': { imports: [binding] },
      'src/c.js': { ...lib(spec), isCommonJs: true },
    });
    const whole: FileSpec = { exports: [{ name: 'export=', local: 'C' }] };
    expect([
      await answer(of('C = ./c.js C', {}), 'C.m', {}, 'src/a.js'),
      await answer(of('NS = ./c.js', {}), 'NS.C.m', {}, 'src/a.js'),
      await answer(of('C = ./c.js default', whole), 'C.m', {}, 'src/a.js'),
    ]).toEqual(Array.from({ length: 3 }, () => 'resolved src/c.js/C#m(). 0.8'));
  });

  it('a JavaScript file reads a JavaScript class alike', async () => {
    const files: Files = { 'src/a.js': { imports: ['C = ./c.js C'] }, 'src/c.js': C };
    expect(await answer(files, 'C.m', {}, 'src/a.js')).toBe('resolved src/c.js/C#m(). 0.8');
  });
});
