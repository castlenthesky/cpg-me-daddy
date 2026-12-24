// The manifest pass (schema version 15, ND-17). Expected values are the design's (manifests.ts doc
// and docs/outline/02-decisions.yaml ND-17), written by hand, never from running the code.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWorkspacePath, type GraphEdge, type GraphNode, type WorkspacePath } from '@cpg/model';
import type { PackageJsonFields, PackageLink } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import { isNpmManifest, npmManifestOp } from './manifests';

const wp = (s: string): WorkspacePath => {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
};
const REV = 'ab'.repeat(32);
const BUILD = 'e1'.repeat(32);
const fields = (links: Record<string, PackageLink>, name?: string): PackageJsonFields => ({
  kind: 'package',
  ...(name === undefined ? {} : { name }),
  links: new Map(Object.entries(links)),
});
const edgeLine = (e: {
  type: string;
  toKey: string;
  properties: Readonly<Record<string, unknown>>;
}): string =>
  `${e.type} ${e.toKey}${Object.keys(e.properties).length > 0 ? ` ${JSON.stringify(e.properties)}` : ''}`;

const opOf = (json: unknown) =>
  npmManifestOp(wp('package.json'), REV, JSON.stringify(json), undefined, 1, BUILD);
const entries = (json: unknown): unknown => opOf(json).nodes[0]?.properties['entries'];

describe('npmManifestOp', () => {
  const ENGINE = JSON.stringify({
    name: '@cpg/engine',
    version: '0.0.0',
    private: true,
    dependencies: { '@cpg/model': 'workspace:*', yaml: '^2.8.0' },
    devDependencies: { vitest: '^3.0.0', yaml: '^2.8.0' },
    peerDependencies: { typescript: '>=5' },
    optionalDependencies: { fsevents: '^2' },
  });
  const LINKS = fields(
    {
      '@cpg/model': { kind: 'workspace', dir: 'packages/model' },
      yaml: { kind: 'remote' },
      vitest: { kind: 'remote' },
      typescript: { kind: 'remote' },
      fsevents: { kind: 'remote' },
    },
    '@cpg/engine',
  );

  it('a workspace package: its MANIFEST, every PACKAGE it reaches once, first reached first', () => {
    const op = npmManifestOp(wp('packages/engine/package.json'), REV, ENGINE, LINKS, 7, BUILD);
    expect([op.kind, op.file, op.seq, op.revision_id, op.build]).toEqual([
      'replace-file',
      'packages/engine/package.json',
      7,
      REV,
      BUILD,
    ]);
    expect(op.nodes[0]).toEqual({
      label: 'MANIFEST',
      key: 'file:packages/engine/package.json:MANIFEST:$root',
      properties: {
        file: 'packages/engine/package.json',
        revision_id: REV,
        ecosystem: 'npm',
        root: 'packages/engine',
        status: 'ready',
        name: '@cpg/engine',
        version: '0.0.0',
        private: true,
        // It names no main and no exports: Node loads index.js (loop 14 decision 665).
        entries: ['index.js'],
      },
    });
    expect(op.nodes.slice(1)).toEqual(
      [
        ['pkg:npm/%40cpg/engine', '@cpg/engine'],
        ['pkg:npm/%40cpg/model', '@cpg/model'],
        ['pkg:npm/yaml', 'yaml'],
        ['pkg:npm/vitest', 'vitest'],
        ['pkg:npm/typescript', 'typescript'],
        ['pkg:npm/fsevents', 'fsevents'],
      ].map(([purl, name]) => ({
        label: 'PACKAGE',
        key: purl,
        properties: { purl, ecosystem: 'npm', name },
      })),
    );
  });

  it('edges: SOURCE_FILE, DECLARES_PACKAGE, then one REQUIRES per (list, name) in list order', () => {
    const op = npmManifestOp(wp('packages/engine/package.json'), REV, ENGINE, LINKS, 7, BUILD);
    expect(op.edges.map(edgeLine)).toEqual([
      'SOURCE_FILE packages/engine/package.json',
      'DECLARES_PACKAGE pkg:npm/%40cpg/engine',
      'REQUIRES pkg:npm/%40cpg/model {"group":"dependencies","spec":"workspace:*","link":"workspace"}',
      'REQUIRES pkg:npm/yaml {"group":"dependencies","spec":"^2.8.0","link":"remote"}',
      'REQUIRES pkg:npm/vitest {"group":"devDependencies","spec":"^3.0.0","link":"remote"}',
      'REQUIRES pkg:npm/yaml {"group":"devDependencies","spec":"^2.8.0","link":"remote"}',
      'REQUIRES pkg:npm/typescript {"group":"peerDependencies","spec":">=5","link":"remote"}',
      'REQUIRES pkg:npm/fsevents {"group":"optionalDependencies","spec":"^2","link":"remote"}',
    ]);
    const M = 'file:packages/engine/package.json:MANIFEST:$root';
    for (const edge of op.edges) {
      expect([edge.fromLabel, edge.fromKey]).toEqual(['MANIFEST', M]);
      expect(edge.toLabel).toBe(edge.type === 'SOURCE_FILE' ? 'FILE' : 'PACKAGE');
    }
  });

  it('the workspace root manifest: root is `.`; no name, no DECLARES_PACKAGE; absent fields stay absent', () => {
    const text = JSON.stringify({
      private: 'yes',
      version: 3,
      devDependencies: { oxlint: '1.0.0' },
    });
    const op = npmManifestOp(
      wp('package.json'),
      REV,
      text,
      fields({ oxlint: { kind: 'remote' } }),
      1,
      BUILD,
    );
    expect(op.nodes[0]?.properties).toEqual({
      file: 'package.json',
      revision_id: REV,
      ecosystem: 'npm',
      root: '.',
      status: 'ready',
      entries: ['index.js'],
    });
    expect(op.edges.map(edgeLine)).toEqual([
      'SOURCE_FILE package.json',
      'REQUIRES pkg:npm/oxlint {"group":"devDependencies","spec":"1.0.0","link":"remote"}',
    ]);
  });

  it('link: each PackageLink kind by name; unread with no entry or unknown fields', () => {
    const text = JSON.stringify({
      dependencies: { a: '1', b: 'workspace:*', c: 'workspace:^9', d: '2' },
    });
    const links = fields({
      a: { kind: 'remote' },
      b: { kind: 'workspace', dir: 'b' },
      c: { kind: 'missing', reason: 'no 9' },
    });
    const linkOf = (f: Parameters<typeof npmManifestOp>[3]) =>
      npmManifestOp(wp('package.json'), REV, text, f, 1, BUILD)
        .edges.filter((e) => e.type === 'REQUIRES')
        .map((e) => [e.toKey, e.properties['link']]);
    expect(linkOf(links)).toEqual([
      ['pkg:npm/a', 'remote'],
      ['pkg:npm/b', 'workspace'],
      ['pkg:npm/c', 'missing'],
      ['pkg:npm/d', 'unread'],
    ]);
    expect(linkOf({ kind: 'unknown', reason: 'bad json' }).map(([, link]) => link)).toEqual([
      'unread',
      'unread',
      'unread',
      'unread',
    ]);
    expect(linkOf(undefined).map(([, link]) => link)).toEqual([
      'unread',
      'unread',
      'unread',
      'unread',
    ]);
  });

  it('skips what makes no purl or no spec: a non-string spec, a bad name, a non-object list', () => {
    const text = JSON.stringify({
      name: '@bad',
      dependencies: { ok: '1', '@x/': '1', 'a/b': '1', num: 3, nul: null },
      devDependencies: ['not', 'an', 'object'],
      peerDependencies: 'nope',
    });
    const op = npmManifestOp(wp('package.json'), REV, text, undefined, 1, BUILD);
    expect(op.edges.map(edgeLine)).toEqual([
      'SOURCE_FILE package.json',
      'REQUIRES pkg:npm/ok {"group":"dependencies","spec":"1","link":"unread"}',
    ]);
    // The manifest still records the name as written.
    expect(op.nodes[0]?.properties['name']).toBe('@bad');
    expect(op.nodes.map((n) => n.label)).toEqual(['MANIFEST', 'PACKAGE']);
  });

  it.each([
    ['unreadable bytes', undefined],
    ['invalid JSON', '{ "name": '],
    ['a JSON array', '[1, 2]'],
    ['JSON null', 'null'],
    ['a JSON string', '"str"'],
    ['a JSON number', '42'],
  ])('%s: an error MANIFEST with its SOURCE_FILE edge alone', (_label, text) => {
    const op = npmManifestOp(wp('pkg/package.json'), REV, text, undefined, 1, BUILD);
    expect(op.nodes).toEqual([
      {
        label: 'MANIFEST',
        key: 'file:pkg/package.json:MANIFEST:$root',
        properties: {
          file: 'pkg/package.json',
          revision_id: REV,
          ecosystem: 'npm',
          root: 'pkg',
          status: 'error',
        },
      },
    ]);
    expect(op.edges.map(edgeLine)).toEqual(['SOURCE_FILE pkg/package.json']);
  });

  // Round two (test review).
  it('lists in the contract order, whatever order the JSON writes them in', () => {
    const op = opOf({
      optionalDependencies: { o: '1' },
      devDependencies: { d: '1' },
      dependencies: { a: '1' },
      peerDependencies: { p: '1' },
    });
    expect(op.edges.slice(1).map((e) => `${e.toKey} ${String(e.properties['group'])}`)).toEqual([
      'pkg:npm/a dependencies',
      'pkg:npm/d devDependencies',
      'pkg:npm/p peerDependencies',
      'pkg:npm/o optionalDependencies',
    ]);
    expect(op.nodes.slice(1).map((n) => n.key)).toEqual([
      'pkg:npm/a',
      'pkg:npm/d',
      'pkg:npm/p',
      'pkg:npm/o',
    ]);
  });

  it('one PACKAGE per purl: two names of one purl give one row, named as first reached', () => {
    const op = opOf({ dependencies: { Yaml: '1' }, devDependencies: { yaml: '2' } });
    expect(op.nodes.slice(1)).toEqual([
      {
        label: 'PACKAGE',
        key: 'pkg:npm/yaml',
        properties: { purl: 'pkg:npm/yaml', ecosystem: 'npm', name: 'Yaml' },
      },
    ]);
    expect(op.edges.slice(1).map((e) => e.toKey)).toEqual(['pkg:npm/yaml', 'pkg:npm/yaml']);
  });

  it('a package that requires itself: its PACKAGE once, declared first', () => {
    const op = opOf({ name: 'x', dependencies: { x: '1', y: '1' } });
    expect(op.nodes.map((n) => n.key)).toEqual([
      'file:package.json:MANIFEST:$root',
      'pkg:npm/x',
      'pkg:npm/y',
    ]);
    expect(op.edges.map((e) => `${e.type} ${e.toKey}`)).toEqual([
      'SOURCE_FILE package.json',
      'DECLARES_PACKAGE pkg:npm/x',
      'REQUIRES pkg:npm/x',
      'REQUIRES pkg:npm/y',
    ]);
  });

  it('private false is kept; a non-string name is no name, no DECLARES_PACKAGE, no PACKAGE', () => {
    expect(opOf({ private: false }).nodes[0]?.properties['private']).toBe(false);
    const op = opOf({ name: 42 });
    expect(op.nodes[0]?.properties['name']).toBeUndefined();
    expect(op.nodes.map((n) => n.label)).toEqual(['MANIFEST']);
    expect(op.edges.map((e) => e.type)).toEqual(['SOURCE_FILE']);
  });

  it('an empty spec is a string spec', () => {
    expect(
      opOf({ dependencies: { e: '' } })
        .edges.slice(1)
        .map(edgeLine),
    ).toEqual(['REQUIRES pkg:npm/e {"group":"dependencies","spec":"","link":"unread"}']);
  });

  it('reads JSONC as the TypeScript project reader does: comments and trailing commas', () => {
    const text = '{\n  // the name\n  "name": "x",\n  "dependencies": { "y": "1", },\n}';
    const op = npmManifestOp(wp('package.json'), REV, text, undefined, 1, BUILD);
    expect(op.edges.map((e) => `${e.type} ${e.toKey}`)).toEqual([
      'SOURCE_FILE package.json',
      'DECLARES_PACKAGE pkg:npm/x',
      'REQUIRES pkg:npm/y',
    ]);
  });
});

// What each field means: nodejs.org/api/packages.html (main, exports, bin; index.js without a main),
// typescriptlang.org (types, typings), pnpm.io/package_json (publishConfig), and the bundlers' own docs for
// module, browser, source, react-native and svelte.
describe('npmManifestOp: entries (schema version 28, loop 14 decision 665)', () => {
  it.each([
    ['main', { main: './lib/a.js' }, ['./lib/a.js']],
    ['main, with no ./', { main: 'lib/a' }, ['lib/a']],
    ['exports, a string', { exports: './a.js' }, ['./a.js']],
    [
      'exports, by path and condition',
      {
        exports: {
          '.': { types: './a.d.ts', import: { node: './a.mjs' }, default: './a.js' },
          './sub': './sub.js',
          './*': './dist/*.js',
          './package.json': './package.json',
          './internal/*': null,
        },
      },
      ['./a.d.ts', './a.js', './a.mjs', './dist/*.js', './package.json', './sub.js'],
    ],
    [
      'exports, a list of fallbacks',
      { exports: { '.': ['./a.js', { default: './b.js' }] } },
      ['./a.js', './b.js'],
    ],
    ['bin, a string', { main: 'a.js', bin: './cli.js' }, ['./cli.js', 'a.js']],
    [
      'bin, by command',
      { main: 'a.js', bin: { x: 'bin/x.js', y: 'bin/y.js' } },
      ['a.js', 'bin/x.js', 'bin/y.js'],
    ],
    [
      'the fields of bundlers and of TypeScript',
      {
        main: 'a.js',
        module: 'b.js',
        types: 'c.d.ts',
        typings: 'd.d.ts',
        source: 'e.ts',
        'react-native': 'f.js',
        svelte: 'g.js',
        browser: 'h.js',
      },
      ['a.js', 'b.js', 'c.d.ts', 'd.d.ts', 'e.ts', 'f.js', 'g.js', 'h.js'],
    ],
    [
      'browser, by module: what stands in, not what it stands for',
      { main: 'a.js', browser: { './node.js': './web.js', fs: false } },
      ['./web.js', 'a.js'],
    ],
    [
      'publishConfig, beside the fields it replaces',
      { main: 'src/a.ts', publishConfig: { main: 'dist/a.js', access: 'public' } },
      ['dist/a.js', 'src/a.ts'],
    ],
    [
      'publishConfig alone, and the index.js that Node, which does not read it, loads in the workspace',
      { publishConfig: { exports: { '.': './dist/a.js' }, bin: './cli.js' } },
      ['./cli.js', './dist/a.js', 'index.js'],
    ],
    ['one file named twice, once', { main: './a.js', exports: { '.': './a.js' } }, ['./a.js']],
    ['by code unit', { exports: ['./b.js', './a.js', './B.js'] }, ['./B.js', './a.js', './b.js']],
  ])('reads %s', (_what, json, want) => {
    expect(entries(json)).toEqual(want);
  });

  it.each([
    ['neither main nor exports', {}, ['index.js']],
    ['an empty main', { main: '' }, ['index.js']],
    ['a main that is no string', { main: 5, exports: null }, ['index.js']],
    ['only other fields', { types: 'a.d.ts', bin: './cli.js' }, ['./cli.js', 'a.d.ts', 'index.js']],
    ['publishConfig without them', { publishConfig: { access: 'public' } }, ['index.js']],
    ['publishConfig that is no object', { publishConfig: 'x' }, ['index.js']],
  ])('index.js with %s, as Node loads it', (_what, json, want) => {
    expect(entries(json)).toEqual(want);
  });

  it('no other field is one: what it runs, ships, or names for itself', () => {
    const json = {
      main: 'a.js',
      files: ['dist/b.js'],
      scripts: { build: 'node ./c.js' },
      imports: { '#d': './d.js' },
      sideEffects: ['./e.js'],
      // npm links each file of it as a command; a directory is no file, and this is not read.
      directories: { bin: './f' },
      name: './g.js',
    };
    expect(entries(json)).toEqual(['a.js']);
  });
});

describe('isNpmManifest', () => {
  it.each([
    ['package.json', true],
    ['packages/model/package.json', true],
    ['a/b/c/package.json', true],
    ['package.jsonc', false],
    ['my-package.json', false],
    ['packages/package.json/x.ts', false],
    ['tsconfig.json', false],
  ])('%s -> %s', (path, expected) => {
    expect(isNpmManifest(wp(path))).toBe(expected);
  });
});

/** Indexes `spec` in a fresh temporary workspace and returns the memory store's graph. */
async function indexOf(spec: Readonly<Record<string, string>>): Promise<{
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly report: { readonly nodesWritten: number; readonly edgesWritten: number };
}> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-manifests-'));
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
    const report = await engine.index(
      { config, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return { ...(await engine.inspect(session, config)), report };
  } finally {
    await session.close();
    await rm(root, { recursive: true, force: true });
  }
}

// The index writes the manifest pass (schema version 15, ND-17): a three-package npm workspace.
// Expected values are the design's, by hand: one MANIFEST per package.json, its SOURCE_FILE, and its
// PACKAGEs with links as npm links this workspace (b declared by packages/b: workspace).
describe('index: one manifest replace-file per package.json', () => {
  const WORKSPACE = {
    'package.json': JSON.stringify({
      name: 'root',
      private: true,
      workspaces: ['packages/*'],
      devDependencies: { vitest: '^3.0.0' },
    }),
    'packages/a/package.json': JSON.stringify({
      name: '@w/a',
      version: '1.0.0',
      dependencies: { '@w/b': 'workspace:*', yaml: '^2.8.0' },
    }),
    'packages/a/src/index.ts': "import { b } from '@w/b';\nexport const a = b;\n",
    'packages/b/package.json': JSON.stringify({ name: '@w/b', version: '1.0.0' }),
    'packages/b/src/index.ts': 'export const b = 1;\n',
  };

  it('writes a MANIFEST per package.json with its SOURCE_FILE, and each PACKAGE once', async () => {
    const { nodes, edges } = await indexOf(WORKSPACE);
    expect(
      nodes
        .filter((n) => n.type === 'MANIFEST')
        .map((n) => [n.id, n.data?.['root'], n.data?.['name'], n.data?.['status']])
        .toSorted((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
    ).toEqual([
      ['file:package.json:MANIFEST:$root', '.', 'root', 'ready'],
      ['file:packages/a/package.json:MANIFEST:$root', 'packages/a', '@w/a', 'ready'],
      ['file:packages/b/package.json:MANIFEST:$root', 'packages/b', '@w/b', 'ready'],
    ]);
    expect(
      nodes
        .filter((n) => n.type === 'PACKAGE')
        .map((n) => n.id)
        .toSorted(),
    ).toEqual(
      [
        'pkg:npm/%40w/a',
        'pkg:npm/%40w/b',
        'pkg:npm/root',
        'pkg:npm/vitest',
        'pkg:npm/yaml',
      ].toSorted(),
    );
    const lines = edges
      .filter((e) => ['SOURCE_FILE', 'DECLARES_PACKAGE', 'REQUIRES'].includes(e.type ?? ''))
      .filter((e) => e.source.includes(':MANIFEST:'))
      .map(
        (e) =>
          `${e.type} ${e.source} -> ${e.target}${e.type === 'REQUIRES' ? ` ${String(e.data?.['link'])}` : ''}`,
      )
      .toSorted();
    expect(lines).toEqual(
      [
        'SOURCE_FILE file:package.json:MANIFEST:$root -> file:package.json',
        'DECLARES_PACKAGE file:package.json:MANIFEST:$root -> pkg:npm/root',
        'REQUIRES file:package.json:MANIFEST:$root -> pkg:npm/vitest remote',
        'SOURCE_FILE file:packages/a/package.json:MANIFEST:$root -> file:packages/a/package.json',
        'DECLARES_PACKAGE file:packages/a/package.json:MANIFEST:$root -> pkg:npm/%40w/a',
        'REQUIRES file:packages/a/package.json:MANIFEST:$root -> pkg:npm/%40w/b workspace',
        'REQUIRES file:packages/a/package.json:MANIFEST:$root -> pkg:npm/yaml remote',
        'SOURCE_FILE file:packages/b/package.json:MANIFEST:$root -> file:packages/b/package.json',
        'DECLARES_PACKAGE file:packages/b/package.json:MANIFEST:$root -> pkg:npm/%40w/b',
      ].toSorted(),
    );
  });

  it('counts the manifest write in the report, and stores group and spec', async () => {
    const text = JSON.stringify({ name: 'w', devDependencies: { yaml: '^2' } });
    const withManifest = await indexOf({ 'package.json': text });
    const without = await indexOf({ 'other.json': text });
    // 1 MANIFEST + 2 PACKAGEs; SOURCE_FILE + DECLARES_PACKAGE + REQUIRES.
    expect(withManifest.report.nodesWritten - without.report.nodesWritten).toBe(3);
    expect(withManifest.report.edgesWritten - without.report.edgesWritten).toBe(3);
    const requires = withManifest.edges.filter((e) => e.type === 'REQUIRES');
    expect(requires.map((e) => [e.target, e.data?.['group'], e.data?.['spec']])).toEqual([
      ['pkg:npm/yaml', 'devDependencies', '^2'],
    ]);
  });

  it('a workspace with no package.json holds no MANIFEST and no PACKAGE', async () => {
    const { nodes } = await indexOf({ 'a.ts': 'export const a = 1;\n' });
    expect(nodes.filter((n) => n.type === 'MANIFEST' || n.type === 'PACKAGE')).toEqual([]);
  });

  it('an unparsable package.json is an error MANIFEST with no PACKAGE', async () => {
    const { nodes } = await indexOf({ 'package.json': '{ "name": ' });
    expect(nodes.filter((n) => n.type === 'MANIFEST').map((n) => n.data?.['status'])).toEqual([
      'error',
    ]);
    expect(nodes.filter((n) => n.type === 'PACKAGE')).toEqual([]);
  });
}, 60_000);
