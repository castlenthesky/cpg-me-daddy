// TsPathResolver.loads (BMO-204, controller decisions 354 and 354a). Expected values are written by
// hand from ts-path.ts's `loads` doc: a statement loads the one indexed file its specifier names,
// found by the same search as its import answers (sprint 86's relative candidates; decision 214's
// tsconfig paths and workspace packages through `exports`, a `"./*"` wildcard included), checked
// against tsc 5.9.3's resolveModuleName on yggdrasil (reports/R1-entry-importers-checkpoint.md),
// never from running the code.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, ModuleQuestion } from './contract';
import { TsPathResolver } from './ts-path';
import type { PackageJsonFields, TsConfigSettings, TsProjectConfig } from './ts-project';

function lookup(files: string): DefinitionLookup {
  const indexed = new Set(files.split(' ').filter(Boolean));
  return {
    symbolAt: () => undefined,
    symbolNamed: () => undefined,
    hasSymbol: () => false,
    isIndexed: (file) => indexed.has(file),
    importBindings: () => [],
    dunderAll: () => undefined,
  };
}

const pkg = (fields: Omit<PackageJsonFields, 'kind'> = {}): PackageJsonFields => ({
  kind: 'package',
  ...fields,
});
const paths = (entries: Readonly<Record<string, readonly string[]>>): TsConfigSettings => ({
  kind: 'tsconfig',
  paths: {
    base: '',
    entries: Object.entries(entries).map(([pattern, substitutions]) => ({
      pattern,
      substitutions,
    })),
  },
});
/** A root package.json, the workspace package `ds` (pkgs/ds) with a `"./*"` export, `@/*` paths. */
const PROJECT: TsProjectConfig = {
  tsconfigs: new Map([['', paths({ '@/*': ['./src/*'] })]]),
  packageJsons: new Map([
    ['', pkg()],
    ['pkgs/ds', pkg({ name: 'ds', exports: { './*': './src/components/*/index.ts' } })],
  ]),
  workspacePackages: new Map([['ds', 'pkgs/ds']]),
};

async function loadsOf(from: string, specifier: string, files: string): Promise<string> {
  const resolver = new TsPathResolver({ tsProject: PROJECT });
  await resolver.open({ rootPath: '/ws', definitions: lookup(files) });
  const question: ModuleQuestion = { id: 'n', nodeId: 'n', module: specifier, relativeDepth: 0 };
  const got = (await resolver.loads(wsPath(from), [question])).get('n') ?? [];
  return got.length === 0 ? '-' : got.join(' ');
}

/** One row per line: what | importing file | specifier | indexed files | loads. */
const ROWS = `
a relative file | main.ts | ./util | main.ts util.ts | util.ts
a directory's index (a barrel) | main.ts | ./components/button | main.ts components/button/index.ts | components/button/index.ts
an explicit ./index | components/button/x.ts | ./index | components/button/x.ts components/button/index.ts | components/button/index.ts
a .tsx module | main.ts | ./view | main.ts view.tsx | view.tsx
a .js specifier names its .ts file | main.ts | ./util.js | main.ts util.ts | util.ts
a re-export chain's next barrel, one level up | components/index.ts | ./button | components/index.ts components/button/index.ts | components/button/index.ts
a workspace package through an exports "./*" wildcard | apps/web/page.tsx | ds/button | apps/web/page.tsx pkgs/ds/src/components/button/index.ts | pkgs/ds/src/components/button/index.ts
tsconfig paths | main.ts | @/lib/x | main.ts src/lib/x.ts | src/lib/x.ts
not found | main.ts | ./missing | main.ts | -
the importing file itself names nothing | main.ts | ./main | main.ts | -
an npm package names nothing (external) | main.ts | react | main.ts | -
`
  .trim()
  .split('\n')
  .map((line) => line.split('|').map((cell) => cell.trim()));

describe('loads: the one file the specifier names (decision 354a)', () => {
  it.each(ROWS)('%s', async (_what = '', from = '', specifier = '', files = '', want = '') => {
    expect(await loadsOf(from, specifier, files)).toBe(want);
  });
});

describe('loads: questions, files and lifecycle', () => {
  const definitions = lookup('main.ts util.ts polyfill.ts');

  it('a side-effect question (no imported name, decision 354a Q3) loads its module', async () => {
    const resolver = new TsPathResolver();
    await resolver.open({ rootPath: '/ws', definitions });
    const side: ModuleQuestion = {
      id: 'IMP',
      nodeId: 'IMP',
      module: './polyfill',
      relativeDepth: 0,
    };
    const named: ModuleQuestion = {
      id: 'IMP2#0',
      nodeId: 'IMP2',
      module: './util',
      relativeDepth: 0,
      imported: 'f',
    };
    const got = await resolver.loads(wsPath('main.ts'), [side, named]);
    expect([got.get('IMP'), got.get('IMP2#0')]).toEqual([['polyfill.ts'], ['util.ts']]);
  });

  // 9J rework: a JavaScript importer's loads live in ts-path-js.test.ts.
  it('answers nothing for a file that is neither TypeScript nor JavaScript', async () => {
    const resolver = new TsPathResolver();
    await resolver.open({ rootPath: '/ws', definitions });
    const q: ModuleQuestion = { id: 'n', nodeId: 'n', module: './util', relativeDepth: 0 };
    expect((await resolver.loads(wsPath('main.py'), [q])).get('n') ?? []).toEqual([]);
  });

  it('rejects workspace-not-open before open and after close', async () => {
    const resolver = new TsPathResolver();
    const q: ModuleQuestion = { id: 'n', nodeId: 'n', module: './util', relativeDepth: 0 };
    await expect(resolver.loads(wsPath('main.ts'), [q])).rejects.toThrow('workspace-not-open');
    await resolver.open({ rootPath: '/ws', definitions });
    await resolver.close();
    await expect(resolver.loads(wsPath('main.ts'), [q])).rejects.toThrow('workspace-not-open');
  });
});
