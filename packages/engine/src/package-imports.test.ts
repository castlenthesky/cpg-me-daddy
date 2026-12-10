// IMPORTS_PACKAGE for TypeScript and JavaScript (schema version 15, ND-17, U4). Expected values
// are the contract's (package-imports.ts doc), by hand.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { PackageJsonFields } from '@cpg/resolve';
import type { WriteOp } from '@cpg/store';
import { describe, expect, it } from 'vitest';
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
