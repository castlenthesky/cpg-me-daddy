#!/usr/bin/env node
// REAL (U5.1.3, harness module): `bun run db:test:up|db:test:down|db:dev:up|db:dev:down`.
// Usage: node tools/falkordb-instance.mjs <up|down> <test|dev> [--destroy]
//   test: docker/falkordb.yml, compose project cpg-test, 127.0.0.1:6381, in-memory, nonce key
//         cpg:harness:instance, record node_modules/.cache/cpg/falkordb-test.json. `down` always
//         removes the (anonymous) volumes: the harness keeps nothing.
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

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const USAGE = 'usage: node tools/falkordb-instance.mjs <up|down> <test|dev> [--destroy]';

/** The instance record path, relative to the repo root. */
export const RECORD_FILES = {
  test: 'node_modules/.cache/cpg/falkordb-test.json',
  dev: 'node_modules/.cache/cpg/falkordb-dev.json',
};

/**
 * The compose-instance spec of `instance`, with paths resolved under `root`.
 * @param {'test' | 'dev'} instance
 * @param {string} [root]
 */
export function specFor(instance, root = ROOT) {
  // REAL
  if (instance === 'test') {
    return {
      label: 'test harness (cpg-test)',
      composeFile: join(root, 'docker/falkordb.yml'),
      project: 'cpg-test',
      service: 'falkordb',
      target: { host: '127.0.0.1', port: 6381 },
      nonceKey: 'cpg:harness:instance',
      instanceFile: join(root, RECORD_FILES.test),
      upFailureRemedy:
        'If that says "port is already allocated", another container owns 6381. Do NOT assume the\n' +
        'harness can use it: a PING there will answer, from that other container. Stop it first.',
      portMismatchRemedy: 'docker/falkordb.yml must publish 127.0.0.1:6381:6379.',
      uiLabel: 'read-only, cpg_test_* graphs only',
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
  const spec = specFor(parsed.instance, io.root);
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
