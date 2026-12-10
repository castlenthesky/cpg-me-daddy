// cpg on its own repository (dogfood regression, 2026-12-09). Indexing the repo found every package
// barrel `index.ts` damaged (`export type * from`, which the pinned tree-sitter-typescript 0.23.2
// reads as an ERROR: C-PARSE decision 345) and every `@cpg/*` import module-not-found (each package
// points `types` and `main` at `dist`, which the walk never indexes: ts-path's output redirect).
// Both left `cpg analyze`'s communities blind to every edge between packages. Expected values are
// the facts the repo should hold, never captured from running cpg.

import { join } from 'node:path';
import type { GraphNode } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine } from './engine';

const REPO = join(__dirname, '../../..');

async function selfPayload(): Promise<readonly GraphNode[]> {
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
    return (await engine.inspect(session, config)).nodes;
  } finally {
    await session.close();
  }
}

/** First-party source: a package's or an app's `src/`, never a fixture. */
const isSource = (path: string): boolean => /^(?:packages|apps)\/[^/]+\/src\//.test(path);

/** The node's `data[key]`, undefined when it has no data. */
const field = (n: GraphNode, key: string): unknown => n.data?.[key];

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
});
