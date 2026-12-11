// cpg on its own repository (dogfood regression, 2026-12-09). Indexing the repo found every package
// barrel `index.ts` damaged (`export type * from`, which the pinned tree-sitter-typescript 0.23.2
// reads as an ERROR: C-PARSE decision 345) and every `@cpg/*` import module-not-found (each package
// points `types` and `main` at `dist`, which the walk never indexes: ts-path's output redirect).
// Both left `cpg analyze`'s communities blind to every edge between packages. Expected values are
// the facts the repo should hold, never captured from running cpg.

import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import type { GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { analyze } from './analyze/analyze';
import { ANALYZE_DEFAULTS, type Finding } from './analyze/types';
import { createEngine } from './engine';

const REPO = join(__dirname, '../../..');

async function selfGraph(): Promise<GraphPayload> {
  const engine = createEngine({
    version: '0',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
  try {
    const config = { root: REPO };
    await engine.index(
      { config, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return await engine.inspect(session, config);
  } finally {
    await session.close();
  }
}

/** One index of the repository, shared by the cases. */
let indexed: ReturnType<typeof selfGraph> | undefined;
const selfPayload = async (): Promise<readonly GraphNode[]> =>
  (await (indexed ??= selfGraph())).nodes;

/** A first-party package's name, read from its package.json, and its purl. */
const nameOf = (dir: string): string => {
  const json: unknown = JSON.parse(readFileSync(join(REPO, dir, 'package.json'), 'utf8'));
  const name = typeof json === 'object' && json !== null ? Reflect.get(json, 'name') : undefined;
  if (typeof name !== 'string') throw new Error(`${dir}: no name`);
  return name;
};
const purlOf = (name: string): string => `pkg:npm/${name.replace('@', '%40')}`;

/** First-party source: a package's or an app's `src/`, never a fixture. */
const isSource = (path: string): boolean => /^(?:packages|apps)\/[^/]+\/src\//.test(path);

/** The node's `data[key]`, undefined when it has no data. */
const field = (n: GraphNode, key: string): unknown => n.data?.[key];

const fileOf = (node: GraphNode | undefined): string => {
  const file = node?.data?.['file'];
  return typeof file === 'string' ? file : '';
};

const findingFiles = (byId: ReadonlyMap<string, GraphNode>, finding: Finding): string[] =>
  [...new Set(finding.nodeIds.map((id) => fileOf(byId.get(id))))].toSorted();

const IS_RECORD_EIGHT = [
  'apps/cli/src/inspector-process.ts',
  'apps/cli/src/live.ts',
  'apps/inspector/src/messages.ts',
  'packages/engine/src/build-stamp.ts',
  'packages/model/src/read.ts',
  'packages/sink/src/file-writes.ts',
  'packages/store/src/falkor/falkor-store.ts',
  'packages/store/src/falkor/reply-cap.ts',
];

const IS_RECORD_THREE = [
  'packages/resolve/src/basedpyright.ts',
  'packages/resolve/src/lsp/connection.ts',
  'packages/resolve/src/lsp/server.ts',
];

describe("cpg indexes its own repository's TypeScript", () => {
  it('reads every first-party source file without damage, and resolves every @cpg/* import', async () => {
    const nodes = await selfPayload();
    const files = nodes.filter((n) => n.type === 'FILE' && isSource(String(field(n, 'path'))));
    // A floor, so an empty or broken walk cannot pass: the repo holds hundreds of source files.
    expect(files.length).toBeGreaterThan(200);
    const damaged = files.filter((n) => field(n, 'syntax_error') !== undefined);
    expect(
      damaged.map((n) => `${String(field(n, 'path'))} ${String(field(n, 'syntax_error'))}`),
    ).toEqual([]);

    const cpgImports = nodes.filter(
      (n) =>
        n.type === 'IMPORT' &&
        isSource(String(field(n, 'file'))) &&
        String(field(n, 'source_text')).startsWith('@cpg/'),
    );
    expect(cpgImports.length).toBeGreaterThan(100);
    const notFound = cpgImports.filter((n) => {
      const reasons = field(n, 'resolution_reason');
      return Array.isArray(reasons) && reasons.includes('module-not-found');
    });
    expect(notFound.map((n) => `${String(field(n, 'file'))} ${String(field(n, 'range'))}`)).toEqual(
      [],
    );
  }, 120_000);

  // Schema version 15 (ND-17, U4): each @cpg/* import reaches its package by IMPORTS_PACKAGE, and
  // never the importer's own. The packages' names are read from their package.json files.
  it('gives every @cpg/* import of another package an IMPORTS_PACKAGE to it', async () => {
    const { nodes, edges } = await (indexed ??= selfGraph());
    const targets = new Map<string, string[]>();
    for (const e of edges) {
      if (e.type !== 'IMPORTS_PACKAGE') continue;
      targets.set(e.source, [...(targets.get(e.source) ?? []), e.target]);
    }
    const wrong: string[] = [];
    let crossing = 0;
    for (const n of nodes) {
      const file = String(field(n, 'file'));
      const spec = String(field(n, 'source_text'));
      if (n.type !== 'IMPORT' || !isSource(file) || !spec.startsWith('@cpg/')) continue;
      const own = nameOf(file.split('/').slice(0, 2).join('/'));
      const named = spec.split('/').slice(0, 2).join('/');
      const want = named === own ? [] : [purlOf(named)];
      if (want.length > 0) crossing += 1;
      const got = targets.get(n.id) ?? [];
      if (JSON.stringify(got) !== JSON.stringify(want))
        wrong.push(`${n.id} ${spec}: ${got.join(',')}`);
    }
    expect(crossing).toBeGreaterThan(100);
    expect(wrong).toEqual([]);
    // Each first-party package is DECLARED by its own manifest: 13 @cpg/* packages and the root.
    const declared = edges.filter((e) => e.type === 'DECLARES_PACKAGE').map((e) => e.target);
    expect(declared.filter((p) => p.startsWith('pkg:npm/%40cpg/')).length).toBeGreaterThanOrEqual(
      13,
    );
  }, 120_000);

  // BMO-226 U-b: on this repo, the isRecord copies make exactly two duplicate-definition groups
  // (8 files that reject arrays, 3 files that do not); other duplicates may exist too.
  it('groups the repository isRecord copies into the two duplicate-definition findings', async () => {
    const payload = await (indexed ??= selfGraph());
    const result = analyze(payload, ANALYZE_DEFAULTS);
    const byId = new Map(payload.nodes.map((n) => [n.id, n]));
    const isRecordFindings = result.findings.filter(
      (f) =>
        f.ruleId === 'duplicate-definition' &&
        f.message.startsWith('duplicate definition: isRecord '),
    );
    expect(isRecordFindings.map((f) => [f.file, findingFiles(byId, f)])).toStrictEqual([
      ['apps/cli/src/inspector-process.ts', IS_RECORD_EIGHT],
      ['packages/resolve/src/basedpyright.ts', IS_RECORD_THREE],
    ]);
  }, 120_000);
});
