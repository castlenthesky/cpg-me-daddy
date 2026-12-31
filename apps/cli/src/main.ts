#!/usr/bin/env -S node --max-semi-space-size=4
// Controller decision 177a (BMO-155, spike 68): --max-semi-space-size=4 caps V8's young
// generation, which sets the index's peak RSS (425 to 293 MB on yggdrasil). `env -S` splits the
// flag because the Linux kernel passes everything after the interpreter as one argument.

// The shebang wrapper: the one file that reads process.argv/env/stdio, and it assigns
// process.exitCode and nothing else (never process.exit, so stdout always drains; I-3, I-4).
// Exercised by tools/check-cli-bin.mjs, which spawns the built dist/main.js.

import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createEngine,
  isFileSync,
  bundledBasedpyright,
  locateBasedpyright,
  locateTypescript,
  locateCpython,
  nodeProcessHost,
  trackedIgnored,
  tyFinder,
} from '@cpg/engine';
import { gitRunner } from './git-changes';
import { resolveInspectorBin, spawnInspector } from './inspector-process';
import type { Io, Manifest } from './io';
import { run } from './run';

const pkg: { version?: unknown; bin?: Record<string, unknown> } = JSON.parse(
  readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
);
const bin = Object.keys(pkg.bin ?? {})[0];
if (typeof pkg.version !== 'string' || bin === undefined)
  throw new Error('@cpg/cli package.json has no version or bin');
const manifest: Manifest = { bin, version: pkg.version };

const io: Io = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  status: (line) => {
    if (process.stderr.isTTY) process.stderr.write(`\r\x1b[2K${line}`);
  },
  env: process.env,
  stdin: {
    // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- @types/node says boolean; at runtime isTTY is undefined off a TTY
    isTty: process.stdin.isTTY === true,
    readText: async () => {
      let text = '';
      for await (const chunk of process.stdin) text += String(chunk);
      return text;
    },
  },
  // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- as above: undefined off a TTY
  isTty: { out: process.stdout.isTTY === true, err: process.stderr.isTTY === true },
  now: () => Date.now(),
};

const askGit = (root: string): ReturnType<typeof trackedIgnored> =>
  trackedIgnored(root, process.env);

/** Finds ty, and downloads the pinned one once when there is none (sprint 15D). */
const findTy = tyFinder({
  env: process.env,
  // On a terminal the progress line stands where this one goes.
  say: (line) => io.err(`${process.stderr.isTTY ? '\r\x1b[2K' : ''}cpg: ${line}`),
});

const controller = new AbortController();
process.once('SIGINT', () => controller.abort());

// Composition root (03-architecture §2 rule 3): run() calls createEngine once the config has
// resolved, and the engine builds its own sinks from the consumer switches (owner decision 5a).
void run(process.argv.slice(2), io, {
  manifest,
  trackedIgnored: askGit,
  // Decision 301: the CLI is the host that reads the environment to find basedpyright (decision 141).
  // PV1a (decision 348d Q1): and to find each CPython release.
  createEngine: (config) =>
    createEngine(config, {
      locateChecker: () => locateBasedpyright(process.env, isFileSync, bundledBasedpyright()),
      locateTy: findTy,
      // U9.1.3 (decision 542): and to find typescript for the workspace being indexed.
      locateTypescript: (root) => locateTypescript(process.env, root, isFileSync),
      locatePython: locateCpython(process.env, isFileSync, nodeProcessHost(), { cwd: tmpdir() }),
      trackedIgnored: askGit,
    }),
  startInspector: (handlers) =>
    resolveInspectorBin().then((inspectorBin) =>
      spawnInspector(inspectorBin, { ...handlers, log: (line) => io.err(line) }),
    ),
  git: gitRunner(process.env),
  cwd: process.cwd(),
  signal: controller.signal,
  doctorEnv: { nodeVersion: process.versions.node },
  // SIGHUP is heard only while a watch is subscribed (decision 79).
  rescan: {
    subscribe(listener) {
      process.on('SIGHUP', listener);
      return () => {
        process.off('SIGHUP', listener);
      };
    },
  },
}).then((code) => {
  process.exitCode = code;
});
