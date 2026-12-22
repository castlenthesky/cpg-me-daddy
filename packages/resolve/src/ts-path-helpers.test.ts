// The module-level helpers of ts-path (src/ts-path/) where no test of TsPathResolver tells a wrong one from a
// right one (sprint 13I's sabotage). Expected values come from TsPathResolver's doc comment (ts-path.ts), by the
// rule each case names, and from the helpers' own doc comments, never from running them.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeMember,
  ModuleExport,
  ModuleExports,
} from './contract';
import {
  exportsName,
  importBindsName,
  isDefaultWhole,
  isPlainBinding,
  isReexportBinding,
  isStarBinding,
} from './ts-path/bindings';
import { findModule } from './ts-path/find-module';
import { sameFqns, untold } from './ts-path/members';
import type { TsProjectConfig } from './ts-project';

interface Module {
  readonly table?: ModuleExports;
  readonly bindings?: readonly ImportBindingRef[];
}

function lookup(files: Readonly<Record<string, Module>>): DefinitionLookup {
  return {
    symbolAt: () => undefined,
    symbolNamed: () => undefined,
    hasSymbol: () => false,
    isIndexed: (file) => Object.hasOwn(files, file),
    importBindings: (file) => files[file]?.bindings ?? [],
    dunderAll: () => undefined,
    moduleExports: (file) => files[file]?.table,
  };
}

const bind = (local: string, module: string, rest: Partial<ImportBindingRef> = {}) => ({
  module,
  relativeDepth: 0,
  local,
  ...rest,
});
const star = (module: string) => bind('*', module, { imported: '*', reexport: true });

const stored = (name: string, rest: Omit<ModuleExport, 'name'> = {}) => ({ name, ...rest });

/** Whether `binding` binds the name T in its file. */
const binds = (binding: ImportBindingRef) =>
  importBindsName(lookup({ 'a.ts': { bindings: [binding] } }), wsPath('a.ts'), 'T');

const whole = (...names: string[]): ModuleExports => ({
  entries: names.map((name) => ({ name, local: name })),
  complete: true,
});

/** EXPORTS(w.ts, N). */
const ask = (files: Readonly<Record<string, Module>>) =>
  exportsName(wsPath('w.ts'), 'N', lookup(files), undefined, new Set());

const entry = (fqn: string | undefined, rest: Partial<LookupTypeMember> = {}) => ({
  name: 'm',
  kind: 'method' as const,
  static: false,
  filePath: wsPath('a.ts'),
  ...(fqn === undefined ? {} : { fqn }),
  ...rest,
});

// p's `main` is JavaScript a build writes from src/ into dist/; only src/x/a.ts is indexed.
const find = (main: string) => {
  const project: TsProjectConfig = {
    tsconfigs: new Map([['p', { kind: 'tsconfig', outDir: 'p/dist', rootDir: 'p/src' }]]),
    packageJsons: new Map([['p', { kind: 'package', name: 'p', main }]]),
    workspacePackages: new Map([['p', 'p']]),
  };
  return findModule(wsPath('app/main.ts'), 'p', lookup({ 'p/src/x/a.ts': {} }), project);
};

describe('isDefaultWhole: what `exports.default` holds, if anything, is `module.exports` (rule 7)', () => {
  it('a file that stores no `default` binds its whole, whatever else it stores', () => {
    expect(isDefaultWhole([stored('f', { local: 'f' })])).toBe(true);
    expect(isDefaultWhole([stored('export=', { local: 'a' })])).toBe(true);
  });

  it('one value under both is the whole; two names of one module are two values', () => {
    const [a, b] = [
      { module: './x', imported: 'a' },
      { module: './x', imported: 'b' },
    ];
    expect(isDefaultWhole([stored('export=', a), stored('default', a)])).toBe(true);
    expect(isDefaultWhole([stored('export=', a), stored('default', b)])).toBe(false);
  });

  it('two values the source does not tell are not known to be one', () => {
    expect(isDefaultWhole([stored('export='), stored('default')])).toBe(false);
  });
});

describe('import bindings: PLAIN, RE-EXPORT and STAR (NAME N IN M), and what binds a name (rule 5b)', () => {
  const named = bind('T', './m', { imported: 'T' });
  const namespace = bind('T', './m', { imported: '*' });
  const reexport = bind('T', './m', { imported: 'T', reexport: true });

  it('each binding is of one kind; a `*` with no `reexport` mark is of none', () => {
    const kinds = [named, reexport, star('./m'), namespace].map((binding) => [
      isPlainBinding(binding),
      isReexportBinding(binding),
      isStarBinding(binding),
    ]);
    expect(kinds).toEqual([
      [true, false, false],
      [false, true, false],
      [false, false, true],
      [false, false, false],
    ]);
  });

  it('every binding with no `reexport` mark binds its local, a namespace `*` included', () => {
    expect([named, namespace, reexport].map(binds)).toEqual([true, true, false]);
  });
});

describe('exportsName: EXPORTS(W, N) through `export *`', () => {
  it('a star that is unknown two modules down makes the answer unknown', () => {
    const files = {
      'w.ts': { table: whole(), bindings: [star('./a')] },
      'a.ts': { table: whole(), bindings: [star('./b')] },
    };
    expect(ask({ ...files, 'b.ts': { table: { entries: [], complete: false } } })).toBe('unknown');
    expect(ask({ ...files, 'b.ts': { table: whole('M') } })).toBe('no');
    expect(ask({ ...files, 'b.ts': { table: whole('N') } })).toBe('yes');
  });

  it('a later star that says yes answers over an unknown one', () => {
    const files = {
      'w.ts': { table: whole(), bindings: [star('./a'), star('./b')] },
      'a.ts': { table: { entries: [], complete: false } },
      'b.ts': { table: whole('N') },
    };
    expect(ask(files)).toBe('yes');
  });
});

describe('member entries', () => {
  it('sameFqns: the same fqns, each present, and no further one on either side', () => {
    const [f, g] = [entry('F'), entry('G')];
    expect(sameFqns([f], [f])).toBe(true);
    expect(sameFqns([f], [f, g])).toBe(false);
    expect(sameFqns([f, g], [f])).toBe(false);
    expect(sameFqns([entry(undefined)], [entry(undefined)])).toBe(false);
  });

  it('untold: neither the value nor the function an entry holds; the rest stays', () => {
    const told = entry('F', { type: 'C#', overwritten: true });
    expect(untold(told)).toStrictEqual(entry(undefined, { overwritten: true }));
  });
});

describe('SOURCE(P): P must lie under the output directory O, that is start O + `/`', () => {
  it('a file under dist/ is its source; one under dist-x/ is no output of that build', () => {
    expect(find('./dist/x/a.js')).toEqual({ kind: 'found', file: 'p/src/x/a.ts' });
    expect(find('./dist-x/a.js')).toEqual({ kind: 'not-found' });
  });
});
