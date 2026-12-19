// IMPORTS_PACKAGE for TypeScript and JavaScript (schema version 15, ND-17, U4). Expected values
// are the contract's (package-imports.ts doc), by hand.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { PackageJsonFields } from '@cpg/resolve';
import type { WriteOp } from '@cpg/store';
import { describe, expect, it } from 'vitest';
import { unusedDependencies } from './analyze/dependencies';
import { ANALYZE_DEFAULTS } from './analyze/types';
import { createEngine } from './engine';
import { attachPackageImports, packageScopeOf } from './package-imports';

const wp = (s: string): WorkspacePath => {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
};
type ReplaceFileOp = WriteOp & { readonly kind: 'replace-file' };
const named = (name: string | undefined): PackageJsonFields => ({
  kind: 'package',
  ...(name === undefined ? {} : { name }),
});
const SCOPE = packageScopeOf({
  packageJsons: new Map<string, PackageJsonFields | { kind: 'unknown'; reason: string }>([
    ['', named('root')],
    ['packages/model', named('@cpg/model')],
    ['packages/engine', named('@cpg/engine')],
    ['packages/nameless', named(undefined)],
    ['packages/broken', { kind: 'unknown', reason: 'bad json' }],
    ['packages/bad', named('@bad')],
  ]),
});

const importRow = (
  n: number,
  sourceText: string,
  carrier: { status?: string[]; reason?: string[] } = {},
) => ({
  label: 'IMPORT' as const,
  key: `file:F:IMPORT:$root:${String(n)}`,
  properties: {
    source_text: sourceText,
    ...(carrier.status === undefined ? {} : { resolution_status: carrier.status }),
    ...(carrier.reason === undefined ? {} : { resolution_reason: carrier.reason }),
  },
});
const opOf = (file: string, rows: ReturnType<typeof importRow>[]): ReplaceFileOp => ({
  kind: 'replace-file',
  file: wp(file),
  seq: 1,
  revision_id: 'r',
  build: 'b',
  nodes: [
    { label: 'MODULE', key: `file:${file}:MODULE:$root`, properties: {} },
    ...rows.map((row) => ({ ...row, key: row.key.replace('F', file) })),
  ],
  edges: [
    {
      type: 'SOURCE_FILE',
      fromLabel: 'MODULE',
      fromKey: `file:${file}:MODULE:$root`,
      toLabel: 'FILE',
      toKey: file,
      properties: {},
    },
  ],
});
const EXT = { status: ['external'], reason: [''] };
const lines = (op: ReplaceFileOp): string[] =>
  op.edges.filter((e) => e.type === 'IMPORTS_PACKAGE').map((e) => `${e.fromKey} -> ${e.toKey}`);

describe('packageScopeOf', () => {
  it('maps each named package.json: name to purl, directory to purl', () => {
    expect([...SCOPE.declared]).toEqual([
      ['root', 'pkg:npm/root'],
      ['@cpg/model', 'pkg:npm/%40cpg/model'],
      ['@cpg/engine', 'pkg:npm/%40cpg/engine'],
    ]);
    expect([...SCOPE.owners]).toEqual([
      ['', 'pkg:npm/root'],
      ['packages/model', 'pkg:npm/%40cpg/model'],
      ['packages/engine', 'pkg:npm/%40cpg/engine'],
    ]);
  });
});

describe('attachPackageImports', () => {
  const F = 'packages/engine/src/a.ts';
  const I = (n: number): string => `file:${F}:IMPORT:$root:${String(n)}`;

  it('first-party: a declared name from another package; its PACKAGE row once, after the rows', () => {
    const op = attachPackageImports(
      opOf(F, [
        importRow(0, '@cpg/model'),
        importRow(1, '@cpg/model/schema'),
        importRow(2, 'root'),
      ]),
      SCOPE,
    );
    expect(lines(op)).toEqual([
      `${I(0)} -> pkg:npm/%40cpg/model`,
      `${I(1)} -> pkg:npm/%40cpg/model`,
      `${I(2)} -> pkg:npm/root`,
    ]);
    expect(op.nodes.slice(4)).toEqual([
      {
        label: 'PACKAGE',
        key: 'pkg:npm/%40cpg/model',
        properties: { purl: 'pkg:npm/%40cpg/model', ecosystem: 'npm', name: '@cpg/model' },
      },
      {
        label: 'PACKAGE',
        key: 'pkg:npm/root',
        properties: { purl: 'pkg:npm/root', ecosystem: 'npm', name: 'root' },
      },
    ]);
    const edge = op.edges.find((e) => e.type === 'IMPORTS_PACKAGE');
    expect(edge).toEqual({
      type: 'IMPORTS_PACKAGE',
      fromLabel: 'IMPORT',
      fromKey: I(0),
      toLabel: 'PACKAGE',
      toKey: 'pkg:npm/%40cpg/model',
      properties: {},
    });
    // The op's own edges come first, unchanged.
    expect(op.edges[0]?.type).toBe('SOURCE_FILE');
  });

  it("never the importer's own package: nearest owner at or above the file", () => {
    const own = attachPackageImports(opOf(F, [importRow(0, '@cpg/engine')]), SCOPE);
    expect(lines(own)).toEqual([]);
    // A file outside every named package but the root is the root's: importing root is its own.
    const atRoot = attachPackageImports(opOf('tools/x.ts', [importRow(0, 'root')]), SCOPE);
    expect(lines(atRoot)).toEqual([]);
    // A nameless package.json owns nothing: the root still owns its files.
    const nameless = attachPackageImports(
      opOf('packages/nameless/src/x.ts', [importRow(0, 'root'), importRow(1, '@cpg/model')]),
      SCOPE,
    );
    expect(lines(nameless)).toEqual([
      'file:packages/nameless/src/x.ts:IMPORT:$root:1 -> pkg:npm/%40cpg/model',
    ]);
  });

  it('external: only an external, non-builtin carrier entry stands behind the name', () => {
    const op = attachPackageImports(
      opOf(F, [
        importRow(0, 'yaml', EXT),
        importRow(1, '@scope/pkg/deep/path', { status: ['', 'external'], reason: ['', 'x'] }),
        importRow(2, 'fs', { status: ['external'], reason: ['builtin'] }),
        importRow(3, 'zod'),
        importRow(4, 'lodash', { status: ['unresolved'], reason: ['module-not-found'] }),
        importRow(5, 'Mixed', EXT),
      ]),
      SCOPE,
    );
    expect(lines(op)).toEqual([
      `${I(0)} -> pkg:npm/yaml`,
      `${I(1)} -> pkg:npm/%40scope/pkg`,
      `${I(5)} -> pkg:npm/mixed`,
    ]);
    expect(op.nodes.slice(7).map((n) => [n.key, n.properties['name']])).toEqual([
      ['pkg:npm/yaml', 'yaml'],
      ['pkg:npm/%40scope/pkg', '@scope/pkg'],
      ['pkg:npm/mixed', 'Mixed'],
    ]);
  });

  it('names none for a relative, absolute, node: or unnamable specifier', () => {
    const op = attachPackageImports(
      opOf(F, [
        importRow(0, './x', EXT),
        importRow(1, '../model', EXT),
        importRow(2, '/abs/x', EXT),
        importRow(3, 'node:fs', EXT),
        importRow(4, '@cpg', EXT),
        importRow(5, '', EXT),
      ]),
      SCOPE,
    );
    expect(lines(op)).toEqual([]);
  });

  it('a Python file gets none, and an op with nothing to add is returned as is', () => {
    const py = opOf('pkg/a.py', [importRow(0, 'yaml', EXT)]);
    expect(attachPackageImports(py, SCOPE)).toBe(py);
    const none = opOf(F, [importRow(0, './x')]);
    expect(attachPackageImports(none, SCOPE)).toBe(none);
    const pyi = opOf('pkg/a.pyi', [importRow(0, 'yaml', EXT)]);
    expect(lines(attachPackageImports(pyi, SCOPE))).toEqual([]);
  });

  // Round two (test review).
  it('pairs each external status with its own reason; no reason is not builtin', () => {
    const op = attachPackageImports(
      opOf(F, [
        importRow(0, 'a', { status: ['external', 'external'], reason: ['builtin', ''] }),
        importRow(1, 'b', {
          status: ['unresolved', 'external'],
          reason: ['module-not-found', 'builtin'],
        }),
        importRow(2, 'c', { status: ['external'] }),
      ]),
      SCOPE,
    );
    expect(lines(op)).toEqual([`${I(0)} -> pkg:npm/a`, `${I(2)} -> pkg:npm/c`]);
  });

  it('every file but Python: .mjs, .tsx, and a .python.ts name', () => {
    for (const file of [
      'packages/engine/src/a.mjs',
      'packages/engine/src/a.tsx',
      'packages/engine/src/a.python.ts',
    ]) {
      expect(lines(attachPackageImports(opOf(file, [importRow(0, 'yaml', EXT)]), SCOPE))).toEqual([
        `file:${file}:IMPORT:$root:0 -> pkg:npm/yaml`,
      ]);
    }
  });

  it('reads IMPORT rows only', () => {
    const base = opOf(F, []);
    const op = attachPackageImports(
      {
        ...base,
        nodes: [
          ...base.nodes,
          {
            label: 'MEMBER',
            key: `file:${F}:MEMBER:$root:x`,
            properties: {
              source_text: '@cpg/model',
              resolution_status: ['external'],
              resolution_reason: [''],
            },
          },
        ],
      },
      SCOPE,
    );
    expect(lines(op)).toEqual([]);
  });

  it('an owner is a whole directory: packages/model-extra is not packages/model', () => {
    const op = attachPackageImports(
      opOf('packages/model-extra/src/x.ts', [importRow(0, '@cpg/model')]),
      SCOPE,
    );
    expect(lines(op)).toEqual([
      'file:packages/model-extra/src/x.ts:IMPORT:$root:0 -> pkg:npm/%40cpg/model',
    ]);
  });

  it('one external PACKAGE row per purl, named as first reached', () => {
    const op = attachPackageImports(
      opOf(F, [
        importRow(0, 'yaml', EXT),
        importRow(1, 'yaml/util', EXT),
        importRow(2, 'Yaml', EXT),
      ]),
      SCOPE,
    );
    expect(lines(op)).toEqual([
      `${I(0)} -> pkg:npm/yaml`,
      `${I(1)} -> pkg:npm/yaml`,
      `${I(2)} -> pkg:npm/yaml`,
    ]);
    expect(op.nodes.filter((n) => n.label === 'PACKAGE')).toEqual([
      {
        label: 'PACKAGE',
        key: 'pkg:npm/yaml',
        properties: { purl: 'pkg:npm/yaml', ecosystem: 'npm', name: 'yaml' },
      },
    ]);
  });

  it('a first-party name wins over an external carrier', () => {
    const op = attachPackageImports(opOf(F, [importRow(0, '@cpg/model', EXT)]), SCOPE);
    expect(lines(op)).toEqual([`${I(0)} -> pkg:npm/%40cpg/model`]);
  });
});

// The index writes IMPORTS_PACKAGE (schema version 15, ND-17): a two-package npm workspace with no
// node_modules. Expected values by hand from the contract.
describe('index: IMPORTS_PACKAGE end to end', () => {
  it('first-party across packages, external by name, never builtin, relative or own', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-pkg-imports-'));
    const spec: Record<string, string> = {
      'package.json': JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
      'packages/a/package.json': JSON.stringify({
        name: '@w/a',
        dependencies: { '@w/b': 'workspace:*', yaml: '^2' },
      }),
      'packages/a/src/index.ts': [
        "import { b } from '@w/b';",
        "import { parse } from 'yaml';",
        "import { readFileSync } from 'node:fs';",
        "import { join } from 'path';",
        "import { self } from '@w/a';",
        "import { local } from './local';",
        'export const a = [b, parse, readFileSync, join, self, local];',
        '',
      ].join('\n'),
      'packages/a/src/local.ts': 'export const local = 1;\n',
      'packages/b/package.json': JSON.stringify({ name: '@w/b', main: 'src/index.ts' }),
      'packages/b/src/index.ts': 'export const b = 1;\n',
    };
    try {
      for (const [path, text] of Object.entries(spec)) {
        await mkdir(join(root, path, '..'), { recursive: true });
        await writeFile(join(root, path), text);
      }
      const engine = createEngine({
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
      });
      const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
      try {
        const config = { root };
        await engine.index(
          { config, session, resumeFrom: null },
          () => {},
          new AbortController().signal,
        );
        const { nodes, edges } = await engine.inspect(session, config);
        const sourceOf = new Map(nodes.map((n) => [n.id, n.data?.['source_text']]));
        expect(
          edges
            .filter((e) => e.type === 'IMPORTS_PACKAGE')
            .map((e) => `${String(sourceOf.get(e.source))} -> ${e.target}`)
            .toSorted(),
        ).toEqual(['@w/b -> pkg:npm/%40w/b', 'yaml -> pkg:npm/yaml']);
      } finally {
        await session.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}, 60_000);

const NF = (n: number) => ({
  status: Array.from({ length: n }, () => 'unresolved'),
  reason: Array.from({ length: n }, () => 'module-not-found'),
});

// U5b: Python. Expected values are the contract's, by hand.
describe('attachPackageImports: Python', () => {
  const PY_SCOPE = packageScopeOf(
    { packageJsons: new Map() },
    new Map<WorkspacePath, string | undefined>([
      [wp('pyproject.toml'), '[project]\nname = "app"\ndependencies = ["requests", "acme_core"]\n'],
      [wp('libs/core/pyproject.toml'), '[project]\nname = "Acme-Core"\ndependencies = ["rich"]\n'],
      [wp('libs/tools/pyproject.toml'), '[project]\ndependencies = ["click"]\n'],
      [wp('libs/broken/pyproject.toml'), '[project]\ndependencies = [\n'],
      [wp('libs/gone/pyproject.toml'), undefined],
    ]),
  );
  const pyLines = (file: string, rows: ReturnType<typeof importRow>[]): string[] =>
    lines(attachPackageImports(opOf(file, rows), PY_SCOPE)).map((l) =>
      l.replace(`file:${file}:IMPORT:$root:`, '#'),
    );

  it('first-party by normalized name, from any file but its own package', () => {
    expect(
      pyLines('app/main.py', [
        importRow(0, 'acme_core.models'),
        importRow(1, 'acme_core'),
        importRow(2, 'ACME_core'),
      ]),
    ).toEqual(['#0 -> pkg:pypi/acme-core', '#1 -> pkg:pypi/acme-core', '#2 -> pkg:pypi/acme-core']);
    expect(pyLines('libs/core/src/acme_core/x.py', [importRow(0, 'acme_core')])).toEqual([]);
  });

  it('external: required by the governor and not found; never a guessed distribution', () => {
    expect(
      pyLines('app/main.py', [
        importRow(0, 'requests.adapters', NF(1)),
        importRow(1, 'requests'),
        importRow(2, 'requests', { status: ['unresolved'], reason: ['name-not-exported'] }),
        importRow(3, 'rich', NF(1)),
        importRow(4, 'yaml', NF(1)),
      ]),
    ).toEqual(['#0 -> pkg:pypi/requests']);
    // libs/core governs its own files: it requires rich, not requests.
    expect(
      pyLines('libs/core/src/acme_core/x.py', [
        importRow(0, 'rich', NF(1)),
        importRow(1, 'requests', NF(1)),
      ]),
    ).toEqual(['#0 -> pkg:pypi/rich']);
    // A nameless pyproject governs (requires click) and owns nothing.
    expect(
      pyLines('libs/tools/t.py', [importRow(0, 'click', NF(1)), importRow(1, 'acme_core')]),
    ).toEqual(['#0 -> pkg:pypi/click', '#1 -> pkg:pypi/acme-core']);
  });

  it('an unknown or unreadable pyproject governs with nothing required', () => {
    expect(pyLines('libs/broken/b.py', [importRow(0, 'requests', NF(1))])).toEqual([]);
    expect(
      pyLines('libs/gone/g.py', [importRow(0, 'requests', NF(1)), importRow(1, 'acme_core')]),
    ).toEqual(['#1 -> pkg:pypi/acme-core']);
  });

  it('one module per comma part, each with its own carrier entry; one edge per purl', () => {
    expect(
      pyLines('app/main.py', [
        importRow(0, 'os,requests,acme_core', {
          status: ['', 'unresolved', ''],
          reason: ['', 'module-not-found', ''],
        }),
        importRow(1, 'requests,os', {
          status: ['', 'unresolved'],
          reason: ['', 'module-not-found'],
        }),
        importRow(2, 'acme_core.a,acme_core.b'),
      ]),
    ).toEqual(['#0 -> pkg:pypi/requests', '#0 -> pkg:pypi/acme-core', '#2 -> pkg:pypi/acme-core']);
  });

  it('a relative import names none; PACKAGE rows are pypi, named as first written', () => {
    expect(
      pyLines('app/main.py', [importRow(0, '.acme_core'), importRow(1, '..requests', NF(1))]),
    ).toEqual([]);
    const op = attachPackageImports(
      opOf('app/main.py', [importRow(0, 'Acme_Core'), importRow(1, 'acme_core')]),
      PY_SCOPE,
    );
    expect(op.nodes.filter((n) => n.label === 'PACKAGE')).toEqual([
      {
        label: 'PACKAGE',
        key: 'pkg:pypi/acme-core',
        properties: { purl: 'pkg:pypi/acme-core', ecosystem: 'pypi', name: 'Acme_Core' },
      },
    ]);
  });
});

// BMO-258: the held project texts carry each setup.cfg too, which is no pyproject.toml.
it('packageScopeOf reads the pyproject.toml files alone, whatever other project file is beside them', () => {
  const pyprojects: readonly (readonly [WorkspacePath, string])[] = [
    [wp('pyproject.toml'), '[project]\nname = "app"\ndependencies = ["requests"]\n'],
    [wp('libs/core/pyproject.toml'), '[project]\nname = "acme-core"\n'],
  ];
  const others: readonly (readonly [WorkspacePath, string | undefined])[] = [
    [wp('libs/core/setup.cfg'), '[project]\nname = "other"\n'],
    [wp('libs/tools/setup.cfg'), undefined],
  ];
  const npm = { packageJsons: new Map() };
  expect(packageScopeOf(npm, new Map([...pyprojects, ...others]))).toEqual(
    packageScopeOf(npm, new Map(pyprojects)),
  );
});

// U5b round two (test review).
describe('attachPackageImports: Python, round two', () => {
  const SCOPE2 = packageScopeOf(
    {
      packageJsons: new Map([
        ['', named('root')],
        ['packages/lib', named('lodash-x')],
      ]),
    },
    new Map<WorkspacePath, string | undefined>([
      [wp('pyproject.toml'), '[project]\nname = "app"\ndependencies = ["yaml", "requests"]\n'],
      [wp('libs/x/pyproject.toml'), '[project]\nname = "x"\n'],
      [wp('libs/self/pyproject.toml'), '[project]\nname = "selfpkg"\ndependencies = ["selfpkg"]\n'],
      [wp('libs/core/pyproject.toml'), '[project]\nname = "acme_core"\n'],
    ]),
  );
  const NF1 = { status: ['unresolved'], reason: ['module-not-found'] };
  const py = (file: string, rows: ReturnType<typeof importRow>[]): string[] =>
    lines(attachPackageImports(opOf(file, rows), SCOPE2)).map((l) =>
      l.replace(`file:${file}:IMPORT:$root:`, '#'),
    );

  it('a Python file never takes the npm rules, and a TypeScript file never the PyPI ones', () => {
    expect(py('a.py', [importRow(0, 'left-pad', EXT), importRow(1, 'lodash-x')])).toEqual([]);
    expect(py('a.ts', [importRow(0, 'x'), importRow(1, 'yaml', NF1)])).toEqual([]);
  });

  it('.pyi files are Python', () => {
    expect(py('app/stubs.pyi', [importRow(0, 'acme_core'), importRow(1, 'requests', NF1)])).toEqual(
      ['#0 -> pkg:pypi/acme-core', '#1 -> pkg:pypi/requests'],
    );
  });

  it('a segment that makes no purl names none: __future__, _private, empty', () => {
    expect(
      py('app/main.py', [
        importRow(0, '__future__'),
        importRow(1, '_x', NF1),
        importRow(2, ''),
        importRow(3, 'acme_core'),
      ]),
    ).toEqual(['#3 -> pkg:pypi/acme-core']);
  });

  it('one module: any entry; a found or external answer is no external edge', () => {
    expect(
      py('app/main.py', [
        importRow(0, 'requests', { status: ['', 'unresolved'], reason: ['', 'module-not-found'] }),
        importRow(1, 'requests', { status: [''], reason: [''] }),
        importRow(2, 'requests', { status: ['external'], reason: [''] }),
      ]),
    ).toEqual(['#0 -> pkg:pypi/requests']);
  });

  it('a package that requires itself never imports itself', () => {
    expect(py('libs/self/a.py', [importRow(0, 'selfpkg', NF1)])).toEqual([]);
  });

  it('PACKAGE rows after the op rows, first reached first, named as the segment written', () => {
    const op = attachPackageImports(
      opOf('app/main.py', [importRow(0, 'requests', NF1), importRow(1, 'Acme_Core.models')]),
      SCOPE2,
    );
    expect(op.nodes.slice(-2).map((n) => [n.key, n.properties['name']])).toEqual([
      ['pkg:pypi/requests', 'requests'],
      ['pkg:pypi/acme-core', 'Acme_Core'],
    ]);
  });

  it('a module that does not stand does not hide a later one of the same purl', () => {
    expect(
      py('app/main.py', [
        importRow(0, 'requests.a,requests.b', {
          status: ['', 'unresolved'],
          reason: ['', 'module-not-found'],
        }),
      ]),
    ).toEqual(['#0 -> pkg:pypi/requests']);
  });
});

// U5b end to end: a Python workspace with two pyprojects. Expected values by hand.
describe('index: Python IMPORTS_PACKAGE end to end', () => {
  it('first-party by name, external only when required and not found', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-py-imports-'));
    const spec: Record<string, string> = {
      'pyproject.toml': '[project]\nname = "app"\ndependencies = ["requests", "acme-core"]\n',
      'libs/core/pyproject.toml': '[project]\nname = "acme_core"\n',
      'libs/core/src/acme_core/__init__.py': 'VALUE = 1\n',
      'app/main.py':
        'from __future__ import annotations\nimport requests\nimport acme_core\nimport yaml\nfrom . import sibling\nimport os, requests\nfrom requests import get, post\n',
      'app/sibling.py': 'X = 1\n',
    };
    try {
      for (const [path, text] of Object.entries(spec)) {
        await mkdir(join(root, path, '..'), { recursive: true });
        await writeFile(join(root, path), text);
      }
      const engine = createEngine({
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
      });
      const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
      try {
        const config = { root };
        await engine.index(
          { config, session, resumeFrom: null },
          () => {},
          new AbortController().signal,
        );
        const { nodes, edges } = await engine.inspect(session, config);
        const sourceOf = new Map(nodes.map((n) => [n.id, n.data?.['source_text']]));
        expect(
          edges
            .filter((e) => e.type === 'IMPORTS_PACKAGE')
            .map((e) => `${String(sourceOf.get(e.source))} -> ${e.target}`)
            .toSorted(),
        ).toEqual([
          'acme_core -> pkg:pypi/acme-core',
          'os,requests -> pkg:pypi/requests',
          'requests -> pkg:pypi/requests',
          'requests -> pkg:pypi/requests',
        ]);
      } finally {
        await session.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}, 60_000);

// BMO-221 (Scenario PACKAGE): a dynamic import() of an external package gets IMPORTS_PACKAGE to its
// PACKAGE and clears unused-dependency, while an unimported control dependency is still reported.
describe('index end to end: dynamic import() IMPORTS_PACKAGE and unused-dependency (BMO-221)', () => {
  it('reaches pkg:npm/%40parcel/watcher and reports only the unused control dependency left-pad', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-dyn-pkg-'));
    try {
      await mkdir(join(root, 'pkg/src'), { recursive: true });
      // Decision 384: a root manifest, without which every bare specifier answers no-resolver.
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ name: 'root', private: true, workspaces: ['pkg'] }),
      );
      await writeFile(
        join(root, 'pkg/package.json'),
        JSON.stringify({
          name: 'w',
          dependencies: { '@parcel/watcher': '2.6.0', 'left-pad': '1.3.0' },
        }),
      );
      await writeFile(
        join(root, 'pkg/src/p.ts'),
        "const load = async () => import('@parcel/watcher');\n",
      );
      const engine = createEngine({
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
      });
      const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
      try {
        const config = { root };
        await engine.index(
          { config, session, resumeFrom: null },
          () => {},
          new AbortController().signal,
        );
        const payload = await engine.inspect(session, config);
        const impId = 'file:pkg/src/p.ts:IMPORT:load:0';
        expect(
          payload.edges
            .filter((e) => e.type === 'IMPORTS_PACKAGE')
            .map((e) => `${e.source} -> ${e.target}`),
        ).toStrictEqual([`${impId} -> pkg:npm/%40parcel/watcher`]);
        expect(unusedDependencies(payload, ANALYZE_DEFAULTS).findings).toStrictEqual([
          {
            ruleId: 'unused-dependency',
            severity: 'info',
            message:
              'unused dependency: pkg/package.json requires left-pad in dependencies, and no import of it uses it',
            file: wp('pkg/package.json'),
            range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 },
            nodeIds: ['file:pkg/package.json:MANIFEST:$root', 'pkg:npm/left-pad'],
          },
        ]);
      } finally {
        await session.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}, 60_000);
