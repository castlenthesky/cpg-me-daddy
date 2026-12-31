// engine.verify, from BMO-80's acceptance list, C-CLI (CheckResult, VerifyReport, I-21, Q9), the
// shared verify_check_ids / verify_check_states enums (05-contracts.yaml) and 08-verification.md §3.
// Workspaces are temp trees; planted graphs are hand-built payloads; revision ids are an
// independent sha256 of the bytes.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  isWorkspacePath,
  makeNodeId,
  NODE_LABELS,
  type GraphNode,
  type GraphPayload,
  type NodeLabel,
  type WorkspacePath,
} from '@cpg/model';
import { createParseService } from '@cpg/parse';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it } from 'vitest';
import type { EngineDeps, EngineSink } from './engine';
import { createEngine } from './engine';
import type {
  CheckResult,
  CheckState,
  ConsumerSwitches,
  CpgEngine,
  StoreTarget,
  VerifyCheckId,
  VerifyConfig,
  VerifyReport,
} from './port';
import type { ResolveSummary } from './resolve-pass';
import {
  identityInvariants,
  resolutionHealth,
  revisionReconciliation,
  worstState,
  type IdentityGraph,
  type CheckerRecord,
  type ResolveRecord,
} from './verify';
import { verifyDiskCases } from '../test/support/verify-cases';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
/** The CLI's switches: memory only, no renderer (owner decision 5a builds the sinks from these). */
const HEADLESS: ConsumerSwitches = { inspect: false, store: 'memory', vscode: false };
/** An engine whose built-in memory store is `memory` (a test plants graphs in it). */
const engineOn = (memory: MemoryStore, sinks: readonly EngineSink[] = []): CpgEngine =>
  createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory, sinks });
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function put(root: string, spec: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, contents] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, contents);
  }
}

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-verify-'));
  roots.push(root);
  await put(root, spec);
  return root;
}

// Admitted: a.ts, notes.txt (no language, still a FILE), src/b.py, src/deep/c.ts. Excluded by
// default: node_modules/**. So 4 FILE nodes and 3 DIRECTORY nodes ('.', 'src', 'src/deep').
const FILES = {
  'a.ts': 'export const a = 1;\n',
  'notes.txt': 'notes\n',
  'src/b.py': 'b = 2\n',
  'src/deep/c.ts': 'export const c = 3;\n',
  'node_modules/x/index.js': 'module.exports = 1;\n',
};

async function indexInto(
  engine: CpgEngine,
  root: string,
  config: Omit<VerifyConfig, 'root'> = {},
): Promise<void> {
  const session = await engine.connect(TARGET, { readOnly: false });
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

async function verify(
  engine: CpgEngine,
  root: string,
  config: Omit<VerifyConfig, 'root'> = {},
): Promise<VerifyReport> {
  const session = await engine.connect(TARGET, { readOnly: true });
  try {
    return await engine.verify(session, { root, ...config }, null);
  } finally {
    await session.close();
  }
}

/** A real index of `files`, then the engine (same MemoryStore) to verify with. */
async function indexed(files: Readonly<Record<string, string>> = FILES, id = 'memory') {
  const root = await tree(files);
  const memory = createMemoryStore({ id });
  const engine = engineOn(memory);
  await indexInto(engine, root);
  return { root, memory, engine };
}

function check(report: VerifyReport, id: VerifyCheckId): CheckResult {
  const found = report.checks.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no ${id} in the report`);
  return found;
}
const states = (report: VerifyReport): Record<string, CheckState> =>
  Object.fromEntries(report.checks.map((c) => [c.id, c.state]));

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const dir = (path: string): GraphNode => ({
  id: makeNodeId({ form: 'directory', path: wp(path) }),
  type: 'DIRECTORY',
  name: path,
  data: { path, name: path, status: 'ready' },
});
const file = (path: string, text: string): GraphNode => ({
  id: makeNodeId({ form: 'file', path: wp(path) }),
  type: 'FILE',
  name: path,
  data: { path, name: path, revision_id: sha256(text) },
});

const moduleNode = (id: string): GraphNode => ({ id, type: 'MODULE', data: {} });
/** A code-tier node owned by `owner`, carrying the revision it was derived from. */
const owned = (owner: string, id: string, revision_id: string): GraphNode => ({
  id,
  type: 'MODULE',
  data: { file: owner, revision_id },
});

/** A hand-built graph planted in a MemoryStore as a snapshot at `seq`. */
async function planted(files: Readonly<Record<string, string>>, nodes: GraphNode[], seq = 4) {
  const root = await tree(files);
  const memory = createMemoryStore();
  await memory.onSnapshot({ seq, nodes, edges: [] }, { seq, cause: 'initial' });
  const engine = engineOn(memory);
  return { root, engine };
}

describe('worstState: fail > stale > unavailable > pass', () => {
  const ORDER: readonly CheckState[] = ['pass', 'unavailable', 'stale', 'fail'];

  it('no states is pass; one state is itself', () => {
    expect(worstState([])).toBe('pass');
    for (const s of ORDER) expect(worstState([s])).toBe(s);
  });

  it('every pair, either order, gives the higher-ranked state', () => {
    for (const [i, a] of ORDER.entries())
      for (const [j, b] of ORDER.entries()) {
        const want = ORDER[Math.max(i, j)];
        expect([worstState([a, b]), worstState([b, a])]).toEqual([want, want]);
      }
  });

  it.each([
    [['pass', 'unavailable', 'pass'], 'unavailable'],
    [['unavailable', 'pass', 'stale', 'pass'], 'stale'],
    [['pass', 'stale', 'unavailable', 'fail', 'pass'], 'fail'],
  ] as const)('%j -> %s', (input, want) => {
    expect(worstState(input)).toBe(want);
  });
});

// The disk-driven cases (fresh index, --strict, headless, filesystem-reconciliation, a file edited)
// live in test/support/verify-cases.ts since sprint 81 (controller decision 198c), shared with
// FalkorDB; here they run on the built-in memory store, expected values unchanged.
verifyDiskCases('the memory store', {
  engine: async () => engineOn(createMemoryStore({ id: 'mem-a' })),
  consumers: ['mem-a'],
  target: TARGET,
});

describe('VerifyReport (I-21)', () => {
  it("the engine's own memory store: verify reads what index wrote, with no store passed in", async () => {
    const root = await tree(FILES);
    const engine = createEngine({ version: '0', consumers: HEADLESS });
    await indexInto(engine, root);
    const report = await verify(engine, root);
    expect(check(report, 'filesystem-reconciliation')).toMatchObject({
      state: 'pass',
      observed: 4,
      expected: 4,
    });
    expect(report.consumers).toEqual(['memory']);
  });

  it("a fresh engine has a fresh store: another engine's index is not seen", async () => {
    const root = await tree(FILES);
    await indexInto(createEngine({ version: '0', consumers: HEADLESS }), root);
    const report = await verify(createEngine({ version: '0', consumers: HEADLESS }), root);
    expect(check(report, 'filesystem-reconciliation')).toMatchObject({
      state: 'fail',
      observed: 0,
      expected: 4,
    });
  });

  it('asOfSeq is read once, before any store read, even while a writer moves the seq', async () => {
    const ws = { 'a.ts': 'export const a = 1;\n' };
    const nodes = [dir('.'), file('a.ts', ws['a.ts'])];
    const root = await tree(ws);
    const memory = createMemoryStore();
    await memory.onSnapshot({ seq: 4, nodes, edges: [] }, { seq: 4, cause: 'initial' });
    const calls: string[] = [];
    let seq = 4;
    // A concurrent writer: every store read lands one more snapshot of the same graph.
    async function moved(name: string): Promise<void> {
      calls.push(name);
      seq += 1;
      await memory.onSnapshot({ seq, nodes, edges: [] }, { seq, cause: 'catch-up' });
    }
    const sink: MemoryStore = {
      ...memory,
      async readShared() {
        calls.push('readShared');
        return memory.readShared();
      },
      async fileStates() {
        await moved('fileStates');
        return memory.fileStates();
      },
      async nodeKeys(label) {
        await moved('nodeKeys');
        return memory.nodeKeys(label);
      },
      async staleNodes() {
        await moved('staleNodes');
        return memory.staleNodes();
      },
    };
    const report = await verify(engineOn(sink), root);
    // Every store read moves the seq, so 4 on every check means one read before any of them.
    for (const c of report.checks) expect(c.asOfSeq).toBe(4);
    expect(calls[0]).toBe('readShared');
    expect(calls).toContain('staleNodes');
  });
});

describe('id-uniqueness via store.nodeKeys', () => {
  const ws = { 'a.ts': 'export const a = 1;\n', 'src/b.py': 'b = 2\n' };

  it('a planted duplicate id fails id-uniqueness alone, localised to the duplicate', async () => {
    const nodes = [
      dir('.'),
      dir('src'),
      file('a.ts', ws['a.ts']),
      file('src/b.py', ws['src/b.py']),
      file('src/b.py', ws['src/b.py']),
    ];
    const { root, engine } = await planted(ws, nodes, 4);
    const report = await verify(engine, root);
    expect(check(report, 'id-uniqueness')).toMatchObject({
      state: 'fail',
      observed: 5,
      expected: 4,
      localisedTo: ['src/b.py'],
    });
    expect(check(report, 'filesystem-reconciliation')).toMatchObject({
      state: 'pass',
      observed: 2,
      expected: 2,
    });
    expect(check(report, 'revision-reconciliation').state).toBe('pass');
    expect(report.state).toBe('fail');
    for (const c of report.checks) expect(c.asOfSeq).toBe(4);
  });

  it('every schema label is read through nodeKeys; each duplicated key is listed once, in code-unit order; keys of different labels never collide', async () => {
    const meta: GraphNode = { id: 'meta', type: 'META_DATA', data: {} };
    const nodes = [
      dir('.'),
      dir('src'),
      file('a.ts', ws['a.ts']),
      file('a.ts', ws['a.ts']),
      file('a.ts', ws['a.ts']),
      file('src/b.py', ws['src/b.py']),
      moduleNode('Zm'),
      moduleNode('Zm'),
      // the string 'src' is also DIRECTORY src's key, but its id is dir:src: not a duplicate
      moduleNode('src'),
      // META_DATA is the last schema label
      meta,
      meta,
    ];
    const root = await tree(ws);
    const memory = createMemoryStore();
    await memory.onSnapshot({ seq: 0, nodes, edges: [] }, { seq: 0, cause: 'initial' });
    const labels: NodeLabel[] = [];
    const sink: MemoryStore = {
      ...memory,
      nodeKeys(label) {
        labels.push(label);
        return memory.nodeKeys(label);
      },
    };
    const report = await verify(engineOn(sink), root);
    // Keys: DIRECTORY 2 (2 distinct), FILE 4 (2), MODULE 3 (2), META_DATA 2 (1).
    expect(check(report, 'id-uniqueness')).toMatchObject({
      state: 'fail',
      observed: 11,
      expected: 7,
      localisedTo: ['Zm', 'a.ts', 'meta'],
    });
    expect(new Set(labels)).toEqual(new Set(NODE_LABELS.map((l) => l.label)));
  });
});

describe('revision-reconciliation via store.staleNodes() and sha256 on disk', () => {
  it('a :CPG node whose revision_id differs from its FILE (staleNodes) fails alone, localised to its file', async () => {
    const ws = { 'a.ts': 'export const a = 1;\n' };
    const nodes = [
      dir('.'),
      file('a.ts', ws['a.ts']),
      owned('a.ts', 'mod:a1', 'an-older-revision'),
      owned('a.ts', 'mod:a2', sha256(ws['a.ts'])),
    ];
    const { root, engine } = await planted(ws, nodes);
    expect(check(await verify(engine, root), 'revision-reconciliation')).toMatchObject({
      state: 'fail',
      observed: 1,
      expected: 0,
      localisedTo: ['a.ts'],
    });
  });

  it('both sources together: every mismatch counts, each file is listed once, in code-unit order', async () => {
    const ws = { 'a.ts': 'export const a = 1;\n', 'B.ts': 'export const B = 2;\n', 'c.ts': 'c\n' };
    const nodes = [
      dir('.'),
      file('a.ts', ws['a.ts']),
      // B.ts and c.ts were indexed from older bytes
      file('B.ts', 'export const B = 1;\n'),
      file('c.ts', 'old c\n'),
      // stale against their FILE; by id, c.ts's row comes before a.ts's
      owned('c.ts', 'mod:1', 'an-older-revision'),
      owned('a.ts', 'mod:2', 'an-older-revision'),
    ];
    const { root, engine } = await planted(ws, nodes);
    expect(check(await verify(engine, root), 'revision-reconciliation')).toMatchObject({
      state: 'fail',
      observed: 4,
      expected: 0,
      localisedTo: ['B.ts', 'a.ts', 'c.ts'],
    });
  });
});

describe('verify is a read', () => {
  it('writes nothing, so a failing graph still fails the second time', async () => {
    const root = await tree(FILES);
    const memory = createMemoryStore();
    const writes: string[] = [];
    const sink: MemoryStore = {
      ...memory,
      write(op) {
        writes.push(op.kind);
        return memory.write(op);
      },
      onDelta(delta, meta) {
        writes.push('delta');
        return memory.onDelta(delta, meta);
      },
      onSnapshot(payload, meta) {
        writes.push('snapshot');
        return memory.onSnapshot(payload, meta);
      },
    };
    const engine = engineOn(sink);
    await indexInto(engine, root);
    writes.length = 0;
    await put(root, { 'a.ts': 'export const a = 2;\n' });

    const first = await verify(engine, root);
    const second = await verify(engine, root);
    expect(check(first, 'revision-reconciliation').state).toBe('fail');
    expect(check(second, 'revision-reconciliation').state).toBe('fail');
    expect(writes).toEqual([]);
  });

  it('a non-null expected IndexReport is a SEAT until its first caller (C-CLI Q9)', async () => {
    const { root, engine } = await indexed();
    const session = await engine.connect(TARGET, { readOnly: true });
    const expected = await engine.index(
      { config: { root }, session: null, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    await expect(engine.verify(session, { root }, expected)).rejects.toThrow(/SEAT.*expected/);
    await session.close();
  });

  it('a host sink is not read: verify reads the built-in store, and lists only it', async () => {
    const root = await tree(FILES);
    const host = createMemoryStore({ id: 'host' });
    const engine = engineOn(createMemoryStore({ id: 'built-in' }), [host]);
    await indexInto(engine, root);
    // A duplicated id planted in the host sink alone: the built-in store still holds one of each.
    const nodes = [dir('.'), file('a.ts', FILES['a.ts']), moduleNode('m'), moduleNode('m')];
    await host.onSnapshot({ seq: 9, nodes, edges: [] }, { seq: 9, cause: 'initial' });
    const report = await verify(engine, root);
    expect(check(report, 'id-uniqueness').state).toBe('pass');
    expect(check(report, 'filesystem-reconciliation').state).toBe('pass');
    expect(report.consumers).toEqual(['built-in']);
  });
});

// ── U6c.2a (BMO-50): the two checks over resolved edges, as pure functions ──
// identity-invariants: 08-verification §3.1 (C2) and BMO-50 line 1 ("targets EXIST"); the recorded
// non-resolved statuses are C-RESOLVE's resolution_status minus `resolved`; VIRTUAL_ROOT_ID is C-EXT's.

type Edge = IdentityGraph['edges'][number];
const node = (id: string, type = 'SYMBOL') => ({ id, type });
const edge = (type: string, source: string, target: string, status?: string): Edge => ({
  type,
  source,
  target,
  ...(status !== undefined ? { data: { status } } : {}),
});
const defines = (target: string): Edge => edge('DEFINES', 'file:d.py:METHOD:f', target);
const S = 'sym:S';
const graphOf = (
  edges: readonly Edge[],
  nodes = [node(S), node('file:a.py:CALL:$root:0', 'CALL')],
) => ({
  nodes,
  edges,
});
const offence = (localisedTo: readonly string[], m: number, u: number, r: number) => ({
  id: 'identity-invariants',
  state: 'fail',
  observed: m + u + r,
  expected: 0,
  localisedTo,
  detail: `${m} missing ${m === 1 ? 'target' : 'targets'}, ${u} undefined ${u === 1 ? 'target' : 'targets'}, ${r} virtual root ${r === 1 ? 'id' : 'ids'}`,
  asOfSeq: 7,
});
const clean = {
  id: 'identity-invariants',
  state: 'pass',
  observed: 0,
  expected: 0,
  localisedTo: [],
  asOfSeq: 7,
};
const SRC = 'file:a.py:CALL:$root:0';
function wpath(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

describe('identityInvariants (U6c.2a; C2, CS-11)', () => {
  it.each([
    // Schema version 15 (ND-17): the three package edges must reach a stored PACKAGE.
    [
      'a CALLS into a PACKAGE node, not a SYMBOL (missing)',
      graphOf([edge('CALLS', SRC, 'pkg:npm/yaml', 'external')], [node('pkg:npm/yaml', 'PACKAGE')]),
      offence([SRC], 1, 0, 0),
    ],
    [
      'a missing REQUIRES target and a missing CALLS target share the count',
      graphOf([edge('REQUIRES', 'c', 'pkg:npm/gone'), edge('CALLS', SRC, 'sym:gone')]),
      offence(['c', SRC], 2, 0, 0),
    ],
    ...(['DECLARES_PACKAGE', 'REQUIRES', 'IMPORTS_PACKAGE'] as const).flatMap((type) => [
      [
        `${type} into a stored PACKAGE`,
        graphOf([edge(type, SRC, 'pkg:npm/yaml')], [node(S), node('pkg:npm/yaml', 'PACKAGE')]),
        clean,
      ] as const,
      [
        `${type} whose target is no PACKAGE (missing)`,
        graphOf([edge(type, SRC, 'pkg:npm/yaml')]),
        offence([SRC], 1, 0, 0),
      ] as const,
      [
        `${type} into a SYMBOL, not a PACKAGE (missing)`,
        graphOf([edge(type, SRC, S)]),
        offence([SRC], 1, 0, 0),
      ] as const,
    ]),
    [
      'a resolved CALLS into a SYMBOL some file DEFINES',
      graphOf([edge('CALLS', SRC, S, 'resolved'), defines(S)]),
      clean,
    ],
    [
      'a resolved IMPORTS into a SYMBOL some file DEFINES',
      graphOf([edge('IMPORTS', SRC, S, 'resolved'), defines(S)]),
      clean,
    ],
    [
      'a resolved CALLS into a SYMBOL nothing DEFINES',
      graphOf([edge('CALLS', SRC, S, 'resolved')]),
      offence([SRC], 0, 1, 0),
    ],
    [
      'BMO-204: a LOADS into a module SYMBOL its MODULE DEFINES',
      graphOf([edge('LOADS', SRC, S), defines(S)]),
      clean,
    ],
    [
      'BMO-204: a LOADS into a SYMBOL nothing DEFINES (the loaded file deleted, its importers not rewritten)',
      graphOf([edge('LOADS', SRC, S)]),
      offence([SRC], 0, 1, 0),
    ],
    [
      'BMO-204: a LOADS whose target is no SYMBOL node (missing), status or not',
      graphOf([edge('LOADS', SRC, 'sym:gone'), edge('LOADS', 'c', 'sym:gone2', 'external')]),
      // localisedTo is in code-unit order: 'c' before 'file:'.
      offence(['c', SRC], 2, 0, 0),
    ],
    [
      'BMO-204: a LOADS with a recorded non-resolved status still needs the definer (LOADS has no status)',
      graphOf([edge('LOADS', SRC, S, 'external')]),
      offence([SRC], 0, 1, 0),
    ],
    // Loop 13 decision 596: a use of a function has a status and a target, as a call has.
    [
      'a REFERENCES into a SYMBOL nothing DEFINES: resolved, or with no status; not an ambiguous one',
      graphOf([
        edge('REFERENCES', SRC, S, 'resolved'),
        edge('REFERENCES', 'c', S),
        edge('REFERENCES', 'd', S, 'ambiguous'),
      ]),
      offence(['c', SRC], 0, 2, 0),
    ],
    [
      'a REFERENCES whose target is no SYMBOL node, whatever its status; not one into a defined SYMBOL',
      graphOf([
        edge('REFERENCES', SRC, 'sym:gone', 'resolved'),
        edge('REFERENCES', 'c', 'sym:gone', 'ambiguous'),
        edge('REFERENCES', 'd', S, 'resolved'),
        defines(S),
      ]),
      offence(['c', SRC], 2, 0, 0),
    ],
    [
      'a resolved IMPORTS into a SYMBOL nothing DEFINES',
      graphOf([edge('IMPORTS', SRC, S, 'resolved')]),
      offence([SRC], 0, 1, 0),
    ],
    [
      'an external CALLS into an undefined SYMBOL (a builtin)',
      graphOf([edge('CALLS', SRC, S, 'external')]),
      clean,
    ],
    [
      'an ambiguous IMPORTS into an undefined SYMBOL',
      graphOf([edge('IMPORTS', SRC, S, 'ambiguous')]),
      clean,
    ],
    [
      'an unresolved CALLS into an undefined SYMBOL',
      graphOf([edge('CALLS', SRC, S, 'unresolved')]),
      clean,
    ],
    [
      'a dynamic CALLS into an undefined SYMBOL',
      graphOf([edge('CALLS', SRC, S, 'dynamic')]),
      clean,
    ],
    [
      'a CALLS with no status into an undefined SYMBOL',
      graphOf([edge('CALLS', SRC, S)]),
      offence([SRC], 0, 1, 0),
    ],
    [
      'a CALLS whose status is not in the vocabulary',
      graphOf([edge('CALLS', SRC, S, 'bogus')]),
      offence([SRC], 0, 1, 0),
    ],
    [
      'an external CALLS to no node at all',
      graphOf([edge('CALLS', SRC, 'sym:gone', 'external')]),
      offence([SRC], 1, 0, 0),
    ],
    [
      'a resolved CALLS to no node: missing, not also undefined',
      graphOf([edge('CALLS', SRC, 'sym:gone', 'resolved')]),
      offence([SRC], 1, 0, 0),
    ],
    [
      'a CALLS to a node that is not a SYMBOL, DEFINES or not',
      graphOf(
        [edge('CALLS', SRC, 'file:a.py:METHOD:f', 'resolved'), defines('file:a.py:METHOD:f')],
        [node('file:a.py:METHOD:f', 'METHOD')],
      ),
      offence([SRC], 1, 0, 0),
    ],
    [
      'the virtual root id on a node',
      graphOf([], [node('__root__', 'DIRECTORY')]),
      offence(['__root__'], 0, 0, 1),
    ],
    [
      'INHERITS_FROM and DECLARES are not read',
      graphOf([edge('INHERITS_FROM', SRC, S), edge('DECLARES', SRC, 'sym:gone')]),
      clean,
    ],
    ['nothing at all', graphOf([], []), clean],
  ] as const)('%s', (_name, graph, want) => {
    expect(identityInvariants(graph, 7)).toStrictEqual(want);
  });

  it('every offence counts; localisedTo is distinct and in code-unit order', () => {
    const graph = graphOf(
      [
        edge('CALLS', 'c', 'sym:T', 'resolved'),
        edge('IMPORTS', 'c', 'sym:U', 'resolved'),
        edge('CALLS', 'b', 'sym:gone', 'resolved'),
        edge('CALLS', 'B', 'sym:T'),
        edge('CALLS', 'a', S, 'resolved'),
        defines(S),
      ],
      [node(S), node('sym:T'), node('sym:U'), node('__root__', 'MODULE')],
    );
    expect(identityInvariants(graph, 7)).toStrictEqual(
      offence(['B', '__root__', 'b', 'c'], 1, 3, 1),
    );
  });
});

// resolution-health: 08-verification §3.1 (CS-5) and BMO-50 line 2: fail on a degraded batch or
// backend, stale when the report's seq lags, per-kind unresolved rates over separate denominators
// (C-RESOLVE INV-21). Distinct counts everywhere, so no swapped field can give the same text.
const summary = (
  over: Partial<ResolveSummary['report']> = {},
  rest: Partial<ResolveSummary> = {},
): ResolveSummary => ({
  report: {
    // Review r2-7: receiver-type has sites too, so no kind can be left out unseen.
    siteCount: {
      call: 7,
      import: 3,
      receiver: 5,
      'receiver-type': 6,
      base: 2,
      reference: 8,
      type: 4,
    },
    statusCount: {
      call: { unresolved: 4, resolved: 2, external: 1 },
      import: { unresolved: 1, resolved: 2 },
      receiver: { unresolved: 5 },
      'receiver-type': { unresolved: 6 },
      base: { dynamic: 1, ambiguous: 1 },
      reference: { resolved: 5, external: 1, unresolved: 2 },
      type: { resolved: 3, unresolved: 1 },
    },
    reasonCount: { 'no-definition': 4 },
    byResolver: { 'python-path': 17 },
    unresolvedRate: {
      call: 4 / 7,
      import: 1 / 3,
      receiver: 1,
      'receiver-type': 1,
      base: 0,
      reference: 1 / 4,
      type: 1 / 4,
    },
    degradedBatches: 0,
    backendRestarts: 5,
    edgeCount: 6,
    droppedNoSymbol: 4,
    ...over,
  },
  edgeCounts: { CALLS: 3, IMPORTS: 2, INHERITS_FROM: 1 },
  backend: 'ready',
  degradedFiles: [],
  timedOutSites: 0,
  ...rest,
});
const KINDS =
  'call 7 sites, unresolved 57.1% (resolved 2, external 1, unresolved 4); import 3 sites, unresolved 33.3% (resolved 2, unresolved 1); receiver 5 sites, unresolved 100.0% (unresolved 5); receiver-type 6 sites, unresolved 100.0% (unresolved 6); base 2 sites, unresolved 0.0% (ambiguous 1, dynamic 1); reference 8 sites, unresolved 25.0% (resolved 5, external 1, unresolved 2); type 4 sites, unresolved 25.0% (resolved 3, unresolved 1)';
// Sprint 91a (controller decision 301, C4 point 2): the body names the timed-out sites beside the
// degraded batches.
const body = (degraded: number, backend = 'ready', timedOut = 0) =>
  `${KINDS}; edges CALLS 3, IMPORTS 2, INHERITS_FROM 1; droppedNoSymbol 4; degradedBatches ${String(degraded)}, timedOutSites ${String(timedOut)}; backend ${backend}, restarts 5`;
const ran = (s: ResolveSummary, throughSeq = 6, checker?: CheckerRecord): ResolveRecord => ({
  kind: 'resolved',
  summary: s,
  throughSeq,
  ...(checker === undefined ? {} : { checker }),
});
const health = (
  state: string,
  observed: number,
  localisedTo: readonly string[],
  detail: string,
) => ({
  id: 'resolution-health',
  state,
  observed,
  expected: 0,
  localisedTo,
  detail,
  asOfSeq: 9,
});

describe('resolutionHealth (U6c.2a; CS-5, INV-21, INV-25)', () => {
  it('no pass on this store: unavailable', () => {
    expect(resolutionHealth(undefined, 3, 9)).toStrictEqual(
      health('unavailable', 0, [], 'no resolve pass has run on this store'),
    );
  });

  it('a pass that failed: fail with its message, never stale', () => {
    expect(
      resolutionHealth({ kind: 'failed', message: 'open broke', throughSeq: 2 }, 8, 9),
    ).toStrictEqual(health('fail', 0, [], 'the resolve pass failed: open broke'));
  });

  it('a healthy current pass: pass, each kind over its own sites, statuses in vocabulary order', () => {
    expect(resolutionHealth(ran(summary()), 6, 9)).toStrictEqual(health('pass', 0, [], body(0)));
  });

  it('degraded batches: fail, observed their count, localised to their files', () => {
    const s = summary({ degradedBatches: 2 }, { degradedFiles: [wpath('a.py'), wpath('b.py')] });
    expect(resolutionHealth(ran(s), 6, 9)).toStrictEqual(
      health('fail', 2, ['a.py', 'b.py'], body(2)),
    );
  });

  it('a degraded backend with no degraded batch: fail', () => {
    const s = summary({}, { backend: 'degraded' });
    expect(resolutionHealth(ran(s), 6, 9)).toStrictEqual(
      health('fail', 0, [], body(0, 'degraded')),
    );
  });

  // Loop 13 decision 562c: a file that failed alone fails the check and is named, with why.
  it('files that failed alone: fail, each counted and named beside the degraded ones, never stale', () => {
    const failedFiles = [
      { path: 'c.py', message: 'c broke' },
      { path: 'a.py', message: 'a broke' },
    ];
    const said = '2 file(s) failed to resolve (c.py: c broke; a.py: a broke); ';
    const having = (
      s: ResolveSummary,
      throughSeq: number,
      failed = failedFiles,
    ): ResolveRecord => ({
      kind: 'resolved',
      summary: s,
      throughSeq,
      failedFiles: failed,
    });
    expect(resolutionHealth(having(summary(), 4), 6, 9, ['a.py', 'c.py', 'd.py'])).toStrictEqual(
      health('fail', 2, ['a.py', 'c.py'], `${said}${body(0)}`),
    );
    const s = summary({ degradedBatches: 1 }, { degradedFiles: [wpath('b.py')] });
    expect(resolutionHealth(having(s, 6), 6, 9)).toStrictEqual(
      health('fail', 3, ['a.py', 'b.py', 'c.py'], `${said}${body(1)}`),
    );
    expect(resolutionHealth(having(summary(), 6, []), 6, 9).state).toBe('pass');
  });

  it('a later code-tier write than the pass: stale, saying both seqs', () => {
    expect(resolutionHealth(ran(summary(), 4), 6, 9)).toStrictEqual(
      health(
        'stale',
        0,
        [],
        `resolve pass through write seq 4 lags the store's write seq 6; ${body(0)}`,
      ),
    );
  });

  it('a store at or behind the pass is not stale', () => {
    expect(resolutionHealth(ran(summary(), 6), 6, 9).state).toBe('pass');
    expect(resolutionHealth(ran(summary(), 3), -1, 9).state).toBe('pass');
  });

  it('degraded and lagging: fail, not stale', () => {
    const s = summary({ degradedBatches: 1 }, { degradedFiles: [wpath('a.py')] });
    expect(resolutionHealth(ran(s, 1), 6, 9)).toStrictEqual(health('fail', 1, ['a.py'], body(1)));
  });

  // Decision 264 (sprint 89b, review B5): FILEs a watch marked stale make the check stale whatever
  // the seqs say, localised to them; a degraded pass still fails.
  it('stale FILEs: stale, localised to them in code-unit order, before the seq comparison', () => {
    expect(resolutionHealth(ran(summary(), 6), 6, 9, ['src/b.py', 'src/a.py'])).toStrictEqual(
      health(
        'stale',
        0,
        ['src/a.py', 'src/b.py'],
        `2 file(s) stale until the drain resolves them; ${body(0)}`,
      ),
    );
    expect(resolutionHealth(ran(summary(), 4), 6, 9, ['a.py']).detail).toBe(
      `1 file(s) stale until the drain resolves them; ${body(0)}`,
    );
    expect(resolutionHealth(ran(summary(), 6), 6, 9, []).state).toBe('pass');
  });

  it('degraded with stale FILEs: fail, not stale', () => {
    const s = summary({ degradedBatches: 1 }, { degradedFiles: [wpath('a.py')] });
    expect(resolutionHealth(ran(s), 6, 9, ['b.py'])).toStrictEqual(
      health('fail', 1, ['a.py'], body(1)),
    );
  });

  it('no kind has sites: the body says so', () => {
    const none = summary({
      siteCount: {
        call: 0,
        import: 0,
        receiver: 0,
        'receiver-type': 0,
        base: 0,
        reference: 0,
        type: 0,
      },
      statusCount: {
        call: {},
        import: {},
        receiver: {},
        'receiver-type': {},
        base: {},
        reference: {},
        type: {},
      },
      unresolvedRate: {},
    });
    expect(resolutionHealth(ran(none), 6, 9).detail).toBe(
      'no ref sites; edges CALLS 3, IMPORTS 2, INHERITS_FROM 1; droppedNoSymbol 4; degradedBatches 0, timedOutSites 0; backend ready, restarts 5',
    );
  });

  // Sprint 91a (controller decision 301, C4 point 2): never a silent partial.
  it('timed-out sites are named; with degraded batches the check fails', () => {
    const s = summary(
      { degradedBatches: 2 },
      { degradedFiles: [wpath('a.py'), wpath('b.py')], timedOutSites: 7 },
    );
    expect(resolutionHealth(ran(s), 6, 9)).toStrictEqual(
      health('fail', 2, ['a.py', 'b.py'], body(2, 'ready', 7)),
    );
  });

  // Round two (review B11): the fail rule is unchanged (C4: "fails as it does now"); timed-out sites
  // in batches not flagged degraded are named in the detail, never hidden.
  it('timed-out sites with no degraded batch: the state as before, the count named', () => {
    const s = summary({}, { timedOutSites: 2 });
    expect(resolutionHealth(ran(s), 6, 9)).toStrictEqual(
      health('pass', 0, [], body(0, 'ready', 2)),
    );
  });

  // Sprint 91a (controller decision 301, C4 point 1): the checker's state ends the body, and with
  // it on, the files whose answers a pass without the checker gave, so fewer edges never read as a
  // code change.
  describe('the checker part (sprint 91a)', () => {
    it('off, or no checker record: the body is unchanged', () => {
      expect(resolutionHealth(ran(summary(), 6, { state: 'off' }), 6, 9)).toStrictEqual(
        health('pass', 0, [], body(0)),
      );
    });

    it('unavailable: named with its reason, and not a failure', () => {
      const unavailable: CheckerRecord = {
        state: 'unavailable',
        reason: 'no ty on PATH',
      };
      expect(resolutionHealth(ran(summary(), 6, unavailable), 6, 9)).toStrictEqual(
        health('pass', 0, [], `${body(0)}; checker ty unavailable: no ty on PATH`),
      );
    });

    it('on, every file holding checker answers', () => {
      expect(
        resolutionHealth(ran(summary(), 6, { state: 'on', withoutChecker: [] }), 6, 9),
      ).toStrictEqual(health('pass', 0, [], `${body(0)}; checker ty on`));
    });

    it('on, with files a pass without it resolved: counted and named in code-unit order', () => {
      const on: CheckerRecord = { state: 'on', withoutChecker: ['src/b.py', 'src/B.py', 'a.py'] };
      expect(resolutionHealth(ran(summary(), 6, on), 6, 9)).toStrictEqual(
        health(
          'pass',
          0,
          [],
          `3 file(s) hold no answers of the checker ty: a.py, src/B.py, src/b.py; ${body(0)}; checker ty on`,
        ),
      );
    });

    it('more than 20 files: the count is of all, the first 20 are listed (loop 15 decision 773)', () => {
      const all = Array.from({ length: 21 }, (_, i) => `f${String(i).padStart(2, '0')}.py`);
      const first = all.slice(0, 20);
      const details = [all.toReversed(), first].map(
        (withoutChecker) =>
          resolutionHealth(ran(summary(), 6, { state: 'on', withoutChecker }), 6, 9).detail,
      );
      expect(details).toEqual([
        `21 file(s) hold no answers of the checker ty: ${first.join(', ')}, ...; ${body(0)}; checker ty on`,
        `20 file(s) hold no answers of the checker ty: ${first.join(', ')}; ${body(0)}; checker ty on`,
      ]);
    });

    it('the checker part is part of the body in the stale and fail details too', () => {
      const on: CheckerRecord = { state: 'on', withoutChecker: ['a.py'] };
      const named = '1 file(s) hold no answers of the checker ty: a.py; ';
      const part = '; checker ty on';
      expect(resolutionHealth(ran(summary(), 4, on), 6, 9).detail).toBe(
        `resolve pass through write seq 4 lags the store's write seq 6; ${named}${body(0)}${part}`,
      );
      expect(resolutionHealth(ran(summary(), 6, on), 6, 9, ['a.py']).detail).toBe(
        `1 file(s) stale until the drain resolves them; ${named}${body(0)}${part}`,
      );
      const degraded = summary(
        { degradedBatches: 1 },
        { degradedFiles: [wpath('a.py')], timedOutSites: 3 },
      );
      expect(resolutionHealth(ran(degraded, 6, on), 6, 9)).toStrictEqual(
        health('fail', 1, ['a.py'], `${named}${body(1, 'ready', 3)}${part}`),
      );
    });
  });
});

// BMO-153 part 2 (controller decision 169): verify reads the store's graph without readAll's copy
// (MemoryStore.readShared) and changes nothing of it. Expected: the report the copying read gives
// (decision 169: no verify result changes), and the store as it was before verify.
const withoutDuration = ({ durationMs: _durationMs, ...rest }: VerifyReport): object => rest;

describe('verify takes the graph without a copy (decision 169)', () => {
  it('gives the same report when readAll throws, and leaves the store as it was', async () => {
    const root = await tree(FILES);
    const caller = 'file:a.py:CALL:$root:0';
    const held: GraphPayload = {
      seq: 5,
      nodes: [
        dir('.'),
        file('a.ts', FILES['a.ts']),
        owned('a.ts', 'file:a.ts:MODULE:$root', 'stale'),
        { id: S, type: 'SYMBOL' },
        { id: caller, type: 'CALL' },
      ],
      edges: [{ source: caller, target: S, type: 'CALLS' }],
    };
    const copying = createMemoryStore();
    const sharing = createMemoryStore();
    await copying.onSnapshot(structuredClone(held), { seq: 5, cause: 'initial' });
    await sharing.onSnapshot(structuredClone(held), { seq: 5, cause: 'initial' });
    const noCopy: MemoryStore = {
      ...sharing,
      async readAll() {
        throw new Error('verify copied the graph');
      },
    };
    // Round two (review 5): the expected report comes from readAll's copy, whatever verify reads.
    const want = await verify(
      engineOn({ ...copying, readShared: async () => copying.readAll() }),
      root,
    );
    const got = await verify(engineOn(noCopy), root);
    expect(withoutDuration(got)).toEqual(withoutDuration(want));
    expect(states(got)).toMatchObject({
      'identity-invariants': 'fail',
      'revision-reconciliation': 'fail',
    });
    await sharing.open();
    expect(await sharing.readAll()).toStrictEqual(held);
  });
});

// ── BMO-186 (controller decisions 347a, 347b): revision-reconciliation judges each FILE's build ──
// Expected values from revisionReconciliation's and verifyStore's docs (the S1 checkpoint's Q4 as
// approved in C1, whose detail names the stored and the current build), by hand.

describe('revision-reconciliation: every FILE the code tier wrote carries this engine build (BMO-186)', () => {
  const CURRENT = '0123456789abcdef'.repeat(4);
  const OTHER = 'f'.repeat(64);
  const OLDER = 'a'.repeat(64);
  const admitted = [
    { path: 'a.py', revision_id: 'r1' },
    { path: 'b.py', revision_id: 'r2' },
    { path: 'c.py', revision_id: 'r3' },
    { path: 'd.py', revision_id: 'r4' },
  ];
  const graph = admitted.map((a) => ({ file: a.path, revision_id: a.revision_id }));

  it('without builds, or with every build equal, exactly as before', () => {
    const before = revisionReconciliation(admitted, graph, [], 4);
    expect(before).toEqual({
      id: 'revision-reconciliation',
      state: 'pass',
      observed: 0,
      expected: 0,
      localisedTo: [],
      asOfSeq: 4,
    });
    const files = admitted.map((a) => ({ file: a.path, build: CURRENT }));
    expect(revisionReconciliation(admitted, graph, [], 4, { current: CURRENT, files })).toEqual(
      before,
    );
    expect(revisionReconciliation(admitted, graph, [], 4, { current: CURRENT, files: [] })).toEqual(
      before,
    );
  });

  it('each FILE at another build, or none, is one mismatch; the detail names the stored builds and this one', () => {
    const result = revisionReconciliation(admitted, graph, [], 7, {
      current: CURRENT,
      files: [
        { file: 'd.py', build: OTHER },
        { file: 'a.py', build: CURRENT },
        { file: 'c.py', build: undefined },
        { file: 'b.py', build: OLDER },
      ],
    });
    expect(result).toEqual({
      id: 'revision-reconciliation',
      state: 'fail',
      observed: 3,
      expected: 0,
      localisedTo: ['b.py', 'c.py', 'd.py'],
      detail:
        "3 revision mismatches (3 FILEs written by extraction build aaaaaaaaaaaa, ffffffffffff, none, not this engine's 0123456789ab; cpg index rewrites them)",
      asOfSeq: 7,
    });
  });

  it('one FILE: the singular, and a stored build listed once however many FILEs hold it', () => {
    expect(
      revisionReconciliation(admitted, graph, [], 1, {
        current: CURRENT,
        files: [{ file: 'b.py', build: OTHER }],
      }).detail,
    ).toBe(
      "1 revision mismatch (1 FILE written by extraction build ffffffffffff, not this engine's 0123456789ab; cpg index rewrites them)",
    );
    expect(
      revisionReconciliation(admitted, graph, [], 1, {
        current: CURRENT,
        files: [
          { file: 'b.py', build: OTHER },
          { file: 'c.py', build: OTHER },
        ],
      }).detail,
    ).toBe(
      "2 revision mismatches (2 FILEs written by extraction build ffffffffffff, not this engine's 0123456789ab; cpg index rewrites them)",
    );
  });

  it('adds to the revision and stale-node mismatches; a file localised once', () => {
    const disk = [{ path: 'a.py', revision_id: 'r1-on-disk' }, ...admitted.slice(1)];
    const result = revisionReconciliation(disk, graph, [{ file: 'b.py' }], 2, {
      current: CURRENT,
      files: [
        { file: 'a.py', build: OTHER },
        { file: 'b.py', build: CURRENT },
      ],
    });
    expect(result).toMatchObject({
      state: 'fail',
      observed: 3,
      localisedTo: ['a.py', 'b.py'],
      detail:
        "3 revision mismatches (1 FILE written by extraction build ffffffffffff, not this engine's 0123456789ab; cpg index rewrites them)",
    });
    // Builds all equal: the detail is the old one.
    expect(
      revisionReconciliation(disk, graph, [], 2, {
        current: CURRENT,
        files: [{ file: 'a.py', build: CURRENT }],
      }).detail,
    ).toBe('1 revision mismatch');
  });

  it('a build shorter than 12 characters is named whole', () => {
    expect(
      revisionReconciliation(admitted, graph, [], 1, {
        current: 'cur',
        files: [{ file: 'a.py', build: 'old' }],
      }).detail,
    ).toBe(
      "1 revision mismatch (1 FILE written by extraction build old, not this engine's cur; cpg index rewrites them)",
    );
  });
});

/** An engine on `memory` whose extractBuild answers `answer()`, counting the calls. */
function buildEngine(memory: MemoryStore, answer: () => Promise<string>, deps: EngineDeps = {}) {
  let calls = 0;
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    {
      ...deps,
      memoryStore: memory,
      extractBuild: () => {
        calls += 1;
        return answer();
      },
    },
  );
  return { engine, calls: () => calls };
}

/** The real parse service, whose parse of src/b.py fails: an error FILE (C-STORE INV-26). */
const failingB: NonNullable<EngineDeps['createParseService']> = (options) => {
  const service = createParseService(options);
  return {
    ...service,
    parse: (request) =>
      request.key === 'src/b.py'
        ? Promise.resolve({ ok: false, error: { code: 'no-tree', message: 'planted failure' } })
        : service.parse(request),
  };
};

describe('verify reads each FILE build and asks the engine its own (BMO-186)', () => {
  const BUILD_A = 'a1'.repeat(32);
  const BUILD_B = 'b2'.repeat(32);
  it('FILEs another build wrote fail it, localised; the build that wrote them passes it', async () => {
    const root = await tree(FILES);
    const memory = createMemoryStore();
    await indexInto(buildEngine(memory, () => Promise.resolve(BUILD_A)).engine, root);
    const b = buildEngine(memory, () => Promise.resolve(BUILD_B));
    const report = await verify(b.engine, root);
    expect(b.calls()).toBe(1);
    // a.ts, src/b.py and src/deep/c.ts are the code tier's; notes.txt has no status, so no build.
    expect(check(report, 'revision-reconciliation')).toEqual({
      id: 'revision-reconciliation',
      state: 'fail',
      observed: 3,
      expected: 0,
      localisedTo: ['a.ts', 'src/b.py', 'src/deep/c.ts'],
      detail:
        "3 revision mismatches (3 FILEs written by extraction build a1a1a1a1a1a1, not this engine's b2b2b2b2b2b2; cpg index rewrites them)",
      asOfSeq: expect.any(Number),
    });
    const a = buildEngine(memory, () => Promise.resolve(BUILD_A));
    expect(check(await verify(a.engine, root), 'revision-reconciliation').state).toBe('pass');
  });

  // Round two (review B2): every FILE that has a status is judged, an error FILE and a stale FILE
  // as much as a ready one (each carries the build that wrote it, C-STORE INV-30).
  it('error and stale FILEs another build wrote fail it too; at the build that wrote them they pass', async () => {
    const root = await tree(FILES);
    const memory = createMemoryStore();
    await indexInto(
      buildEngine(memory, () => Promise.resolve(BUILD_A), { createParseService: failingB }).engine,
      root,
    );
    await memory.open();
    await memory.write({
      kind: 'mark-stale',
      seq: memory.nextWriteSeq(),
      files: [{ file: wp('a.ts'), stale_reason: 'file:src/b.py' }],
    });
    const statuses = (await memory.readAll()).nodes
      .filter((n) => n.type === 'FILE' && n.data?.['status'] !== undefined)
      .map((n) => `${String(n.data?.['path'])} ${String(n.data?.['status'])}`)
      .toSorted();
    expect(statuses).toEqual(['a.ts stale', 'src/b.py error', 'src/deep/c.ts ready']);
    await memory.close();
    const report = await verify(buildEngine(memory, () => Promise.resolve(BUILD_B)).engine, root);
    expect(check(report, 'revision-reconciliation')).toMatchObject({
      state: 'fail',
      observed: 3,
      localisedTo: ['a.ts', 'src/b.py', 'src/deep/c.ts'],
    });
    const same = await verify(buildEngine(memory, () => Promise.resolve(BUILD_A)).engine, root);
    expect(check(same, 'revision-reconciliation').state).toBe('pass');
  });

  it('an extractBuild that rejects makes revision-reconciliation unavailable with its message; the other checks still run', async () => {
    const root = await tree(FILES);
    const memory = createMemoryStore();
    await indexInto(buildEngine(memory, () => Promise.resolve(BUILD_A)).engine, root);
    const broken = buildEngine(memory, () =>
      Promise.reject(new Error('extraction build: no dist for @cpg/extract')),
    );
    const report = await verify(broken.engine, root);
    expect(check(report, 'revision-reconciliation')).toMatchObject({
      state: 'unavailable',
      observed: 0,
      expected: 0,
      localisedTo: [],
      detail: 'extraction build: no dist for @cpg/extract',
    });
    expect(check(report, 'filesystem-reconciliation').state).toBe('pass');
    expect(check(report, 'id-uniqueness').state).toBe('pass');
  });

  it('a graph with no FILE the code tier wrote never asks for the build', async () => {
    const root = await tree({ 'notes.txt': 'notes\n', 'docs/readme.md': '# r\n' });
    const memory = createMemoryStore();
    const first = buildEngine(memory, () => Promise.resolve(BUILD_A));
    await indexInto(first.engine, root);
    expect(first.calls()).toBe(0);
    const second = buildEngine(memory, () => Promise.reject(new Error('never asked')));
    expect(check(await verify(second.engine, root), 'revision-reconciliation').state).toBe('pass');
    expect(second.calls()).toBe(0);
  });
});
