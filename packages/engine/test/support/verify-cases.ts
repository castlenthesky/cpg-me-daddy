// verify's disk-driven cases, shared by the memory store (src/verify.test.ts) and FalkorDB
// (src/verify-falkor.integration.test.ts on cpg-test, controller decision 198c). Moved from
// verify.test.ts with their expected values unchanged: they come from BMO-80's acceptance list,
// C-CLI (CheckResult, VerifyReport, I-21) and 08-verification.md §3, never from a run. A harness gives
// a fresh engine over a fresh, empty store per call; each case indexes through a write session and
// verifies through a read session, as `cpg verify` does.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CheckResult,
  CheckState,
  CpgEngine,
  StoreTarget,
  VerifyCheckId,
  VerifyConfig,
  VerifyReport,
} from '../../src/port';
import { DEFAULT_EXCLUDES } from '../../src/walker/defaults';

export interface VerifyCaseHarness {
  /** A fresh engine over a fresh, empty store (createEngine is the test file's to call). */
  engine(): Promise<CpgEngine>;
  /** VerifyReport.consumers of a read session on that engine: the one store verify read. */
  readonly consumers: readonly string[];
  /** Passed to connect. */
  readonly target: StoreTarget;
}

export const VERIFY_CHECK_IDS: readonly VerifyCheckId[] = [
  'filesystem-reconciliation',
  'identity-invariants',
  'id-uniqueness',
  'render-reconciliation',
  'revision-reconciliation',
  'resolution-health',
];

// Admitted: a.ts, notes.txt (no language, still a FILE), src/b.py, src/deep/c.ts. Excluded by
// default: node_modules/**. So 4 FILE nodes and 3 DIRECTORY nodes ('.', 'src', 'src/deep').
export const VERIFY_FILES = {
  'a.ts': 'export const a = 1;\n',
  'notes.txt': 'notes\n',
  'src/b.py': 'b = 2\n',
  'src/deep/c.ts': 'export const c = 3;\n',
  'node_modules/x/index.js': 'module.exports = 1;\n',
};

export function checkOf(report: VerifyReport, id: VerifyCheckId): CheckResult {
  const found = report.checks.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no ${id} in the report`);
  return found;
}

export const statesOf = (report: VerifyReport): Record<string, CheckState> =>
  Object.fromEntries(report.checks.map((c) => [c.id, c.state]));

export async function put(root: string, spec: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, contents] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, contents);
  }
}

/** A temp workspace from `spec`; `roots` collects it for the caller's cleanup. */
export async function treeIn(
  roots: string[],
  spec: Readonly<Record<string, string>>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-verify-'));
  roots.push(root);
  await put(root, spec);
  return root;
}

export async function indexWith(
  engine: CpgEngine,
  target: StoreTarget,
  root: string,
  config: Omit<VerifyConfig, 'root'> = {},
): Promise<void> {
  const session = await engine.connect(target, { readOnly: false });
  try {
    await engine.index(
      { config: { root, ...config }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
  } finally {
    await session.close();
  }
}

export async function verifyWith(
  engine: CpgEngine,
  target: StoreTarget,
  root: string,
  config: Omit<VerifyConfig, 'root'> = {},
): Promise<VerifyReport> {
  const session = await engine.connect(target, { readOnly: true });
  try {
    return await engine.verify(session, { root, ...config }, null);
  } finally {
    await session.close();
  }
}

export function verifyDiskCases(
  name: string,
  harness: VerifyCaseHarness,
  options: { readonly skip?: boolean } = {},
): void {
  const roots: string[] = [];
  const tree = (spec: Readonly<Record<string, string>>): Promise<string> => treeIn(roots, spec);
  const verify = (engine: CpgEngine, root: string, config: Omit<VerifyConfig, 'root'> = {}) =>
    verifyWith(engine, harness.target, root, config);
  /** A real index of VERIFY_FILES, then the engine (same store) to verify with. */
  async function indexed() {
    const root = await tree(VERIFY_FILES);
    const engine = await harness.engine();
    await indexWith(engine, harness.target, root);
    return { root, engine };
  }

  describe.skipIf(options.skip === true)(`verify's disk-driven cases on ${name}`, () => {
    afterEach(async () => {
      await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
    });

    describe('VerifyReport (I-21)', () => {
      // U6c.2a (BMO-50): identity-invariants and resolution-health are live; src/b.py has no ref site.
      it('a freshly indexed workspace: five checks pass, render-reconciliation is unavailable (ND-8)', async () => {
        const { root, engine } = await indexed();
        const report = await verify(engine, root);

        expect(report.checks.map((c) => c.id)).toEqual(VERIFY_CHECK_IDS);
        expect(report.checks).toMatchObject([
          { state: 'pass', observed: 4, expected: 4, localisedTo: [] },
          { state: 'pass', observed: 0, expected: 0, localisedTo: [] },
          // three DIRECTORYs and four FILEs, then src/b.py's MODULE and module SYMBOL (U6a.3-2), and
          // its MEMBER `b` and that SYMBOL (U6a.2-3); sprint 84 (U6b.1a): a.ts's and src/deep/c.ts's
          // the same, four each (MODULE, module SYMBOL, the MEMBER `a` or `c` and its SYMBOL)
          { state: 'pass', observed: 19, expected: 19, localisedTo: [] },
          { state: 'unavailable', localisedTo: [] },
          { state: 'pass', observed: 0, expected: 0, localisedTo: [] },
          { state: 'pass', observed: 0, expected: 0, localisedTo: [] },
        ]);
        // merge-filesystem carries no seq, so the sink is still at -1 ("-1 for a fresh sink").
        for (const c of report.checks) expect(c.asOfSeq).toBe(-1);
        expect(report.state).toBe('unavailable');
        expect(report.consumers).toEqual(harness.consumers);
        expect(report.durationMs).toBeGreaterThanOrEqual(0);
      });

      it('--strict (config.strict) promotes every unavailable check to fail; pass stays pass', async () => {
        const { root, engine } = await indexed();
        const report = await verify(engine, root, { strict: true });
        expect(statesOf(report)).toEqual({
          'filesystem-reconciliation': 'pass',
          'identity-invariants': 'pass',
          'id-uniqueness': 'pass',
          'render-reconciliation': 'fail',
          'revision-reconciliation': 'pass',
          'resolution-health': 'pass',
        });
        expect(report.state).toBe('fail');
      });

      it('headless (no renderer consumer): render-reconciliation is unavailable and says why (ND-8)', async () => {
        const { root, engine } = await indexed();
        const report = await verify(engine, root);
        expect(checkOf(report, 'render-reconciliation')).toMatchObject({
          state: 'unavailable',
          observed: 0,
          expected: 0,
          localisedTo: [],
        });
        expect(checkOf(report, 'render-reconciliation').detail).toMatch(/no renderer consumer/);
      });
    });

    describe('filesystem-reconciliation: admitted files vs FILE nodes, per directory', () => {
      it('a file added after index fails, localised to its own directory, not an ancestor', async () => {
        const { root, engine } = await indexed();
        await put(root, { 'src/deep/new.ts': 'export const n = 0;\n' });
        const report = await verify(engine, root);
        expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
          state: 'fail',
          observed: 4,
          expected: 5,
          localisedTo: ['src/deep'],
        });
        expect(checkOf(report, 'revision-reconciliation').state).toBe('pass');
        expect(checkOf(report, 'id-uniqueness').state).toBe('pass');
        expect(report.state).toBe('fail');
      });

      it('a file deleted after index fails here, not in revision-reconciliation', async () => {
        const { root, engine } = await indexed();
        await rm(join(root, 'a.ts'));
        const report = await verify(engine, root);
        expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
          state: 'fail',
          observed: 4,
          expected: 3,
          localisedTo: ['.'],
        });
        expect(checkOf(report, 'revision-reconciliation')).toMatchObject({
          state: 'pass',
          observed: 0,
        });
      });

      it('a dropped subtree names every directory that lost files', async () => {
        const { root, engine } = await indexed();
        await rm(join(root, 'src'), { recursive: true });
        const report = await verify(engine, root);
        expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
          state: 'fail',
          observed: 4,
          expected: 2,
          localisedTo: ['src', 'src/deep'],
        });
      });

      it('equal counts are not enough: one file swapped for another fails', async () => {
        const { root, engine } = await indexed();
        await rm(join(root, 'src', 'b.py'));
        await put(root, { 'src/z.py': 'z = 26\n' });
        const report = await verify(engine, root);
        expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
          state: 'fail',
          observed: 4,
          expected: 4,
          localisedTo: ['src'],
        });
      });

      it('offending directories are listed once each, in code-unit order', async () => {
        const { root, engine } = await indexed();
        await rm(join(root, 'a.ts'));
        await put(root, {
          'src/x.ts': 'x\n',
          'src/y.ts': 'y\n',
          'aaa/n.ts': 'n\n',
          'Zed/q.ts': 'q\n',
        });
        const report = await verify(engine, root);
        expect(checkOf(report, 'filesystem-reconciliation').localisedTo).toEqual([
          '.',
          'Zed',
          'aaa',
          'src',
        ]);
      });

      it("verify walks with the config's scope: include, exclude and maxFileSizeBytes reach its walk", async () => {
        // Each option alone removes one file: include drops r.py, exclude drops notes.txt (which
        // include admits), maxFileSizeBytes drops src/big.py. Only src/b.py (6 bytes) survives all three.
        const root = await tree({
          'r.py': 'r = 1\n',
          'notes.txt': 'notes\n',
          'src/b.py': 'b = 2\n',
          'src/big.py': 'big = 1234567890\n',
        });
        const engine = await harness.engine();
        const include = ['src/**', '**/*.txt'];
        const exclude = [...DEFAULT_EXCLUDES, '**/*.txt'];
        const maxFileSizeBytes = 10;
        const scope = { include, exclude, maxFileSizeBytes };
        await indexWith(engine, harness.target, root, scope);
        expect(
          checkOf(await verify(engine, root, scope), 'filesystem-reconciliation'),
        ).toMatchObject({
          state: 'pass',
          observed: 1,
          expected: 1,
        });
        for (const partial of [
          { exclude, maxFileSizeBytes },
          { include, maxFileSizeBytes },
          { include, exclude },
        ])
          expect(
            checkOf(await verify(engine, root, partial), 'filesystem-reconciliation'),
          ).toMatchObject({ state: 'fail', expected: 2 });
      });
    });

    describe('revision-reconciliation via store.staleNodes() and sha256 on disk', () => {
      it('a file edited after index fails revision-reconciliation alone, localised to the file', async () => {
        const { root, engine } = await indexed();
        await put(root, { 'src/b.py': 'b = 3\n' });
        const report = await verify(engine, root);
        expect(checkOf(report, 'revision-reconciliation')).toMatchObject({
          state: 'fail',
          observed: 1,
          expected: 0,
          localisedTo: ['src/b.py'],
        });
        expect(checkOf(report, 'filesystem-reconciliation').state).toBe('pass');
        expect(checkOf(report, 'id-uniqueness').state).toBe('pass');
        expect(report.state).toBe('fail');
      });
    });
  });
}
