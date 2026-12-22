// A rule nobody has seen fail is not a gate (L-31). Each case builds a throwaway
// repository, plants exactly one violation, and asserts check-deps rejects it
// with the right rule. The clean cases prove the gate is not vacuously red.
// The three tier violations U0.2.2 names are planted on the real tree by
// tools/prove-gates.mjs instead, so they are not repeated here.
// The cases call checkDeps and report in-process (issue #111: a node spawn per case cost about 45 s
// of the suite); the `check-deps CLI` cases spawn the script itself, so its exit status, streams and
// default root stay proven, and the prove-gates check:deps cases run the real CLI on the real tree.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDeps, report } from './check-deps.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-deps.mjs');
const roots = [];

function plant(files) {
  const root = mkdtempSync(join(tmpdir(), 'check-deps-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

// What the CLI would exit with and print, without the process.
function run(files) {
  const { status, text } = report(checkDeps(plant(files)));
  return { status, out: text };
}

const spawnCli = (args, cwd) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });

const CLEAN = {
  'packages/model/src/index.ts': 'export const x = 1;\n',
  'apps/vscode/src/extension.ts':
    "import * as vscode from 'vscode';\nimport { x } from '@cpg/model';\nimport { join } from 'node:path';\n",
  'apps/cli/src/main.ts': "import { readFileSync } from 'fs';\nimport { x } from '@cpg/model';\n",
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-deps CLI', () => {
  it('exits 1 with the count and each violation on stderr, and 0 with ok on stdout', () => {
    const bad = spawnCli([
      plant({ ...CLEAN, 'packages/model/src/host.ts': "import * as vscode from 'vscode';\n" }),
    ]);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe('');
    expect(bad.stderr).toBe(
      'check-deps: 2 violation(s)\n\n' +
        '  packages/model/src/host.ts:1  [host-sdk] package "model" imports vscode; core must run under plain node\n' +
        '  packages/model/src/host.ts:1  [model-zero-deps] @cpg/model imports "vscode"; it must have none\n',
    );
    const good = spawnCli([plant(CLEAN)]);
    expect(good.status).toBe(0);
    expect(good.stdout).toBe('check-deps: ok\n');
    expect(good.stderr).toBe('');
  });

  it('checks the repository it lives in when given no root, wherever it runs from', () => {
    // The working directory holds a violation: a CLI that read it instead of its own repository
    // would exit 1. The repository itself passes check-deps (`bun run check` runs it).
    const cwd = plant({ ...CLEAN, 'packages/model/src/host.ts': "import 'vscode';\n" });
    const r = spawnCli([], cwd);
    expect(r.stdout).toBe('check-deps: ok\n');
    expect(r.status).toBe(0);
    // It checks the whole repository in a child process: 1.5 s alone, past 5 s on CI under the
    // coverage run's load, and growing with the repository (owner, 2026-12-20).
  }, 20_000);

  it('importing it runs no check: nothing is printed and the process goes on', () => {
    // This file imported it above and is still running; report() prints nothing either.
    expect(report([]).text).toBe('check-deps: ok\n');
  });
});

describe('check-deps passes a clean two-tier tree', () => {
  it('accepts the clean fixture, including apps/vscode importing its own SDK', () => {
    const { status, out } = run(CLEAN);
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('does not read a quoted keyword inside a string as an import', () => {
    const { status, out } = run({
      ...CLEAN,
      'packages/model/src/messages.ts':
        "export const a = (xs: string[]) => `declared 'from' set [${xs.join(', ')}]`;\n" +
        "export const b = \"the 'import' and 'require' keywords\";\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('lets packages/engine define createEngine, its tests and apps/* call it, and a comment name it', () => {
    const { status, out } = run({
      ...CLEAN,
      'packages/engine/src/engine.ts':
        '// createEngine() is the composition root\nexport function createEngine(config) {\n  return config;\n}\n',
      'packages/engine/src/engine.test.ts':
        "import { createEngine } from './engine';\ncreateEngine({});\n",
      'apps/cli/src/main.ts': "import { createEngine } from '@cpg/engine';\ncreateEngine({});\n",
      // a re-export and comments of every form name it without calling it
      'packages/engine/src/index.ts': "export { createEngine } from './engine';\n",
      'packages/sink/src/notes.ts':
        "import type { createEngine } from '@cpg/engine';\n// see createEngine() in apps/cli\n/* createEngine() wires\n * createEngine(config, deps) here\n */\nexport type E = typeof createEngine;\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('lets packages/engine know more than one sibling', () => {
    const { status } = run({
      ...CLEAN,
      'packages/engine/src/index.ts': "import '@cpg/watch';\nimport '@cpg/parse';\n",
    });
    expect(status).toBe(0);
  });
});

describe('check-deps rejects every planted violation', () => {
  const cases = [
    [
      'side-effect vscode import in packages/foo',
      'packages/foo/src/probe.ts',
      "import 'vscode';\n",
      'host-sdk',
    ],
    [
      'double-quoted side-effect import in packages/foo',
      'packages/foo/src/probe.ts',
      'import "vscode";\n',
      'host-sdk',
    ],
    [
      'export * from vscode in packages/foo',
      'packages/foo/src/probe.ts',
      "export * from 'vscode';\n",
      'host-sdk',
    ],
    [
      'a multi-line import whose from is on a later line',
      'packages/foo/src/probe.ts',
      "import type {\n  Uri,\n}\n  from\n  'vscode';\n",
      'host-sdk',
    ],
    [
      'the MCP SDK in packages/foo',
      'packages/foo/src/probe.ts',
      "import { Server } from '@modelcontextprotocol/sdk/server';\n",
      'host-sdk',
    ],
    [
      'a DOM global in packages/foo',
      'packages/foo/src/probe.ts',
      'export const w = document.body;\n',
      'host-sdk',
    ],
    [
      'window, a DOM global, in packages/foo',
      'packages/foo/src/probe.ts',
      'export const h = window.location.href;\n',
      'host-sdk',
    ],
    [
      'a vscode require in stale packages/foo/dist',
      'packages/foo/dist/probe.js',
      'const v = require("vscode");\n',
      'host-sdk',
    ],
    ['vscode in apps/cli', 'apps/cli/src/probe.ts', "import 'vscode';\n", 'app-tier'],
    [
      'an arbitrary npm package in apps/cli',
      'apps/cli/src/probe.ts',
      "import chalk from 'chalk';\n",
      'app-tier',
    ],
    [
      'a deep import in apps/vscode',
      'apps/vscode/src/probe.ts',
      "import { x } from '@cpg/model/dist/x';\n",
      'deep-import',
    ],
    [
      'a runtime dep in @cpg/model',
      'packages/model/src/probe.ts',
      "import yaml from 'yaml';\n",
      'model-zero-deps',
    ],
    [
      'a createEngine() call in packages/foo',
      'packages/foo/src/probe.ts',
      "import { createEngine } from '@cpg/engine';\nexport const e = createEngine({}, { sinks: [] });\n",
      'engine-call-site',
    ],
    [
      'a createEngine() call next to its definition in packages/engine/src/engine.ts',
      'packages/engine/src/engine.ts',
      'export function createEngine(c) {\n  return c;\n}\nexport const e = createEngine({});\n',
      'engine-call-site',
    ],
    [
      'a createEngine() call inside packages/engine itself',
      'packages/engine/src/boot.ts',
      "import { createEngine } from './engine';\nexport const e = createEngine ({}, { sinks: [] });\n",
      'engine-call-site',
    ],
    [
      'a composition root in packages/foo',
      'packages/foo/src/probe.ts',
      "import '@cpg/watch';\nimport '@cpg/parse';\n",
      'composition-root',
    ],
    [
      'a NUL byte',
      'packages/foo/src/probe.ts',
      `export const s = 1;${String.fromCharCode(0)}\n`,
      'nul-byte',
    ],
  ];

  it.each(cases)('%s', (_name, path, text, rule) => {
    const { status, out } = run({ ...CLEAN, [path]: text });
    expect(status).toBe(1);
    expect(out).toContain(`[${rule}]`);
  });
});

const contract = (text) => ({ ...CLEAN, 'packages/resolve/src/contract.ts': text });

describe('rule 7: seam contract.ts imports types only', () => {
  const MODEL = "import type { WorkspacePath } from '@cpg/model';\n";

  it.each([
    ['multi-line import type', "import type {\n  A,\n  B,\n} from '@cpg/model';\n"],
    ['import type * as N', "import type * as M from '@cpg/model';\n"],
    ['export type { } from', "export type { A } from '@cpg/model';\n"],
    ['export type * from', "export type * from '@cpg/model';\n"],
    [
      'two consecutive import types with no semicolons',
      "import type { A } from '@cpg/model'\nimport type { B } from '@cpg/model'\nexport type R = A | B\n",
    ],
    ['export type * as N from', "export type * as N from '@cpg/model';\n"],
    ['import type with no semicolon', "import type { A } from '@cpg/model'\nexport type R = A\n"],
    // U2c.3: the scanner skips comments, so a specifier inside one is no longer a false positive,
    // and a statement is type-only by the parse tree, not by a regex over its text
    [
      'a quoted specifier inside a comment',
      "// see import { x } from '@cpg/model'\nexport type R = 1;\n",
    ],
    ['an import type with a comment inside', "import type /* c */ { A } from '@cpg/model';\n"],
    [
      'a disallowed import type inside a block comment',
      "/*\nimport type { X } from '@cpg/sink';\n*/\nexport type R = 1;\n",
    ],
  ])('accepts %s', (_name, text) => {
    const { status, out } = run(contract(text));
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('applies rule 7 to packages/watch/src/contract.ts too (not scoped to resolve)', () => {
    const { status, out } = run({
      ...CLEAN,
      'packages/watch/src/contract.ts':
        "import { x } from '@cpg/model';\nexport type R = typeof x;\n",
    });
    expect(status).toBe(1);
    expect(out).toContain('[contract-types-only]');
  });

  it('exempts apps/**/contract.ts from rule 7 (apps may load anything their tier allows)', () => {
    const { status } = run({
      ...CLEAN,
      'apps/cli/src/contract.ts': "import { x } from '@cpg/model';\nexport const y = x;\n",
    });
    expect(status).toBe(0);
  });

  it('accepts a value import of @cpg/model in a NON-contract file (scoped by basename)', () => {
    const { status } = run({
      ...CLEAN,
      'packages/resolve/src/chain.ts':
        "import { WORKSPACE_ROOT } from '@cpg/model';\nexport const r = WORKSPACE_ROOT;\n",
    });
    expect(status).toBe(0);
  });

  it.each([
    [
      'a value import',
      "import { WORKSPACE_ROOT } from '@cpg/model';\nexport type R = typeof WORKSPACE_ROOT;\n",
    ],
    ['an inline { type X }', "import { type WorkspacePath } from '@cpg/model';\n"],
    ['require()', "const m = require('@cpg/model');\n"],
    ['import()', "export type T = Promise<unknown>;\nconst m = import('@cpg/model');\n"],
    ['a bare side-effect import', "import '@cpg/model';\n"],
    ['a braced value re-export', "export { X } from '@cpg/model';\n"],
    ['a namespace value import', "import * as M from '@cpg/model';\nexport type R = typeof M;\n"],
    ['a default value import', "import M from '@cpg/model';\nexport type R = typeof M;\n"],
    ['export * (a value re-export)', "export * from '@cpg/model';\n"],
    ['import type from a disallowed package', "import type { X } from '@cpg/sink';\n"],
    ['import type from a relative path', "import type { X } from './local';\n"],
    ['an import type node in a type position', "export type R = import('@cpg/model').X;\n"],
  ])('rejects %s', (_name, text) => {
    const { status, out } = run(contract(text));
    expect(status).toBe(1);
    expect(out).toContain('[contract-types-only]');
  });

  it.each([
    ['a disallowed package', "import type { X } from '@cpg/sink';\n", /imports "@cpg\/sink"/],
    ['a relative path', "import type { X } from './local';\n", /imports ".\/local"/],
    ['a value import', "import { X } from '@cpg/model';\n", /loads "@cpg\/model" at runtime/],
  ])('names the right violation for %s', (_name, text, message) => {
    const { out } = run(contract(text));
    expect(out).toMatch(message);
  });

  it.each([
    ["export type R = Foo\nimport { WORKSPACE_ROOT } from '@cpg/model'\n"],
    ["interface I { a: string }\nimport { X } from '@cpg/model'\n"],
  ])('rejects the semicolon-less bypass on line 2: %j', (text) => {
    const { status, out } = run(contract(text));
    expect(status).toBe(1);
    expect(out).toMatch(/contract\.ts:2 +\[contract-types-only\]/);
  });

  it('pins the line of a disallowed multi-line import type to its statement start', () => {
    const { out } = run(contract(MODEL + "import type {\n  A,\n  B,\n} from '@cpg/sink';\n"));
    expect(out).toMatch(/contract\.ts:2 +\[contract-types-only\].*@cpg\/sink/);
  });

  it('reports a runtime import after a multi-line type import on its true line', () => {
    const { out } = run(
      contract(
        "import type {\n  A,\n  B,\n} from '@cpg/model';\nimport { X } from '@cpg/model';\n",
      ),
    );
    expect(out).toMatch(/contract\.ts:5 +\[contract-types-only\]/);
  });
});

// Loop 13 decision 552: a contract split by topic. contract.ts re-exports the types of contract/<topic>.ts,
// and each topic is held to the rule contract.ts is.
const split = (files) => ({
  ...CLEAN,
  'packages/resolve/src/contract.ts': "export type { A } from './contract/a';\n",
  'packages/resolve/src/contract/a.ts':
    "import type { WorkspacePath } from '@cpg/model';\nimport type { B } from './b';\nexport type A = B | WorkspacePath;\n",
  'packages/resolve/src/contract/b.ts': 'export type B = 1;\n',
  ...files,
});

describe('rule 7: a seam contract split into contract/<topic>.ts', () => {
  it('accepts type-only re-exports of topics, and a topic naming another or @cpg/model', () => {
    expect(run(split({}))).toEqual({ status: 0, out: 'check-deps: ok\n' });
  });

  const A = 'packages/resolve/src/contract/a.ts';
  const TOP = 'packages/resolve/src/contract.ts';
  it.each([
    ['a value re-export of a topic', TOP, "export { A } from './contract/a';\n"],
    ['a topic that is no file', TOP, "export type { A } from './contract/gone';\n"],
    ['a path below a topic', TOP, "export type { A } from './contract/a/b';\n"],
    ['a topic by a path of its own', TOP, "export type { A } from '../src/contract/a';\n"],
    ['a value import in a topic', A, "import { X } from '@cpg/model';\nexport type A = X;\n"],
    ['a disallowed package in a topic', A, "export type { A } from '@cpg/sink';\n"],
    ['a file outside the contract in a topic', A, "export type { A } from '../chain';\n"],
    ['contract.ts itself in a topic', A, "export type { A } from '../contract';\n"],
  ])('rejects %s', (_name, path, text) => {
    const { status, out } = run(
      split({ 'packages/resolve/src/chain.ts': 'export type A = 1;\n', [path]: text }),
    );
    expect(status).toBe(1);
    expect(out).toContain(`${path}:1  [contract-types-only]`);
  });

  it('leaves a test beside the topics alone', () => {
    const { status } = run(
      split({ 'packages/resolve/src/contract/a.test.ts': "import { x } from '@cpg/model';\n" }),
    );
    expect(status).toBe(0);
  });
});

// Loop 13 decision 587 (sprint 13M): "types only" covers what a file exports as well as what it imports.
// Each row is one statement and whether TypeScript erases it: an export that leaves a name in the
// emitted JavaScript is refused, one that is erased under every setting is not.
const RUNTIME_EXPORTS = [
  ['export const', 'export const A = 1;\n'],
  ['export let', 'export let A = 1;\n'],
  ['export var', 'export var A = 1;\n'],
  ['export function', 'export function a() {}\n'],
  ['export async function', 'export async function a() {}\n'],
  ['export class', 'export class A {}\n'],
  ['export abstract class', 'export abstract class A {}\n'],
  ['export enum', 'export enum A {}\n'],
  ['export const enum (kept under isolatedModules)', 'export const enum A {}\n'],
  ['export namespace', 'export namespace A { export const b = 1; }\n'],
  // r2: tsc emits `exports.A = N.b`.
  ['export import x = N.y', 'export import A = N.b;\ndeclare namespace N { const b: 1; }\n'],
  ['export default of an expression', 'export default 1;\n'],
  ['export default function', 'export default function () {}\n'],
  ['export default class', 'export default class {}\n'],
  ['export =', 'export = 1;\n'],
  ['export { x } of a name of the file', 'export { a };\nconst a = 1;\n'],
  ['export { x as y }', 'export { a as b };\nconst a = 1;\n'],
  ['an inline export { type X }', 'export { type A };\ntype A = 1;\n'],
];
const ERASED_EXPORTS = [
  ['export type', 'export type A = 1;\n'],
  ['export interface', 'export interface A { b: 1 }\n'],
  ['export default interface', 'export default interface A { b: 1 }\n'],
  ['export type { X } of a name of the file', 'type A = 1;\nexport type { A };\n'],
  ['export declare const', 'export declare const A: unique symbol;\n'],
  ['export declare function', 'export declare function a(): void;\n'],
  ['export declare class', 'export declare class A {}\n'],
  ['export declare enum', 'export declare enum A {}\n'],
  ['export declare namespace', 'export declare namespace A { const b: 1; }\n'],
  ['export {} (it names nothing)', 'export {};\n'],
  [
    'an export inside a declared namespace',
    'declare namespace A { export const b: 1; }\nexport type C = typeof A.b;\n',
  ],
  ['a value the file keeps to itself', 'const a = 1;\nexport type A = typeof a;\n'],
  [
    'an export in a comment and in a string',
    "// export const a = 1;\nexport type A = 'export const a = 1';\n",
  ],
];

describe('rule 7: a seam contract exports no runtime value (loop 13 decision 587)', () => {
  const TOPIC = 'packages/resolve/src/contract/b.ts';

  it.each(RUNTIME_EXPORTS)('rejects %s in contract.ts and in a topic', (_name, text) => {
    const top = run(contract(text));
    expect(top.status).toBe(1);
    expect(top.out).toContain(
      'packages/resolve/src/contract.ts:1  [contract-types-only] resolve contract.ts exports a value;',
    );
    expect(top.out).toMatch(/^check-deps: 1 violation\(s\)/);
    const topic = run(split({ [TOPIC]: text }));
    expect(topic.status).toBe(1);
    expect(topic.out).toContain(
      `${TOPIC}:1  [contract-types-only] resolve contract/b.ts exports a value;`,
    );
  });

  it.each(ERASED_EXPORTS)('accepts %s', (_name, text) => {
    expect(run(contract(text))).toEqual({ status: 0, out: 'check-deps: ok\n' });
    expect(run(split({ [TOPIC]: text }))).toEqual({ status: 0, out: 'check-deps: ok\n' });
  });

  it('reports each runtime export once, on its own line, and a value re-export from a module as a load alone', () => {
    const { out } = run(
      split({
        [TOPIC]:
          "export type B = 1;\nexport const c = 1;\n\nexport function d() {}\nexport { A } from './a';\n",
      }),
    );
    expect(out).toMatch(/^check-deps: 3 violation\(s\)/);
    expect(out).toMatch(/b\.ts:2 +\[contract-types-only\] .*exports a value/);
    expect(out).toMatch(/b\.ts:4 +\[contract-types-only\] .*exports a value/);
    expect(out).toMatch(/b\.ts:5 +\[contract-types-only\] .*loads "\.\/a" at runtime/);
  });

  // Post-implementation (sabotage): a load is not reported a second time as an export.
  it('reports export import x = require() as a load alone', () => {
    const { out } = run(split({ [TOPIC]: "export import a = require('./a');\n" }));
    expect(out).toMatch(/^check-deps: 1 violation\(s\)/);
    expect(out).toMatch(/b\.ts:1 +\[contract-types-only\] .*loads "\.\/a" at runtime/);
  });

  it('leaves every other file free to export values: a sibling, a test beside the topics, an app contract', () => {
    const { status } = run(
      split({
        'packages/resolve/src/chain.ts': 'export const a = 1;\n',
        'packages/resolve/src/contract/b.test.ts': 'export const a = 1;\n',
        'apps/cli/src/contract.ts': 'export const a = 1;\n',
      }),
    );
    expect(status).toBe(0);
  });
});

// Loop 13 decision 587: rule 14. The CpgEngine port is types only (loop 13 decision 553), as a contract is,
// but its types may come from anywhere in the engine or its packages.
const port = (files) => ({
  ...CLEAN,
  'packages/engine/src/port.ts': "export type { A } from './port/a';\n",
  'packages/engine/src/port/a.ts':
    "import type { X } from '@cpg/extract';\nimport type { Y } from '../walker/walker';\nimport type { B } from './b';\nexport type A = B | X | Y;\n",
  'packages/engine/src/port/b.ts': 'export type B = 1;\n',
  ...files,
});

describe('rule 14: the engine port is types only (port-types-only)', () => {
  const TOP = 'packages/engine/src/port.ts';
  const TOPIC = 'packages/engine/src/port/b.ts';

  it('accepts type-only imports from any module, and type-only re-exports', () => {
    expect(run(port({}))).toEqual({ status: 0, out: 'check-deps: ok\n' });
  });

  it.each(RUNTIME_EXPORTS)('rejects %s in port.ts and in port/<topic>.ts', (_name, text) => {
    const top = run(port({ [TOP]: text }));
    expect(top.status).toBe(1);
    expect(top.out).toContain(`${TOP}:1  [port-types-only] engine port.ts exports a value;`);
    const topic = run(port({ [TOPIC]: text }));
    expect(topic.status).toBe(1);
    expect(topic.out).toContain(`${TOPIC}:1  [port-types-only] engine port/b.ts exports a value;`);
  });

  it.each(ERASED_EXPORTS)('accepts %s', (_name, text) => {
    expect(run(port({ [TOPIC]: text }))).toEqual({ status: 0, out: 'check-deps: ok\n' });
  });

  it.each([
    ['a value import', "import { x } from '../walker/walker';\n", '../walker/walker'],
    ['an inline { type X }', "import { type X } from '@cpg/model';\n", '@cpg/model'],
    ['a side-effect import', "import './a';\n", './a'],
    ['a value re-export', "export { A } from './a';\n", './a'],
    ['export *', "export * from './a';\n", './a'],
    ['require()', "const a = require('./a');\n", './a'],
    ['an import type node', "export type R = import('./a').A;\n", './a'],
  ])('rejects %s', (_name, text, spec) => {
    for (const [path, name] of [
      [TOP, 'port.ts'],
      [TOPIC, 'port/b.ts'],
    ]) {
      const { status, out } = run(port({ [path]: text }));
      expect(status).toBe(1);
      expect(out).toContain(
        `${path}:1  [port-types-only] engine ${name} loads "${spec}" at runtime; only \`import type\` is allowed`,
      );
    }
  });

  it("holds only the engine's port: not a test beside it, another package's port, or a deeper file", () => {
    const { status } = run(
      port({
        'packages/engine/src/port/b.test.ts': 'export const a = 1;\n',
        'packages/engine/src/portal.ts': 'export const a = 1;\n',
        'packages/engine/src/walker/port.ts': 'export const a = 1;\n',
        'packages/engine/src/walker/port/x.ts': 'export const a = 1;\n',
        'packages/engine/src/port/deep/x.ts': 'export const a = 1;\n',
        'packages/watch/src/port.ts': 'export const a = 1;\n',
      }),
    );
    expect(status).toBe(0);
  });
});

// U2c.3 (BMO-48): specifiers come from ts.preProcessFile and the parse tree, never a regex. A regex
// reads a specifier in a comment or a string as an import, and misses one written around a comment
// or as a template literal. preProcessFile alone misses three forms (marked below) that the parse
// tree sees, so the scanner needs both.
describe('check-deps finds specifiers with the TypeScript scanner, in packages/** and apps/**', () => {
  it.each([
    [
      'an import with a comment before its specifier',
      'packages/foo/src/probe.ts',
      "import /* c */ 'vscode';\n",
      'host-sdk',
    ],
    [
      'an export * with a comment after its from',
      'packages/foo/src/probe.ts',
      "export * from /* c */ 'vscode';\n",
      'host-sdk',
    ],
    [
      'a require with a comment before its parenthesis',
      'packages/foo/src/probe.js',
      "require /* c */ ('vscode');\n",
      'host-sdk',
    ],
    [
      'a dynamic import of a template literal',
      'packages/foo/src/probe.ts',
      'export const m = import(`vscode`);\n',
      'host-sdk',
    ],
    [
      'a require of a template literal in stale dist',
      'packages/foo/dist/probe.js',
      'require(`vscode`);\n',
      'host-sdk',
    ],
    // preProcessFile alone misses this one and the next two
    [
      'export type * as N from',
      'packages/foo/src/probe.ts',
      "export type * as V from 'vscode';\n",
      'host-sdk',
    ],
    [
      'a require inside a template substitution',
      'packages/foo/src/probe.ts',
      "export const s = `${require('vscode')}`;\n",
      'host-sdk',
    ],
    [
      'a require after a regex literal holding a quote',
      'packages/foo/src/probe.ts',
      "const r = /'/; require('vscode');\nexport { r };\n",
      'host-sdk',
    ],
    // after a regex literal holding a backtick preProcessFile sees nothing, so only the parse tree
    // can find these two
    [
      'import x = require() after a regex literal holding a backtick',
      'packages/foo/src/probe.ts',
      "const r = /`/;\nimport v = require('vscode');\nexport { r, v };\n",
      'host-sdk',
    ],
    [
      'an import type node after a regex literal holding a backtick',
      'packages/foo/src/probe.ts',
      "const r = /`/;\nexport type R = import('vscode').Uri;\nexport { r };\n",
      'host-sdk',
    ],
    // post-implementation (sabotage survivors): the parse tree's import() and template-literal
    // handling, and the one form only preProcessFile sees
    [
      'a dynamic import after a regex literal holding a backtick',
      'packages/foo/src/probe.ts',
      "const r = /`/;\nexport const m = import('vscode');\n",
      'host-sdk',
    ],
    [
      'a template-literal require after a regex literal holding a backtick',
      'packages/foo/src/probe.js',
      'const r = /`/;\nrequire(`vscode`);\n',
      'host-sdk',
    ],
    [
      'an AMD define dependency',
      'packages/foo/src/probe.js',
      "define(['vscode'], function (v) {\n  return v;\n});\n",
      'host-sdk',
    ],
    [
      'an app import with a comment before its specifier (apps/inspector)',
      'apps/inspector/src/probe.ts',
      "import /* c */ 'chalk';\n",
      'app-tier',
    ],
    [
      'a nested app file requiring a template literal (apps/mcp)',
      'apps/mcp/src/deep/nested/probe.mjs',
      'require(`chalk`);\n',
      'app-tier',
    ],
  ])('rejects %s', (_name, path, text, rule) => {
    const { status, out } = run({ ...CLEAN, [path]: text });
    expect(out).toContain(`[${rule}]`);
    expect(status).toBe(1);
  });

  it.each([
    ['an import in a line comment', "// import { x } from 'vscode'\nexport const a = 1;\n"],
    ['a require in a block comment', "/* require('vscode') */\nexport const a = 1;\n"],
    ['a string that reads like an import', 'export const s = "x from \'vscode\'";\n'],
    [
      'a template string that reads like an import',
      "export const t = (a: string) => `import 'vscode' ${a}`;\n",
    ],
  ])('accepts %s in packages/foo', (_name, text) => {
    const { status, out } = run({ ...CLEAN, 'packages/foo/src/probe.ts': text });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('reports a multi-line import once, on the line its statement starts', () => {
    const { out } = run({
      ...CLEAN,
      'packages/foo/src/probe.ts':
        "export const a = 1;\nimport type {\n  Uri,\n}\n  from\n  'vscode';\n",
    });
    expect(out.match(/\[host-sdk\]/g)).toHaveLength(1);
    expect(out).toMatch(/probe\.ts:2 +\[host-sdk\]/);
  });

  it('reports two imports of one module on their own lines, once each', () => {
    const { out } = run({
      ...CLEAN,
      'packages/foo/src/probe.ts': "import 'vscode';\nexport * from 'vscode';\n",
    });
    expect(out.match(/\[host-sdk\]/g)).toHaveLength(2);
    expect(out).toMatch(/probe\.ts:1 +\[host-sdk\]/);
    expect(out).toMatch(/probe\.ts:2 +\[host-sdk\]/);
  });
});

// Owner decision 5 (2026-11-22, U2c.2): apps/cli loads at runtime only node builtins, @cpg/engine
// and @cpg/model; a statement-level type-only import of any other @cpg/* package is allowed. The
// CLI's tests are not its runtime and are exempt (like rule 8).
const cli = (path, text) => run({ ...CLEAN, [path]: text });

describe('rule 9: apps/cli loads only builtins, @cpg/engine and @cpg/model at runtime', () => {
  it.each([
    [
      'a value import of @cpg/sink',
      'apps/cli/src/main.ts',
      "import { createMemoryStore } from '@cpg/sink';\n",
      '@cpg/sink',
      1,
    ],
    [
      'a re-export from @cpg/store',
      'apps/cli/src/x.ts',
      "export const a = 1;\nexport { storeErrorCode } from '@cpg/store';\n",
      '@cpg/store',
      2,
    ],
    [
      'a require of @cpg/parse',
      'apps/cli/src/x.ts',
      "const p = require('@cpg/parse');\nexport default p;\n",
      '@cpg/parse',
      1,
    ],
    [
      'a dynamic import of @cpg/watch',
      'apps/cli/src/x.ts',
      "export const w = () => import('@cpg/watch');\n",
      '@cpg/watch',
      1,
    ],
    [
      'a side-effect import of @cpg/resolve',
      'apps/cli/src/x.ts',
      "import '@cpg/resolve';\n",
      '@cpg/resolve',
      1,
    ],
    [
      'the inline { type X } form, which keeps the import',
      'apps/cli/src/x.ts',
      "import { type GraphSink } from '@cpg/sink';\nexport type S = GraphSink;\n",
      '@cpg/sink',
      1,
    ],
    [
      'an import = require of @cpg/extract',
      'apps/cli/src/x.ts',
      "import x = require('@cpg/extract');\nexport { x };\n",
      '@cpg/extract',
      1,
    ],
    [
      'a nested .mjs file',
      'apps/cli/src/sub/deep/x.mjs',
      "import { createMemoryStore } from '@cpg/sink';\nexport { createMemoryStore };\n",
      '@cpg/sink',
      1,
    ],
  ])('rejects %s, naming the file, line and package', (_name, path, text, pkg, line) => {
    const { status, out } = cli(path, text);
    expect(status).toBe(1);
    expect(out).toMatch(
      new RegExp(`${path.replace(/[./]/g, '\\$&')}:${line} +\\[cli-runtime-import\\]`),
    );
    expect(out).toContain(`"${pkg}"`);
    expect(out.match(/\[cli-runtime-import\]/g)).toHaveLength(1);
  });

  it('accepts builtins, relative paths, @cpg/engine and @cpg/model at runtime', () => {
    const { status, out } = cli(
      'apps/cli/src/x.ts',
      [
        "import { readFileSync } from 'node:fs';",
        "import { join } from 'path';",
        "import { createEngine } from '@cpg/engine';",
        "import { checkSchemaDoc } from '@cpg/model';",
        "import { run } from './run';",
        'export const all = [readFileSync, join, createEngine, checkSchemaDoc, run];',
        '',
      ].join('\n'),
    );
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('accepts statement-level type-only imports and re-exports of any @cpg/* package', () => {
    const { status, out } = cli(
      'apps/cli/src/x.ts',
      [
        "import type { GraphSink } from '@cpg/sink';",
        "import type * as Store from '@cpg/store';",
        "export type { ParserBackend } from '@cpg/parse';",
        'export type S = GraphSink | Store.WriteOp;',
        '',
      ].join('\n'),
    );
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  // round two (review a7): a type-only import still has to pass rule 2 (app-tier)
  it.each([
    ['vscode', "import type { Uri } from 'vscode';\nexport type U = Uri;\n"],
    ['an npm package', "import type { Chalk } from 'chalk';\nexport type C = Chalk;\n"],
  ])('still rejects a type-only import of %s in apps/cli under app-tier', (_name, text) => {
    const { status, out } = cli('apps/cli/src/x.ts', text);
    expect(status).toBe(1);
    expect(out).toContain('[app-tier]');
    expect(out).not.toContain('[cli-runtime-import]');
  });

  it("exempts apps/cli's test files, which are not its runtime", () => {
    const { status, out } = cli(
      'apps/cli/src/x.test.ts',
      "import { createMemoryStore } from '@cpg/sink';\nexport const m = createMemoryStore;\n",
    );
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('is scoped to apps/cli: another app may still load any @cpg/* front door', () => {
    const { status, out } = run({
      ...CLEAN,
      'apps/inspector/src/x.ts':
        "import { createMemoryStore } from '@cpg/sink';\nexport { createMemoryStore };\n",
      'apps/vscode/src/x.ts':
        "import { createMemoryStore } from '@cpg/sink';\nexport { createMemoryStore };\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });
});

// Owner decision 7a (2026-11-22): apps/inspector may import the archived renderer's library,
// @cosmos.gl/graph, and nothing else gets the exemption.
describe('check-deps: @cosmos.gl/graph is the inspector host SDK (owner decision 7a)', () => {
  it('lets apps/inspector import @cosmos.gl/graph at runtime and type-only, tests included', () => {
    const { status, out } = run({
      ...CLEAN,
      'apps/inspector/src/surface.ts':
        "import type { Graph } from '@cosmos.gl/graph' with { 'resolution-mode': 'import' };\nexport type S = Graph;\n",
      'apps/inspector/src/page.ts':
        "import { Graph } from '@cosmos.gl/graph';\nexport { Graph };\n",
      'apps/inspector/src/page.test.ts':
        "import { Graph } from '@cosmos.gl/graph';\nexport { Graph };\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it.each([
    ['one of its own dependencies in apps/inspector', 'apps/inspector/src/p.ts', 'd3-zoom'],
    [
      'another package of its scope in apps/inspector',
      'apps/inspector/src/p.ts',
      '@cosmos.gl/other',
    ],
    ['a name it only prefixes in apps/inspector', 'apps/inspector/src/p.ts', '@cosmos.gl/graphx'],
    ['@cosmos.gl/graph in apps/cli', 'apps/cli/src/p.ts', '@cosmos.gl/graph'],
    ['@cosmos.gl/graph in apps/vscode', 'apps/vscode/src/p.ts', '@cosmos.gl/graph'],
    ['@cosmos.gl/graph in apps/mcp', 'apps/mcp/src/p.ts', '@cosmos.gl/graph'],
  ])('still rejects %s', (_name, path, spec) => {
    const { status, out } = run({
      ...CLEAN,
      [path]: `import { x } from '${spec}';\nexport { x };\n`,
    });
    expect(out).toContain('[app-tier]');
    expect(out).toContain(`"${spec}"`);
    expect(status).toBe(1);
  });
});

// Owner decision 8a (2026-11-22): apps/inspector may import ws, for its WebSocket server, and no
// other app gets the exemption.
describe('check-deps: ws is the inspector WebSocket server (owner decision 8a)', () => {
  it('lets apps/inspector import ws at runtime and type-only, tests included', () => {
    const { status, out } = run({
      ...CLEAN,
      'apps/inspector/src/server.ts':
        "import { WebSocketServer } from 'ws';\nexport { WebSocketServer };\n",
      'apps/inspector/src/types.ts':
        "import type { WebSocket } from 'ws';\nexport type S = WebSocket;\n",
      'apps/inspector/src/server.test.ts':
        "import { WebSocket } from 'ws';\nexport { WebSocket };\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it.each([
    ['a name it only prefixes in apps/inspector', 'apps/inspector/src/p.ts', 'wss'],
    ['a scoped look-alike in apps/inspector', 'apps/inspector/src/p.ts', '@types/ws'],
    ['ws in apps/cli', 'apps/cli/src/p.ts', 'ws'],
    ['ws in apps/vscode', 'apps/vscode/src/p.ts', 'ws'],
    ['ws in apps/mcp', 'apps/mcp/src/p.ts', 'ws'],
  ])('still rejects %s', (_name, path, spec) => {
    const { status, out } = run({
      ...CLEAN,
      [path]: `import { x } from '${spec}';\nexport { x };\n`,
    });
    expect(out).toContain('[app-tier]');
    expect(out).toContain(`"${spec}"`);
    expect(status).toBe(1);
  });
});

// Sprint 90 (U10.1.1): apps/mcp validates its tool inputs with zod, the boundary where outside data
// enters (CLAUDE.md); no other app gets the exemption.
/** A value import of `spec`, for the zod block's rejections. */
const valueImport = (spec) => `import { x } from '${spec}';\nexport { x };\n`;

describe('check-deps: zod is the MCP server input validator (sprint 90)', () => {
  it('lets apps/mcp import zod and its subpaths at runtime and type-only, tests included', () => {
    const { status, out } = run({
      ...CLEAN,
      'apps/mcp/src/server.ts': "import { z } from 'zod';\nexport { z };\n",
      'apps/mcp/src/v4.ts': "import * as z from 'zod/v4';\nexport { z };\n",
      'apps/mcp/src/types.ts': "import type { ZodType } from 'zod';\nexport type S = ZodType;\n",
      'apps/mcp/src/server.test.ts': "import { z } from 'zod';\nexport { z };\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it.each([
    ['a name it only prefixes in apps/mcp', 'apps/mcp/src/p.ts', 'zodiac', valueImport('zodiac')],
    ['zod in apps/cli', 'apps/cli/src/p.ts', 'zod', valueImport('zod')],
    ['zod in apps/vscode', 'apps/vscode/src/p.ts', 'zod', valueImport('zod')],
    ['zod in apps/inspector', 'apps/inspector/src/p.ts', 'zod', valueImport('zod')],
    ['a zod subpath in apps/cli', 'apps/cli/src/p.ts', 'zod/v4', valueImport('zod/v4')],
    [
      'a type-only zod import in apps/cli',
      'apps/cli/src/p.ts',
      'zod',
      "import type { ZodType } from 'zod';\nexport type S = ZodType;\n",
    ],
    [
      'a zod require() in apps/cli',
      'apps/cli/src/p.ts',
      'zod',
      "const z = require('zod');\nexport { z };\n",
    ],
  ])('still rejects %s', (_name, path, spec, source) => {
    const { status, out } = run({ ...CLEAN, [path]: source });
    expect(out).toContain('[app-tier]');
    expect(out).toContain(`"${spec}"`);
    expect(status).toBe(1);
  });
});

// U3.1.1 part 4, controller decision 27: in apps/vscode/src, the three adapters and the composition root.
describe('rule 10: apps/vscode/src imports vscode in four files only', () => {
  const IMPORT = "import * as vscode from 'vscode';\nexport const v = vscode;\n";
  const FOUR = [
    'apps/vscode/src/extension.ts',
    'apps/vscode/src/adapters/webview-transport.ts',
    'apps/vscode/src/adapters/source-opener.ts',
    'apps/vscode/src/adapters/filesystem-probe.ts',
  ];

  it('accepts the four, type imports included, and leaves other directories to rule 2', () => {
    const four = Object.fromEntries(
      FOUR.map((path) => [
        path,
        `${IMPORT}import type { Uri } from 'vscode';\nexport type U = Uri;\n`,
      ]),
    );
    const { status, out } = run({
      ...CLEAN,
      ...four,
      'apps/vscode/src/theme.ts': "// import 'vscode' is a word here\nexport const t = 'vscode';\n",
      'apps/vscode/host-tests/open.ts': IMPORT,
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it.each([
    ['a value import', 'apps/vscode/src/graph-host.ts', IMPORT],
    [
      'a type import',
      'apps/vscode/src/x.ts',
      "import type { Uri } from 'vscode';\nexport type U = Uri;\n",
    ],
    ['an import type', 'apps/vscode/src/x.ts', "export type U = import('vscode').Uri;\n"],
    ['a re-export', 'apps/vscode/src/x.ts', "export * from 'vscode';\n"],
    ['a require', 'apps/vscode/src/x.ts', "export const v = require('vscode');\n"],
    ['a dynamic import', 'apps/vscode/src/x.ts', "export const v = import('vscode');\n"],
    ['a subpath', 'apps/vscode/src/x.ts', "import 'vscode/x';\n"],
    ['a test', 'apps/vscode/src/x.test.ts', IMPORT],
    ['another adapter', 'apps/vscode/src/adapters/other.ts', IMPORT],
    ['a same-named file elsewhere', 'apps/vscode/src/views/extension.ts', IMPORT],
    ['an adapter in a deeper directory', 'apps/vscode/src/x/adapters/source-opener.ts', IMPORT],
  ])('rejects %s', (_name, path, text) => {
    const { status, out } = run({ ...CLEAN, [path]: text });
    expect(out).toContain('[vscode-importer]');
    expect(out).toContain(`${path}:1`);
    expect(status).toBe(1);
  });
});

// BMO-154 unit 2 (controller decision 180d): grammars are compiled into the native addon, so
// web-tree-sitter is the equivalence suite's oracle and nothing else. No file under packages/** or
// apps/** loads it at runtime; test files may, and an erased type import is not a load.
describe('rule 11: web-tree-sitter is dev-only (the oracle)', () => {
  it.each([
    [
      'a value import in packages/parse',
      'packages/parse/src/service.ts',
      "import { Parser } from 'web-tree-sitter';\nexport const p = Parser;\n",
      1,
    ],
    [
      'a require in another package',
      'packages/extract/src/x.ts',
      "export const a = 1;\nexport const w = require('web-tree-sitter');\n",
      2,
    ],
    [
      'a dynamic import',
      'packages/engine/src/x.ts',
      "export const w = () => import('web-tree-sitter');\n",
      1,
    ],
    [
      'the inline { type X } form, which keeps the import',
      'packages/parse/src/x.ts',
      "import { type Node } from 'web-tree-sitter';\nexport type N = Node;\n",
      1,
    ],
    [
      'a side-effect import of a subpath',
      'packages/parse/src/x.ts',
      "import 'web-tree-sitter/x';\n",
      1,
    ],
    [
      'a front door',
      'apps/vscode/src/graph-session.ts',
      "import { Parser } from 'web-tree-sitter';\nexport const p = Parser;\n",
      1,
    ],
  ])('rejects %s, naming the file and line', (_name, path, text, line) => {
    const { status, out } = run({ ...CLEAN, [path]: text });
    expect(status).toBe(1);
    expect(out).toMatch(
      new RegExp(`${path.replace(/[./]/g, '\\$&')}:${line} +\\[web-tree-sitter-dev-only\\]`),
    );
    expect(out.match(/\[web-tree-sitter-dev-only\]/g)).toHaveLength(1);
  });

  // Sabotage (sprint 73): the type test (`.test-d.ts`) case kills a test pattern that forgets it.
  it('accepts test files, type tests included, statement-level type imports, a word in a string and a look-alike name', () => {
    const { status, out } = run({
      ...CLEAN,
      'packages/parse/src/native-equivalence.test.ts':
        "import { Language, Parser } from 'web-tree-sitter';\nexport const l = [Language, Parser];\n",
      'packages/parse/src/registry.test.ts': "export const w = require('web-tree-sitter');\n",
      'packages/parse/src/service.test-d.ts':
        "import { Parser } from 'web-tree-sitter';\nexport const p = Parser;\n",
      'packages/parse/src/types.ts':
        "import type { Node } from 'web-tree-sitter';\nexport type N = Node;\n",
      'packages/parse/src/notes.ts':
        "// web-tree-sitter is the oracle\nexport const s = 'web-tree-sitter';\n",
      'packages/parse/src/other.ts': "import 'web-tree-sitter-extra';\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });
});

// Rule 13 (BMO-220, owner decision 369): the grammar oracle is dev-only, so no packages/*/package.json
// lists web-tree-sitter or @vscode/tree-sitter-wasm in its runtime `dependencies`. Each such key is
// reported at its own line: `<manifest>:<line>  [dev-only-dependency] lists <name> in dependencies; it
// is dev-only (controller decision 180d)`. devDependencies is where they belong.
// manifest(): line 1 `{`, 2 the name, 3 `"dependencies": {`, 4 its first key.
const manifest = (dependencies, devDependencies = {}) =>
  `${JSON.stringify({ name: '@cpg/x', dependencies, devDependencies }, null, 2)}\n`;
const DEV_ONLY = (path, line, name) =>
  `${path}:${String(line)}  [dev-only-dependency] lists ${name} in dependencies; it is dev-only (controller decision 180d)`;
const WTS = 'web-tree-sitter';
const WASM = '@vscode/tree-sitter-wasm';

describe('rule 13: the grammar oracle is no runtime dependency of a package', () => {
  it.each([
    ['web-tree-sitter in @cpg/parse', 'packages/parse/package.json', ['@cpg/model', WTS], WTS, 5],
    ['the wasm package in @cpg/engine', 'packages/engine/package.json', [WASM, 'yaml'], WASM, 4],
    ['the wasm package in neither', 'packages/store/package.json', ['falkordb', WASM], WASM, 5],
  ])('rejects %s, at the line of its key', (_case, path, keys, name, line) => {
    const deps = Object.fromEntries(keys.map((k) => [k, '1.0.0']));
    const { status, out } = run({ ...CLEAN, [path]: manifest(deps) });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(DEV_ONLY(path, line, name));
  });

  it('reports both names in one manifest, each at its own line', () => {
    const path = 'packages/parse/package.json';
    const deps = { [WTS]: '0.27.0', '@cpg/model': '*', [WASM]: '0.3.1' };
    const { status, out } = run({ ...CLEAN, [path]: manifest(deps) });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 2 violation(s)');
    expect(out).toContain(DEV_ONLY(path, 4, WTS));
    expect(out).toContain(DEV_ONLY(path, 6, WASM));
  });

  it('accepts devDependencies, look-alike names and mentions outside dependencies', () => {
    const engine = {
      name: '@cpg/engine',
      description: 'once over web-tree-sitter',
      scripts: { oracle: `node -e "require('${WASM}')"` },
      dependencies: { yaml: '2.9.1' },
    };
    const { status, out } = run({
      ...CLEAN,
      'packages/parse/package.json': manifest(
        { '@cpg/model': '*' },
        { [WASM]: '0.3.1', [WTS]: '1' },
      ),
      'packages/extract/package.json': manifest({ [`${WTS}-extra`]: '1', [`${WASM}-extra`]: '1' }),
      'packages/engine/package.json': `${JSON.stringify(engine, null, 2)}\n`,
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });
});

// Rule 12 (sprint 92a, stop-list item of 2026-12-05): master's falkordb job broke for two merges
// because packages/extract imported @cpg/parse while its tsconfig.json did not reference ../parse.
// `bun run check` passed (turbo orders builds by package.json); `tsc -b packages/store` follows
// project references and could not find @cpg/parse. Expected values come from the rule as written
// in check-deps.mjs's header, never from running it.
const pkgJson = (name, dependencies = {}, devDependencies = {}) =>
  `${JSON.stringify({ name, dependencies, devDependencies }, null, 2)}\n`;
// The reference at index i sits on line 6 + i.
const tsconfig = (refs) =>
  '{\n' +
  '  "compilerOptions": { "rootDir": "src", "outDir": "dist" },\n' +
  '  "include": ["src/**/*"],\n' +
  '  "exclude": ["src/**/*.test.ts"],\n' +
  '  "references": [\n' +
  refs.map((r) => `    { "path": "${r}" }`).join(',\n') +
  '\n  ]\n}\n';
const W = '*';
const TS = {
  'packages/model/package.json': pkgJson('@cpg/model'),
  'packages/model/tsconfig.json': tsconfig([]),
  'packages/model/src/index.ts': 'export type M = number;\n',
  'packages/parse/package.json': pkgJson('@cpg/parse', { '@cpg/model': W }),
  'packages/parse/tsconfig.json': tsconfig(['../model']),
  'packages/parse/src/index.ts':
    "import type { M } from '@cpg/model';\nexport type SyntaxNode = { m: M };\n",
  'packages/watch/package.json': pkgJson('@cpg/watch', { '@cpg/model': W }),
  'packages/watch/tsconfig.json': tsconfig(['../model']),
  'packages/watch/src/index.ts': "import type { M } from '@cpg/model';\nexport type W = M;\n",
  'packages/extract/package.json': pkgJson(
    '@cpg/extract',
    { '@cpg/model': W },
    { '@cpg/parse': W },
  ),
  'packages/extract/tsconfig.json': tsconfig(['../model', '../parse']),
  'packages/extract/src/dotted.ts':
    "import type { M } from '@cpg/model';\nimport type { SyntaxNode } from '@cpg/parse';\nexport type D = [M, SyntaxNode];\n",
  'apps/mcp/package.json': pkgJson('@cpg/mcp', { '@cpg/model': W }),
  'apps/mcp/tsconfig.json': tsconfig(['../../packages/model']),
  'apps/mcp/src/main.ts': "import type { M } from '@cpg/model';\nexport type T = M;\n",
};
const NO_PARSE_REF = { 'packages/extract/tsconfig.json': tsconfig(['../model']) };
const MISSING_PARSE = (file, line) =>
  `${file}:${String(line)}  [tsconfig-reference] imports @cpg/parse, but packages/extract/tsconfig.json does not reference ../parse`;

describe('check-deps rule 12: tsconfig references and package.json dependencies cover @cpg imports', () => {
  it('passes a tree whose references and dependencies cover every @cpg import (a type-only import of a devDependency included)', () => {
    const { status, out } = run(TS);
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('reports the rules in the order checkDeps runs them: sources, references, oracle, stale dist', () => {
    const { out } = run({
      ...TS,
      ...NO_PARSE_REF,
      'packages/watch/src/dom.ts': 'export const d = document.title;\n',
      'packages/watch/package.json': pkgJson('@cpg/watch', {
        '@cpg/model': W,
        'web-tree-sitter': W,
      }),
      'packages/model/dist/old.js': 'require("vscode");\n',
    });
    expect(out).toBe(
      'check-deps: 4 violation(s)\n\n' +
        '  packages/watch/src/dom.ts:1  [host-sdk] package "watch" touches a DOM global; core must run under plain node\n' +
        `  ${MISSING_PARSE('packages/extract/src/dotted.ts', 2)}\n` +
        '  packages/watch/package.json:5  [dev-only-dependency] lists web-tree-sitter in dependencies; it is dev-only (controller decision 180d)\n' +
        '  packages/model/dist/old.js:1  [host-sdk] built output of "model" requires vscode; delete the stale dist\n',
    );
  });

  it('the 89d shape: extract imports @cpg/parse and its tsconfig.json does not reference ../parse', () => {
    const { status, out } = run({ ...TS, ...NO_PARSE_REF });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(MISSING_PARSE('packages/extract/src/dotted.ts', 2));
  });

  it.each([
    ['export from', "export { x } from '@cpg/parse';\n", 1],
    ['export type from', "export type { SyntaxNode } from '@cpg/parse';\n", 1],
    ['export * from', "export * from '@cpg/parse';\n", 1],
    ['a side-effect import', "import '@cpg/parse';\n", 1],
    ['a dynamic import of a literal', "export const p = () => import('@cpg/parse');\n", 1],
    ['an import type node', "export type S = import('@cpg/parse').SyntaxNode;\n", 1],
    ['import = require', "import parse = require('@cpg/parse');\nexport const p = parse;\n", 1],
    ['require', "\nexport const p = require('@cpg/parse');\n", 2],
    // R1 (92a checkpoint): resolving a path into a package's built files needs it built first.
    ['require.resolve', "export const p = require.resolve('@cpg/parse/package.json');\n", 1],
  ])('every use form needs the reference: %s', (_form, body, line) => {
    const { status, out } = run({
      ...TS,
      ...NO_PARSE_REF,
      // keeps ../model live, so the missing reference is the only violation
      'packages/extract/src/dotted.ts':
        "import type { M } from '@cpg/model';\nexport type D = M;\n",
      'packages/extract/package.json': pkgJson('@cpg/extract', {
        '@cpg/model': W,
        '@cpg/parse': W,
      }),
      'packages/extract/src/probe.ts': body,
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(MISSING_PARSE('packages/extract/src/probe.ts', line));
  });

  it('reports each missing reference once, at the first use by file path then line', () => {
    const { status, out } = run({
      ...TS,
      ...NO_PARSE_REF,
      'packages/extract/src/b.ts':
        "import type { M } from '@cpg/model';\nimport type { SyntaxNode } from '@cpg/parse';\nexport type B = [M, SyntaxNode];\n",
      'packages/extract/src/a/z.ts': "\n\nexport type Z = import('@cpg/parse').SyntaxNode;\n",
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(MISSING_PARSE('packages/extract/src/a/z.ts', 3));
  });

  it('reads only the files the tsconfig compiles: tests it excludes and files outside include do not count', () => {
    const { status, out } = run({
      ...TS,
      'packages/extract/src/dotted.test.ts':
        "import { w } from '@cpg/watch';\nexport const t = w;\n",
      'packages/extract/scripts/gen.ts': "import { w } from '@cpg/watch';\nexport const g = w;\n",
      'packages/extract/src/notes.ts':
        "// import { w } from '@cpg/watch'\nexport const s = \"require('@cpg/watch')\";\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('a reference no compiled source uses is stale, reported at its line in tsconfig.json', () => {
    const { status, out } = run({
      ...TS,
      'packages/parse/tsconfig.json': tsconfig(['../model', '../watch']),
      // a test that uses it does not make it live: tsc -b never compiles the test
      'packages/parse/src/index.test.ts': "import { w } from '@cpg/watch';\nexport const t = w;\n",
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(
      'packages/parse/tsconfig.json:7  [tsconfig-stale-reference] references ../watch, but no source of packages/parse uses @cpg/watch',
    );
  });

  it('a reference written as a path to the tsconfig file, or with a trailing slash, is the same reference', () => {
    const { status, out } = run({
      ...TS,
      'packages/extract/tsconfig.json': tsconfig(['../model/', '../parse/tsconfig.json']),
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('reads tsconfig.json as tsc does: comments and trailing commas', () => {
    const { status, out } = run({
      ...TS,
      'packages/extract/tsconfig.json':
        '{\n  // the build\n  "compilerOptions": { "rootDir": "src", "outDir": "dist", },\n  "include": ["src/**/*"],\n  /* refs */ "references": [{ "path": "../model" },],\n}\n',
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(MISSING_PARSE('packages/extract/src/dotted.ts', 2));
  });

  it('an app references across tiers: apps/mcp with no reference to ../../packages/watch', () => {
    const { status, out } = run({
      ...TS,
      'apps/mcp/package.json': pkgJson('@cpg/mcp', { '@cpg/model': W, '@cpg/watch': W }),
      'apps/mcp/src/w.ts': "import type { W } from '@cpg/watch';\nexport type X = W;\n",
    });
    expect(status).toBe(1);
    expect(out).toContain(
      'apps/mcp/src/w.ts:1  [tsconfig-reference] imports @cpg/watch, but apps/mcp/tsconfig.json does not reference ../../packages/watch',
    );
  });

  it('ignores a self-import, an @cpg name that is no workspace package, and a directory with no tsconfig.json', () => {
    const { status, out } = run({
      ...TS,
      'packages/parse/src/self.ts':
        "import type { SyntaxNode } from '@cpg/parse';\nexport type S = SyntaxNode;\n",
      'packages/parse/src/ghost.ts': "import type { G } from '@cpg/ghost';\nexport type H = G;\n",
      'packages/sink/package.json': pkgJson('@cpg/sink'),
      'packages/sink/src/index.ts': "import type { W } from '@cpg/watch';\nexport type S = W;\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('a runtime use of a devDependency is package-dependency (the reference is there)', () => {
    const { status, out } = run({
      ...TS,
      'packages/extract/src/load.ts': "import { x } from '@cpg/parse';\nexport const l = x;\n",
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(
      'packages/extract/src/load.ts:1  [package-dependency] loads @cpg/parse at runtime, but packages/extract/package.json lists it only in devDependencies',
    );
  });

  it.each([
    [
      'the inline { type X } form',
      "import { type SyntaxNode } from '@cpg/parse';\nexport type S = SyntaxNode;\n",
    ],
    ['require.resolve', "export const p = require.resolve('@cpg/parse/package.json');\n"],
  ])('%s is a load for package-dependency, as rule 7 reads it', (_form, body) => {
    const { status, out } = run({ ...TS, 'packages/extract/src/load.ts': body });
    expect(status).toBe(1);
    expect(out).toContain(
      'packages/extract/src/load.ts:1  [package-dependency] loads @cpg/parse at runtime, but packages/extract/package.json lists it only in devDependencies',
    );
  });

  it('a type-only use needs a dependency too: devDependencies at least', () => {
    const { status, out } = run({
      ...TS,
      'packages/extract/package.json': pkgJson('@cpg/extract', { '@cpg/model': W }),
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(
      'packages/extract/src/dotted.ts:2  [package-dependency] uses @cpg/parse, but packages/extract/package.json does not list it',
    );
  });

  it('every type-only use of a devDependency passes; one runtime use in another file fails at that use', () => {
    const { status, out } = run({
      ...TS,
      'packages/extract/src/types.ts': "export type { SyntaxNode } from '@cpg/parse';\n",
      'packages/extract/src/zz.ts': "\nexport const z = await import('@cpg/parse');\n",
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(
      'packages/extract/src/zz.ts:2  [package-dependency] loads @cpg/parse at runtime, but packages/extract/package.json lists it only in devDependencies',
    );
  });

  it('a runtime dependency covers runtime uses; missing reference and dependency are both reported', () => {
    const covered = run({
      ...TS,
      'packages/extract/package.json': pkgJson('@cpg/extract', {
        '@cpg/model': W,
        '@cpg/parse': W,
      }),
      'packages/extract/src/load.ts': "import { x } from '@cpg/parse';\nexport const l = x;\n",
    });
    expect(covered.out).toContain('check-deps: ok');
    const both = run({
      ...TS,
      'apps/mcp/src/w.ts': "import { w } from '@cpg/watch';\nexport const x = w;\n",
    });
    expect(both.status).toBe(1);
    expect(both.out).toContain('check-deps: 2 violation(s)');
    expect(both.out).toContain('apps/mcp/src/w.ts:1  [tsconfig-reference] imports @cpg/watch');
    expect(both.out).toContain(
      'apps/mcp/src/w.ts:1  [package-dependency] uses @cpg/watch, but apps/mcp/package.json does not list it',
    );
  });
});

// Round two (one Opus review): cases a wrong implementation of rule 12 passed.
const tsconfigWith = (include, exclude, refs) =>
  `${JSON.stringify({ compilerOptions: { outDir: 'dist' }, include, exclude, references: refs.map((path) => ({ path })) }, null, 2)}\n`;

describe('check-deps rule 12: round two', () => {
  it("uses the tsconfig's own include and exclude, not src/** minus tests", () => {
    const excluded = run({
      ...TS,
      'packages/watch/tsconfig.json': tsconfigWith(['src/**/*'], ['src/page.ts'], ['../model']),
      'packages/watch/src/page.ts':
        "import type { SyntaxNode } from '@cpg/parse';\nexport type P = SyntaxNode;\n",
    });
    expect(excluded.out).toContain('check-deps: ok');
    const lib = run({
      ...TS,
      'packages/watch/tsconfig.json': tsconfigWith(['src/**/*', 'lib/**/*'], [], ['../model']),
      'packages/watch/package.json': pkgJson('@cpg/watch', { '@cpg/model': W, '@cpg/parse': W }),
      'packages/watch/lib/x.ts':
        "import type { SyntaxNode } from '@cpg/parse';\nexport type X = SyntaxNode;\n",
    });
    expect(lib.status).toBe(1);
    expect(lib.out).toContain('check-deps: 1 violation(s)');
    expect(lib.out).toContain(
      'packages/watch/lib/x.ts:1  [tsconfig-reference] imports @cpg/parse, but packages/watch/tsconfig.json does not reference ../parse',
    );
  });

  it('maps @cpg names by package.json name, not by directory', () => {
    const { status, out } = run({
      ...TS,
      'packages/fs/package.json': pkgJson('@cpg/filesystem'),
      'packages/fs/tsconfig.json': tsconfig([]),
      // a self-use by package name is ignored
      'packages/fs/src/index.ts':
        "export type F = 1;\nexport type G = import('@cpg/filesystem').F;\n",
      'packages/extract/package.json': pkgJson(
        '@cpg/extract',
        { '@cpg/model': W, '@cpg/filesystem': W },
        { '@cpg/parse': W },
      ),
      'packages/extract/src/f.ts':
        "import type { F } from '@cpg/filesystem';\nexport type E = F;\n",
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(
      'packages/extract/src/f.ts:1  [tsconfig-reference] imports @cpg/filesystem, but packages/extract/tsconfig.json does not reference ../fs',
    );
  });

  it('package-dependency is once per package and name, at the first load by path then line', () => {
    const { status, out } = run({
      ...TS,
      'packages/extract/src/b.ts': "import { x } from '@cpg/parse';\nexport const b = x;\n",
      'packages/extract/src/a/z.ts': "\nexport const z = require('@cpg/parse');\n",
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 1 violation(s)');
    expect(out).toContain(
      'packages/extract/src/a/z.ts:2  [package-dependency] loads @cpg/parse at runtime, but packages/extract/package.json lists it only in devDependencies',
    );
  });

  it('a missing reference is reported for each package that misses it', () => {
    const { status, out } = run({
      ...TS,
      ...NO_PARSE_REF,
      'apps/mcp/package.json': pkgJson('@cpg/mcp', { '@cpg/model': W, '@cpg/parse': W }),
      'apps/mcp/src/p.ts':
        "import type { SyntaxNode } from '@cpg/parse';\nexport type P = SyntaxNode;\n",
    });
    expect(status).toBe(1);
    expect(out).toContain('check-deps: 2 violation(s)');
    expect(out).toContain(MISSING_PARSE('packages/extract/src/dotted.ts', 2));
    expect(out).toContain(
      'apps/mcp/src/p.ts:1  [tsconfig-reference] imports @cpg/parse, but apps/mcp/tsconfig.json does not reference ../../packages/parse',
    );
  });

  it('R1: a reference used only through require.resolve is not stale and trips no other rule (apps/cli and the inspector bin)', () => {
    const { status, out } = run({
      ...TS,
      'apps/inspector/package.json': pkgJson('@cpg/inspector'),
      'apps/inspector/tsconfig.json': tsconfig([]),
      'apps/inspector/src/bin.ts': 'export const bin = 1;\n',
      'apps/cli/package.json': pkgJson('@cpg/cli', { '@cpg/inspector': W }),
      'apps/cli/tsconfig.json': tsconfig(['../inspector']),
      'apps/cli/src/inspector-process.ts':
        "export const manifest = require.resolve('@cpg/inspector/package.json');\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it.each([['../watch/'], ['../watch/tsconfig.json']])(
    'a stale reference is named as written: %s',
    (written) => {
      const { status, out } = run({
        ...TS,
        'packages/parse/tsconfig.json': tsconfig(['../model', written]),
      });
      expect(status).toBe(1);
      expect(out).toContain('check-deps: 1 violation(s)');
      expect(out).toContain(
        `packages/parse/tsconfig.json:7  [tsconfig-stale-reference] references ${written}, but no source of packages/parse uses @cpg/watch`,
      );
    },
  );

  it('a reference to a directory that is no workspace package is never stale', () => {
    const { status, out } = run({
      ...TS,
      'tools/tsconfig.json': '{ "include": ["*.ts"] }\n',
      'packages/parse/tsconfig.json': tsconfig(['../model', '../../tools']),
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });

  it('a directory with tsconfig.json but no package.json is not checked', () => {
    const { status, out } = run({
      ...TS,
      'packages/sink/tsconfig.json': tsconfig([]),
      'packages/sink/src/index.ts': "import type { W } from '@cpg/watch';\nexport type S = W;\n",
    });
    expect(out).toContain('check-deps: ok');
    expect(status).toBe(0);
  });
});
