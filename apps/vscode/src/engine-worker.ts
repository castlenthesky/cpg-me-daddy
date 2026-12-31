// REAL (BMO-155, sprint 71b, controller decisions 177b and 179): the engine worker's entry. It serves
// @cpg/engine's createEngine on the worker's port, with the port-backed watch backend serveEngine
// makes: the native watcher stays on the extension host's main thread, and nothing here loads it.
// Built to apps/vscode/dist/engine-worker.js; tools/engine-worker.test.mjs runs it as a real Worker
// (vitest cannot run it as a worker's entry).

import { tmpdir } from 'node:os';
import { parentPort } from 'node:worker_threads';
import {
  bundledBasedpyright,
  createEngine,
  isFileSync,
  locateBasedpyright,
  locateCpython,
  nodeProcessHost,
  trackedIgnored,
  tyFinder,
} from '@cpg/engine';

/**
 * Owner decision 2026-12-22: basedpyright is on by default, so this host finds it too: on PATH, or
 * the one installed with cpg, which this process's own binary runs; under Electron that binary is
 * node only with ELECTRON_RUN_AS_NODE=1, so the installed one is offered only then.
 */
const runsAsNode =
  process.versions['electron'] === undefined || process.env['ELECTRON_RUN_AS_NODE'] === '1';
import { serveEngine } from './engine-server';

if (parentPort !== null)
  serveEngine(parentPort, (config, watchBackend, ty) =>
    createEngine(config, {
      watchBackend,
      locateChecker: () =>
        locateBasedpyright(process.env, isFileSync, runsAsNode ? bundledBasedpyright() : undefined),
      // Downloads the pinned ty once for the extension host's life, not this worker's (sprint 15D).
      locateTy: tyFinder({ env: process.env, ...ty }),
      // PV1a (decision 348d Q1): this host's environment says where each CPython release is.
      locatePython: locateCpython(process.env, isFileSync, nodeProcessHost(), { cwd: tmpdir() }),
      trackedIgnored: (root) => trackedIgnored(root, process.env),
    }),
  );
