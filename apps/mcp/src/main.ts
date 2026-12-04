#!/usr/bin/env node
// cpg-mcp, the process wrapper (U10.1.1, C-MCP): the one file that reads process.argv, process.cwd and
// stdio, and the composition root (createEngine). Only the MCP transport writes stdout. Spawned by
// src/bin.test.ts; vitest cannot cover it.

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createEngine } from '@cpg/engine';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { parseArgs, USAGE } from './args';
import { attachGraph } from './graph-source';
import { buildServer } from './server';

/**
 * After stdin ends, the process exits within this many ms even when the engine still holds a
 * handle (a connect in flight): the one process.exit, and never on an engine error.
 */
const EXIT_DEADLINE_MS = 400;

/**
 * In order: point console.log/info/debug/warn at stderr; read the version from package.json; parse
 * argv (`--help` prints USAGE and `--version` the version, on stdout, exit 0; a `usage` refusal
 * prints `cpg-mcp: <message>` then USAGE on stderr, exit 2); refuse a workspace that is not a
 * directory (`cpg-mcp: workspace root is not a directory: <dir>`, exit 2); then attachGraph and
 * serveStdio with a factory giving buildServer(source, version), together, so tools/list never
 * waits on the store. When stdin ends or
 * closes: close the source and the stdio handle, and start the exit deadline (unref'd).
 */
// SEAT
function main(): void {
  void [readFileSync, statSync, join, createEngine, serveStdio, parseArgs, USAGE];
  void [attachGraph, buildServer, EXIT_DEADLINE_MS];
  throw new Error('SEAT: main (U10.1.1)');
}

main();
