#!/usr/bin/env node
// REAL (U5.1.3, harness module): `bun run db:test:up|db:test:down|db:dev:up|db:dev:down`.
// Usage: node tools/falkordb-instance.mjs <up|down> <test|dev> [--destroy]
//   test: docker/falkordb.yml, in-memory, nonce key cpg:harness:instance, on the harness port
//         CPG_TEST_FALKORDB_PORT picks (tools/lib/harness-ports.mjs; sprint 89h, owner decision
//         268): unset, 127.0.0.1:6381 as compose project cpg-test with the record
//         node_modules/.cache/cpg/falkordb-test.json; 6383, 6384 or 6385, its own project
//         cpg-test-<port>, Browser port and record falkordb-test-<port>.json. Any other value is a
//         usage error before anything runs. `up` and `down` touch only the selected port's project,
//         so one lane's down never stops another's instance. `down` always removes the (anonymous)
//         volumes: the harness keeps nothing.
//   dev:  docker/falkordb.dev.yml, compose project cpg-dev, 127.0.0.1:6382, AOF+RDB, nonce key
//         cpg:dev:instance, record node_modules/.cache/cpg/falkordb-dev.json. `down` keeps the
//         cpg-dev-falkordb-data volume; `down dev --destroy` deletes it and also requires
//         CPG_DEV_DB_DESTROY=1 (two gates, because this runs non-interactively and there is no
//         prompt to confirm against).
// `up` runs the provenance handshake (tools/lib/compose-instance.mjs). packages/store/test/support/
// falkordb.ts reads the test record and refuses an instance whose nonce differs.
// Exit 0 on success, 1 when docker or the handshake fails (the reason on stderr), 2 on a usage
// error. NEVER targets port 6379: that FalkorDB is the owner's.

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bringUpComposeInstance, takeDownComposeInstance } from './lib/compose-instance.mjs';
import { harnessInstance, harnessPortFrom } from './lib/harness-ports.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const USAGE = 'usage: node tools/falkordb-instance.mjs <up|down> <test|dev> [--destroy]';

/** The instance record path, relative to the repo root (test: the default port 6381's). */
export const RECORD_FILES = {
  test: 'node_modules/.cache/cpg/falkordb-test.json',
  dev: 'node_modules/.cache/cpg/falkordb-dev.json',
};

/**
 * The compose-instance spec of `instance`, with paths resolved under `root`. For `test`, `port` is
 * the harness port (default 6381) and the spec is harnessInstance(port)'s: project, label
 * `test harness (<project>)`, target 127.0.0.1:<port>, instanceFile <root>/<recordFile>, the
 * remedies naming <port> (upFailureRemedy: `If that says "port is already allocated", another
 * container owns <port>. Do NOT assume the` + the rest as today; portMismatchRemedy:
 * `docker/falkordb.yml must publish 127.0.0.1:<port>:6379 (CPG_TEST_COMPOSE_PORT).`), and
 * `composeEnv`, the three variables docker/falkordb.yml requires:
 *   { CPG_TEST_COMPOSE_PROJECT: <project>, CPG_TEST_COMPOSE_PORT: '<port>',
 *     CPG_TEST_COMPOSE_UI_PORT: '<uiPort>' }
 * A port that is not a harness port throws (harnessInstance). `dev` ignores `port` and has no
 * composeEnv.
 * @param {'test' | 'dev'} instance
 * @param {string} [root]
 * @param {number} [port]
 */
export function specFor(instance, root = ROOT, port = 6381) {
  // REAL
  if (instance === 'test') {
    const inst = harnessInstance(port);
    return {
      label: `test harness (${inst.project})`,
      composeFile: join(root, 'docker/falkordb.yml'),
      project: inst.project,
      service: 'falkordb',
      target: { host: '127.0.0.1', port },
      nonceKey: 'cpg:harness:instance',
      instanceFile: join(root, inst.recordFile),
      upFailureRemedy:
        `If that says "port is already allocated", another container owns ${port}. Do NOT assume the\n` +
        'harness can use it: a PING there will answer, from that other container. Stop it first.',
      portMismatchRemedy: `docker/falkordb.yml must publish 127.0.0.1:${port}:6379 (CPG_TEST_COMPOSE_PORT).`,
      uiLabel: 'read-only, cpg_test_* graphs only',
      composeEnv: {
        CPG_TEST_COMPOSE_PROJECT: inst.project,
        CPG_TEST_COMPOSE_PORT: String(port),
        CPG_TEST_COMPOSE_UI_PORT: String(inst.uiPort),
      },
    };
  }
  if (instance === 'dev') {
    return {
      label: 'dev instance (cpg-dev)',
      composeFile: join(root, 'docker/falkordb.dev.yml'),
      project: 'cpg-dev',
      service: 'falkordb',
      target: { host: '127.0.0.1', port: 6382 },
      nonceKey: 'cpg:dev:instance',
      instanceFile: join(root, RECORD_FILES.dev),
      upFailureRemedy:
        'If that says "port is already allocated", another container owns 6382. Stop it, or point\n' +
        '`store.falkor.port` in cpg.config.yaml at an instance you run yourself.',
      portMismatchRemedy: 'docker/falkordb.dev.yml must publish 127.0.0.1:6382:6379.',
      uiLabel: 'READ-WRITE: real data, runs arbitrary Cypher',
    };
  }
  throw new Error(`unknown instance '${String(instance)}'`);
}

/**
 * Parses `<up|down> <test|dev> [--destroy]`. Returns `{ action, instance, destroy }`, or
 * `{ error }` naming what is wrong. `--destroy` is accepted only with `down dev`.
 * @param {readonly string[]} argv
 */
export function parseArgs(argv) {
  // REAL
  const flags = argv.filter((a) => a.startsWith('--'));
  const words = argv.filter((a) => !a.startsWith('--'));
  const unknown = flags.find((f) => f !== '--destroy');
  if (unknown !== undefined) return { error: `unknown flag '${unknown}'` };
  if (words.length !== 2) return { error: 'expected exactly <up|down> <test|dev>' };
  const [action, instance] = words;
  if (action !== 'up' && action !== 'down') return { error: `unknown action '${action}'` };
  if (instance !== 'test' && instance !== 'dev') return { error: `unknown instance '${instance}'` };
  const destroy = flags.includes('--destroy');
  if (destroy && !(action === 'down' && instance === 'dev')) {
    return { error: '--destroy applies only to `down dev`' };
  }
  return { action, instance, destroy };
}

/**
 * Runs the command. Returns the exit code; writes messages to `io.stderr` / through `deps.log`.
 * For `test` (up and down alike) it first reads CPG_TEST_FALKORDB_PORT from `io.env`
 * (harnessPortFrom): a refused value writes `falkordb-instance: <error>` and a newline to stderr
 * and exits 2 with no docker call; otherwise the spec is specFor('test', root, port). `dev` never
 * reads the variable.
 * @param {readonly string[]} argv
 * @param {{ env?: Record<string, string | undefined>, root?: string, deps?: object, stderr?: (s: string) => void }} [io]
 * @returns {Promise<number>}
 */
export async function main(argv, io = {}) {
  // REAL
  const env = io.env ?? process.env;
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    stderr(`falkordb-instance: ${parsed.error}\n${USAGE}\n`);
    return 2;
  }
  let port = 6381;
  if (parsed.instance === 'test') {
    const picked = harnessPortFrom(env);
    if ('error' in picked) {
      stderr(`falkordb-instance: ${picked.error}\n`);
      return 2;
    }
    port = picked.port;
  }
  const spec = specFor(parsed.instance, io.root, port);
  if (parsed.action === 'down') {
    if (parsed.destroy && env['CPG_DEV_DB_DESTROY'] !== '1') {
      stderr(
        'falkordb-instance: --destroy also requires CPG_DEV_DB_DESTROY=1, so it can never fire by accident:\n' +
          '  CPG_DEV_DB_DESTROY=1 node tools/falkordb-instance.mjs down dev --destroy\n' +
          'This permanently deletes the cpg-dev-falkordb-data volume and every index it holds.\n',
      );
      return 1;
    }
    // The test harness is in-memory: always drop its volumes. The dev volume only on --destroy.
    const destroy = parsed.instance === 'test' || parsed.destroy;
    return takeDownComposeInstance(spec, { destroy }, io.deps);
  }
  try {
    await bringUpComposeInstance(spec, io.deps);
    return 0;
  } catch (error) {
    stderr(`\n${error instanceof Error ? error.message : String(error)}\n\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
