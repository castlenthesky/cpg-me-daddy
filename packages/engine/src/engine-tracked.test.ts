// What git tracks, through createEngine and the memory store (loop 14 decisions 669 and 670): the MANIFEST that
// zod lost, and what a run says when git cannot answer (owner decision 346: no silent failure). That the index,
// its watch, verify, the ambient walk and the extension's probe agree is apps/vscode/src/tracked-files.test.ts.

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gitTree, pathWithGit, plainTree, removeTrees } from '../test/support/git-tree';
import { createEngine, type EngineDeps } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

afterEach(async () => {
  vi.unstubAllEnvs();
  await removeTrees();
});

async function opened(root: string, deps: EngineDeps = {}) {
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore: memory, ...deps },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const index = () =>
    engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
  const files = async (): Promise<unknown[]> =>
    (await engine.verify(session, { root }, null)).checks.filter(
      ({ id }) => id === 'filesystem-reconciliation',
    );
  return { index, files, graph: (): Promise<GraphPayload> => memory.readAll() };
}

/** zod's: the package's own package.json is tracked, the one its build writes is not. */
const ZOD = {
  '.gitignore': '**/package.json\n',
  'z/package.json': '{"name":"z","version":"4.0.0"}',
  'z/index.ts': 'export const z = 1;\n',
  'z/v4/package.json': '{"name":"built"}',
};
const TRACKED = ['.gitignore', 'z/package.json', 'z/index.ts'];
const manifests = ({ nodes }: GraphPayload): unknown[] =>
  nodes.filter(({ type }) => type === 'MANIFEST').map(({ data }) => data?.['name']);
const GIT_SAYS = /git could not say which ignored files it tracks/;

describe('a manifest that git tracks and a .gitignore matches', () => {
  it('has its MANIFEST, and one the build wrote has none', async () => {
    const w = await opened(await gitTree(ZOD, TRACKED));
    const { warnings } = await w.index();
    expect(manifests(await w.graph())).toEqual(['z']);
    expect(warnings).toEqual([]);
  });

  it('with no repository the patterns decide alone, and nothing is said', async () => {
    const w = await opened(await plainTree(ZOD));
    const { warnings } = await w.index();
    expect(manifests(await w.graph())).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe('the host that builds the engine says how git is asked', () => {
  it('the index and verify each ask it once, for the root', async () => {
    const root = await plainTree(ZOD);
    const asked: string[] = [];
    const w = await opened(root, {
      trackedIgnored: (dir) => {
        asked.push(dir);
        return Promise.resolve({ paths: ['z/package.json'] });
      },
    });
    await w.index();
    expect(manifests(await w.graph())).toEqual(['z']);
    expect(asked).toEqual([root]);
    expect(await w.files()).toEqual([expect.objectContaining({ state: 'pass' })]);
    expect(asked).toEqual([root, root]);
  });
});

describe('a git that fails', () => {
  it('warns once with the reason, asks git once, and goes on by the patterns', async () => {
    const root = await gitTree({ ...ZOD, 'z/env.d.ts': 'declare const x: 1;\n' }, TRACKED);
    const calls = join(root, 'calls.txt');
    const failing = `echo called >> '${calls}'; echo "fatal: boom" >&2; exit 128`;
    vi.stubEnv('PATH', await pathWithGit(failing));
    const w = await opened(root);
    const { warnings } = await w.index();
    expect(warnings).toEqual([expect.stringMatching(GIT_SAYS)]);
    expect(warnings[0]).toContain('fatal: boom');
    expect(manifests(await w.graph())).toEqual([]);
    // The second walk of an index, for the .d.ts files, has the first one's answer.
    expect(await readFile(calls, 'utf8')).toBe('called\n');
  });

  it('verify then passes a graph indexed without git, and names git beside a file it cannot place', async () => {
    const root = await gitTree(ZOD, TRACKED);
    const indexed = await opened(root);
    await indexed.index();
    expect(await indexed.files()).toEqual([expect.objectContaining({ state: 'pass' })]);
    vi.stubEnv('PATH', await pathWithGit('echo "fatal: boom" >&2; exit 128'));
    expect(await indexed.files()).toEqual([
      expect.objectContaining({
        state: 'fail',
        localisedTo: ['z'],
        detail: expect.stringMatching(/^0 missing, 1 extra, git could not say .*fatal: boom/),
      }),
    ]);
    const without = await opened(root);
    await without.index();
    expect(await without.files()).toEqual([expect.objectContaining({ state: 'pass' })]);
  });

  it('a later index with git back says nothing and has the file', async () => {
    const root = await gitTree(ZOD, TRACKED);
    const w = await opened(root);
    vi.stubEnv('PATH', await pathWithGit('exit 1'));
    expect((await w.index()).warnings).toHaveLength(1);
    vi.unstubAllEnvs();
    await writeFile(join(root, 'z/index.ts'), 'export const z = 2;\n');
    expect((await w.index()).warnings).toEqual([]);
    expect(manifests(await w.graph())).toEqual(['z']);
  });
});
