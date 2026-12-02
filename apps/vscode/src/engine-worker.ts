// REAL (BMO-155, sprint 71b, controller decisions 177b and 179): the engine worker's entry. It serves
// @cpg/engine's createEngine on the worker's port, with the port-backed watch backend serveEngine
// makes: the native watcher stays on the extension host's main thread, and nothing here loads it.
// Built to apps/vscode/dist/engine-worker.js; tools/engine-worker.test.mjs runs it as a real Worker
// (vitest cannot run it as a worker's entry).

import { parentPort } from 'node:worker_threads';
import { createEngine } from '@cpg/engine';
import { serveEngine } from './engine-server';

if (parentPort !== null)
  serveEngine(parentPort, (config, watchBackend) => createEngine(config, { watchBackend }));
