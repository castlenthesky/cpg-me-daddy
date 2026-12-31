// BMO-161 RED (controller decision 323): the driver end to end on a three-file tree, the real engine
// and watcher, a fake checker. Expected values from run.ts's contract and python-path's documented
// answers; nothing captured from a run.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { RefSite } from '@cpg/resolve';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeLink, type FakeLink } from './fake-link.test.support';
import { EMULATED, labelOf, runConfig, type RunIo, type RunOptions } from './run';
import type { FileRow } from './sample';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// b.py: one call python-path resolves (helper) and one it leaves open (k.go(): receiver unknown).
// Round two (reviews A1, B2): `k.go()` also emits a receiver and a receiver-type site (both open,
// receiver-unknown), so b.py has 5 sites: the import, helper(), k.go() and those two. Its open ones
// are k.go() and the two receiver sites: 3.
const A_PY = 'def helper():\n    pass\n';
const B_PY = 'from a import helper\n\n\ndef use(k):\n    helper()\n    k.go()\n';
// Round two: d.py imports pkg/c.py's lonely, so renaming pkg/c.py away drops that IMPORTS edge.
const D_PY = 'from pkg.c import lonely\n';
const C_PY = 'def lonely():\n    pass\n';

async function tree(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg161-run-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  await writeFile(join(root, 'a.py'), A_PY);
  await writeFile(join(root, 'b.py'), B_PY);
  await writeFile(join(root, 'd.py'), D_PY);
  await mkdir(join(root, 'pkg'));
  await writeFile(join(root, 'pkg', 'c.py'), C_PY);
  return root;
}

const KGO = (ref: RefSite) =>
  ref.nameParts.join('.') === 'k.go'
    ? {
        refId: ref.id,
        status: 'resolved' as const,
        target: { fqn: '`a.py`/helper().' },
        resolvedBy: 'fake-checker',
        confidence: 1,
      }
    : undefined;

function io(links: FakeLink[]): RunIo {
  return {
    makeChecker: () => {
      const link = fakeLink({ answer: KGO });
      links.push(link);
      return link;
    },
    memory: () => ({
      engineRssKiB: 1000,
      childrenRssKiB: 0,
      engineHwmKiB: 1000,
      childrenHwmKiB: 0,
    }),
    machineLoad: () => ({ loadavg: [0, 0, 0], memAvailableMb: 1 }),
    serversLeft: () => 0,
  };
}

const row = (file: string, calls: number, importers: number): FileRow => ({
  file,
  loc: 1,
  calls,
  importers,
});

const options = (root: string, config: RunOptions['config'], savesOnly: boolean): RunOptions => ({
  root,
  config,
  run: 1,
  samples: {
    saves: [row('b.py', 2, 0)],
    cascade: [row('a.py', 0, 1)],
    // Round two (review A11): pkg/c.py has an importer (d.py), so a wrong `restored` shows.
    renames: [row('pkg/c.py', 0, 1)],
  },
  rounds: 1,
  quietMs: 400,
  sampleEveryMs: 50,
  falkordbPort: null,
  savesOnly,
});

describe('labelOf', () => {
  it.each([
    ['A', ''],
    ['B', ''],
    ['auto-index', ''],
    ['G', EMULATED],
    ['BG', EMULATED],
  ] as const)('%s', (config, label) => {
    expect(labelOf(config)).toBe(label);
    expect(EMULATED).toBe('emulated session server');
  });
});

describe('runConfig', () => {
  it('A: no checker; index, one save, one cascade (add, remove), one rename and one move, each away and back', async () => {
    const links: FakeLink[] = [];
    const result = await runConfig(options(await tree(), 'A', false), io(links));
    expect(links).toEqual([]);
    expect([result.config, result.label, result.run]).toEqual(['A', '', 1]);
    expect(result.index.calls).toBe(2);
    expect(result.index.linked).toBe(1);
    expect(result.index.links.every((t) => t.link !== 'fake-checker')).toBe(true);
    // Round two (reviews A6, B7): the shipped links are timed too, at the index and in a save.
    expect(result.index.links).toContainEqual(
      expect.objectContaining({ link: 'python-path', file: 'b.py', sites: 5, answered: 2 }),
    );
    expect(result.saves[0]?.links).toContainEqual(
      expect.objectContaining({ link: 'python-path', file: 'b.py', sites: 5 }),
    );
    expect(result.saves.map((s) => [s.file, s.bucket, s.round, s.timing.live !== null])).toEqual([
      ['b.py', '1-10', 1, true],
    ]);
    expect(result.saves[0]?.callsEdges.index).toBe(result.saves[0]?.callsEdges.now);
    expect(result.cascades.map((c) => [c.file, c.round, c.change, c.timing.live !== null])).toEqual(
      [
        ['a.py', 1, 'add', true],
        ['a.py', 1, 'remove', true],
      ],
    );
    expect(
      result.renames.map((r) => [
        r.from,
        r.to,
        r.move,
        r.phase,
        r.restored,
        r.timing.live !== null,
      ]),
    ).toEqual([
      ['pkg/c.py', 'pkg/c_cpg161.py', 'rename', 'away', null, true],
      ['pkg/c_cpg161.py', 'pkg/c.py', 'rename', 'back', true, true],
      ['pkg/c.py', 'c.py', 'move', 'away', null, true],
      ['c.py', 'pkg/c.py', 'move', 'back', true, true],
    ]);
    expect(result.serversLeft).toBe(0);
  }, 40_000);

  it('B (fill): one checker per index pass, asked only for the open site; the save loses its link', async () => {
    const links: FakeLink[] = [];
    const result = await runConfig(options(await tree(), 'B', true), io(links));
    expect(links).toHaveLength(1);
    expect(links[0]?.calls.filter((c) => c.startsWith('resolve'))).toEqual(['resolve b.py 3']);
    expect(result.index.linked).toBe(2);
    expect(result.index.edgesBy['resolved fake-checker']).toBe(1);
    expect(result.index.links.filter((t) => t.link === 'fake-checker')).toEqual([
      expect.objectContaining({ file: 'b.py', sites: 3, answered: 1 }),
    ]);
    // Per-save passes never use the checker: the save keeps python-path's link only.
    expect(result.saves.map((s) => s.callsEdges)).toEqual([{ index: 2, now: 1 }]);
    expect(result.cascades).toEqual([]);
    expect(result.renames).toEqual([]);
  }, 40_000);

  it('BG: one checker for the whole session, opened once, asked at the index and at the save', async () => {
    const links: FakeLink[] = [];
    const result = await runConfig(options(await tree(), 'BG', true), io(links));
    expect(result.label).toBe(EMULATED);
    expect(links).toHaveLength(1);
    const calls = links[0]?.calls ?? [];
    expect(calls.filter((c) => c.startsWith('open'))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('resolve b.py'))).toEqual([
      'resolve b.py 3',
      'resolve b.py 3',
    ]);
    // The saved text reached the checker before its second resolve.
    expect(
      calls.some((c) => c.startsWith('fileChanged b.py') && c.includes('# cpg161 save 1')),
    ).toBe(true);
    expect(calls.at(-1)).toBe('close');
    expect(result.saves.map((s) => s.callsEdges)).toEqual([{ index: 2, now: 2 }]);
  }, 40_000);

  it('G: the checker first; python-path asked only for what it leaves open', async () => {
    const links: FakeLink[] = [];
    const result = await runConfig(options(await tree(), 'G', true), io(links));
    expect(result.label).toBe(EMULATED);
    // First in the chain, it is sent every site of b.py (the import, two calls, a receiver and a
    // receiver-type) at the index and the save.
    expect(links[0]?.calls.filter((c) => c.startsWith('resolve b.py'))).toEqual([
      'resolve b.py 5',
      'resolve b.py 5',
    ]);
    expect(result.index.edgesBy['resolved fake-checker']).toBe(1);
  }, 40_000);

  // On a slow machine the save's file takes the whole cascade budget (1000 ms), so its importer is marked
  // stale and rewritten in a later step, which takes longer than quietMs.
  it('an importer rewritten after the save: the action ends with it, and the graph is read after it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg161-run-'));
    roots.push(root);
    await mkdir(join(root, '.git'));
    await writeFile(join(root, 'top.py'), 'def t():\n    pass\n\n\nt()\n');
    await writeFile(join(root, 'user.py'), 'from top import t\n\nt()\n');
    const slowIo: RunIo = {
      ...io([]),
      makeChecker: () => {
        const link = fakeLink();
        return {
          ...link,
          resolve: async (file, refs, context) => {
            await sleep(file === 'user.py' ? 900 : 1100);
            return link.resolve(file, refs, context);
          },
        };
      },
    };
    const result = await runConfig(
      {
        ...options(root, 'G', false),
        samples: { saves: [], cascade: [], renames: [row('top.py', 1, 1)] },
      },
      slowIo,
    );
    expect(result.renames.map((r) => [r.from, r.phase, r.restored, r.timing.drainFiles])).toEqual([
      ['top.py', 'away', null, 1],
      ['top_cpg161.py', 'back', true, 1],
    ]);
  }, 40_000);

  it('auto-index: the index alone, the checker first, no session', async () => {
    const links: FakeLink[] = [];
    const result = await runConfig(options(await tree(), 'auto-index', false), io(links));
    expect(links).toHaveLength(1);
    expect(links[0]?.calls.filter((c) => c.startsWith('resolve b.py'))).toEqual(['resolve b.py 5']);
    expect([result.saves, result.cascades, result.renames]).toEqual([[], [], []]);
    expect(result.index.linked).toBe(2);
  }, 40_000);

  // BMO-161 post (sabotage U4, U6, U13): a save's comment on its own line; a top-level file renamed,
  // never moved; a move whose name is taken goes to <stem>_cpg161m.
  it('A: the save comment starts a line; top.py only renamed; pkg/c.py moves to c_cpg161m.py', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg161-run-'));
    roots.push(root);
    await mkdir(join(root, '.git'));
    await writeFile(join(root, 'top.py'), 'def t():\n    pass');
    await writeFile(join(root, 'c.py'), C_PY);
    await mkdir(join(root, 'pkg'));
    await writeFile(join(root, 'pkg', 'c.py'), C_PY);
    const base = options(root, 'A', false);
    const result = await runConfig(
      {
        ...base,
        samples: {
          saves: [row('top.py', 0, 0)],
          cascade: [],
          renames: [row('top.py', 0, 0), row('pkg/c.py', 0, 0)],
        },
      },
      io([]),
    );
    expect(await readFile(join(root, 'top.py'), 'utf8')).toBe(
      'def t():\n    pass\n# cpg161 save 1\n',
    );
    expect(result.renames.map((r) => [r.from, r.to, r.move, r.phase])).toEqual([
      ['top.py', 'top_cpg161.py', 'rename', 'away'],
      ['top_cpg161.py', 'top.py', 'rename', 'back'],
      ['pkg/c.py', 'pkg/c_cpg161.py', 'rename', 'away'],
      ['pkg/c_cpg161.py', 'pkg/c.py', 'rename', 'back'],
      ['pkg/c.py', 'c_cpg161m.py', 'move', 'away'],
      ['c_cpg161m.py', 'pkg/c.py', 'move', 'back'],
    ]);
  }, 40_000);

  // BMO-161 post (sabotage U16): the index's timed-out sites are the index link timings' sum.
  it('B: the index timed-out sites are summed from the link timings', async () => {
    const made: FakeLink[] = [];
    const timedIo: RunIo = {
      ...io(made),
      makeChecker: () => {
        const link = fakeLink({ answer: KGO, timedOut: { 'b.py': 2 } });
        made.push(link);
        return link;
      },
    };
    const result = await runConfig(options(await tree(), 'B', true), timedIo);
    expect(made).toHaveLength(1);
    expect(result.index.timedOutSites).toBe(2);
  }, 40_000);
});
