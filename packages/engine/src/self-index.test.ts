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
import { ANALYZE_DEFAULTS } from './analyze/types';
import { unusedFunctions } from './analyze/unused-function';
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

const isUse = (type: unknown): boolean => type === 'CALLS' || type === 'REFERENCES';

const fileOf = (node: GraphNode | undefined): string => {
  const file = node?.data?.['file'];
  return typeof file === 'string' ? file : '';
};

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

  // Sprint 14A (loop 14 decision 647): the three numbers of a METHOD are one walk's, of its statement tier. A
  // METHOD has all of them or none: none, never 0, for a signature and for a body the tier could not read.
  it('a METHOD has its three complexity numbers together, exactly when it has a statement tier', async () => {
    const { nodes, edges } = await (indexed ??= selfGraph());
    const tiered = new Set(edges.filter((e) => e.type === 'CFG').map((e) => e.source));
    const wrong: string[] = [];
    let counted = 0;
    for (const { id, type, data } of nodes) {
      if (type !== 'METHOD') continue;
      const has = ['cyclomatic_complexity', 'cognitive_complexity', 'max_nesting_depth'].map(
        (name) => Number.isInteger(data?.[name]),
      );
      if (has.every(Boolean)) counted += 1;
      if (has.some((one) => one !== tiered.has(id))) wrong.push(`${id} ${has.join(' ')}`);
    }
    expect(counted).toBeGreaterThan(5000);
    expect(wrong).toEqual([]);
  }, 120_000);

  // Loop 13 decision 625: unused-function asks for a use's edge, then for the function's name in the code.
  // The edges judge the names: with every use's edge away, no function that had one may be a finding.
  it('unused-function finds no used function by its name alone', async () => {
    const payload = await (indexed ??= selfGraph());
    const usedSymbols = new Set(payload.edges.filter((e) => isUse(e.type)).map((e) => e.target));
    const used = new Set(
      payload.edges
        .filter((e) => e.type === 'DEFINES' && usedSymbols.has(e.target))
        .map((e) => e.source),
    );
    const blind = { ...payload, edges: payload.edges.filter((e) => !isUse(e.type)) };
    const { findings, skipped } = unusedFunctions(blind, ANALYZE_DEFAULTS);
    expect(skipped.METHOD?.['name-read']).toBeGreaterThan(1000);
    expect(findings.filter((f) => used.has(f.nodeIds[0] ?? '')).map((f) => f.message)).toEqual([]);
  }, 120_000);

  // BMO-227 (decision 375): one production copy of isRecord remains, in packages/model/src/read.ts;
  // test files are outside the walk by DEFAULT_EXCLUDES, so duplicate-definition finds no isRecord group.
  it('leaves no isRecord duplicate-definition finding once BMO-227 keeps one copy', async () => {
    const payload = await (indexed ??= selfGraph());
    const result = analyze(payload, ANALYZE_DEFAULTS);
    expect(result.skipped['duplicate-definition']).toBeDefined();
    const isRecordFindings = result.findings.filter(
      (f) =>
        f.ruleId === 'duplicate-definition' &&
        f.message.startsWith('duplicate definition: isRecord '),
    );
    expect(isRecordFindings).toStrictEqual([]);
    const isRecordMethods = payload.nodes.filter(
      (n) =>
        n.type === 'METHOD' &&
        isSource(String(field(n, 'file'))) &&
        field(n, 'name') === 'isRecord',
    );
    expect(isRecordMethods.map((n) => [fileOf(n), typeof field(n, 'body_hash')])).toStrictEqual([
      ['packages/model/src/read.ts', 'string'],
    ]);
  }, 120_000);
});
