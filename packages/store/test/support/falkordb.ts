// The FalkorDB integration harness (U5.1.3; ported from 27361a3 packages/engine/test/support/
// falkordb.ts, adapted to today's FalkorClient and the cpg-test instance record).
// REAL: every export. Only *.integration.test.ts import it, and only it dials FalkorDB in tests.
//
// Two jobs:
//
// 1. Isolation. Every test gets its own graph key `cpg_test_<label>_<random>`, so tests that run
//    concurrently cannot see or clobber each other's data, and each drops its key on the way out.
//
// 2. Refusing a foreign instance. `docker compose up` can fail with "port is already allocated"
//    while PING on that same port still answers, because a *different* container owns it. A
//    harness that only checks "did something answer?" then runs its suite against somebody's
//    database. So before the first test the instance proves it is ours, three ways:
//      a. Port. The harness dials 127.0.0.1:<HARNESS_PORT> and nothing else: the port
//         CPG_TEST_FALKORDB_PORT picks from TEST_HARNESS_PORTS (6381 when unset; 6383, 6384, 6385:
//         one per lane, sprint 89h, owner decision 268). Any other value is refused when this
//         module loads, so every suite that imports it fails before anything is dialled. 6379 is
//         the owner's and is never dialled.
//      b. Graph key. Every key the harness opens starts with `cpg_test_`, and every graph already
//         on the instance must too (one named anything else means real data lives there).
//      c. Provenance nonce. `bun run db:test:up` (tools/falkordb-instance.mjs) writes a random
//         nonce INSIDE the container and records it in the port's instance record
//         (harnessRecordFile: node_modules/.cache/cpg/falkordb-test.json for 6381,
//         falkordb-test-<port>.json for the others); GET cpg:harness:instance over the published
//         port must return the same nonce.
//    Any of them failing is a hard, loud error from openTestGraph. harnessAvailable() answers
//    false instead, so a suite can `describe.skipIf(!harnessAvailable())` and report skipped, not
//    failed, when cpg-test is down. With CPG_TEST_FALKORDB_REQUIRED=1 (the CI falkordb job, sprint
//    75, controller decision 183a) it throws instead, naming why, so a suite that would have skipped
//    fails.
//
// The archive's config fingerprint (GRAPH.CONFIG GET of the FALKORDB_ARGS) is not ported: the
// nonce is strictly stronger, and FalkorClient models no GRAPH.CONFIG reply.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { FalkorClient } from '@cpg/falkordb-service';
import {
  TEST_HARNESS_GRAPH_PREFIX,
  TEST_HARNESS_PORT,
  TEST_HARNESS_PORTS,
} from '../../src/falkor/falkordb.config';
import type { FalkorGraphClient } from '../../src/falkor/types';

const HARNESS_HOST = '127.0.0.1';
/** Key that db:test:up stamps with the provenance nonce (tools/falkordb-instance.mjs). */
const HARNESS_NONCE_KEY = 'cpg:harness:instance';
/** The 6381 instance record db:test:up writes, relative to the repo root. */
const HARNESS_RECORD_FILE = 'node_modules/.cache/cpg/falkordb-test.json';
/** The variable that picks the harness port (tools/lib/harness-ports.mjs reads the same one). */
const HARNESS_PORT_ENV = 'CPG_TEST_FALKORDB_PORT';
// Sprint 89h: every message about harness port <port> names its compose project <project>
// (cpg-test for 6381, cpg-test-<port> for the others, as tools/lib/harness-ports.mjs names them)
// and ends with its remedy, exactly:
//   Start the harness with `bun run db:test:up` (compose project <project> on 127.0.0.1:<port>;
//   CPG_TEST_FALKORDB_PORT picks the port, unset is 6381) and stop any other server holding <port>.
//   Never point the harness at a database you care about.
// (one line, single spaces).
const QUERY_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 1_000;
/** The owner's FalkorDB. */
const FORBIDDEN_PORT = 6379;

/** The compose project of harness port `port`. */
function harnessProject(port: number): string {
  return port === TEST_HARNESS_PORT ? 'cpg-test' : `cpg-test-${port}`;
}

function remedy(port: number): string {
  return (
    `Start the harness with \`bun run db:test:up\` (compose project ${harnessProject(port)} on ` +
    `127.0.0.1:${port}; ${HARNESS_PORT_ENV} picks the port, unset is 6381) and stop any other ` +
    `server holding ${port}. Never point the harness at a database you care about.`
  );
}

/**
 * The harness port `env` picks (sprint 89h). CPG_TEST_FALKORDB_PORT absent or undefined:
 * TEST_HARNESS_PORT (6381). Exactly the decimal digits of a port in TEST_HARNESS_PORTS: that port.
 * Anything else (the empty string, whitespace, a sign, leading zeros, 6379, 6382, ...) throws an
 * Error whose message is, with the value as JSON.stringify gives it (tools/lib/harness-ports.mjs
 * gives the same text):
 *   CPG_TEST_FALKORDB_PORT="<value>" is not a harness port: unset it for 6381 (the default), or set 6383, 6384 or 6385
 */
export function harnessPort(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const value = env[HARNESS_PORT_ENV];
  if (value === undefined) return TEST_HARNESS_PORT;
  if (TEST_HARNESS_PORTS.map(String).includes(value)) return Number(value);
  throw new Error(
    `${HARNESS_PORT_ENV}=${JSON.stringify(value)} is not a harness port: unset it for 6381 (the default), or set 6383, 6384 or 6385`,
  );
}

/**
 * The instance record db:test:up writes for harness port `port`, relative to the repo root:
 * node_modules/.cache/cpg/falkordb-test.json for 6381 (unchanged since U5.1.3), else
 * node_modules/.cache/cpg/falkordb-test-<port>.json. Throws (assertHarnessPort's error) for a port
 * not in TEST_HARNESS_PORTS.
 */
export function harnessRecordFile(port: number): string {
  assertHarnessPort(port);
  return port === TEST_HARNESS_PORT
    ? HARNESS_RECORD_FILE
    : `node_modules/.cache/cpg/falkordb-test-${port}.json`;
}

/**
 * The port this process's harness dials: harnessPort(process.env), read once when this module
 * loads, so a refused value fails every importing suite before anything is dialled. Integration
 * tests take their StoreTarget port from here (one source of truth).
 */
export const HARNESS_PORT: number = harnessPort();

/**
 * Throws unless `port` is one of TEST_HARNESS_PORTS (and so never 6379 or 6382), with the message
 *   Refusing to run: the harness only dials 6381, 6383, 6384 or 6385, not <port>. Never point the harness at a database you care about.
 */
export function assertHarnessPort(port: number): void {
  if (port === FORBIDDEN_PORT || !TEST_HARNESS_PORTS.includes(port)) {
    throw new Error(
      `Refusing to run: the harness only dials 6381, 6383, 6384 or 6385, not ${port}. Never point the harness at a database you care about.`,
    );
  }
}

/** Throws unless `key` carries the harness prefix. */
export function assertTestGraphKey(key: string): void {
  if (
    !key.startsWith(TEST_HARNESS_GRAPH_PREFIX) ||
    key.length === TEST_HARNESS_GRAPH_PREFIX.length
  ) {
    throw new Error(
      `Refusing to run: graph key "${key}" does not start with "${TEST_HARNESS_GRAPH_PREFIX}".`,
    );
  }
}

/**
 * Throws unless the nonce read from the instance on harness port `port` equals the recorded one.
 * The messages name `port` and its record (harnessRecordFile(port)).
 */
export function assertNonce(expected: string | undefined, actual: unknown, port: number): void {
  if (expected === undefined) {
    throw new Error(
      `Refusing to run: no instance record at ${harnessRecordFile(port)}. ${remedy(port)}`,
    );
  }
  if (actual !== expected) {
    throw new Error(
      `Refusing to run: the FalkorDB at ${HARNESS_HOST}:${port} is NOT the instance ` +
        `db:test:up started.\n  ${HARNESS_NONCE_KEY} is ${actual === null || actual === undefined ? 'unset' : JSON.stringify(actual)}, ` +
        `expected "${expected}".\n  ${remedy(port)}`,
    );
  }
}

/** Graph keys on the instance that the harness does not own. */
export function foreignGraphs(keys: readonly string[]): string[] {
  return keys.filter((k) => !k.startsWith(TEST_HARNESS_GRAPH_PREFIX));
}

/** `cpg_test_<slug of label>_<suffix>`; the slug is [a-z0-9_], at most 40 characters. */
export function testGraphKey(label: string, suffix: string): string {
  const slug = label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .slice(0, 40);
  return `${TEST_HARNESS_GRAPH_PREFIX}${slug || 'test'}_${suffix}`;
}

/** Walks up from `start` to the workspace root (the directory holding bun.lock). */
function repoRoot(start: string = process.cwd()): string {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, 'bun.lock'))) return dir;
    const up = dirname(dir);
    if (up === dir) return start;
    dir = up;
  }
}

/**
 * The nonce db:test:up recorded for harness port `port` (its record, harnessRecordFile(port), under
 * `root`), or undefined when there is no usable record: absent, not JSON, not an object, a host
 * other than 127.0.0.1, a port other than the number `port`, or no non-empty string nonce. So a
 * record of one port never vouches for another.
 */
export function readRecordedNonce(root: string, port: number): string | undefined {
  const path = join(root, harnessRecordFile(port));
  if (!existsSync(path)) return undefined;
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof raw !== 'object' || raw === null) return undefined;
    const {
      nonce,
      port: recordedPort,
      host,
    } = raw as { nonce?: unknown; port?: unknown; host?: unknown };
    if (recordedPort !== port || host !== HARNESS_HOST) return undefined;
    return typeof nonce === 'string' && nonce.length > 0 ? nonce : undefined;
  } catch {
    return undefined;
  }
}

/**
 * GET <key> over raw RESP on 127.0.0.1:<HARNESS_PORT>: the bulk string, or null when unset. Rejects on a
 * connection error, an error reply, or silence past PROBE_TIMEOUT_MS. Independent of FalkorClient,
 * so availability can be answered before (and without) a client.
 */
function getHarnessKey(key: string): Promise<string | null> {
  assertHarnessPort(HARNESS_PORT);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: HARNESS_HOST, port: HARNESS_PORT });
    let buf = '';
    const finish = (error: Error | undefined, value: string | null = null): void => {
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(new Error('no reply in time')));
    socket.on('error', (error) => finish(error));
    socket.on('connect', () => {
      socket.write(`*2\r\n$3\r\nGET\r\n$${Buffer.byteLength(key)}\r\n${key}\r\n`);
    });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lineEnd = buf.indexOf('\r\n');
      if (lineEnd === -1) return;
      const head = buf.slice(0, lineEnd);
      if (head.startsWith('-')) return finish(new Error(head.slice(1)));
      if (!head.startsWith('$')) return finish(new Error(`unexpected reply ${head}`));
      const len = Number(head.slice(1));
      if (len < 0) return finish(undefined, null);
      const body = Buffer.from(buf.slice(lineEnd + 2), 'utf8');
      if (body.length < len) return undefined;
      return finish(undefined, body.subarray(0, len).toString('utf8'));
    });
  });
}

/**
 * The child-process half of harnessAvailable: GET argv[2] on 127.0.0.1:argv[1], print the bulk
 * string and exit 0; exit 1 on anything else. Plain JS: it runs under `node -e`.
 */
const PROBE_SCRIPT = `
const net = require('node:net');
const [port, key] = process.argv.slice(1);
const s = net.connect({ host: '127.0.0.1', port: Number(port) });
let buf = Buffer.alloc(0);
const fail = () => { s.destroy(); process.exit(1); };
s.setTimeout(${PROBE_TIMEOUT_MS}, fail);
s.on('error', fail);
s.on('connect', () => s.write('*2\\r\\n$3\\r\\nGET\\r\\n$' + Buffer.byteLength(key) + '\\r\\n' + key + '\\r\\n'));
s.on('data', (c) => {
  buf = Buffer.concat([buf, c]);
  const end = buf.indexOf('\\r\\n');
  if (end === -1) return;
  const head = buf.toString('utf8', 0, end);
  if (!head.startsWith('$') || Number(head.slice(1)) < 0) fail();
  const len = Number(head.slice(1));
  if (buf.length < end + 2 + len) return;
  process.stdout.write(buf.toString('utf8', end + 2, end + 2 + len));
  s.destroy();
  process.exit(0);
});
`;

/**
 * The environment variable that makes a down harness an error (controller decision 183a): the CI
 * falkordb job sets it to '1'. Any other value, or none, leaves harnessAvailable answering false.
 */
const HARNESS_REQUIRED_ENV = 'CPG_TEST_FALKORDB_REQUIRED';

/**
 * Why the probe child's result does not prove the harness on `port`, or undefined when it does: a
 * status other than 0 (null when the child was killed at its timeout) means nothing answered the
 * GET; stdout must then equal the recorded nonce exactly. The reasons name 127.0.0.1:<port>.
 */
export function probeReason(
  expected: string,
  probe: { readonly status: number | null; readonly stdout: string },
  port: number,
): string | undefined {
  if (probe.status !== 0) {
    return `nothing at ${HARNESS_HOST}:${port} answered GET ${HARNESS_NONCE_KEY}`;
  }
  if (probe.stdout !== expected) {
    return `${HARNESS_NONCE_KEY} at ${HARNESS_HOST}:${port} is not the recorded nonce`;
  }
  return undefined;
}

/**
 * Why the harness on `port` cannot be used from `root`, or undefined when it is up on `port` and its
 * nonce equals the recorded one. Never throws. No connection is attempted when there is no record.
 */
function harnessDownReason(root: string, port: number): string | undefined {
  try {
    const expected = readRecordedNonce(root, port);
    if (expected === undefined) return `no instance record at ${harnessRecordFile(port)}`;
    assertHarnessPort(port);
    const probe = spawnSync(
      process.execPath,
      ['-e', PROBE_SCRIPT, String(port), HARNESS_NONCE_KEY],
      { encoding: 'utf8', timeout: 3 * PROBE_TIMEOUT_MS },
    );
    return probeReason(expected, probe, port);
  } catch (error) {
    return String(error);
  }
}

/**
 * true when the harness is up on the port `env` picks (harnessPort(env); a refused value throws
 * here, whatever CPG_TEST_FALKORDB_REQUIRED says, never answering false) and its nonce equals the
 * one recorded for that port; else false: there is no record for that port (no connection is
 * attempted then), the port is closed, or the nonce differs. The probe dials that port. When
 * `env[HARNESS_REQUIRED_ENV]` is '1' it throws instead of answering false, with the reason and the
 * remedy (`CPG_TEST_FALKORDB_REQUIRED=1 and <project> is not usable: <reason>.` then a newline, two
 * spaces and the port's remedy), so a suite in the CI falkordb job fails where it would skip. Synchronous (a short child
 * process does the GET), so a suite can `describe.skipIf(!available)` without top-level await,
 * which this CommonJS-typed package's tests cannot use.
 */
export function harnessAvailable(
  root: string = repoRoot(),
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const port = harnessPort(env);
  const reason = harnessDownReason(root, port);
  if (reason === undefined) return true;
  if (env[HARNESS_REQUIRED_ENV] === '1') {
    throw new Error(
      `${HARNESS_REQUIRED_ENV}=1 and ${harnessProject(port)} is not usable: ${reason}.\n  ${remedy(port)}`,
    );
  }
  return false;
}

function connectTo(graph: string, queryTimeoutMs: number): Promise<FalkorGraphClient> {
  assertHarnessPort(HARNESS_PORT);
  return FalkorClient.connect({
    host: HARNESS_HOST,
    port: HARNESS_PORT,
    graph,
    queryTimeoutMs,
    // C-STORE INV-19: a write's socket timeout is at least twice its TIMEOUT.
    writeSocketTimeoutMs: 2 * queryTimeoutMs,
  });
}

let verified: Promise<void> | undefined;

/**
 * Verifies the instance once per process: (c) the nonce, then (b) graph-key hygiene over GRAPH.LIST.
 * Memoized on the promise, so parallel first calls share one check and a failure reaches every
 * caller.
 */
function ensureVerified(): Promise<void> {
  verified ??= (async () => {
    const actual = await getHarnessKey(HARNESS_NONCE_KEY).catch((error: unknown) => {
      throw new Error(
        `Cannot reach a FalkorDB at ${HARNESS_HOST}:${HARNESS_PORT}: ${String(error)}\n  ${remedy(HARNESS_PORT)}`,
        { cause: error },
      );
    });
    assertNonce(readRecordedNonce(repoRoot(), HARNESS_PORT), actual, HARNESS_PORT);
    const guard = await connectTo(`${TEST_HARNESS_GRAPH_PREFIX}_guard`, QUERY_TIMEOUT_MS);
    try {
      const foreign = foreignGraphs(await guard.listGraphs());
      if (foreign.length > 0) {
        throw new Error(
          `Refusing to run: the FalkorDB at ${HARNESS_HOST}:${HARNESS_PORT} holds ${foreign.length} ` +
            `graph(s) the harness does not own: ${foreign.slice(0, 10).join(', ')}.\n  ${remedy(HARNESS_PORT)}`,
        );
      }
    } finally {
      await guard.close();
    }
  })();
  return verified;
}

/** A test's private graph and the teardown that removes it. */
export interface TestGraph {
  readonly client: FalkorGraphClient;
  /** The isolated graph key; unique per call. */
  readonly key: string;
  /** Drops the graph key and closes the connection. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * Opens an isolated graph `cpg_test_<label>_<random>` on cpg-test, after the instance has proven
 * itself (port, key prefix, nonce). The key is materialised with `RETURN 1` (a read against a
 * missing key fails with "Invalid graph operation on empty key"), so a test starts from an empty
 * but present graph. `queryTimeoutMs` (default 30000) sets the connection's TIMEOUT; its
 * writeSocketTimeoutMs is twice that (C-STORE INV-19).
 */
export async function openTestGraph(
  label: string,
  options: { readonly queryTimeoutMs?: number } = {},
): Promise<TestGraph> {
  await ensureVerified();
  const key = testGraphKey(label, Math.random().toString(36).slice(2, 10));
  assertTestGraphKey(key);
  const client = await connectTo(key, options.queryTimeoutMs ?? QUERY_TIMEOUT_MS);
  await client.query('RETURN 1');
  let closed = false;
  return {
    client,
    key,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await client.dropGraph();
      } finally {
        await client.close();
      }
    },
  };
}
