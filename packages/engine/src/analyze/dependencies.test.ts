// Schema version 15 (ND-17, U7): the dependency rules. Expected values come from dependencies.ts's doc
// comments, applied by hand to the payload below. Nothing is captured from running the rules.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import { undeclaredDependencies, unusedDependencies } from './dependencies';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding } from './types';

const nodes: GraphNode[] = [];
const edges: GraphEdge[] = [];
const manifest = (id: string, data: Record<string, unknown>): void => {
  nodes.push({ id, type: 'MANIFEST', data });
};
const pkg = (purl: string, name: string): void => {
  nodes.push({ id: purl, type: 'PACKAGE', data: { purl, name } });
};
const requires = (from: string, to: string, group = 'dependencies'): void => {
  edges.push({
    source: from,
    target: to,
    type: 'REQUIRES',
    data: { group, spec: '1', link: 'remote' },
  });
};
let serial = 0;
/** An IMPORT of `file` at 1-based `row` with an IMPORTS_PACKAGE edge to each of `targets`. */
const imp = (file: string, row: number, targets: string[], located = true, col = 0): string => {
  serial += 1;
  const id = `file:${file}:IMPORT:$root:${String(serial)}`;
  const range = `${String(row)}:${String(col)}-${String(row)}:${String(col + 20)}`;
  nodes.push({ id, type: 'IMPORT', data: located ? { file, range } : { file } });
  for (const t of targets) edges.push({ source: id, target: t, type: 'IMPORTS_PACKAGE' });
  return id;
};

manifest('M:root', { file: 'package.json', ecosystem: 'npm', root: '.', status: 'ready' });
manifest('M:a', {
  file: 'packages/a/package.json',
  ecosystem: 'npm',
  root: 'packages/a',
  status: 'ready',
});
manifest('M:ab', {
  file: 'packages/ab/package.json',
  ecosystem: 'npm',
  root: 'packages/ab',
  status: 'ready',
});
manifest('M:bad', {
  file: 'packages/bad/package.json',
  ecosystem: 'npm',
  root: 'packages/bad',
  status: 'error',
});
manifest('M:py', { file: 'py/pyproject.toml', ecosystem: 'pypi', root: 'py', status: 'ready' });
manifest('M:nofile', { ecosystem: 'npm', root: 'nf', status: 'ready' });
// Another MANIFEST at M:a's root, later in the payload: M:a governs, not it.
manifest('M:a2', {
  file: 'packages/a/other.json',
  ecosystem: 'npm',
  root: 'packages/a',
  status: 'ready',
});
// A later node of M:a's id is never read.
manifest('M:a', {
  file: 'elsewhere/package.json',
  ecosystem: 'npm',
  root: 'packages/a',
  status: 'error',
});
for (const [purl, name] of [
  ['pkg:npm/%40x/a', '@x/a'],
  ['pkg:npm/%40x/b', '@x/b'],
  ['pkg:npm/%40x/c', '@x/c'],
  ['pkg:npm/lodash', 'lodash'],
  ['pkg:npm/vitest', 'vitest'],
  ['pkg:npm/%40types/node', '@types/node'],
  ['pkg:npm/unusedlib', 'unusedlib'],
  ['pkg:npm/left', 'left'],
  ['pkg:npm/foo', 'foo'],
  ['pkg:pypi/requests', 'requests'],
  ['pkg:pypi/pyyaml', 'pyyaml'],
  ['pkg:pypi/acme', 'acme'],
  ['pkg:npm/shared', 'shared'],
  ['pkg:npm/vscode', 'vscode'],
  ['pkg:npm/%40types/vscode', '@types/vscode'],
  ['pkg:npm/%40s/x', '@s/x'],
  ['pkg:npm/%40types/s__x', '@types/s__x'],
  ['pkg:npm/%40s/y', '@s/y'],
  ['pkg:npm/%40types/y', '@types/y'],
  ['pkg:npm/colpkg', 'colpkg'],
  ['pkg:npm/used', 'used'],
  ['pkg:npm/unusedlib2', 'unusedlib2'],
] as const) {
  pkg(purl, name);
}
edges.push({ source: 'M:a', target: 'pkg:npm/%40x/a', type: 'DECLARES_PACKAGE' });
requires('M:a', 'pkg:npm/lodash');
requires('M:a', 'pkg:npm/%40x/c');
requires('M:a', 'pkg:npm/vitest', 'devDependencies');
requires('M:a', 'pkg:npm/%40types/node');
requires('M:a', 'pkg:npm/unusedlib');
requires('M:a', 'pkg:npm/left');
requires('M:py', 'pkg:pypi/requests');
requires('M:py', 'pkg:pypi/pyyaml');
requires('M:nofile', 'pkg:npm/foo');
// The workspace root: its requirements serve every member below it (the chain).
requires('M:root', 'pkg:npm/shared');
requires('M:root', 'pkg:npm/%40types/vscode', 'devDependencies');
requires('M:root', 'pkg:npm/%40types/s__x', 'devDependencies');
requires('M:root', 'pkg:npm/%40types/y', 'devDependencies');

// Round two (test review): a status other than ready, a manifest named by its id, more requirements.
manifest('M:idx', {
  file: 'packages/idx/package.json',
  ecosystem: 'npm',
  root: 'packages/idx',
  status: 'indexing',
});
requires('M:bad', 'pkg:npm/unusedlib'); // not ready: never unused
requires('M:a', 'pkg:npm/unusedlib2'); // used only by an unlocated IMPORT: still used
requires('M:a', 'pkg:npm/ghost'); // no PACKAGE node: named by its id
requires('M:nofile', 'pkg:npm/vitest', 'devDependencies');
requires('M:nofile', 'pkg:npm/%40types/node');
requires('M:nofile', 'pkg:npm/left'); // a second would-be finding: unlocated
requires('M:nofile', 'pkg:npm/used'); // used by nf/k2.ts

const x3 = imp('packages/a/src/x.ts', 3, ['pkg:npm/lodash', 'pkg:npm/%40x/b']);
const x1 = imp('packages/a/src/x.ts', 1, ['pkg:npm/%40x/b']);
// A later node of x1's id is never read: x1 is not counted twice.
nodes.push({ id: x1, type: 'IMPORT', data: { file: 'zz/z.ts', range: '9:0-9:5' } });
// Two edges to one target: one IMPORT.
const y1 = imp('packages/a/src/y.ts', 1, ['pkg:npm/%40x/b', 'pkg:npm/%40x/b']);
imp('packages/a/src/z.ts', 1, ['pkg:npm/%40x/a']); // its own package
imp('packages/a/src/u.ts', 1, ['pkg:npm/%40x/b'], false); // no location: not read
imp('packages/a/src/n.ts', 1, ['pkg:npm/unusedlib2'], false);
imp('packages/a/src/d.ts', 1, ['pkg:npm/vitest']); // a devDependency declares it too
// manifest-error, per distinct target: 2, and one more under a manifest that is indexing.
imp('packages/bad/q.ts', 1, ['pkg:npm/lodash', 'pkg:npm/left', 'pkg:npm/lodash']);
imp('packages/idx/i.ts', 1, ['pkg:npm/lodash']);
const t1 = imp('tools/t.ts', 2, ['pkg:npm/react']); // no PACKAGE node: named by its id
// A .ts file under py/ is governed by the npm root, not by py's pyproject.
const pt = imp('py/tool.ts', 1, ['pkg:npm/react']);
const py = imp('py/m.py', 1, ['pkg:pypi/requests', 'pkg:pypi/acme']);
imp('py/stubs.pyi', 1, ['pkg:pypi/requests']); // .pyi is Python: py's pyproject requires it
// no pypi manifest above: no-manifest, per distinct target: 2.
imp('other/o.py', 1, ['pkg:pypi/acme', 'pkg:pypi/requests', 'pkg:pypi/acme']);
const w = imp('packages/ab/w.ts', 1, ['pkg:npm/left']); // packages/ab, not packages/a
// Declared through the chain: shared by the root; vscode and @s/x by their types packages. @s/y is not:
// @types/y is another package's types (@s/y's would be @types/s__y).
imp('packages/a/src/v.ts', 1, ['pkg:npm/shared', 'pkg:npm/vscode', 'pkg:npm/%40s/x']);
const sy = imp('packages/a/src/v.ts', 2, ['pkg:npm/%40s/y']);
// One row, two columns: the one at column 2 comes first though written second.
const c10 = imp('packages/a/src/c.ts', 5, ['pkg:npm/colpkg'], true, 10);
const c2 = imp('packages/a/src/c.ts', 5, ['pkg:npm/colpkg'], true, 2);
// Named by its MANIFEST's id; nf/k2.ts uses `used`.
const k = imp('nf/k.ts', 1, ['pkg:npm/lodash']);
imp('nf/k2.ts', 1, ['pkg:npm/used']);

const PAYLOAD: GraphPayload = { seq: 0, nodes, edges };
const view = (f: Finding) => [f.file, f.severity, f.message, f.nodeIds];
const at = (severity: 'error' | 'warning' | 'info'): AnalyzeConfig => ({
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    'undeclared-dependency': { enabled: true, severity },
    'unused-dependency': { enabled: true, severity },
  },
});
const undeclared = (manifestName: string, pkgName: string, n: number): string =>
  `undeclared dependency: ${manifestName} does not require ${pkgName} (${String(n)} ${n === 1 ? 'import' : 'imports'})`;
const unused = (name: string): string =>
  `unused dependency: packages/a/package.json requires ${name} in dependencies, and no import of it uses it`;

describe('undeclared-dependency (ND-17, U7)', () => {
  it('one finding per (governor, package) not required, at its first import', () => {
    const outcome = undeclaredDependencies(PAYLOAD, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(view)).toStrictEqual([
      ['nf/k.ts', 'warning', undeclared('M:nofile', 'lodash', 1), [k]],
      [
        'packages/a/src/c.ts',
        'warning',
        undeclared('packages/a/package.json', 'colpkg', 2),
        [c2, c10],
      ],
      ['packages/a/src/v.ts', 'warning', undeclared('packages/a/package.json', '@s/y', 1), [sy]],
      [
        'packages/a/src/x.ts',
        'warning',
        undeclared('packages/a/package.json', '@x/b', 3),
        [x1, x3, y1],
      ],
      ['packages/ab/w.ts', 'warning', undeclared('packages/ab/package.json', 'left', 1), [w]],
      ['py/m.py', 'warning', undeclared('py/pyproject.toml', 'acme', 1), [py]],
      ['py/tool.ts', 'warning', undeclared('package.json', 'pkg:npm/react', 2), [pt, t1]],
    ]);
    const byFile = (file: string) => outcome.findings.find((f) => f.file === file)?.range;
    expect(byFile('packages/a/src/x.ts')).toStrictEqual({
      startRow: 0,
      startColumn: 0,
      endRow: 0,
      endColumn: 20,
    });
    expect(byFile('packages/a/src/c.ts')).toStrictEqual({
      startRow: 4,
      startColumn: 2,
      endRow: 4,
      endColumn: 22,
    });
    expect(outcome.skipped).toStrictEqual({
      IMPORTS_PACKAGE: { 'manifest-error': 3, 'no-manifest': 2 },
    });
  });

  it("carries the config's severity", () => {
    expect(
      undeclaredDependencies(PAYLOAD, at('error')).findings.map((f) => f.severity),
    ).toStrictEqual(Array.from({ length: 7 }, () => 'error'));
  });
});

describe('unused-dependency (ND-17, U7)', () => {
  it("an npm runtime dependency no import under its root uses, at its manifest's start", () => {
    const outcome = unusedDependencies(PAYLOAD, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(view)).toStrictEqual([
      ['packages/a/package.json', 'info', unused('@x/c'), ['M:a', 'pkg:npm/%40x/c']],
      ['packages/a/package.json', 'info', unused('left'), ['M:a', 'pkg:npm/left']],
      ['packages/a/package.json', 'info', unused('pkg:npm/ghost'), ['M:a', 'pkg:npm/ghost']],
      ['packages/a/package.json', 'info', unused('unusedlib'), ['M:a', 'pkg:npm/unusedlib']],
    ]);
    for (const f of outcome.findings) {
      expect(f.range).toStrictEqual({ startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 });
    }
    // M:nofile's foo and left: its devDependency, @types package and used one are no would-be finding.
    expect(outcome.skipped).toStrictEqual({ REQUIRES: { unlocated: 2 } });
  });

  it("carries the config's severity", () => {
    expect(
      unusedDependencies(PAYLOAD, at('warning')).findings.map((f) => f.severity),
    ).toStrictEqual(Array.from({ length: 4 }, () => 'warning'));
  });
});

// Loop 13 decision 587, item 5: require.resolve('<pkg>[/...]') and import.meta.resolve('<pkg>[/...]')
// use the package they name (CALL.resolves_module), as an import of it does.
describe('unused-dependency: a module a resolve call names is used (loop 13 decision 587)', () => {
  const REQUIRED = ['p', 'q', '@s/p', '@s/q'] as const;
  /** The packages a/package.json requires that are unused, with CALLs of `[file, resolves_module]`. */
  const unusedWith = (calls: readonly (readonly [string | undefined, unknown])[]): string[] => {
    const payload: GraphPayload = {
      seq: 0,
      nodes: [
        ...['a', 'b'].map((dir) => ({
          id: `M:${dir}`,
          type: 'MANIFEST',
          data: { file: `${dir}/package.json`, ecosystem: 'npm', root: dir, status: 'ready' },
        })),
        ...REQUIRED.map((name) => ({ id: `P:${name}`, type: 'PACKAGE', data: { name } })),
        ...calls.map(([file, name], i) => ({
          id: `call${String(i)}`,
          type: 'CALL',
          data: {
            ...(file === undefined ? {} : { file }),
            range: '1:0-1:9',
            ...(name === undefined ? {} : { resolves_module: name }),
          },
        })),
      ],
      edges: REQUIRED.map((name) => ({
        source: 'M:a',
        target: `P:${name}`,
        type: 'REQUIRES',
        data: { group: 'dependencies', spec: '1', link: 'remote' },
      })),
    };
    const outcome = unusedDependencies(payload, ANALYZE_DEFAULTS);
    expect(outcome.skipped).toStrictEqual({ REQUIRES: {} });
    return outcome.findings.map((f) => f.nodeIds[1]?.slice(2) ?? '').toSorted();
  };
  const without = (...used: readonly string[]): string[] =>
    REQUIRED.filter((name) => !used.includes(name)).toSorted();

  it.each([
    ['the package', 'p', 'p'],
    ['a file in it', 'p/package.json', 'p'],
    ['a deep file in it', 'p/lib/x.js', 'p'],
    ['a scoped package', '@s/p', '@s/p'],
    ['a file in a scoped package', '@s/p/package.json', '@s/p'],
  ])('%s: used', (_name, specifier, name) => {
    expect(unusedWith([['a/x.ts', specifier]])).toStrictEqual(without(name));
  });

  it.each([
    ['a relative path', './p'],
    ['a parent path', '../p'],
    ['an absolute path', '/p'],
    ['a node: builtin', 'node:p'],
    ['a longer name', 'p2'],
    ['a scope alone', '@s'],
    ['another scope', '@t/p'],
    ['the empty text', ''],
    ['no string', 1],
    ['no mark', undefined],
  ])('%s: uses nothing', (_name, specifier) => {
    expect(unusedWith([['a/x.ts', specifier]])).toStrictEqual(without());
  });

  it("only a file under the manifest's root, of its ecosystem, counts", () => {
    expect(
      unusedWith([
        ['b/x.ts', 'p'],
        ['ab/x.ts', 'p'],
        ['a/x.py', 'q'],
        [undefined, '@s/q'],
        ['a/deep/er/x.cjs', '@s/p'],
      ]),
    ).toStrictEqual(without('@s/p'));
  });

  // r2: an ancestor's dependency serves every file below it (the chain), not the nearest manifest's alone.
  it('a file uses a package for every manifest above it', () => {
    const manifests: GraphNode[] = ['.', 'a'].map((root) => ({
      id: `M:${root}`,
      type: 'MANIFEST',
      data: { file: `${root}.json`, ecosystem: 'npm', root, status: 'ready' },
    }));
    const call = { file: 'a/x.ts', range: '1:0-1:9', resolves_module: 'p' };
    const chained: GraphPayload = {
      seq: 0,
      nodes: [
        ...manifests,
        { id: 'P:p', type: 'PACKAGE', data: { name: 'p' } },
        { id: 'c', type: 'CALL', data: call },
      ],
      edges: [
        { source: 'M:.', target: 'P:p', type: 'REQUIRES', data: { group: 'dependencies' } },
        { source: 'M:a', target: 'P:p', type: 'REQUIRES', data: { group: 'dependencies' } },
      ],
    };
    expect(unusedDependencies(chained, ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  it('on an indexed workspace: the packages only a resolve call names are used', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-resolve-calls-'));
    try {
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ name: 'w', dependencies: { p: '1', '@s/q': '1', r: '1' } }),
      );
      await writeFile(
        join(root, 'x.ts'),
        "export const p = require.resolve('p/package.json');\nexport const q = import.meta.resolve('@s/q');\n",
      );
      const engine = createEngine({
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
      });
      const target = { host: '127.0.0.1', port: 0, graph: 'resolve-calls' };
      const session = await engine.connect(target, { readOnly: false });
      const { signal } = new AbortController();
      await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, signal);
      const payload = await engine.inspect(session, { root });
      expect(
        unusedDependencies(payload, ANALYZE_DEFAULTS).findings.map((f) => f.message),
      ).toStrictEqual([
        'unused dependency: package.json requires r in dependencies, and no import of it uses it',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('a package with no name is named by its id, so no specifier uses it', () => {
    const ghostNodes: GraphNode[] = [
      {
        id: 'M:a',
        type: 'MANIFEST',
        data: { file: 'package.json', ecosystem: 'npm', root: '.', status: 'ready' },
      },
      { id: 'c', type: 'CALL', data: { file: 'x.ts', range: '1:0-1:9', resolves_module: 'ghost' } },
    ];
    const ghostEdges: GraphEdge[] = [
      { source: 'M:a', target: 'pkg:npm/ghost', type: 'REQUIRES', data: { group: 'dependencies' } },
    ];
    expect(
      unusedDependencies(
        { seq: 0, nodes: ghostNodes, edges: ghostEdges },
        ANALYZE_DEFAULTS,
      ).findings.map((f) => f.message),
    ).toStrictEqual([
      'unused dependency: package.json requires pkg:npm/ghost in dependencies, and no import of it uses it',
    ]);
  });
});
