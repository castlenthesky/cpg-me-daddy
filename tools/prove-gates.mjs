#!/usr/bin/env node
// Proves every gate can fail. A gate nobody has seen fail is not a gate.
//
// Each case plants a violation, runs the gate command, and asserts a NON-ZERO
// exit AND that the output names the violation (`expectOutput`: string or RegExp, normally the
// planted file or the rule id). The second half matters: a crashed script, a typo'd package script or a
// missing binary also exits non-zero, and must not be mistaken for the gate rejecting the probe.
// A case without `expectOutput` is allowed only when impossible, and is listed in a warning.
// A case declares in `probes` every path it may create (each named `__gate_probe*`; a trailing `*`
// matches by prefix), in `asides` any file it moves to `<path>.prove-gates`, and edits a tracked file
// only through plantEdit. After each case its edits are restored, then its probes removed, then its own
// cleanup() runs. At start, a run cleans up whatever a killed run left (tools/gate-cleanup.mjs, BMO-172).
// Every step that adds a gate must add its case to CASES below.
//
// Slow cases carry `slow: true`. PROVE_GATES_SKIP_SLOW=1 skips them (and logs which, never
// silently); `--only-slow` runs only them. Default (no flag, no env): everything runs.
//
// Split runs (BMO-166): `--shard i/k` runs one shard, `--ledger <file>` records it, `--verify-ledgers
// <dir>` proves from the ledgers that every case ran exactly once, `--jobs N` (or PROVE_GATES_JOBS) runs
// N shards at once, each in a throwaway git worktree; `--list` prints the names a run would run.
//
// Run: bun run check:gates [--only-slow] [--list] [--shard i/k] [--ledger file] [--jobs N]

import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import {
  declarationProblems,
  endRun,
  plantEdit,
  recordPool,
  recordShard,
  recordWorker,
  removeProbes,
  restoreEdits,
  startRun,
} from './gate-cleanup.mjs';
import { parseShard, runPool, shardCases, verifyLedgers } from './gate-shards.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const at = (p) => `${ROOT}/${p}`;

const git = (args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
const sh = (cwd, cmd, args, opts = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', ...opts });
const must = (r, what) => {
  if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  return r;
};

// Leaves the index exactly as found: drops only the probe from it, then deletes the file.
function unstageProbe() {
  git([
    'rm',
    '--cached',
    '-f',
    '--quiet',
    '--ignore-unmatch',
    'packages/model/src/__gate_probe.ts',
  ]);
  rmSync(at('packages/model/src/__gate_probe.ts'), { force: true });
}

// The job count is this process's own setting: no shard and no case inherits it.
const { PROVE_GATES_JOBS: ENV_JOBS, ...AMBIENT_ENV } = process.env;
// Colour codes would break the output matchers.
const PLAIN_ENV = { ...AMBIENT_ENV, NO_COLOR: '1', FORCE_COLOR: '0' };
const outputOf = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`;
const matches = (pattern, text) =>
  typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text);
const tail = (text) => text.trim().split('\n').slice(-6).join(' | ').slice(0, 400);

// What a failed baseline `bun run check` names: vitest's failed files and tests, a missed coverage
// threshold, timeouts and errors, then the run's last lines. Sprint 9X (decision 390): the 6-line
// tail held only turbo's summary, so an intermittent baseline failure in CI could not be traced.
// A line may carry turbo's task prefix (`//:test:coverage: `).
const FAILURE_LINE =
  /^(?:\/\/[\w#:-]*: )?\s*(?:FAIL\b|×|✗)|\b[1-9]\d* failed\b|does not meet|Test timed out|Unhandled|AssertionError|exited \(/;
function baselineFailure(r) {
  const lines = outputOf(r)
    .split('\n')
    .map((l) => l.slice(0, 300));
  const named = lines.filter((l) => FAILURE_LINE.test(l)).slice(0, 80);
  const how = `exit ${String(r.status)}${r.signal ? `, signal ${r.signal}` : ''}`;
  return [how, ...named, '--- last 30 lines ---', ...lines.slice(-30)].join('\n');
}

// Judges one gate run against a case's expectations; returns a problem string, or null when the
// gate rejected the violation the way the case says it should.
function verdict(r, c) {
  const out = outputOf(r);
  if (r.error) return `could not run: ${r.error.message}`;
  if (r.status === null) return `killed by signal ${r.signal}`;
  if (c.forbidOutput?.test(out))
    return `output matched ${c.forbidOutput} (gate was skipped, not run)`;
  if (c.expectStatus !== undefined) {
    // Exact-status cases (e.g. the agent hook must exit 2, and 0 on clean files).
    if (r.status !== c.expectStatus) return `expected exit ${c.expectStatus}, got ${r.status}`;
  } else if (r.status === 0) return 'gate exited 0 on a planted violation';
  if (c.expectOutput !== undefined && !matches(c.expectOutput, out))
    return `exit ${r.status} but output does not mention ${c.expectOutput} (crash, not a rejection?): ${tail(out)}`;
  return null;
}

// A planted file in one of the trees check-deps scans. An app that does not exist yet (apps/cli)
// is created for the plant and removed with it.
const depsCase = (name, file, body, expectOutput) => {
  let made;
  return {
    name,
    command: ['bun', 'run', '--silent', 'check:deps'],
    expectOutput,
    probes: [file.replace(/(__gate_probe[^/]*)\/.*$/, '$1')],
    plant() {
      made = mkdirSync(at(dirname(file)), { recursive: true });
      writeFileSync(at(file), body);
    },
    cleanup() {
      if (made) rmSync(made, { recursive: true, force: true });
    },
  };
};

// Rule 12's and rule 13's real-tree cases: text edits to existing files (each `from` must match
// exactly once, or the case fails as broken rather than passing), plus an optional probe file.
// Restored after it.
function tsRefsCase(name, edits, probe, expectOutput) {
  return {
    name,
    command: ['bun', 'run', '--silent', 'check:deps'],
    expectOutput,
    probes: probe ? [probe.file] : [],
    plant() {
      for (const { file, from, to } of edits) {
        const text = readFileSync(at(file), 'utf8');
        const hits = text.match(new RegExp(from.source, 'g')) ?? [];
        if (hits.length !== 1)
          throw new Error(`${file}: ${from} matched ${hits.length} times, not once`);
        plantEdit(ROOT, file, text.replace(from, to));
      }
      if (probe) writeFileSync(at(probe.file), probe.body);
    },
  };
}

const buildCli = () =>
  must(sh(ROOT, 'bun', ['run', '--silent', 'tsc', '-b', 'apps/cli']), 'build apps/cli');

// A planted model .ts, and what `tsc -b` emits from it.
const MODEL_TS = ['packages/model/src/__gate_probe.ts', 'packages/model/dist/__gate_probe.*'];

// The check's lint task through turbo, as `bun run check` runs it (telemetry off, as there).
const turboLint = () =>
  spawnSync('bun', ['run', '--silent', 'turbo', 'run', '//#lint', '--ui=stream'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...PLAIN_ENV, TURBO_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' },
  });

// test:coverage scoped to packages/model, whose own tests hold it above every threshold.
const modelCoverage = () =>
  sh(
    ROOT,
    'bun',
    [
      'run',
      '--silent',
      'test:coverage',
      '--',
      '--coverage.include=packages/model/src/**',
      'packages/model/',
    ],
    { env: PLAIN_ENV },
  );

// Stands in for tools/check.mjs where a case proves only that something RUNS the check (the
// pre-push hook): the check's own rejections are the gate cases, so a full check would repeat them.
const CHECK_STUB = "console.log('__gate_probe: bun run check ran');\nprocess.exit(1);\n";
const CHECK_RAN = /__gate_probe: bun run check ran/;

const CASES = [
  {
    // oxlint is the single owner of unused-variable checks (tsc's noUnused* flags are off).
    name: 'lint rejects an unused local variable (no-unused-vars)',
    probes: MODEL_TS,
    expectOutput: /no-unused-vars/,
    command: ['bun', 'run', '--silent', 'lint'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.ts'),
        'export function probe(): number {\n  const unused = 1;\n  return 2;\n}\n',
      );
    },
  },
  {
    // `before` is unused but sits BEFORE a used parameter: needs args "all" (default is after-used).
    name: 'lint rejects an unused function parameter (no-unused-vars, args: all)',
    probes: MODEL_TS,
    expectOutput: /no-unused-vars/,
    command: ['bun', 'run', '--silent', 'lint'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.ts'),
        'export function probe(before: number, after: number): number {\n  return after;\n}\n',
      );
    },
  },
  {
    name: 'format:check rejects a mis-formatted .ts file',
    probes: MODEL_TS,
    expectOutput: /__gate_probe\.ts/,
    command: ['bun', 'run', '--silent', 'format:check'],
    plant() {
      // Double quotes, no semicolon, extra spaces: violates every non-default format choice.
      writeFileSync(at('packages/model/src/__gate_probe.ts'), 'export const   probe = "x"\n');
    },
  },
  {
    name: 'lint rejects a floating promise (type-aware rule)',
    probes: MODEL_TS,
    expectOutput: /no-floating-promises/,
    command: ['bun', 'run', '--silent', 'lint'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.ts'),
        'async function work(): Promise<void> {}\nexport function probe(): void {\n  work();\n}\n',
      );
    },
  },
  {
    name: 'lint rejects a debugger statement (correctness)',
    probes: MODEL_TS,
    expectOutput: /no-debugger/,
    command: ['bun', 'run', '--silent', 'lint'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.ts'),
        'export function probe(): void {\n  debugger;\n}\n',
      );
    },
  },
  {
    // Nothing type-checks the .mjs tools, so an undefined name there is lint's to catch.
    name: 'lint rejects an undefined name in a tools .mjs (no-undef)',
    probes: ['tools/__gate_probe.mjs'],
    // Local output is `<file>:<line>:<col>: error eslint(no-undef)`; on Actions oxlint prints
    // `::error file=<file>,...,title=eslint(no-undef)::`. Both name the file, then the rule.
    expectOutput: /__gate_probe\.mjs.*no-undef/,
    command: ['bun', 'run', '--silent', 'lint'],
    plant() {
      writeFileSync(at('tools/__gate_probe.mjs'), 'export const probe = () => misspelt();\n');
    },
  },
  {
    name: 'knip rejects an unreferenced file with an unused export',
    probes: MODEL_TS,
    expectOutput: /__gate_probe\.ts/,
    command: ['bun', 'run', '--silent', 'knip'],
    plant() {
      writeFileSync(at('packages/model/src/__gate_probe.ts'), 'export const probe = 1;\n');
    },
  },
  {
    name: 'check:coords rejects an archive coordinate that does not resolve',
    probes: ['docs/outline/__gate_probe.md'],
    expectOutput: /__gate_probe\.md:1 +27361a3:packages\/engine\/src\/schema\/nope\.ts/,
    command: ['bun', 'run', '--silent', 'check:coords'],
    plant() {
      writeFileSync(
        at('docs/outline/__gate_probe.md'),
        'Port `27361a3:packages/engine/src/schema/nope.ts`.\n',
      );
    },
  },
  {
    // Controller decision 26. The gate judges commits, so the violation is a commit in a throwaway
    // repository; what runs is the package script the CI check job runs.
    name: 'check:unit-diff rejects a packages/ change on a feat/u3.* pull request',
    expectOutput:
      /feat\/u3\.1\.1-probe changes packages\/[\s\S]*\n {2}packages\/model\/src\/__gate_probe\.ts/,
    run() {
      const dir = mkdtempSync(`${tmpdir()}/cpg-unit-diff-`);
      // No GIT_* from a hook and no user config (hooks, signing): only the throwaway repository.
      const env = {
        ...Object.fromEntries(Object.entries(PLAIN_ENV).filter(([k]) => !k.startsWith('GIT_'))),
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'probe',
        GIT_AUTHOR_EMAIL: 'probe@example.invalid',
        GIT_COMMITTER_NAME: 'probe',
        GIT_COMMITTER_EMAIL: 'probe@example.invalid',
        GITHUB_HEAD_REF: 'feat/u3.1.1-probe',
        GITHUB_BASE_REF: 'probe',
      };
      const inDir = (...args) => must(sh(dir, 'git', args, { env }), args.join(' '));
      try {
        inDir('init', '-q');
        inDir('commit', '-q', '--allow-empty', '-m', 'base');
        inDir('update-ref', 'refs/remotes/origin/probe', 'HEAD');
        mkdirSync(`${dir}/packages/model/src`, { recursive: true });
        writeFileSync(`${dir}/packages/model/src/__gate_probe.ts`, 'export const probe = 1;\n');
        inDir('add', '-A');
        inDir('commit', '-q', '-m', 'violation');
        const r = sh(ROOT, 'bun', ['run', '--silent', 'check:unit-diff', dir], { env });
        const problem = verdict(r, this);
        if (problem) throw new Error(problem);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  // check:deps on the real tree: the three tier violations U0.2.2 names, one per rule, rule 7 in a
  // contract's topic file (loop 13 decision 552), and what rules 7 and 14 say of a runtime export
  // (loop 13 decision 587). Every other rule and specifier form is planted on
  // fixtures in tools/check-deps.test.mjs; the case after these proves `bun run test` runs that file.
  depsCase(
    'check:deps rejects a value import in a seam contract.ts (contract-types-only)',
    'packages/resolve/src/__gate_probe/contract.ts',
    "import { WORKSPACE_ROOT } from '@cpg/model';\nexport type R = typeof WORKSPACE_ROOT;\n",
    /contract\.ts:1 +\[contract-types-only\]/,
  ),
  depsCase(
    'check:deps rejects a value import in a topic of a seam contract (contract-types-only)',
    'packages/resolve/src/__gate_probe/contract/x.ts',
    "import { WORKSPACE_ROOT } from '@cpg/model';\nexport type R = typeof WORKSPACE_ROOT;\n",
    /__gate_probe\/contract\/x\.ts:1 +\[contract-types-only\]/,
  ),
  depsCase(
    'check:deps rejects a runtime export in a topic of a seam contract (contract-types-only)',
    'packages/extract/src/contract/__gate_probe.ts',
    'export type R = 1;\nexport const probe = 1;\n',
    /contract\/__gate_probe\.ts:2 +\[contract-types-only\] .*exports a value/,
  ),
  depsCase(
    'check:deps rejects a runtime export in the engine port (port-types-only)',
    'packages/engine/src/port/__gate_probe.ts',
    'export type R = 1;\nexport const probe = 1;\n',
    /port\/__gate_probe\.ts:2 +\[port-types-only\] .*exports a value/,
  ),
  depsCase(
    'check:deps rejects a value import in the engine port (port-types-only)',
    'packages/engine/src/port/__gate_probe.ts',
    "import { WORKSPACE_ROOT } from '@cpg/model';\nexport type R = typeof WORKSPACE_ROOT;\n",
    /port\/__gate_probe\.ts:1 +\[port-types-only\] .*at runtime/,
  ),
  depsCase(
    'check:deps rejects a vscode import in packages/model (host-sdk)',
    'packages/model/src/__gate_probe.ts',
    "import * as vscode from 'vscode';\nexport const probe = vscode;\n",
    /__gate_probe\.ts:1 +\[host-sdk\]/,
  ),
  depsCase(
    'check:deps rejects the MCP SDK in apps/vscode (app-tier)',
    'apps/vscode/src/__gate_probe.ts',
    "import { Server } from '@modelcontextprotocol/sdk';\nexport const probe = Server;\n",
    /__gate_probe\.ts:1 +\[app-tier\]/,
  ),
  depsCase(
    'check:deps rejects a createEngine() call under packages/** (engine-call-site)',
    'packages/sink/src/__gate_probe.ts',
    "import { createEngine } from '@cpg/engine';\nexport const e = createEngine({ version: '0' }, { sinks: [] });\n",
    /__gate_probe\.ts:2 +\[engine-call-site\]/,
  ),
  depsCase(
    'check:deps rejects a deep import of @cpg/model in apps/cli (deep-import)',
    'apps/cli/src/__gate_probe.ts',
    "export { x } from '@cpg/model/dist/x';\n",
    /__gate_probe\.ts:1 +\[deep-import\]/,
  ),
  depsCase(
    'check:deps rejects a runtime @cpg/sink import in apps/cli (cli-runtime-import)',
    'apps/cli/src/__gate_probe.ts',
    "import { createMemoryStore } from '@cpg/sink';\nexport const probe = createMemoryStore;\n",
    /__gate_probe\.ts:1 +\[cli-runtime-import\]/,
  ),
  depsCase(
    'check:deps rejects a vscode type import outside the four files of apps/vscode/src (vscode-importer)',
    'apps/vscode/src/__gate_probe.ts',
    "import type { Uri } from 'vscode';\nexport type Probe = Uri;\n",
    /__gate_probe\.ts:1 +\[vscode-importer\]/,
  ),
  // Rule 12 (sprint 92a) on the real tree: the 89d shape, a stale reference, a runtime use of a
  // devDependency. Each form and edge is planted on fixtures in tools/check-deps.test.mjs.
  tsRefsCase(
    'check:deps rejects the 89d shape: extract imports @cpg/parse with no ../parse reference (tsconfig-reference)',
    [
      {
        file: 'packages/extract/tsconfig.json',
        from: /\{\s*"path":\s*"\.\.\/parse"\s*\},?/,
        to: '',
      },
    ],
    {
      file: 'packages/extract/src/__gate_probe.ts',
      body: "import type { SyntaxNode } from '@cpg/parse';\nexport type Probe = SyntaxNode;\n",
    },
    /packages\/extract\/src\/__gate_probe\.ts:1 +\[tsconfig-reference\] imports @cpg\/parse, but packages\/extract\/tsconfig\.json does not reference \.\.\/parse/,
  ),
  tsRefsCase(
    'check:deps rejects a reference no source uses (tsconfig-stale-reference)',
    [
      {
        file: 'packages/parse/tsconfig.json',
        from: /"references":\s*\[/,
        to: '"references": [{ "path": "../watch" }, ',
      },
    ],
    null,
    /packages\/parse\/tsconfig\.json:\d+ +\[tsconfig-stale-reference\] references \.\.\/watch/,
  ),
  tsRefsCase(
    'check:deps rejects a runtime use of a devDependency: @cpg/parse in packages/extract (package-dependency)',
    [],
    {
      file: 'packages/extract/src/__gate_probe.ts',
      body: "import { loadNativeParser } from '@cpg/parse';\nexport const probe = loadNativeParser;\n",
    },
    /packages\/extract\/src\/__gate_probe\.ts:1 +\[package-dependency\] loads @cpg\/parse at runtime/,
  ),
  (() => {
    return {
      name: 'check:deps rejects a runtime web-tree-sitter import in packages/parse/src (web-tree-sitter-dev-only)',
      expectOutput: /service\.ts:1 +\[web-tree-sitter-dev-only\]/,
      command: ['bun', 'run', '--silent', 'check:deps'],
      plant() {
        const original = readFileSync(at('packages/parse/src/service.ts'), 'utf8');
        plantEdit(
          ROOT,
          'packages/parse/src/service.ts',
          `import { Parser } from 'web-tree-sitter';\n${original}`,
        );
      },
    };
  })(),
  // BMO-220 (owner decision 369): re-adding the dropped runtime dependency is rejected.
  tsRefsCase(
    'check:deps rejects @vscode/tree-sitter-wasm in packages/engine dependencies (dev-only-dependency)',
    [
      {
        file: 'packages/engine/package.json',
        from: /"dependencies": \{/,
        to: '"dependencies": {\n    "@vscode/tree-sitter-wasm": "0.3.1",',
      },
    ],
    null,
    /packages\/engine\/package\.json:\d+ +\[dev-only-dependency\] lists @vscode\/tree-sitter-wasm in dependencies/,
  ),
  {
    // The check-deps rules are proven by fixtures in tools/check-deps.test.mjs. If the vitest
    // include stopped matching tools/, that proof would vanish while `bun run test` stayed green.
    // Filtered to the probe: the include glob decides whether it is collected, and a filter that
    // matches nothing prints "No test files found" (and the filter, which names the probe).
    name: 'bun run test runs tools/*.test.mjs (the check-deps rule fixtures run under the check)',
    probes: ['tools/__gate_probe.test.mjs'],
    expectOutput: /__gate_probe\.test\.mjs/,
    forbidOutput: /No test files found/,
    command: ['bun', 'run', '--silent', 'test', '--', 'tools/__gate_probe'],
    plant() {
      writeFileSync(
        at('tools/__gate_probe.test.mjs'),
        "import { expect, it } from 'vitest';\nit('probe', () => {\n  expect(1).toBe(2);\n});\n",
      );
    },
  },
  {
    // Realistic failure: a test-d file escapes the tsconfig exclusion and tsc emits it into dist.
    // Plants the dist files directly (what `tsc -b` would emit) and runs the tarball gate.
    name: 'check:pack rejects a test file and a runtime require in the model tarball',
    probes: ['packages/model/dist/__gate_probe.*'],
    expectOutput: /__gate_probe\.test-d\.js/,
    command: ['bun', 'run', '--silent', 'check:pack'],
    plant() {
      // dist is gitignored: a fresh checkout (CI) has none until a build runs.
      mkdirSync(at('packages/model/dist'), { recursive: true });
      writeFileSync(at('packages/model/dist/__gate_probe.test-d.js'), "require('vitest');\n");
    },
  },
  {
    name: 'check:pack rejects a non-relative require in a non-test shipped .js',
    probes: ['packages/model/dist/__gate_probe.*'],
    expectOutput: /__gate_probe\.js/,
    command: ['bun', 'run', '--silent', 'check:pack'],
    plant() {
      // dist is gitignored: a fresh checkout (CI) has none until a build runs.
      mkdirSync(at('packages/model/dist'), { recursive: true });
      writeFileSync(at('packages/model/dist/__gate_probe.js'), "require('left-pad');\n");
    },
  },
  (() => {
    // Realistic failure: main.ts stops assigning process.exitCode, so every error exits 0. Only
    // spawning the BUILT bin can see that; the in-process run() tests stay green.
    const file = at('apps/cli/src/main.ts');
    const from = 'process.exitCode = code;';
    return {
      name: 'check:cli-bin rejects a built bin that exits 0 on an unknown verb',
      expectOutput: /cpg frobnicate: expected exit 2/,
      command: ['bun', 'run', '--silent', 'check:cli-bin'],
      plant() {
        const original = readFileSync(file, 'utf8');
        if (!original.includes(from)) throw new Error(`main.ts no longer contains: ${from}`);
        plantEdit(ROOT, 'apps/cli/src/main.ts', original.replace(from, 'void code;'));
      },
      cleanup() {
        // Rebuild so the probe's dist/main.js never outlives the probe.
        must(sh(ROOT, 'bun', ['run', '--silent', 'tsc', '-b', 'apps/cli']), 'rebuild apps/cli');
      },
    };
  })(),
  (() => {
    // Controller decision 177a (BMO-155): the built bin's shebang caps V8's young generation.
    // Realistic failure: it goes back to plain `node`, every index peaks ~130 MB higher, and every
    // in-process test stays green.
    const file = at('apps/cli/src/main.ts');
    const from = '#!/usr/bin/env -S node --max-semi-space-size=4\n';
    return {
      name: 'check:cli-bin rejects a built bin whose shebang does not cap the young generation',
      expectOutput: /expected the first line #!\/usr\/bin\/env -S node --max-semi-space-size=4/,
      command: ['bun', 'run', '--silent', 'check:cli-bin'],
      plant() {
        const original = readFileSync(file, 'utf8');
        if (!original.startsWith(from)) throw new Error(`main.ts no longer starts with: ${from}`);
        plantEdit(
          ROOT,
          'apps/cli/src/main.ts',
          `#!/usr/bin/env node\n${original.slice(from.length)}`,
        );
      },
      cleanup() {
        buildCli();
      },
    };
  })(),
  (() => {
    // The runtime purity proof on the real engine (U2c.3, CS-6): a vscode import planted in
    // packages/engine's source and built into dist must fail check:purity, named by the trap with
    // the file that asked for it. Builds before the run and again after the restore, so the
    // probe's dist/index.js never outlives the probe.
    const file = at('packages/engine/src/index.ts');
    return {
      name: 'check:purity rejects a vscode import planted in packages/engine (Module._load trap)',
      expectOutput: /"vscode" requested by packages\/engine\/dist\/index\.js/,
      command: ['bun', 'run', '--silent', 'check:purity'],
      plant() {
        const original = readFileSync(file, 'utf8');
        plantEdit(ROOT, 'packages/engine/src/index.ts', `${original}import 'vscode';\n`);
        buildCli();
      },
      cleanup() {
        buildCli();
      },
    };
  })(),
  // check:sparsity (U6a.3-2, C-EXTRACT Q6). Real files stay far under the bar (stdlib 0.168 n/LOC
  // after Pass A), so the density plant is a corpus of near-empty modules: 4 MODULEs and (U6a.2-3)
  // one.py's MEMBER `x`, 5 nodes over 1 LOC; the vacuity plant is the ladder itself with a
  // NODE_OPTIONS preload that hides the native addon from process.dlopen, so no code tier runs and
  // a gate that only divided would pass.
  {
    name: 'check:sparsity rejects a corpus denser than 1.5 structural nodes/LOC',
    expectOutput: /structural density 5\.000 n\/LOC is over the bar 1\.5/,
    run() {
      const dir = mkdtempSync(`${tmpdir()}/cpg-sparsity-`);
      try {
        mkdirSync(`${dir}/.git`);
        writeFileSync(`${dir}/one.py`, 'x = 1');
        for (const name of ['a.py', 'b.py', 'c.py']) writeFileSync(`${dir}/${name}`, '');
        // no ambient CPG_GRAMMAR_DIR: the plant is the density, not a missing grammar
        const { CPG_GRAMMAR_DIR: _ambient, ...env } = PLAIN_ENV;
        const r = sh(ROOT, 'bun', ['run', '--silent', 'check:sparsity', dir], { env });
        const problem = verdict(r, this);
        if (problem) throw new Error(problem);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  // Sprint 84 (U6b.1a, C-EXTRACT I15): TypeScript and TSX files are adapter files too. The plant is
  // a corpus of them alone, near-empty: one.ts's MODULE and MEMBER `x`, a.ts's, b.mts's and c.tsx's
  // MODULEs, 5 nodes over 1 LOC. A gate that counts only .py says it has no adapter files instead.
  {
    name: 'check:sparsity rejects a TypeScript corpus denser than 1.5 structural nodes/LOC',
    expectOutput: /structural density 5\.000 n\/LOC is over the bar 1\.5/,
    run() {
      const dir = mkdtempSync(`${tmpdir()}/cpg-sparsity-ts-`);
      try {
        mkdirSync(`${dir}/.git`);
        writeFileSync(`${dir}/one.ts`, 'let x = 1');
        for (const name of ['a.ts', 'b.mts', 'c.tsx']) writeFileSync(`${dir}/${name}`, '');
        const { CPG_GRAMMAR_DIR: _ambient, ...env } = PLAIN_ENV;
        const r = sh(ROOT, 'bun', ['run', '--silent', 'check:sparsity', dir], { env });
        const problem = verdict(r, this);
        if (problem) throw new Error(problem);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  // K1 (BMO-179, C-EXTRACT I15): JavaScript files are adapter files too, since J1 (BMO-170 part 1). The
  // plant is sprint 84's in JavaScript: one.js's MODULE and MEMBER `x` (a `let` is a MEMBER, J1) and
  // a.mjs's, b.cjs's and c.jsx's MODULEs, 5 nodes over 1 LOC. A gate that counts no JavaScript says it
  // has no adapter files instead, and one that misses .jsx says 4.000. First a control (controller
  // decision 344c): a healthy .js and .jsx (MODULE, IMPORT, METHOD, PARAM and CALLs over a few lines
  // each) that the gate must pass, warning about neither, so a gate that flags every JavaScript file
  // fails this case.
  {
    name: 'check:sparsity rejects a JavaScript corpus denser than 1.5 structural nodes/LOC',
    expectOutput: /structural density 5\.000 n\/LOC is over the bar 1\.5/,
    run() {
      const healthy = mkdtempSync(`${tmpdir()}/cpg-sparsity-js-ok-`);
      const dir = mkdtempSync(`${tmpdir()}/cpg-sparsity-js-`);
      try {
        const { CPG_GRAMMAR_DIR: _ambient, ...env } = PLAIN_ENV;
        mkdirSync(`${healthy}/.git`);
        writeFileSync(
          `${healthy}/lib.js`,
          [
            "import { readFileSync } from 'node:fs';",
            '',
            '// Reads a text file, trimmed.',
            'export function load(path) {',
            "  const text = readFileSync(path, 'utf8');",
            '  return text.trim();',
            '}',
            '',
          ].join('\n'),
        );
        writeFileSync(
          `${healthy}/view.jsx`,
          [
            "import { load } from './lib.js';",
            '',
            'export function Page(props) {',
            '  return <main>{load(props.file)}</main>;',
            '}',
            '',
          ].join('\n'),
        );
        const ok = sh(ROOT, 'bun', ['run', '--silent', 'check:sparsity', healthy], { env });
        if (
          ok.status !== 0 ||
          /check-sparsity:/.test(ok.stderr) ||
          !/ over 2 files /.test(ok.stdout)
        )
          throw new Error(
            `control: check:sparsity did not pass a healthy JavaScript corpus (exit ${String(ok.status)}): ${tail(outputOf(ok))}`,
          );
        mkdirSync(`${dir}/.git`);
        writeFileSync(`${dir}/one.js`, 'let x = 1');
        for (const name of ['a.mjs', 'b.cjs', 'c.jsx']) writeFileSync(`${dir}/${name}`, '');
        const r = sh(ROOT, 'bun', ['run', '--silent', 'check:sparsity', dir], { env });
        const problem = verdict(r, this);
        if (problem) throw new Error(problem);
      } finally {
        rmSync(healthy, { recursive: true, force: true });
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'check:sparsity rejects the ladder when the code tier never ran (native addon hidden)',
    expectOutput: /01-empty-module\/ws\/main\.py: no code-tier nodes/,
    run() {
      const aside = mkdtempSync(`${tmpdir()}/cpg-sparsity-no-addon-`);
      try {
        const hide = `${aside}/hide-addon.cjs`;
        writeFileSync(
          hide,
          [
            'const real = process.dlopen;',
            'process.dlopen = function (module, file, ...rest) {',
            "  if (String(file).includes('cpg_parse.')) throw new Error(`Cannot find module '${file}'`);",
            '  return real.call(this, module, file, ...rest);',
            '};',
            '',
          ].join('\n'),
        );
        const options = `${PLAIN_ENV.NODE_OPTIONS ?? ''} --require ${hide}`.trim();
        const r = sh(ROOT, 'bun', ['run', '--silent', 'check:sparsity'], {
          env: { ...PLAIN_ENV, NODE_OPTIONS: options },
        });
        const problem = verdict(r, this);
        if (problem) throw new Error(problem);
      } finally {
        rmSync(aside, { recursive: true, force: true });
      }
    },
  },
  (() => {
    // The real gate on the real file: `bun run schema:doc --check` (also proves the literal
    // `--check` pass-through of the package script) must reject a hand edit of the generated region.
    const file = at('docs/outline/04-schema.yaml');
    return {
      name: 'check:schema rejects a hand edit inside the generated region of 04-schema.yaml',
      expectOutput: /generated region is stale/,
      command: ['bun', 'run', '--silent', 'schema:doc', '--check'],
      plant() {
        const original = readFileSync(file, 'utf8');
        if (!original.includes('# Node labels ('))
          throw new Error('04-schema.yaml no longer contains the generated region header');
        plantEdit(
          ROOT,
          'docs/outline/04-schema.yaml',
          original.replace('# Node labels (', () => '# Node label ('),
        );
      },
    };
  })(),
  {
    name: 'typecheck rejects a type error',
    probes: MODEL_TS,
    expectOutput: /TS2322/,
    command: ['bun', 'run', '--silent', 'typecheck'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.ts'),
        'export const probe: number = "not a number";\n',
      );
    },
  },
  (() => {
    // tsc -b skips the page bundle's entry (DOM and ESM-only cosmos.gl at runtime), so `typecheck`
    // also runs tsconfig.page.json. TS2322 (not "cannot find name") proves the DOM lib is in force.
    const file = at('apps/inspector/src/graph-page.ts');
    return {
      name: 'typecheck rejects a type error in the inspector page entry (tsconfig.page.json)',
      expectOutput: /graph-page\.ts\(\d+,\d+\): error TS2322/,
      command: ['bun', 'run', '--silent', 'typecheck'],
      plant() {
        const original = readFileSync(file, 'utf8');
        plantEdit(
          ROOT,
          'apps/inspector/src/graph-page.ts',
          `${original}\nexport const probe: number = document.title;\n`,
        );
      },
    };
  })(),
  {
    // Filtered to the probe, as the case above; the empty-glob half is the passWithNoTests case.
    name: 'bun run test fails on a failing test (and a glob matching nothing is not a pass)',
    probes: ['packages/model/src/__gate_probe.test.ts'],
    expectOutput: /__gate_probe\.test\.ts/,
    forbidOutput: /No test files found/,
    command: ['bun', 'run', '--silent', 'test', '--', 'packages/model/src/__gate_probe'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.test.ts'),
        "import { expect, it } from 'vitest';\nit('probe', () => {\n  expect(1).toBe(2);\n});\n",
      );
    },
  },
  {
    // U5 S5 (BMO-73, controller decision 183a): the CI falkordb job runs `test:falkordb` with
    // CPG_TEST_FALKORDB_REQUIRED=1, so a missing cpg-test fails the job instead of skipping every
    // suite. The plant is a missing instance record (moved aside, put back in finally): the harness
    // then throws while the suites load, naming the flag and the reason. No FalkorDB is dialled.
    name: 'test:falkordb with CPG_TEST_FALKORDB_REQUIRED=1 fails, not skips, when cpg-test is missing',
    expectOutput: /CPG_TEST_FALKORDB_REQUIRED=1 and cpg-test is not usable: no instance record/,
    // Every suite must fail: one that still skips (it bypassed the harness) is the gate missing.
    forbidOutput: /\d+ skipped/,
    asides: ['node_modules/.cache/cpg/falkordb-test.json'],
    run() {
      const record = at('node_modules/.cache/cpg/falkordb-test.json');
      const aside = `${record}.prove-gates`;
      let held = false;
      try {
        if (existsSync(record)) {
          renameSync(record, aside);
          held = true;
        }
        // Round two (sprint 89h, both reviews): the plant is 6381's record, so no ambient
        // CPG_TEST_FALKORDB_PORT may send the suites to another port's instance or record.
        const { CPG_TEST_FALKORDB_PORT: _ambient, ...env } = PLAIN_ENV;
        const r = sh(ROOT, 'bun', ['run', '--silent', 'test:falkordb'], {
          env: { ...env, CPG_TEST_FALKORDB_REQUIRED: '1' },
        });
        const problem = verdict(r, this);
        if (problem) throw new Error(problem);
      } finally {
        if (held) renameSync(aside, record);
      }
    },
  },
  {
    // Sprint 89h (owner decision 268): CPG_TEST_FALKORDB_PORT picks the harness port from a closed
    // list (6381 unset; 6383, 6384, 6385). The plant is the owner's port, 6379: the store's test
    // support refuses it when it loads, so every integration suite fails before anything is
    // dialled, naming the variable and its value. A suite that skipped or passed went around the
    // support: the gate missing. No FalkorDB is dialled and no record is read.
    name: 'test:falkordb with CPG_TEST_FALKORDB_PORT=6379 refuses every suite at load',
    expectOutput: /CPG_TEST_FALKORDB_PORT="6379" is not a harness port/,
    forbidOutput: /\d+ (skipped|passed)/,
    run() {
      const r = sh(ROOT, 'bun', ['run', '--silent', 'test:falkordb'], {
        env: { ...PLAIN_ENV, CPG_TEST_FALKORDB_PORT: '6379' },
      });
      const problem = verdict(r, this);
      if (problem) throw new Error(problem);
    },
  },
  (() => {
    // BMO-203 (C-STORE INV-31; controller decisions 353d, 353a Q3): cpg's compose servers run with
    // no reply cap, so the FalkorDB suites include one on a FalkorDB the test starts with
    // RESULTSET_SIZE 50 (packages/store/src/falkor/reply-cap.integration.test.ts). The plant is the
    // regression itself: readAll's edge window read answers a row per edge again, unpacked as rows,
    // as before the fix. Without a cap it reads whole; under the cap FalkorDB cuts each window's
    // reply without a word, and the store's check against db.meta.stats() must name the cut. A
    // suite that skipped (no docker) is the gate missing: CPG_TEST_FALKORDB_REQUIRED=1 fails it.
    const file = 'packages/store/src/falkor/falkor-store.ts';
    const collected =
      "'RETURN collect({fromLabels: labels(n), fromId: n.id, fromPath: n.path, fromFqn: n.fqn, ' +\n" +
      "  'fromName: n.name, type: type(r), props: properties(r), toLabels: labels(m), toId: m.id, ' +\n" +
      "  'toPath: m.path, toFqn: m.fqn, toName: m.name}) AS rows';";
    const rowForm =
      "'RETURN labels(n) AS fromLabels, n.id AS fromId, n.path AS fromPath, n.fqn AS fromFqn, ' +\n" +
      "  'n.name AS fromName, type(r) AS type, properties(r) AS props, labels(m) AS toLabels, ' +\n" +
      "  'm.id AS toId, m.path AS toPath, m.fqn AS toFqn, m.name AS toName';";
    const unpack =
      'collectedRows(\n' +
      "            await ro(READ_ALL_EDGES, params, 'readAll'),\n" +
      '            1,\n' +
      "            'readAll',\n" +
      '          )';
    return {
      name: 'test:falkordb fails a readAll whose edge reads FalkorDB cuts at RESULTSET_SIZE 50',
      slow: true,
      weight: 90,
      expectOutput:
        /FalkorStore\.readAll read \d+ of FalkorDB's \d+ nodes and \d+ of its \d+ edges \(db\.meta\.stats\(\), unchanged during the read\)/,
      forbidOutput: /\d+ skipped/,
      run() {
        const original = readFileSync(at(file), 'utf8');
        for (const text of [collected, unpack])
          if (!original.includes(text)) throw new Error(`${file} no longer contains: ${text}`);
        plantEdit(
          ROOT,
          file,
          original
            .replace(collected, rowForm)
            .replace(unpack, "await ro(READ_ALL_EDGES, params, 'readAll')"),
        );
        const r = sh(
          ROOT,
          'bunx',
          ['vitest', 'run', 'packages/store/src/falkor/reply-cap.integration.test.ts'],
          { env: { ...PLAIN_ENV, CPG_TEST_FALKORDB_REQUIRED: '1' } },
        );
        const problem = verdict(r, this);
        if (problem) throw new Error(problem);
      },
    };
  })(),
  {
    // Sprint 15E: a host that indexes Python gets ty by itself, so a test that starts one without a word on ty
    // would download it. The probe asks as cpg does, its variables dropped as such a test drops them.
    name: 'vitest fails a run whose tests ask the internet for something (tools/no-download.mjs)',
    probes: ['tools/__gate_probe.test.mjs'],
    expectOutput: /a test asked the internet for something: CONNECT ty\.invalid:443/,
    forbidOutput: /No test files found|[1-9]\d* failed/,
    command: ['bun', 'run', '--silent', 'vitest', 'run', 'tools/__gate_probe.test.mjs'],
    plant() {
      writeFileSync(
        at('tools/__gate_probe.test.mjs'),
        [
          "import { Agent, get } from 'node:https';",
          "import { it } from 'vitest';",
          "it('probe', () =>",
          '  new Promise((resolve) => {',
          '    const agent = new Agent({ proxyEnv: process.env });',
          "    get('https://ty.invalid/', { agent }, resolve).on('error', resolve);",
          '  }));',
          '',
        ].join('\n'),
      );
    },
  },
  {
    name: 'vitest with an include glob matching no files exits non-zero (passWithNoTests: false)',
    expectOutput: /No test files found/i,
    command: ['bun', 'run', 'vitest', 'run', '--typecheck.enabled=false', 'no-such-dir-probe'],
    plant() {},
    cleanup() {},
  },
  {
    // Scoped to packages/model, in about a second instead of the whole suite. The thresholds and
    // the untested-file-counts-as-0% behaviour are the config's; only the scope is narrowed (the
    // config's own scope is pinned by tools/coverage-scope.test.mjs). The same run without the
    // probe must pass first, so the failure can only be the probe's. A scope whose tests match
    // nothing fails every threshold at 0%: forbidden below, and it would fail the baseline too.
    name: 'test:coverage rejects an untested source file (threshold)',
    probes: MODEL_TS,
    expectOutput: /does not meet global threshold/,
    forbidOutput: /No test files found/,
    run() {
      const baseline = modelCoverage();
      if (baseline.status !== 0)
        throw new Error(
          `baseline: packages/model must pass every threshold before the probe: ${baselineFailure(baseline)}`,
        );
      const body = Array.from(
        { length: 40 },
        (_, i) => `export function probe${i}(x: number): number {\n  return x + ${i};\n}\n`,
      ).join('\n');
      writeFileSync(at('packages/model/src/__gate_probe.ts'), body);
      const problem = verdict(modelCoverage(), this);
      if (problem) throw new Error(problem);
    },
  },
  {
    // Runtime-valid (the body never fails at runtime), so only the type check can reject it.
    name: 'typecheck:tests rejects a type error in a .test.ts',
    probes: ['packages/model/src/__gate_probe.test.ts'],
    expectOutput: /__gate_probe\.test\.ts.*TS2322/,
    command: ['bun', 'run', '--silent', 'typecheck:tests'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.test.ts'),
        "import { expect, it } from 'vitest';\nit('probe', () => {\n  const n: number = 'oops';\n  expect(n).toBeDefined();\n});\n",
      );
    },
  },
  {
    name: 'type test (*.test-d.ts) fails on a wrong type assertion',
    probes: ['packages/model/src/__gate_probe.test-d.ts'],
    expectOutput: /__gate_probe\.test-d\.ts/,
    command: ['bun', 'run', '--silent', 'typecheck:tests'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.test-d.ts'),
        "import { expectTypeOf, it } from 'vitest';\nit('probe', () => {\n  expectTypeOf<string>().toEqualTypeOf<number>();\n});\n",
      );
    },
  },
  {
    // Turbo must never mask a failure via its cache: warm the cache on the clean tree, plant a
    // lint violation, and run the check's lint task twice (a failed run must not be cached either).
    // The asserted run is the second one; the first only has to have been attempted. One task is
    // enough: cache replay is per task, and tools/turbo-inputs.test.mjs proves `bun run check` runs
    // //#lint. The full check here cost three whole runs.
    name: 'turbo //#lint, as bun run check runs it, fails on a planted lint error even with a warm cache',
    probes: MODEL_TS,
    weight: 90,
    expectOutput: /no-debugger/,
    run() {
      const warm = turboLint();
      if (warm.status !== 0)
        throw new Error(`baseline //#lint must pass before this case: ${baselineFailure(warm)}`);
      writeFileSync(
        at('packages/model/src/__gate_probe.ts'),
        'export function probe(): void {\n  debugger;\n}\n',
      );
      turboLint();
      const problem = verdict(turboLint(), this);
      if (problem) throw new Error(problem);
    },
  },
  {
    // The hook must reject, not just exist: stage a lint violation and run the real pre-commit job.
    name: 'lefthook pre-commit rejects a staged lint violation',
    probes: MODEL_TS,
    expectOutput: /no-debugger/,
    command: ['bun', 'run', 'lefthook', 'run', 'pre-commit'],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.ts'),
        'export function probe(): void {\n  debugger;\n}\n',
      );
      git(['add', 'packages/model/src/__gate_probe.ts']);
    },
    cleanup: unstageProbe,
  },
  {
    // The hook must run the full check and fail when it fails. The check's own rejections are the
    // gate cases above, so a stub stands in for tools/check.mjs: the hook passes only if it ran it.
    name: 'lefthook pre-push runs bun run check and fails when the check fails',
    expectOutput: CHECK_RAN,
    command: ['bun', 'run', 'lefthook', 'run', 'pre-push'],
    // lefthook exits 0 with "(skip)" when it thinks there is nothing to push (up-to-date upstream,
    // detached CI checkout): that must never pass for a rejection.
    forbidOutput: /\(skip\)/,
    plant() {
      plantEdit(ROOT, 'tools/check.mjs', CHECK_STUB);
    },
  },
  {
    // `bun run check` exits with turbo's status: a check that swallowed it would turn CI green on a
    // failing gate. The pre-push cases stub the check and the turbo cases run turbo directly, so
    // this one runs the real tools/check.mjs in a throwaway root whose turbo is a failing stand-in.
    name: 'bun run check fails when turbo fails (tools/check.mjs passes the exit status through)',
    expectOutput: /__gate_probe: turbo ran/,
    run() {
      const dir = mkdtempSync(`${tmpdir()}/cpg-check-exit-`);
      try {
        mkdirSync(`${dir}/tools`);
        mkdirSync(`${dir}/node_modules/.bin`, { recursive: true });
        copyFileSync(at('tools/check.mjs'), `${dir}/tools/check.mjs`);
        writeFileSync(
          `${dir}/package.json`,
          `${JSON.stringify({ name: 'probe', private: true })}\n`,
        );
        writeFileSync(
          `${dir}/node_modules/.bin/turbo`,
          '#!/bin/sh\necho "__gate_probe: turbo ran"\nexit 3\n',
          { mode: 0o755 },
        );
        const r = sh(dir, process.execPath, ['tools/check.mjs'], { env: PLAIN_ENV });
        const problem =
          verdict(r, this) ?? (r.status === 3 ? null : `exit ${r.status}, not turbo's 3`);
        if (problem) throw new Error(problem);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    // Regression: lefthook skipped the pre-push job ("no matching push files") whenever HEAD had no
    // unpushed commits, so a push of nothing new, or any CI checkout, ran no gate. Build throwaway
    // clones where there is nothing to push and assert the hook still runs the check. The clone is
    // HEAD plus the worktree's hook, package.json and lockfile, so the job under test is the one
    // this tree ships; tools/check.mjs is the stub, since what matters is that the hook ran it.
    name: 'lefthook pre-push never skips when there is nothing new to push (upstream up to date, detached HEAD + CI)',
    weight: 30,
    expectOutput: CHECK_RAN, // asserted per run inside run()
    run() {
      const dir = mkdtempSync(`${tmpdir()}/cpg-prepush-`);
      try {
        const sha = must(git(['rev-parse', 'HEAD']), 'rev-parse').stdout.trim();
        const bare = `${dir}/origin.git`;
        const clone = `${dir}/clone`;
        must(sh(dir, 'git', ['init', '-q', '--bare', bare]), 'init bare');
        // The origin must hold still while it is cloned and removed. After a push, receive-pack
        // runs automatic maintenance (receive.autogc) in the background. On CI's git 2.56.1 it was
        // writing a commit-graph into the origin's objects/info while the clone below hardlinked
        // that directory file by file, and the clone died "hardlink different from source" (a
        // check git has made since 2.45.1; run 47417220731 attempt 1). Turn it off for this
        // origin, and clone through the pack protocol (--no-local), which copies no object file.
        must(sh(bare, 'git', ['config', 'receive.autogc', 'false']), 'disable auto maintenance');
        // Only the clone's hook is under test: this tree's own hooks (installed locally, never in
        // CI) do not run for the push that builds the origin.
        must(
          git(['push', '-q', '--no-verify', bare, `${sha}:refs/heads/probe`]),
          'push to throwaway origin',
        );
        must(sh(dir, 'git', ['clone', '-q', '--no-local', '-b', 'probe', bare, clone]), 'clone');
        // The clone is HEAD. Overlay the worktree hook, lockfile, and check runner so the
        // installed tree matches the bun commands this file tests, then install from bun.lock.
        for (const rel of ['lefthook.yml', 'package.json', 'bun.lock'])
          copyFileSync(at(rel), `${clone}/${rel}`);
        writeFileSync(`${clone}/tools/check.mjs`, CHECK_STUB);
        must(sh(clone, 'bun', ['install', '--frozen-lockfile']), 'bun install --frozen-lockfile');
        // Precondition: nothing to push, i.e. exactly the state that triggered the skip.
        const ahead = must(sh(clone, 'git', ['rev-list', '--count', '@{push}..HEAD']), 'ahead');
        if (ahead.stdout.trim() !== '0') throw new Error('clone is not up to date with upstream');
        // What git feeds the pre-push hook: <local ref> <local sha> <remote ref> <remote sha>.
        const stdin = `refs/heads/probe ${sha} refs/heads/probe ${sha}\n`;
        const push = (env) =>
          sh(clone, 'bun', ['run', 'lefthook', 'run', 'pre-push', 'origin', bare], {
            input: stdin,
            env: { ...process.env, ...env },
          });
        const problems = [];
        const judge = (label, r) => {
          const out = `${r.stdout}${r.stderr}`;
          if (/\(skip\)/.test(out)) problems.push(`${label}: hook skipped`);
          else if (r.status === 0) problems.push(`${label}: exited 0 though the check failed`);
          else if (!CHECK_RAN.test(out))
            problems.push(`${label}: failed without running the check`);
        };
        judge('up-to-date upstream', push({}));
        must(sh(clone, 'git', ['checkout', '-q', '--detach']), 'detach');
        judge('detached HEAD, CI=true', push({ CI: 'true' }));
        if (problems.length) throw new Error(problems.join('; '));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    // Uncovered mutants count against the score, so an untested file must push it under `break`.
    // Only the probe is mutated, so the score is the probe's own (0) however much tested code
    // exists: a fixed-size probe in the full mutate set stopped crossing `break` once U1's
    // validator tests landed. The planted test imports the probe and calls nothing; without it,
    // vitest finds no test related to the probe and Stryker aborts before scoring.
    slow: true,
    name: 'test:mutation rejects an untested source file (break threshold)',
    probes: ['packages/model/src/__gate_probe.ts', 'packages/model/src/__gate_probe.test.ts'],
    weight: 300,
    expectOutput: /threshold|break/i,
    command: [
      'bun',
      'run',
      '--silent',
      'test:mutation',
      '--mutate',
      'packages/model/src/__gate_probe.ts',
    ],
    plant() {
      const body = Array.from(
        { length: 40 },
        (_, i) => `export function probe${i}(x: number): number {\n  return x + ${i};\n}\n`,
      ).join('\n');
      writeFileSync(at('packages/model/src/__gate_probe.ts'), body);
      writeFileSync(
        at('packages/model/src/__gate_probe.test.ts'),
        "import { expect, test } from 'vitest';\nimport * as probe from './__gate_probe';\n\n" +
          "test('loads the probe', () => {\n  expect(probe).toBeDefined();\n});\n",
      );
    },
    cleanup() {
      // Drop incremental state so planted mutants cannot colour the next real run.
      rmSync(at('reports/stryker-incremental.json'), { force: true });
    },
  },
  {
    // The gate is test:vscode-host, CI's `vscode-host` job (U3.1.2, controller decision 33; by
    // hand since loop 7): it downloads VS Code, so it is slow. The probe must be the one failure,
    // so a VS Code that will not start, or a run that finds no tests, can't pass for a rejection.
    slow: true,
    name: 'test:vscode-host fails on a failing host test',
    probes: [
      'apps/vscode/host-tests/__gate_probe.test.ts',
      'apps/vscode/dist/host-tests/__gate_probe.*',
    ],
    weight: 120,
    expectOutput: /\b1 failing\b[\s\S]*gate probe/,
    command: ['bun', 'run', '--silent', 'test:vscode-host', '--label', 'current'],
    plant() {
      writeFileSync(
        at('apps/vscode/host-tests/__gate_probe.test.ts'),
        "import { strict as assert } from 'node:assert';\n\n" +
          "suite('gate probe', () => {\n  test('fails', () => {\n    assert.equal(1, 2);\n  });\n});\n",
      );
    },
    cleanup() {
      // tsc -b's build info would call the same probe planted again up to date, with nothing emitted
      // for it: the second run would pass.
      rmSync(at('apps/vscode/dist/host-tests/.tsbuildinfo'), { force: true });
    },
  },
  {
    // Not part of `bun run check`, but it is the agent feedback loop: it must exit 2 on a lint error.
    name: 'claude post-edit hook exits exactly 2 on a lint violation',
    probes: MODEL_TS,
    expectOutput: /no-debugger/,
    expectStatus: 2,
    command: [
      'sh',
      '-c',
      `echo '{"tool_input":{"file_path":"${at('packages/model/src/__gate_probe.ts')}"}}' | node tools/claude-post-edit.mjs`,
    ],
    plant() {
      writeFileSync(
        at('packages/model/src/__gate_probe.ts'),
        'export function probe(): void {\n  debugger;\n}\n',
      );
    },
  },
  {
    // Counter-cases: the hook must not send false feedback on clean files (.json once did).
    name: 'claude post-edit hook exits 0 on a clean .ts file',
    probes: MODEL_TS,
    expectStatus: 0,
    command: [
      'sh',
      '-c',
      `echo '{"tool_input":{"file_path":"${at('packages/model/src/__gate_probe.ts')}"}}' | node tools/claude-post-edit.mjs`,
    ],
    plant() {
      writeFileSync(at('packages/model/src/__gate_probe.ts'), 'export const probe = 1;\n');
    },
  },
  {
    name: 'claude post-edit hook exits 0 on a clean .json file',
    probes: ['packages/model/src/__gate_probe.json'],
    expectStatus: 0,
    command: [
      'sh',
      '-c',
      `echo '{"tool_input":{"file_path":"${at('packages/model/src/__gate_probe.json')}"}}' | node tools/claude-post-edit.mjs`,
    ],
    plant() {
      writeFileSync(at('packages/model/src/__gate_probe.json'), '{ "a": 1 }\n');
    },
  },
  {
    // BMO-166 (controller decision 331c): a split run (ci.yml's and mutation.yml's gates matrix, or
    // `--jobs N`) is proven only by its shards' ledgers: every case of the run in exactly one. The
    // plant is the ledgers of a fast run split in two, in which the first case ran in neither shard
    // and the second in both; the gate is the command CI's gates-coverage job runs.
    name: 'check:gates --verify-ledgers rejects a case in no shard and a case in two (shard coverage)',
    expectOutput:
      /case "lint rejects an unused local variable \(no-unused-vars\)" ran in no shard[\s\S]*case "lint rejects an unused function parameter \(no-unused-vars, args: all\)" ran 2 times \(shards 1\/2, 2\/2\)/,
    // The ledgers are a fast run's: judged as anything else, the slow cases or a selection line show.
    forbidOutput: /ran selection|is not a case|test:mutation rejects|test:vscode-host fails/,
    run() {
      const fast = CASES.filter((c) => !c.slow).map((c) => c.name);
      const [first, second] = fast;
      if (
        !first.startsWith('lint rejects an unused local') ||
        !second.startsWith('lint rejects an unused function')
      )
        throw new Error(
          `the first two cases are no longer the two no-unused-vars cases: ${first}; ${second}`,
        );
      const dir = mkdtempSync(`${tmpdir()}/cpg-ledgers-`);
      try {
        const write = (file, shard, names) =>
          writeFileSync(
            `${dir}/${file}`,
            JSON.stringify({
              shard,
              selection: 'fast',
              cases: names.map((name) => ({ name, status: 'ok', seconds: 1 })),
            }),
          );
        write('1.json', '1/2', fast.slice(1));
        write('2.json', '2/2', [second]);
        const r = sh(ROOT, 'node', ['tools/prove-gates.mjs', '--verify-ledgers', dir], {
          env: { ...PLAIN_ENV, PROVE_GATES_SKIP_SLOW: '1' },
        });
        const problem = verdict(r, this);
        if (problem) throw new Error(problem);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    // BMO-172 (controller decision 335b): a run killed partway leaves its plants behind, and the next
    // run must clean up after it on its own, before anything else, and say what it did. The plant is
    // a killed run's leftovers in a throwaway git checkout of this tree's prove-gates: a probe, and a
    // knip.json edit journaled by a run whose pid is dead, whose text from before the run is not
    // HEAD's (a restore from git is caught), plus two decoys it must keep. Its build fails on purpose,
    // so no case runs after the cleanup.
    name: 'prove-gates cleans up after a killed run at start: its probe removed, its planted edit restored, both logged',
    expectOutput:
      /restored knip\.json \(planted edit left by a killed run\)[\s\S]*removed packages\/model\/src\/__gate_probe\.ts \(probe left by a killed run\)[\s\S]*the build before the cases failed; no case ran/,
    run() {
      const dir = mkdtempSync(`${tmpdir()}/cpg-sweep-`);
      const env = {
        ...Object.fromEntries(Object.entries(PLAIN_ENV).filter(([k]) => !k.startsWith('GIT_'))),
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'probe',
        GIT_AUTHOR_EMAIL: 'probe@example.invalid',
        GIT_COMMITTER_NAME: 'probe',
        GIT_COMMITTER_EMAIL: 'probe@example.invalid',
      };
      const put = (rel, text) => {
        mkdirSync(dirname(`${dir}/${rel}`), { recursive: true });
        writeFileSync(`${dir}/${rel}`, text);
      };
      const inDir = (...args) => must(sh(dir, 'git', args, { env }), args.join(' '));
      try {
        for (const tool of ['prove-gates.mjs', 'gate-shards.mjs', 'gate-cleanup.mjs'])
          put(`tools/${tool}`, readFileSync(at(`tools/${tool}`), 'utf8'));
        put('tools/build-native.mjs', 'process.exit(0);\n');
        const scripts = { typecheck: 'node -e "process.exit(1)"' };
        put('package.json', `${JSON.stringify({ name: 'probe', scripts })}\n`);
        put('knip.json', '{ "entry": ["committed"] }\n');
        inDir('init', '-q');
        inDir('add', '-A');
        inDir('commit', '-q', '-m', 'base');
        const original = '{ "entry": ["committed", "uncommitted"] }\n';
        const planted = '{ "entry": [] }\n';
        put('knip.json', planted);
        put('packages/model/src/__gate_probe.ts', 'export const probe = 1;\n');
        const decoys = ['packages/model/src/keep.ts', 'packages/watch/src/__gate_probe.ts'];
        for (const decoy of decoys) put(decoy, 'export const keep = 1;\n');
        // Above every Linux and macOS pid_max: never a live pid.
        const dead = 2 ** 22;
        const edits = [{ file: 'knip.json', original, planted }];
        put(
          'node_modules/.cache/cpg/prove-gates-run.json',
          JSON.stringify({ pid: dead, edits, pool: null, workers: [], shards: [] }),
        );
        const r = sh(dir, process.execPath, ['tools/prove-gates.mjs'], { env });
        const problems = [verdict(r, this) ?? []].flat();
        if (r.status !== 1) problems.push(`exit ${r.status}, not 1 (its build fails on purpose)`);
        if (existsSync(`${dir}/packages/model/src/__gate_probe.ts`)) problems.push('probe kept');
        for (const decoy of decoys)
          if (!existsSync(`${dir}/${decoy}`)) problems.push(`decoy ${decoy} removed`);
        if (readFileSync(`${dir}/knip.json`, 'utf8') !== original)
          problems.push('knip.json does not hold its text from before the run');
        if (problems.length) throw new Error(problems.join('; '));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    // Config-only edits must miss turbo's cache. tools/turbo-inputs.test.mjs proves it for every
    // config and the gates that read it, from the check's own --dry=json graph (sprint 9T, 9X). It
    // replaced seven cases here that each ran the full check twice. This plant drops the one input
    // nothing else in turbo.json matches (the outline doc of check:schema), so the test must fail.
    name: 'turbo-inputs rejects a config file dropped from the turbo.json inputs of a gate',
    expectOutput: /check:schema: docs\/outline\/04-schema\.yaml is not in task\.inputs/,
    // A filter that matches nothing must not pass for a rejection.
    forbidOutput: /No test files found/,
    command: ['bun', 'run', '--silent', 'vitest', 'run', 'tools/turbo-inputs.test.mjs'],
    plant() {
      const from = '"tools/schema-doc.mjs",\n        "docs/outline/04-schema.yaml",\n';
      const original = readFileSync(at('turbo.json'), 'utf8');
      if (!original.includes(from)) throw new Error(`turbo.json no longer contains: ${from}`);
      plantEdit(ROOT, 'turbo.json', original.replace(from, '"tools/schema-doc.mjs",\n'));
    },
  },
  {
    // Coverage must measure every shipped source tree: a narrowed coverage.include would stop an
    // untested file outside it from counting. tools/coverage-scope.test.mjs pins it; this plant
    // drops apps/ from it, so the test must fail.
    name: 'coverage-scope rejects a coverage.include that leaves out apps/*/src',
    expectOutput: /apps\/\*\/src\/\*\*/,
    forbidOutput: /No test files found/,
    command: ['bun', 'run', '--silent', 'vitest', 'run', 'tools/coverage-scope.test.mjs'],
    plant() {
      const from = "include: ['packages/*/src/**', 'apps/*/src/**'],";
      const original = readFileSync(at('vitest.config.mts'), 'utf8');
      if (!original.includes(from))
        throw new Error(`vitest.config.mts no longer contains: ${from}`);
      plantEdit(
        ROOT,
        'vitest.config.mts',
        original.replace(from, "include: ['packages/*/src/**'],"),
      );
    },
  },
];

const BOOLEAN_FLAGS = ['--only-slow', '--list'];
const VALUE_FLAGS = ['--shard', '--ledger', '--verify-ledgers', '--jobs'];

function refuse(message) {
  console.error(`prove-gates: ${message}`);
  process.exit(2);
}

// Every argument must be one prove-gates knows: anything else exits 2 before any case or build, so a
// mistyped flag never starts a full run, least of all one nested inside a case (BMO-166).
function parseArgs(argv) {
  const flags = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (BOOLEAN_FLAGS.includes(arg)) flags.set(arg, true);
    else if (VALUE_FLAGS.includes(arg)) {
      i += 1;
      if (argv[i] === undefined || argv[i].startsWith('--')) refuse(`${arg} needs a value`);
      flags.set(arg, argv[i]);
    } else refuse(`unknown argument ${arg}`);
  }
  const jobsText = flags.get('--jobs') ?? ENV_JOBS ?? '1';
  if (!/^[1-9]\d*$/.test(jobsText)) {
    const source = flags.has('--jobs') ? '--jobs' : 'PROVE_GATES_JOBS';
    refuse(`${source} wants a positive integer, not "${jobsText}"`);
  }
  const jobs = Number(jobsText);
  const clash = (names) => names.find((name) => flags.has(name));
  const withList = flags.has('--list') && clash(['--ledger', '--verify-ledgers']);
  if (withList) refuse(`--list runs nothing: it cannot go with ${withList}`);
  const withJobs = jobs > 1 && clash(['--shard', '--ledger', '--verify-ledgers', '--list']);
  if (withJobs) refuse(`--jobs ${jobs} cannot go with ${withJobs}`);
  let shard;
  try {
    if (flags.has('--shard')) shard = parseShard(flags.get('--shard'));
  } catch (e) {
    refuse(e.message);
  }
  return {
    onlySlow: flags.has('--only-slow'),
    list: flags.has('--list'),
    shard,
    shardText: flags.get('--shard'),
    ledger: flags.get('--ledger'),
    ledgerDir: flags.get('--verify-ledgers'),
    jobs,
  };
}

// Checks the ledgers in `dir` (every *.json, in file-name order) against the cases the run had to
// run, printing each problem or the coverage line; returns whether the run is proven.
function proveLedgers(dir, names, selection) {
  const problems = [];
  const ledgers = [];
  try {
    const files = readdirSync(dir).filter((file) => file.endsWith('.json'));
    for (const file of files.toSorted((a, b) => a.localeCompare(b))) {
      const text = readFileSync(`${dir}/${file}`, 'utf8');
      try {
        ledgers.push(JSON.parse(text));
      } catch (e) {
        problems.push(`ledger ${file} is not JSON: ${e.message.replaceAll('\n', ' ')}`);
      }
    }
    problems.push(...verifyLedgers(names, ledgers, selection));
  } catch (e) {
    problems.push(`cannot verify the ledgers in ${dir}: ${e.message}`);
  }
  for (const problem of problems) console.log(problem);
  if (problems.length) return false;
  const { total } = parseShard(ledgers[0].shard);
  console.log(
    `shard coverage: ${names.length} case(s) ran exactly once in ${total} shard(s), and passed`,
  );
  return true;
}

// Builds what the cases expect to find, once, before the first of them. Its output is shown only
// when it fails, so it never reaches a case's verdict.
function buildFirst() {
  const start = performance.now();
  let failure;
  for (const [command, ...args] of [
    ['node', 'tools/build-native.mjs', '--if-missing'],
    ['bun', 'run', '--silent', 'typecheck'],
  ]) {
    const r = spawnSync(command, args, {
      cwd: ROOT,
      encoding: 'utf8',
      env: PLAIN_ENV,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error || r.status !== 0) {
      failure = `${outputOf(r)}${r.error ? `\n${r.error.message}` : ''}`;
      break;
    }
  }
  console.log(`build first: ${((performance.now() - start) / 1000).toFixed(1)}s`);
  if (failure === undefined) return;
  console.log(failure.trim().split('\n').slice(-40).join('\n'));
  console.log('prove-gates: the build before the cases failed; no case ran');
  process.exit(1);
}

// Each result line carries the case's wall time and prints when the case ends (BMO-166).
const line = (r) =>
  `${r.status.padEnd(5)} ${r.seconds.toFixed(1).padStart(6)}s ${r.name}${r.detail ? `  (${r.detail})` : ''}`;

function runCase(c) {
  const start = performance.now();
  let status;
  let detail = '';
  try {
    if (c.run) {
      c.run(); // self-contained case: throws on failure
      status = 'ok';
    } else {
      c.plant();
      const r = spawnSync(c.command[0], c.command.slice(1), {
        cwd: ROOT,
        encoding: 'utf8',
        env: PLAIN_ENV,
      });
      const problem = verdict(r, c);
      status = problem ? 'FAIL' : 'ok';
      detail = problem ?? '';
    }
  } catch (e) {
    status = 'ERROR';
    detail = String(e);
  } finally {
    try {
      restoreEdits(ROOT);
      removeProbes(ROOT, c.probes ?? []);
      c.cleanup?.();
    } catch (e) {
      status = 'ERROR';
      detail += ` cleanup failed: ${String(e)}`;
    }
  }
  return { name: c.name, status, detail, seconds: (performance.now() - start) / 1000 };
}

// Runs `cases` here, one at a time, and prints the summary; returns the results.
function runCases(cases) {
  const results = [];
  const began = performance.now();
  for (const c of cases) {
    const result = runCase(c);
    results.push(result);
    console.log(line(result));
  }
  console.log(`\n${cases.length} case(s) in ${((performance.now() - began) / 1000).toFixed(1)}s`);

  const unchecked = cases.filter((c) => c.expectOutput === undefined);
  // stdout, like every result line: a CI log interleaves stdout and stderr, which once put this list's
  // last name under the failure count, as if it were the failed case (sprint 67).
  if (unchecked.length)
    console.log(
      `\nWARNING: ${unchecked.length} case(s) have no expectOutput, so a crash would pass for a rejection:\n` +
        unchecked.map((c) => `  - ${c.name}`).join('\n'),
    );

  const bad = results.filter((r) => r.status !== 'ok');
  console.log(
    bad.length
      ? `\n${bad.length} gate(s) did not fail when they should have:\n` +
          bad.map((r) => `  - ${r.status} ${r.name}`).join('\n')
      : '\nall gates fail when violated',
  );
  return results;
}

// One step of making a shard's checkout: throws, naming the step, unless it exits 0.
function step(cwd, command, args, opts = {}) {
  const r = sh(cwd, command, args, { maxBuffer: 256 * 1024 * 1024, ...opts });
  if (r.error || r.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed: ${r.error?.message ?? outputOf(r)}`);
  return r;
}

// A detached worktree at `dir` that matches this one's working tree: HEAD, plus the uncommitted and
// untracked files, its own node_modules, and the built native addon (so cargo does not run again).
function makeCheckout(dir) {
  step(ROOT, 'git', ['worktree', 'add', '--detach', '--quiet', dir, 'HEAD']);
  const diff = step(ROOT, 'git', ['diff', '--binary', 'HEAD'], { encoding: 'buffer' }).stdout;
  if (diff.length) step(dir, 'git', ['apply', '--binary'], { input: diff });
  const untracked = step(ROOT, 'git', ['ls-files', '--others', '--exclude-standard', '-z']).stdout;
  for (const file of untracked.split('\0').filter(Boolean)) {
    mkdirSync(dirname(`${dir}/${file}`), { recursive: true });
    cpSync(at(file), `${dir}/${file}`, { recursive: true, verbatimSymlinks: true });
  }
  step(dir, 'bun', ['install', '--frozen-lockfile']);
  const native = 'packages/parse/native/dist';
  if (existsSync(at(native))) cpSync(at(native), `${dir}/${native}`, { recursive: true });
}

// Runs one shard of this run in `dir`, printing its output line by line as it arrives.
function spawnShard(dir, shard, ledger, onlySlow) {
  const args = ['tools/prove-gates.mjs', '--shard', shard, '--ledger', ledger];
  if (onlySlow) args.push('--only-slow');
  return new Promise((resolve, reject) => {
    const child = spawn('node', args, {
      cwd: dir,
      env: AMBIENT_ENV,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (child.pid !== undefined) recordShard(ROOT, child.pid);
    for (const input of [child.stdout, child.stderr])
      createInterface({ input }).on('line', (text) => console.log(`[${shard}] ${text}`));
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

// `--jobs N`: N shards at once, each in a checkout of its own, then the same proof CI's
// gates-coverage job makes. Returns whether every shard passed and the run is proven.
async function runInPool(jobs, onlySlow, names, selection) {
  const tmp = mkdtempSync(`${tmpdir()}/cpg-gates-`);
  recordPool(ROOT, tmp);
  try {
    const ledgers = `${tmp}/ledgers`;
    mkdirSync(ledgers);
    const failed = await runPool(jobs, {
      async makeCheckout(i) {
        const dir = `${tmp}/w${i}`;
        recordWorker(ROOT, dir);
        try {
          makeCheckout(dir);
        } catch (e) {
          console.log(`[${i}/${jobs}] ${e.message}`);
          throw e;
        }
        return dir;
      },
      runShard: (dir, i) => spawnShard(dir, `${i}/${jobs}`, `${ledgers}/${i}.json`, onlySlow),
      async removeCheckout(dir) {
        const r = git(['worktree', 'remove', '--force', dir]);
        if (r.status !== 0) {
          console.log(`could not remove ${dir}: ${r.stderr}`);
          throw new Error(r.stderr);
        }
      },
    });
    const proven = proveLedgers(ledgers, names, selection);
    if (failed.length) console.log(`shard(s) ${failed.join(', ')} failed`);
    return proven && !failed.length;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    git(['worktree', 'prune']);
  }
}

const declared = declarationProblems(CASES);
if (declared.length) {
  for (const problem of declared) console.error(`prove-gates: ${problem}`);
  process.exit(2);
}
const args = parseArgs(process.argv.slice(2));
const { onlySlow, shard } = args;
const skipSlow = process.env.PROVE_GATES_SKIP_SLOW === '1' && !onlySlow;
const selection = onlySlow ? 'slow' : skipSlow ? 'fast' : 'all';
const selected = CASES.filter((c) => (onlySlow ? c.slow : !(skipSlow && c.slow)));
const selectedNames = selected.map((c) => c.name);
const toRun = shard ? shardCases(selected, shard.total)[shard.index - 1] : selected;

if (args.list) {
  for (const c of toRun) console.log(c.name);
  process.exit(0);
}
if (args.ledgerDir !== undefined)
  process.exit(proveLedgers(args.ledgerDir, selectedNames, selection) ? 0 : 1);
const refusal = startRun(ROOT, CASES, (text) => console.log(text));
if (refusal) refuse(refusal);
process.on('exit', () => endRun(ROOT));
if (args.jobs > 1)
  process.exit((await runInPool(args.jobs, onlySlow, selectedNames, selection)) ? 0 : 1);

const skipped = CASES.filter((c) => !selected.includes(c));
if (skipped.length)
  console.log(
    `SKIPPED ${skipped.length} case(s) (${onlySlow ? 'not slow, --only-slow' : 'slow, PROVE_GATES_SKIP_SLOW=1'}):\n` +
      skipped.map((c) => `  - ${c.name}`).join('\n') +
      '\n',
  );
if (shard) console.log(`shard ${args.shardText}: ${toRun.length} of ${selected.length} case(s)`);

buildFirst();
const results = runCases(toRun);
if (args.ledger !== undefined) {
  mkdirSync(dirname(args.ledger), { recursive: true });
  const cases = results.map(({ name, status, seconds }) => ({ name, status, seconds }));
  writeFileSync(args.ledger, JSON.stringify({ shard: args.shardText ?? '1/1', selection, cases }));
}
process.exit(results.some((r) => r.status !== 'ok') ? 1 : 0);
