// The harness port the FalkorDB test support dials (sprint 89h, owner decision 268: one test server
// per lane). Expected values come from the brief: CPG_TEST_FALKORDB_PORT picks from 6381 (the
// default, anything unset), 6383, 6384, 6385; every other value is refused loudly, never mapped to a
// default; each port has its own instance record (6381 keeps falkordb-test.json) and a record
// vouches for its own port only. The refusal text is tools/lib/harness-ports.mjs's. Nothing here
// dials anything: where the support would dial (the probe child, the nonce GET's socket, the
// FalkorClient), round two (both reviews) loads it afresh with those faked and records each port.

import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertHarnessPort,
  assertNonce,
  HARNESS_PORT,
  harnessAvailable,
  harnessPort,
  harnessRecordFile,
  probeReason,
  readRecordedNonce,
} from '../../test/support/falkordb';

const SUPPORT = '../../test/support/falkordb';
const refusal = (shown: string): string =>
  `CPG_TEST_FALKORDB_PORT=${shown} is not a harness port: unset it for 6381 (the default), or set 6383, 6384 or 6385`;
const offList = (port: number): string =>
  `Refusing to run: the harness only dials 6381, 6383, 6384 or 6385, not ${port}.`;
const REQUIRED = { CPG_TEST_FALKORDB_REQUIRED: '1' } as const;
const CACHE = 'node_modules/.cache/cpg';
/** The remedy every message about harness port `port` (compose project `project`) ends with. */
const remedy = (project: string, port: number): string =>
  `Start the harness with \`bun run db:test:up\` (compose project ${project} on 127.0.0.1:${port}; ` +
  `CPG_TEST_FALKORDB_PORT picks the port, unset is 6381) and stop any other server holding ${port}. ` +
  'Never point the harness at a database you care about.';
const noRecord = (file: string, project: string): string =>
  `CPG_TEST_FALKORDB_REQUIRED=1 and ${project} is not usable: no instance record at ${CACHE}/${file}.`;
/** Every value both readers refuse (tools/lib/harness-ports.test.mjs has the same list). */
const REFUSED = [
  '6379',
  '6382',
  '',
  ' 6383',
  '6383 ',
  '6383\n',
  '06383',
  '+6383',
  '6380',
  '6386',
  '6383.0',
  '6.383e3',
  '0x18ef',
  '6381,6383',
  'cpg-test',
];

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('node:child_process');
  vi.doUnmock('node:net');
  vi.doUnmock('@cpg/falkordb-service');
  vi.restoreAllMocks();
  vi.resetModules();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A repo root holding the given instance records, by file name under node_modules/.cache/cpg. */
function rootWith(records: Readonly<Record<string, unknown>>): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-harness-port-'));
  roots.push(root);
  mkdirSync(join(root, CACHE), { recursive: true });
  for (const [file, body] of Object.entries(records)) {
    writeFileSync(join(root, CACHE, file), JSON.stringify(body));
  }
  return root;
}
const at = (port: number, nonce: string) => ({ nonce, host: '127.0.0.1', port });
/** The message `fn` throws, or undefined. */
function thrown(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
}

/** Every dial the support made under fakes, by kind, in order. */
interface Dials {
  readonly probe: string[];
  readonly net: number[];
  readonly clients: number[];
}
/** A socket that connects, then answers any command with the bulk string `reply`. */
class FakeSocket extends EventEmitter {
  readonly reply: string;
  constructor(reply: string) {
    super();
    this.reply = reply;
    queueMicrotask(() => this.emit('connect'));
  }
  setTimeout(): this {
    return this;
  }
  destroy(): this {
    return this;
  }
  write(): boolean {
    queueMicrotask(() =>
      this.emit('data', Buffer.from(`$${this.reply.length}\r\n${this.reply}\r\n`)),
    );
    return true;
  }
}
/** A FalkorClient on `graph` holding no graph, whose every call succeeds. */
const fakeClient = (graph: string) => ({
  graphName: graph,
  query: () => Promise.resolve({ data: [] }),
  roQuery: () => Promise.resolve({ data: [] }),
  raw: () => Promise.resolve(null),
  listGraphs: () => Promise.resolve([]),
  dropGraph: () => Promise.resolve(),
  close: () => Promise.resolve(),
});
/**
 * The support loaded afresh under CPG_TEST_FALKORDB_PORT=`port`, with the probe child (printing
 * `fake.probeStdout`, status 0), the socket (answering `fake.nonce`) and FalkorClient.connect faked,
 * each recording the port it was asked to dial.
 */
async function loadWithFakes(port: string, fake: { probeStdout: string; nonce: string }) {
  const dials: Dials = { probe: [], net: [], clients: [] };
  vi.stubEnv('CPG_TEST_FALKORDB_PORT', port);
  vi.doMock('node:child_process', async (original) => ({
    ...(await original<typeof import('node:child_process')>()),
    spawnSync: (_cmd: string, args: readonly string[]) => {
      dials.probe.push(args[2] ?? '');
      return { status: 0, stdout: fake.probeStdout };
    },
  }));
  vi.doMock('node:net', async (original) => ({
    ...(await original<typeof import('node:net')>()),
    connect: (options: { port: number }) => {
      dials.net.push(options.port);
      return new FakeSocket(fake.nonce);
    },
  }));
  vi.doMock('@cpg/falkordb-service', async (original) => ({
    ...(await original<typeof import('@cpg/falkordb-service')>()),
    FalkorClient: {
      connect: (options: { port: number; graph: string }) => {
        dials.clients.push(options.port);
        return Promise.resolve(fakeClient(options.graph));
      },
    },
  }));
  vi.resetModules();
  return { dials, support: await import('../../test/support/falkordb.js') };
}

describe('harnessPort', () => {
  it('unset is 6381; the exact digits of a listed port are that port', () => {
    expect(harnessPort({})).toBe(6381);
    expect(harnessPort({ CPG_TEST_FALKORDB_PORT: undefined, OTHER: '6383' })).toBe(6381);
    expect(
      ['6381', '6383', '6384', '6385'].map((v) => harnessPort({ CPG_TEST_FALKORDB_PORT: v })),
    ).toEqual([6381, 6383, 6384, 6385]);
  });

  it('refuses every other value, shown as JSON: the owner, cpg-dev, empty, padded, other notations', () => {
    for (const value of REFUSED) {
      expect(() => harnessPort({ CPG_TEST_FALKORDB_PORT: value })).toThrow(
        refusal(JSON.stringify(value)),
      );
    }
  });
});

describe('HARNESS_PORT: read from the environment once, when the support loads', () => {
  it('is what this process environment picks', () => {
    expect(HARNESS_PORT).toBe(harnessPort(process.env));
  });

  it('a fresh load under CPG_TEST_FALKORDB_PORT=6384 reads 6384', async () => {
    vi.stubEnv('CPG_TEST_FALKORDB_PORT', '6384');
    vi.resetModules();
    const fresh = await import(SUPPORT);
    expect(fresh.HARNESS_PORT).toBe(6384);
  });

  it('a fresh load under a refused value fails, so every suite importing it fails before any dial', async () => {
    for (const [value, shown] of [
      ['6379', '"6379"'],
      ['', '""'],
    ] as const) {
      vi.stubEnv('CPG_TEST_FALKORDB_PORT', value);
      vi.resetModules();
      // oxlint-disable-next-line no-await-in-loop -- each load is checked on its own
      await expect(import(SUPPORT)).rejects.toThrow(refusal(shown));
    }
  });
});

describe('assertHarnessPort and harnessRecordFile', () => {
  it('accepts the four harness ports only', () => {
    for (const port of [6381, 6383, 6384, 6385]) {
      expect(() => assertHarnessPort(port)).not.toThrow();
    }
    for (const port of [6379, 6380, 6382, 6386]) {
      expect(() => assertHarnessPort(port)).toThrow(offList(port));
    }
  });

  it('6381 keeps falkordb-test.json; each other port has falkordb-test-<port>.json; others throw', () => {
    expect([6381, 6383, 6384, 6385].map((port) => harnessRecordFile(port))).toEqual([
      `${CACHE}/falkordb-test.json`,
      `${CACHE}/falkordb-test-6383.json`,
      `${CACHE}/falkordb-test-6384.json`,
      `${CACHE}/falkordb-test-6385.json`,
    ]);
    for (const port of [6379, 6382]) {
      expect(() => harnessRecordFile(port)).toThrow(offList(port));
    }
  });
});

describe('records: each vouches for its own port only', () => {
  it('reads the port own file, and only when the record inside names that port', () => {
    const root = rootWith({
      'falkordb-test.json': at(6381, 'n81'),
      'falkordb-test-6383.json': at(6383, 'n83'),
      // Copied from 6381's: it names 6381, so it is no record for 6384.
      'falkordb-test-6384.json': at(6381, 'n84'),
    });
    expect([6381, 6383, 6384, 6385].map((port) => readRecordedNonce(root, port))).toEqual([
      'n81',
      'n83',
      undefined,
      undefined,
    ]);
  });

  it('harnessAvailable looks for the picked port record: 6381 never vouches for 6385 or 6384', () => {
    const root = rootWith({
      'falkordb-test.json': at(6381, 'n81'),
      'falkordb-test-6384.json': at(6381, 'n84'),
    });
    expect(harnessAvailable(root, { CPG_TEST_FALKORDB_PORT: '6385' })).toBe(false);
    expect(() => harnessAvailable(root, { ...REQUIRED, CPG_TEST_FALKORDB_PORT: '6385' })).toThrow(
      noRecord('falkordb-test-6385.json', 'cpg-test-6385'),
    );
    // Round two (review B): the message names the port's own project and ends with its remedy.
    expect(
      thrown(() => harnessAvailable(root, { ...REQUIRED, CPG_TEST_FALKORDB_PORT: '6384' })),
    ).toBe(
      `${noRecord('falkordb-test-6384.json', 'cpg-test-6384')}\n  ${remedy('cpg-test-6384', 6384)}`,
    );
    expect(thrown(() => harnessAvailable('/nonexistent-cpg-root', REQUIRED))).toBe(
      `${noRecord('falkordb-test.json', 'cpg-test')}\n  ${remedy('cpg-test', 6381)}`,
    );
  });

  it('harnessAvailable throws on a refused value, required or not: never a quiet false', () => {
    const root = rootWith({ 'falkordb-test.json': at(6381, 'n81') });
    expect(() => harnessAvailable(root, { CPG_TEST_FALKORDB_PORT: '6379' })).toThrow(
      refusal('"6379"'),
    );
    expect(() => harnessAvailable('/nonexistent-cpg-root', { CPG_TEST_FALKORDB_PORT: '' })).toThrow(
      refusal('""'),
    );
  });

  // Round two (both reviews): the probe child must dial the picked port, and only that port's
  // record vouches for what it prints.
  it('the probe child dials the picked port; its record alone vouches for what it prints', async () => {
    const root = rootWith({
      'falkordb-test.json': at(6381, 'n81'),
      'falkordb-test-6383.json': at(6383, 'n83'),
    });
    const fake = { probeStdout: 'n83', nonce: 'unused' };
    const { dials, support } = await loadWithFakes('6383', fake);
    const on6383 = { CPG_TEST_FALKORDB_PORT: '6383' };
    expect(support.harnessAvailable(root, on6383)).toBe(true);
    fake.probeStdout = 'n81';
    expect(support.harnessAvailable(root, on6383)).toBe(false);
    expect(thrown(() => support.harnessAvailable(root, { ...REQUIRED, ...on6383 }))).toBe(
      'CPG_TEST_FALKORDB_REQUIRED=1 and cpg-test-6383 is not usable: cpg:harness:instance at ' +
        `127.0.0.1:6383 is not the recorded nonce.\n  ${remedy('cpg-test-6383', 6383)}`,
    );
    expect(dials).toStrictEqual({ probe: ['6383', '6383', '6383'], net: [], clients: [] });
  });

  // Post-implementation (sprint 89h sabotage gap: a probe of the port this module loaded with,
  // not the port harnessAvailable's env argument picks, survived the case above).
  it('the probe child dials the port the env argument picks, not the one the module loaded with', async () => {
    const root = rootWith({
      'falkordb-test-6383.json': at(6383, 'n83'),
      'falkordb-test-6384.json': at(6384, 'n84'),
    });
    const { dials, support } = await loadWithFakes('6383', { probeStdout: 'n84', nonce: 'unused' });
    expect(support.HARNESS_PORT).toBe(6383);
    expect(support.harnessAvailable(root, { CPG_TEST_FALKORDB_PORT: '6384' })).toBe(true);
    expect(dials).toStrictEqual({ probe: ['6384'], net: [], clients: [] });
  });

  // Round two (both reviews): openTestGraph's own path (the nonce GET, the record it is checked
  // against, the guard client and the test graph's client) dials the picked port and no other.
  it('openTestGraph under 6384 checks 6384 record and dials 6384 for the GET and every client', async () => {
    const root = rootWith({
      'falkordb-test.json': at(6381, 'n81'),
      'falkordb-test-6384.json': at(6384, 'n84'),
    });
    writeFileSync(join(root, 'bun.lock'), '');
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    const { dials, support } = await loadWithFakes('6384', { probeStdout: 'unused', nonce: 'n84' });
    const graph = await support.openTestGraph('dial path');
    expect(graph.key).toMatch(/^cpg_test_dial_path_[a-z0-9]+$/);
    await graph.close();
    expect(dials).toStrictEqual({ probe: [], net: [6384], clients: [6384, 6384] });
  });
});

describe('messages name the port they are about', () => {
  it('probeReason and assertNonce', () => {
    expect([
      probeReason('n1', { status: 0, stdout: 'n1' }, 6384),
      probeReason('n1', { status: 1, stdout: '' }, 6384),
      probeReason('n1', { status: 0, stdout: 'n2' }, 6384),
    ]).toEqual([
      undefined,
      'nothing at 127.0.0.1:6384 answered GET cpg:harness:instance',
      'cpg:harness:instance at 127.0.0.1:6384 is not the recorded nonce',
    ]);
    expect(() => assertNonce('n1', 'n1', 6385)).not.toThrow();
    expect(() => assertNonce('n1', 'n2', 6385)).toThrow(
      'the FalkorDB at 127.0.0.1:6385 is NOT the instance db:test:up started',
    );
    expect(() => assertNonce(undefined, 'n1', 6385)).toThrow(
      `no instance record at ${CACHE}/falkordb-test-6385.json`,
    );
  });
});
