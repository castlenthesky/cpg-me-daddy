// A small workspace indexed for real, as the graph the analyze rules read. createEngine is the test file's to
// call, as in verify-cases.ts.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import type { CpgEngine } from '../../src/port';

/** The graph that `engine`, whose store is in memory, writes of `files`, each a workspace path and its text. */
export async function indexWith(
  engine: CpgEngine,
  files: Readonly<Record<string, string>>,
): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-indexed-'));
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      const abs = join(root, ...path.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
  const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
  try {
    await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return await engine.inspect(session, { root });
  } finally {
    await session.close();
    await rm(root, { recursive: true, force: true });
  }
}
