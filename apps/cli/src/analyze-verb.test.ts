// `cpg analyze`, from BMO-145 acceptance 1 and 2 and controller decision 157: it indexes in memory as
// verify does (157e), runs analyze(payload, config.analyze), and prints text, one cpg.analyze.report
// document, or one SARIF 2.1.0 log; exit 0 with no warning or error, 3 with one (157a; info never
// fails), 1 when the run fails, 2 on a usage error (03-architecture §10). The config key merges a
// partial override per rule onto the defaults, and a bad key is a ConfigError, exit 2 before any
// engine (157b). Machine output on stdout, diagnostics on stderr (157d).
//
// The fixture's findings come from BMO-144's rule specs (the U6d.1 doc comments), not from running
// them: a.py and b.py import each other at module level, so import-cycle names a.py -> b.py -> a.py
// at a.py's IMPORT (the statement's range: an IMPORT has no nameRange, pass-b.ts); g has 8
// parameters, above the default 7, so size reports it at its name token. Defaults (decision 149):
// import-cycle and size warning, hub info with minCount 5, which no module or method here reaches.
// unresolved-import has no body until U6d.1b part 2; the config cases switch it off so their counts
// hold either way, and the default-config cases allow its `0` in the count line.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CpgEngine, EngineConfig, EngineSession, StoreTarget } from '@cpg/engine';
import { createEngine } from '@cpg/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { captureIo } from './io';
import { EXIT, run } from './run';

const manifest = { bin: 'cpg', version: '9.8.7' };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

type Factory = (config: EngineConfig) => CpgEngine;

async function cli(
  argv: string[],
  o: { engine?: Factory; isTty?: boolean; configs?: EngineConfig[]; cwd?: string } = {},
) {
  const io = captureIo({ isTty: o.isTty ?? false });
  const build = o.engine ?? createEngine;
  const code = await run(argv, io, {
    manifest,
    createEngine: (config) => {
      o.configs?.push(config);
      return build(config);
    },
    ...(o.cwd !== undefined && { cwd: o.cwd }),
  });
  return { code, stdout: io.stdout, stderr: io.stderr };
}

const A_PY = 'from b import g\n\n\ndef f():\n    return g()\n';
const B_PY = 'from a import f\n\n\ndef g(p1, p2, p3, p4, p5, p6, p7, p8):\n    return f()\n';
const CYCLE = 'import cycle: a.py -> b.py -> a.py';
const LONG = 'long parameter list: g has 8 parameters (more than 7)';
const OFF = '    unresolved-import: { enabled: false }';

/** A workspace bounded by .git; each entry is a file and its text. */
async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cli-analyze-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text);
  return root;
}
const cycle = (config?: string) =>
  workspace({
    'a.py': A_PY,
    'b.py': B_PY,
    ...(config !== undefined && { 'cpg.config.yaml': `version: 1\n${config}\n` }),
  });
const rules = (...lines: string[]) => ['analyze:', '  rules:', ...lines].join('\n');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
/** The one JSON value on stdout. */
function only(stdout: readonly string[]): Record<string, unknown> {
  expect(stdout).toHaveLength(1);
  const value: unknown = JSON.parse(stdout[0] ?? '');
  if (!isRecord(value)) throw new Error(`not one JSON object: ${stdout[0] ?? ''}`);
  return value;
}
const records = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x) => isRecord(x)) : [];

/** The real engine, but its index reports an interrupted run. */
const interrupted: Factory = (config) => {
  const real = createEngine(config);
  return {
    ...real,
    index: async (req, onProgress, signal) => ({
      ...(await real.index(req, onProgress, signal)),
      interrupted: true,
    }),
  };
};

/** `findings: <n> (...)` with unresolved-import's `0` allowed (it runs once U6d.1b part 2 lands). */
const countLine = (total: number, ...parts: string[]) =>
  new RegExp(
    `^findings: ${String(total)} \\(${parts
      .map((p) => (p.startsWith('size') ? `(unresolved-import 0, )?${p}` : p))
      .join(', ')}\\)$`,
  );

describe('cpg analyze: the default config on an import cycle with a long parameter list', () => {
  it('text: a line per finding at its 1-based place, then the count line; exit 3', async () => {
    const ws = await cycle();
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    expect(EXIT.FINDINGS).toBe(3);
    expect(r.stdout.slice(0, 2)).toEqual([
      `a.py:1:1 warning import-cycle ${CYCLE}`,
      `b.py:4:5 warning size ${LONG}`,
    ]);
    expect(r.stdout[2]).toMatch(countLine(2, 'import-cycle 1', 'hub 0', 'size 1'));
    for (const line of r.stdout.slice(3)) expect(line).toMatch(/^skipped [a-z-]+: [A-Z]+ /);
    expect(r.stderr).toContain('cpg: analyze: 2 findings (0 error, 2 warning, 0 info)');
    expect(r.stderr).toContain('cpg: analyze: 2 findings at warning or above');
    const explicit = await cli(['analyze', '--format=text', ws]);
    expect(explicit.stdout).toEqual(r.stdout);
  });

  it('json: one cpg.analyze.report document, the result plus root and version; exit 3', async () => {
    const ws = await cycle();
    const r = await cli(['analyze', '--format=json', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    const doc = only(r.stdout);
    expect(doc).toMatchObject({ v: 1, kind: 'cpg.analyze.report', tool: 'cpg@9.8.7' });
    const body = doc['body'];
    if (!isRecord(body)) throw new Error('no body');
    expect(Object.keys(body)).toEqual(['root', 'version', 'findings', 'skipped']);
    expect([body['root'], body['version']]).toEqual([ws, '9.8.7']);
    expect(
      records(body['findings']).map((f) => [f['ruleId'], f['severity'], f['file'], f['message']]),
    ).toEqual([
      ['import-cycle', 'warning', 'a.py', CYCLE],
      ['size', 'warning', 'b.py', LONG],
    ]);
    const [imp, method] = records(body['findings']);
    expect(imp?.['range']).toMatchObject({ startRow: 0, startColumn: 0, endRow: 0 });
    expect(method?.['range']).toEqual({ startRow: 3, startColumn: 4, endRow: 3, endColumn: 5 });
    expect(Object.keys(isRecord(body['skipped']) ? body['skipped'] : {})).toEqual(
      expect.arrayContaining(['import-cycle', 'hub', 'size']),
    );
  });

  it('sarif: one SARIF 2.1.0 log, a result per finding with a 1-based region; exit 3', async () => {
    const ws = await cycle();
    const r = await cli(['analyze', '--format=sarif', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    const log = only(r.stdout);
    expect(log['version']).toBe('2.1.0');
    const [run0] = records(log['runs']);
    expect(records(log['runs'])).toHaveLength(1);
    expect(run0?.['tool']).toMatchObject({ driver: { name: 'cpg', version: '9.8.7' } });
    const results = records(run0?.['results']);
    expect(results.map((x) => [x['ruleId'], x['level']])).toEqual([
      ['import-cycle', 'warning'],
      ['size', 'warning'],
    ]);
    expect(results.map((x) => x['locations'])).toEqual([
      [
        {
          physicalLocation: {
            artifactLocation: { uri: 'a.py' },
            // `from b import g` is 15 code units: the exclusive end is column 16.
            region: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 16 },
          },
        },
      ],
      [
        {
          physicalLocation: {
            artifactLocation: { uri: 'b.py' },
            region: { startLine: 4, startColumn: 5, endLine: 4, endColumn: 6 },
          },
        },
      ],
    ]);
  });

  it('stdout does not depend on isTty (C-CLI I-9), for each format', async () => {
    const ws = await cycle();
    const formats = ['text', 'json', 'sarif'];
    const runs = await Promise.all(
      formats.flatMap((f) =>
        [true, false].map((isTty) => cli(['analyze', `--format=${f}`, ws], { isTty })),
      ),
    );
    expect(runs.map((r) => r.code)).toEqual(runs.map(() => EXIT.FINDINGS));
    for (const [i] of formats.entries()) {
      expect(runs[2 * i]?.stdout).toEqual(runs[2 * i + 1]?.stdout);
    }
  });
});

describe('cpg analyze: the analyze config key (decision 157b)', () => {
  it('a partial override: import-cycle at info, size above 8; info alone exits 0', async () => {
    const ws = await cycle(
      rules('    import-cycle: { severity: info }', '    size: { max_params: 8 }', OFF),
    );
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout[0]).toBe(`a.py:1:1 info import-cycle ${CYCLE}`);
    expect(r.stdout[1]).toBe('findings: 1 (import-cycle 1, hub 0, size 0)');
    expect(r.stderr).toContain('cpg: analyze: 1 findings (0 error, 0 warning, 1 info)');
    expect(r.stderr.join('\n')).not.toContain('at warning or above');
  });

  it('a rule switched off is not run; one at error exits 3', async () => {
    const ws = await cycle(
      rules('    import-cycle: { severity: error }', '    size: { enabled: false }', OFF),
    );
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    expect(r.stdout[0]).toBe(`a.py:1:1 error import-cycle ${CYCLE}`);
    expect(r.stdout[1]).toBe('findings: 1 (import-cycle 1, hub 0)');
    const json = await cli(['analyze', '--format=json', ws]);
    const body = only(json.stdout)['body'];
    const skipped = isRecord(body) && isRecord(body['skipped']) ? body['skipped'] : {};
    expect(Object.keys(skipped).toSorted()).toEqual(['hub', 'import-cycle']);
  });

  it('hub thresholds reach the rule: min_count 1 ranks these modules, and info exits 0', async () => {
    const ws = await cycle(
      rules(
        '    import-cycle: { enabled: false }',
        '    size: { enabled: false }',
        '    hub: { min_count: 1, top: 1 }',
        OFF,
      ),
    );
    const r = await cli(['analyze', '--format=json', ws]);
    expect(r.code).toBe(EXIT.OK);
    const body = only(r.stdout)['body'];
    const found = records(isRecord(body) ? body['findings'] : undefined);
    expect(found.length).toBeGreaterThan(0);
    // Four rankings at most, one entry each (top 1).
    expect(found.length).toBeLessThanOrEqual(4);
    expect(found.every((f) => f['ruleId'] === 'hub' && f['severity'] === 'info')).toBe(true);
  });

  it.each([
    ['an unknown rule id', rules('    cycles: { enabled: false }'), 'analyze.rules.cycles'],
    ['a key another rule has', rules('    hub: { max_params: 3 }'), 'analyze.rules.hub.max_params'],
    ['a wrong type', rules('    hub: { top: "10" }'), 'analyze.rules.hub.top'],
    ['a zero threshold', rules('    size: { max_params: 0 }'), 'analyze.rules.size.max_params'],
    ['a negative top', rules('    hub: { top: -1 }'), 'analyze.rules.hub.top'],
    [
      'a severity outside the three',
      rules('    size: { severity: note }'),
      'analyze.rules.size.severity',
    ],
  ])('%s is a config error naming its key: exit 2 before any engine', async (_n, text, key) => {
    const ws = await cycle(text);
    const configs: EngineConfig[] = [];
    const r = await cli(['analyze', ws], { configs });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(r.stderr).toHaveLength(1);
    expect(r.stderr[0]).toContain(key);
    expect(r.stderr[0]).toContain(join(ws, 'cpg.config.yaml'));
    expect(configs).toEqual([]);
  });

  it('cpg config shows each analyze key with its layer and source', async () => {
    const ws = await cycle(rules('    hub: { min_count: 2 }'));
    const r = await cli(['config', ws]);
    expect(r.code).toBe(EXIT.OK);
    const file = join(ws, 'cpg.config.yaml');
    expect(r.stdout).toContain(`analyze.rules.hub.minCount 2 file ${file}`);
    expect(r.stdout).toContain('analyze.rules.hub.top 10 default built-in');
    expect(r.stdout).toContain('analyze.rules.size.maxParams 7 default built-in');
  });
});

describe('cpg analyze: what it reads and where it writes', () => {
  it('no python: no finding, exit 0; the index warnings go to stderr, never stdout', async () => {
    const ws = await workspace({ 'a.ts': 'export const a = 1;\n' });
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout).toHaveLength(1);
    expect(r.stdout[0]).toMatch(countLine(0, 'import-cycle 0', 'hub 0', 'size 0'));
    expect(r.stderr).toContain('cpg: warning: no extractor for typescript yet (U6b)');
    expect(r.stderr).toContain('cpg: analyze: 0 findings (0 error, 0 warning, 0 info)');
  });

  it('builds one engine with the resolved switches, indexes through a write session, then reads', async () => {
    const ws = await cycle();
    const opened: { target: StoreTarget; readOnly: boolean; closed: boolean }[] = [];
    const reads: EngineSession[] = [];
    const configs: EngineConfig[] = [];
    const recording: Factory = (config) => {
      const real = createEngine(config);
      return {
        ...real,
        connect: async (target, options) => {
          const session = await real.connect(target, options);
          const entry = { target, readOnly: options.readOnly, closed: false };
          opened.push(entry);
          return {
            target: session.target,
            close: async () => {
              entry.closed = true;
              await session.close();
            },
          };
        },
        inspect: (session, cfg) => {
          reads.push(session);
          return real.inspect(session, cfg);
        },
      };
    };
    const r = await cli(['analyze', ws], { engine: recording, configs });
    expect(r.code).toBe(EXIT.FINDINGS);
    expect(configs).toEqual([
      { version: '9.8.7', consumers: { inspect: false, store: 'memory', vscode: false } },
    ]);
    const target = { host: '127.0.0.1', port: 6382, graph: 'cpg' };
    expect(opened).toEqual([
      { target, readOnly: false, closed: true },
      { target, readOnly: true, closed: true },
    ]);
    expect(reads).toHaveLength(1);
  });

  it.each([
    ['index', 'index'],
    ['inspect', 'inspect'],
  ])('a %s that throws: exit 1, the message on stderr, the sessions closed', async (_n, what) => {
    const ws = await cycle();
    const closed: boolean[] = [];
    const failing: Factory = (config) => {
      const real = createEngine(config);
      return {
        ...real,
        connect: async (target, options) => {
          const session = await real.connect(target, options);
          const at = closed.push(false) - 1;
          return {
            target: session.target,
            close: async () => {
              closed[at] = true;
              await session.close();
            },
          };
        },
        ...(what === 'index'
          ? { index: () => Promise.reject(new Error('disk on fire')) }
          : { inspect: () => Promise.reject(new Error('disk on fire')) }),
      };
    };
    const r = await cli(['analyze', ws], { engine: failing });
    expect(r.code).toBe(EXIT.FAILED);
    expect(r.stdout).toEqual([]);
    expect(r.stderr).toContain('cpg: analyze failed: disk on fire');
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.every(Boolean)).toBe(true);
  });

  it('an interrupted index exits 130 and prints no finding', async () => {
    const ws = await cycle();
    const r = await cli(['analyze', ws], { engine: interrupted });
    expect(r.code).toBe(EXIT.INTERRUPTED);
    expect(r.stdout).toEqual([]);
  });

  it.each([
    ['a missing directory', (ws: string) => join(ws, 'nowhere')],
    ['a file', (ws: string) => join(ws, 'a.py')],
  ])('a root that is %s exits 1 naming it, before any engine', async (_n, pick) => {
    const ws = await cycle();
    const root = pick(ws);
    const configs: EngineConfig[] = [];
    const r = await cli(['analyze', root], { configs });
    expect(r.code).toBe(EXIT.FAILED);
    expect(r.stdout).toEqual([]);
    expect(r.stderr.join('\n')).toContain(root);
    expect(configs).toEqual([]);
  });

  it('--workspace names the root, and the cwd is the last fallback', async () => {
    const ws = await cycle();
    const flagged = await cli(['analyze', '--workspace', ws]);
    const fromCwd = await cli(['analyze'], { cwd: ws });
    expect([flagged.code, fromCwd.code]).toEqual([EXIT.FINDINGS, EXIT.FINDINGS]);
    expect(fromCwd.stdout).toEqual(flagged.stdout);
    expect(flagged.stdout[0]).toBe(`a.py:1:1 warning import-cycle ${CYCLE}`);
  });
});

describe('cpg analyze: usage (exit 2, nothing built)', () => {
  it.each([
    ['--format=xml', ['analyze', '--format=xml']],
    ['a second positional', ['analyze', 'a', 'b']],
    ['a verify-only flag', ['analyze', '--strict']],
    ['an index-only flag', ['analyze', '--dry-run']],
  ])('%s', async (_n, argv) => {
    const configs: EngineConfig[] = [];
    const r = await cli(argv, { configs });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(configs).toEqual([]);
  });

  it.each([
    ['consumers.store falkor', 'consumers: { store: falkor }', 'consumers.store'],
    ['consumers.inspect true', 'consumers: { inspect: true }', 'consumers.inspect'],
  ])('a file switching on %s: exit 2 "not built yet", before any engine', async (_n, line, key) => {
    const ws = await cycle(line);
    const configs: EngineConfig[] = [];
    const r = await cli(['analyze', ws], { configs });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stderr.join('\n')).toMatch(new RegExp(`not built yet.*${key}`));
    expect(configs).toEqual([]);
  });

  it('--help lists exactly the flag table: workspace, config, format, help', async () => {
    const r = await cli(['analyze', '--help']);
    expect(r.code).toBe(EXIT.OK);
    const usage = r.stdout.join('\n');
    expect(usage).toMatch(/^usage: cpg analyze \[root\] \[flags\]/);
    expect(usage).toContain('--format <text|json|sarif>');
    expect([...usage.matchAll(/^ {2}--([a-z-]+)/gm)].map((m) => m[1])).toEqual([
      'workspace',
      'config',
      'format',
      'help',
    ]);
  });
});
