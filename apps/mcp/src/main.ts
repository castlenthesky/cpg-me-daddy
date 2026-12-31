#!/usr/bin/env node
// cpg-mcp, the process wrapper (U10.1.1, C-MCP): the one file that reads process.argv, process.cwd and
// stdio, and the composition root (createEngine). Only the MCP transport writes stdout. Spawned by
// src/bin.test.ts; vitest cannot cover it.

import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format } from 'node:util';
import type {
  bundledBasedpyright,
  createEngine,
  isFileSync,
  locateBasedpyright,
  locateCpython,
  nodeProcessHost,
  trackedIgnored,
  tyFinder,
} from '@cpg/engine';
import type { serveStdio } from '@modelcontextprotocol/server/stdio';
import { parseArgs, USAGE } from './args';
import type { attachGraph } from './graph-source';
import type { buildServer } from './server';

/**
 * Loads CommonJS from this file. Not import(): that would load the SDK's ESM build beside the CJS
 * build server.ts requires, two copies of its classes.
 */
const load = createRequire(__filename);

/**
 * After stdin ends, the process exits within this many ms even when the engine still holds a
 * handle (a connect in flight): the one process.exit, and never on an engine error.
 */
const EXIT_DEADLINE_MS = 400;

function versionOf(): string {
  const raw: unknown = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'version' in raw &&
    typeof raw.version === 'string'
  ) {
    return raw.version;
  }
  throw new Error('cpg-mcp: package.json has no version');
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** One console line, formatted as console formats it, on stderr. stdout stays the transport's. */
const writeStderr: Console['log'] = (...args) => {
  process.stderr.write(`${format(...args)}\n`);
};

/** console.log/info/debug/warn write one line to stderr. stdout stays the transport's. */
function pointConsoleAtStderr(): void {
  console.log = writeStderr;
  console.info = writeStderr;
  console.debug = writeStderr;
  console.warn = writeStderr;
}

/**
 * In order: point console.log/info/debug/warn at stderr; read the version from package.json; parse
 * argv (`--help` prints USAGE and `--version` the version, on stdout, exit 0; a `usage` refusal
 * prints `cpg-mcp: <message>` then USAGE on stderr, exit 2); refuse a workspace that is not a
 * directory (`cpg-mcp: workspace root is not a directory: <dir>`, exit 2); then attachGraph and
 * serveStdio with a factory giving buildServer(source, version), together, so tools/list never
 * waits on the store. When stdin ends or closes: close the source and the stdio handle, and start
 * the exit deadline (unref'd).
 */
// REAL
function main(): void {
  pointConsoleAtStderr();
  const version = versionOf();
  const args = parseArgs(process.argv.slice(2), process.cwd());
  if (args.kind === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (args.kind === 'version') {
    process.stdout.write(`${version}\n`);
    return;
  }
  if (args.kind === 'usage') {
    process.exitCode = 2;
    process.stderr.write(`cpg-mcp: ${args.message}\n${USAGE}\n`);
    return;
  }
  if (!isDirectory(args.workspace)) {
    process.exitCode = 2;
    process.stderr.write(`cpg-mcp: workspace root is not a directory: ${args.workspace}\n`);
    return;
  }

  // Loaded only once argv is accepted. A top-level import of the engine pulls in node:assert, and
  // Node 24 then warns about NO_COLOR versus FORCE_COLOR on stderr, which --help must leave empty.
  serve(args.workspace, args.config, version);
}

/** One line of the server's on stderr. */
function log(line: string): void {
  process.stderr.write(`cpg-mcp: ${line}\n`);
}

function serve(workspace: string, configFile: string | undefined, version: string): void {
  const engine: {
    createEngine: typeof createEngine;
    isFileSync: typeof isFileSync;
    locateBasedpyright: typeof locateBasedpyright;
    bundledBasedpyright: typeof bundledBasedpyright;
    locateCpython: typeof locateCpython;
    nodeProcessHost: typeof nodeProcessHost;
    trackedIgnored: typeof trackedIgnored;
    tyFinder: typeof tyFinder;
  } = load('@cpg/engine');
  const stdio: { serveStdio: typeof serveStdio } = load('@modelcontextprotocol/server/stdio');
  const graph: { attachGraph: typeof attachGraph } = load('./graph-source.js');
  const server: { buildServer: typeof buildServer } = load('./server.js');
  const askGit = (root: string): ReturnType<typeof trackedIgnored> =>
    engine.trackedIgnored(root, process.env);
  /** Finds ty, and downloads the pinned one once when there is none (sprint 15D). */
  const findTy = engine.tyFinder({ env: process.env, say: log });
  const source = graph.attachGraph({
    workspace,
    configFile,
    version,
    // PV1a (decision 348d Q1): this host's environment says where each CPython release is.
    createEngine: (config) =>
      engine.createEngine(config, {
        // Asked only where the configuration turns ty off and basedpyright on (loop 15 decision 696).
        locateChecker: () =>
          engine.locateBasedpyright(process.env, engine.isFileSync, engine.bundledBasedpyright()),
        locateTy: findTy,
        locatePython: engine.locateCpython(
          process.env,
          engine.isFileSync,
          engine.nodeProcessHost(),
          { cwd: tmpdir() },
        ),
        trackedIgnored: askGit,
      }),
    trackedIgnored: askGit,
    log,
    now: () => Date.now(),
  });
  const handle = stdio.serveStdio(() => server.buildServer(source, version));
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    void source.close();
    handle.close().catch((error: unknown) => {
      process.stderr.write(`cpg-mcp: closing stdio failed: ${String(error)}\n`);
    });
    setTimeout(() => {
      process.exit(0);
    }, EXIT_DEADLINE_MS).unref();
  };
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
}

main();
