// A FalkorDB of this test process's own with a small reply cap (BMO-203, C-STORE INV-31; controller
// decisions 353d and 353a Q3 (i)). REAL: every export. Only reply-cap.integration.test.ts uses it.
//
// cpg's compose instances (cpg-test, cpg-dev) run with RESULTSET_SIZE -1 (no cap), which is why no
// suite ever saw FalkorDB cut a reply; the image's own default is 10000, which cpg's store.mode
// docker and any FalkorDB started as documented run with. This starts the pinned image with
// RESULTSET_SIZE 50 so a fixture of a few hundred rows crosses the cap.
//
// Safety, in the order it applies:
// - It runs only when the FalkorDB suites are wanted: the cpg-test harness is usable on the port
//   CPG_TEST_FALKORDB_PORT picks (harnessAvailable), or CPG_TEST_FALKORDB_REQUIRED=1; then docker
//   must answer, else the suite skips (or, with CPG_TEST_FALKORDB_REQUIRED=1, fails).
// - It dials only the port docker published for the container id it started, on 127.0.0.1 (an
//   OS-chosen port, so never 6379 or another instance's), and proves the server's RESULTSET_SIZE is
//   50 before any test runs. It never changes a server's RESULTSET_SIZE.
// - The container is removed on every exit path: remove() (afterAll, so a failing test too), a
//   failed start, the process's exit, and, should the process be killed, its own lifetime (the
//   server runs under `timeout`, and `--rm` removes the container when it stops). `--memory 1g`.

import { spawnSync } from 'node:child_process';
import { DEFAULT_DOCKER_IMAGE, FalkorClient, waitForReady } from '@cpg/falkordb-service';
import type { FalkorGraphClient } from '../../src/falkor/types';
import { assertTestGraphKey, harnessAvailable, type TestGraph, testGraphKey } from './falkordb';

/** The reply cap the container runs with. */
export const SMALL_CAP = 50;

const HOST = '127.0.0.1';
const REQUIRED_ENV = 'CPG_TEST_FALKORDB_REQUIRED';
const QUERY_TIMEOUT_MS = 30_000;
/** The container's lifetime, s: it stops (and `--rm` removes it) even if nothing else does. */
const LIFETIME_S = 1800;
const DOCKER_TIMEOUT_MS = 120_000;
const RUN_SH = '/var/lib/falkordb/bin/run.sh';
const SERVER_COMMAND = ['redis-server', '--loadmodule', '/var/lib/falkordb/bin/falkordb.so'];
const SERVER_ARGS = `TIMEOUT_DEFAULT 30000 TIMEOUT_MAX 60000 RESULTSET_SIZE ${SMALL_CAP}`;

function docker(args: readonly string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync('docker', [...args], { encoding: 'utf8', timeout: DOCKER_TIMEOUT_MS });
  return {
    status: result.error === undefined ? result.status : null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? String(result.error ?? ''),
  };
}

/**
 * true when the small-cap suite should run here: the FalkorDB suites are wanted (the harness is
 * usable, or CPG_TEST_FALKORDB_REQUIRED=1) and `docker version` answers. With
 * CPG_TEST_FALKORDB_REQUIRED=1 and no docker it throws, so CI's falkordb job fails where it would
 * skip. Synchronous, for `describe.skipIf`.
 */
export function smallCapAvailable(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const required = env[REQUIRED_ENV] === '1';
  if (!required && !harnessAvailable(undefined, env)) return false;
  const probe = docker(['version', '--format', '{{.Server.Version}}']);
  if (probe.status === 0) return true;
  if (required) {
    throw new Error(
      `${REQUIRED_ENV}=1 and docker is not usable for the RESULTSET_SIZE ${SMALL_CAP} suite: ` +
        (probe.stderr.trim() || `exit ${String(probe.status)}`),
    );
  }
  return false;
}

/** The running small-cap server. */
export interface SmallCapServer {
  readonly containerId: string;
  readonly port: number;
  /** A private, empty graph `cpg_test_<label>_<random>` on this server, as openTestGraph's. */
  openGraph(label: string): Promise<TestGraph>;
  /** `docker rm --force`; safe to call twice. */
  remove(): void;
}

/** The host port docker published for the container's 6379, on 127.0.0.1 only. */
function publishedPort(containerId: string): number {
  const result = docker(['port', containerId, '6379/tcp']);
  const line = result.stdout.split('\n').find((l) => l.startsWith(`${HOST}:`));
  const port = Number(line?.slice(HOST.length + 1));
  if (result.status !== 0 || !Number.isInteger(port) || port <= 0) {
    throw new Error(
      `container ${containerId.slice(0, 12)} published no ${HOST} port: ${result.stdout}`,
    );
  }
  return port;
}

async function connect(port: number, graph: string): Promise<FalkorGraphClient> {
  return FalkorClient.connect({
    host: HOST,
    port,
    graph,
    queryTimeoutMs: QUERY_TIMEOUT_MS,
    // C-STORE INV-19: a write's socket timeout is at least twice its TIMEOUT.
    writeSocketTimeoutMs: 2 * QUERY_TIMEOUT_MS,
  });
}

/** Throws unless the server on `port` answers RESULTSET_SIZE = SMALL_CAP. */
async function assertCap(port: number): Promise<void> {
  const key = testGraphKey('reply cap probe', Math.random().toString(36).slice(2, 10));
  const client = await connect(port, key);
  try {
    const reply = await client.raw(['GRAPH.CONFIG', 'GET', 'RESULTSET_SIZE']);
    const flat = Array.isArray(reply) && Array.isArray(reply[0]) ? reply[0] : reply;
    if (!Array.isArray(flat) || Number(flat[1]) !== SMALL_CAP) {
      throw new Error(
        `the server on ${HOST}:${port} answers RESULTSET_SIZE ${JSON.stringify(reply)}, not ${SMALL_CAP}`,
      );
    }
  } finally {
    await client.close();
  }
}

/**
 * Starts the pinned image (DEFAULT_DOCKER_IMAGE) with RESULTSET_SIZE SMALL_CAP and waits until it
 * answers and proves its cap. A start that fails after `docker run` removes the container first.
 */
export async function startSmallCapServer(): Promise<SmallCapServer> {
  const name = `cpg-test-cap${SMALL_CAP}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const run = docker([
    'run',
    '--detach',
    '--rm',
    '--name',
    name,
    '--label',
    'cpg.test=reply-cap',
    '--memory',
    '1g',
    '--publish',
    `${HOST}::6379`,
    '--env',
    'BROWSER=0',
    '--env',
    `FALKORDB_ARGS=${SERVER_ARGS}`,
    '--entrypoint',
    'timeout',
    DEFAULT_DOCKER_IMAGE,
    String(LIFETIME_S),
    RUN_SH,
    ...SERVER_COMMAND,
  ]);
  const containerId = run.stdout.trim();
  if (run.status !== 0 || containerId === '') {
    if (containerId !== '') docker(['rm', '--force', containerId]);
    throw new Error(`docker run ${DEFAULT_DOCKER_IMAGE} failed: ${run.stderr.trim()}`);
  }
  let removed = false;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    docker(['rm', '--force', containerId]);
  };
  process.once('exit', remove);
  try {
    const port = publishedPort(containerId);
    await waitForReady({ host: HOST, port, timeoutMs: 2000, readyTimeoutMs: 60_000 });
    await assertCap(port);
    return {
      containerId,
      port,
      remove,
      async openGraph(label: string): Promise<TestGraph> {
        const key = testGraphKey(label, Math.random().toString(36).slice(2, 10));
        assertTestGraphKey(key);
        const client = await connect(port, key);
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
      },
    };
  } catch (error) {
    remove();
    throw error;
  }
}
