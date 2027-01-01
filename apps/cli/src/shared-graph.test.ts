// `cpg analyze` and `cpg impact` read the store's own graph, without a copy of it (sprint 15L, controller
// order C6; CpgEngine.inspectShared: "only a reader that changes nothing may take it"). So the graph is given
// to them frozen here: a write to any part of it throws, and the run with it. What they print is compared with
// what they print of a copy, which an engine without `inspectShared` gives them.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CpgEngine, EngineConfig } from '@cpg/engine';
import { ANALYZE_DEFAULTS, createEngine } from '@cpg/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { gitRunner } from './git-changes';
import { captureIo } from './io';
import { EXIT, run } from './run';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

function write(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A git repository whose first commit holds `files`. */
function repository(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-shared-'));
  roots.push(root);
  write(root, files);
  const user = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  for (const args of [
    ['init', '-q'],
    ['add', '-A'],
    [...user, 'commit', '-q', '-m', 'first'],
  ]) {
    execFileSync('git', args, { cwd: root, env, stdio: 'pipe' });
  }
  return root;
}

/** `value` and all it holds, frozen; how many objects that is. */
function freeze(value: unknown): number {
  let count = 0;
  const open: unknown[] = [value];
  for (let one = open.pop(); one !== undefined; one = open.pop()) {
    if (typeof one !== 'object' || one === null || Object.isFrozen(one)) continue;
    Object.freeze(one);
    count += 1;
    for (const inner of Object.values(one)) if (inner !== undefined) open.push(inner);
  }
  return count;
}

interface Read {
  /** The reads of each kind, in order. */
  readonly kinds: string[];
  /** The objects frozen in each graph. */
  readonly frozen: number[];
}

/** The real engine, which gives its own graph frozen, and refuses to copy it. */
const sharing =
  (read: Read) =>
  (config: EngineConfig): CpgEngine => {
    const real = createEngine(config);
    return {
      ...real,
      inspect: () => Promise.reject(new Error('the graph was copied')),
      inspectShared: async (session, scope) => {
        const payload = await real.inspectShared?.(session, scope);
        if (payload === undefined) throw new Error('the engine shares no graph');
        read.kinds.push('shared');
        read.frozen.push(freeze(payload));
        return payload;
      },
    };
  };

/** The real engine without `inspectShared`. */
const copying =
  (read: Read) =>
  (config: EngineConfig): CpgEngine => {
    const real = createEngine(config);
    const alone = { ...real };
    delete alone.inspectShared;
    return {
      ...alone,
      inspect: (session, scope) => {
        read.kinds.push('copy');
        return real.inspect(session, scope);
      },
    };
  };

async function cli(
  root: string,
  argv: readonly string[],
  engineOf: (read: Read) => (config: EngineConfig) => CpgEngine,
) {
  const io = captureIo();
  const read: Read = { kinds: [], frozen: [] };
  const code = await run([...argv], io, {
    manifest: { bin: 'cpg', version: '9.8.7' },
    createEngine: engineOf(read),
    git: gitRunner(env),
    cwd: root,
  });
  const out = io.stdout.map((line) => line.replace(/"producedAt":"[^"]*"/, '"producedAt":""'));
  return { code, out, err: io.stderr, read };
}

/** One workspace in which every analyze rule finds something, by the settings in its config file. */
const EVERY_RULE = {
  'cpg.config.yaml': `version: 1
analyze:
  rules:
    hub: { min_count: 1 }
    size: { max_params: 2 }
    complexity: { max_cognitive: 5 }
    cd-depth: { enabled: true, min_hidden: 2 }
`,
  'package.json':
    '{ "name": "app", "private": true, "main": "src/main.ts", "dependencies": { "unused": "1.0.0" } }\n',
  // A cycle with a.ts, a file that is not there, and a package no manifest names.
  'src/main.ts': `import { used } from './a';
import { lost } from './gone';
import { other } from 'undeclared';
export function go() {
  lost(other);
  return used(1, 2, 3);
}
go();
`,
  'src/a.ts': `import { go } from './main';
export function used(a: number, b: number, c: number) {
  return a > b ? go() : clamp(c);
}
export function lone() {}
function clamp(n: number): number {
  return n < 0 ? 0 : n;
}
`,
  'src/b.ts': `export function clamp(n: number): number {
  return n < 0 ? 0 : n;
}
export function send(m: any) {
  if (!m.a) return;
  if (!m.b) return;
  if (m.c) {
    if (m.d) return;
  }
  const to = m.e;
  clamp(to);
}
export function deep(n: number) {
  if (n > 1) if (n > 2) if (n > 3) if (n > 4) clamp(n);
}
`,
  'x.py': `def stub():
    raise NotImplementedError


def lit():
    if 0:
        return 1
    return 2
`,
};

describe('cpg analyze on the graph of the store itself', () => {
  it('finds with every rule what it finds in a copy, and writes nothing into it', async () => {
    const root = repository(EVERY_RULE);
    const shared = await cli(root, ['analyze', '--format=json'], sharing);
    const copied = await cli(root, ['analyze', '--format=json'], copying);

    expect(shared.err.filter((line) => line.includes('failed'))).toEqual([]);
    expect(shared.code).toBe(EXIT.FINDINGS);
    expect(shared.out).toEqual(copied.out);
    expect([shared.read.kinds, copied.read.kinds]).toEqual([['shared'], ['copy']]);
    // The graph was there to be written into, and each rule had something to find in it.
    expect(shared.read.frozen[0]).toBeGreaterThan(200);
    const { body } = JSON.parse(shared.out[0] ?? '');
    const found = new Set(body.findings.map((f: { ruleId: string }) => f.ruleId));
    expect(found).toEqual(new Set(Object.keys(ANALYZE_DEFAULTS.rules)));
  });

  it.each(['text', 'sarif'])('prints the same %s', async (format) => {
    const root = repository(EVERY_RULE);
    const shared = await cli(root, ['analyze', `--format=${format}`], sharing);
    const copied = await cli(root, ['analyze', `--format=${format}`], copying);
    expect(shared.code).toBe(EXIT.FINDINGS);
    expect(shared.out).toEqual(copied.out);
  });
});

describe('cpg impact on the graph of the store itself', () => {
  const FILES = {
    'a.ts': 'export function f() {\n  return 1;\n}\nexport function gone() {}\n',
    'b.ts': "import { f, gone } from './a';\nexport function g() {\n  gone();\n  return f();\n}\n",
    'c.ts': "import { g } from './b';\nexport class C {\n  m() {\n    return g();\n  }\n}\n",
  };

  it.each([
    ['what changed since HEAD', [], ['shared', 'shared']],
    ['a name', ['f'], ['shared']],
    ['a place', ['c.ts:4'], ['shared']],
    ['a file', ['b.ts'], ['shared']],
  ])('says the same of %s, and writes nothing into it', async (_what, target, kinds) => {
    const root = repository(FILES);
    write(root, { 'a.ts': 'export function f() {\n  return 2;\n}\n' });
    for (const format of ['json', 'text']) {
      const argv = ['impact', ...target, `--format=${format}`];
      const shared = await cli(root, argv, sharing);
      const copied = await cli(root, argv, copying);
      expect(shared.err.filter((line) => line.includes('failed'))).toEqual([]);
      expect(shared.code).toBe(EXIT.OK);
      expect(shared.out).toEqual(copied.out);
      expect(shared.out.join('\n')).toContain('c.ts');
      expect(shared.read.kinds).toEqual(kinds);
    }
  });
});
