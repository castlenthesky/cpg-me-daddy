// U8 gate, runtime purity (decision 174e; the M-RESOLVE-headless-cost method): zero vscode modules
// with the LSP resolver in the chain. A plain node child installs a Module._load trap BEFORE requiring
// the built package (dist, written by tsc -b before vitest in `bun run check`; CS-6: a trap inside
// vitest observes nothing), then runs chain(ty > python-path > null) over a language server
// scripted inside the probe. No request anywhere may name vscode, and the package itself may load
// only its own modules, @cpg/model and node:url: no node:child_process (INV-18, the ProcessHost seam),
// no node:fs (may_not: synchronous I/O; realpath and readText are injected).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const DIST_DIR = join(realpathSync(join(__dirname, '..')), 'dist');
const DIST = join(DIST_DIR, 'index.js');
const ALLOWED = new Set(['@cpg/model', 'node:url']);
const VSCODE = /^vscode(\/|$)/;

const PROBE = `
const Module = require('node:module');
const loads = [];
let phase = 'require';
const load = Module._load;
Module._load = function (request, parent, ...rest) {
  let resolved = null;
  try { resolved = Module._resolveFilename(request, parent); } catch {}
  loads.push({ phase, request, from: parent ? parent.filename : null, resolved });
  return load.call(this, request, parent, ...rest);
};
const out = { loads, answers: null, failure: null };
(async () => {
  const api = require(process.argv[1]);
  phase = 'run';
  const host = { spawn() {
    const decoder = api.createFrameDecoder();
    const stdout = [];
    const exits = [];
    const reply = (msg) => { for (const l of stdout) l(api.encodeMessage(msg)); };
    return {
      write(chunk) {
        for (const ev of decoder.push(chunk)) {
          const m = ev.message;
          if (ev.kind !== 'message' || m.id === undefined || m.method === undefined) continue;
          const result = m.method === 'initialize' ? { capabilities: {}, serverInfo: { name: 'ty', version: api.TY_VERSION } }
            : m.method === 'textDocument/definition'
              ? [{ uri: 'file:///ws/util.py', range: { start: { line: 0, character: 4 }, end: { line: 0, character: 10 } } }]
              : null;
          Promise.resolve().then(() => reply({ jsonrpc: '2.0', id: m.id, result }));
        }
      },
      onStdout: (l) => stdout.push(l),
      onExit: (l) => exits.push(l),
      kill() { for (const l of exits) l(null); },
    };
  } };
  // util.py 0:4 is helper's name token: since decision 193 the answer maps to a target only there.
  const definitions = { symbolAt: (p, row, column) => p === 'util.py' && row === 0 && column === 4
      ? '\`util.py\`/helper().' : undefined,
    symbolNamed: () => undefined, hasSymbol: (fqn) => fqn === '\`util.py\`/helper().',
    isIndexed: (p) => p === 'm.py' || p === 'util.py', importBindings: () => [], dunderAll: () => undefined };
  const chain = new api.ChainResolver([
    new api.TyResolver({ host, command: ['ty', 'server'],
      readText: async () => 'helper()\\n', realpath: async (p) => p,
      search: { extraPaths: [], misread: new Map() }, onWarning: (text) => { out.failure = text; } }),
    new api.PythonPathResolver(),
    new api.NullResolver(),
  ]);
  await chain.open({ rootPath: '/ws', definitions });
  const batch = await chain.resolve('m.py', [{ id: 'c', nodeId: 'c', filePath: 'm.py', kind: 'call',
    scope: '$root', position: { row: 0, column: 0 }, nameParts: ['helper'] }]);
  await chain.close();
  out.answers = batch.resolutions.map((r) => r.status + ' ' + r.resolvedBy + ' ' + (r.definition ? r.definition.filePath : '-')
    + ' ' + (r.target ? r.target.fqn : '-'));
})().catch((error) => { out.failure = String(error); }).finally(() => process.stdout.write(JSON.stringify(out)));
`;

interface Load {
  readonly phase: string;
  readonly request: string;
  readonly from: string | null;
  readonly resolved: string | null;
}

interface Probe {
  readonly loads: readonly Load[];
  readonly answers: readonly string[] | null;
  readonly failure: string | null;
}

function isProbe(value: unknown): value is Probe {
  return (
    typeof value === 'object' &&
    value !== null &&
    'loads' in value &&
    Array.isArray(value.loads) &&
    'answers' in value &&
    'failure' in value
  );
}

function probe(entry: string): Probe {
  const run = spawnSync(process.execPath, ['-e', PROBE, entry], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  const parsed: unknown = JSON.parse(run.stdout === '' ? 'null' : run.stdout);
  if (!isProbe(parsed)) throw new Error(`the probe printed nothing usable: ${run.stderr}`);
  return parsed;
}

const inside = (dir: string, file: string | null) => file !== null && file.startsWith(`${dir}/`);
const relative = (request: string) => request.startsWith('./') || request.startsWith('../');

/** Every request naming vscode, and every request the package made outside its allowance. */
function violations({ loads }: Probe, dist = DIST_DIR): string[] {
  const made = loads.slice(1);
  const own = made.filter((l) => inside(dist, l.from));
  return [
    ...(own.length === 0 ? ['the package did not load through Module._load'] : []),
    ...made.filter((l) => VSCODE.test(l.request)).map((l) => `vscode: ${l.request}`),
    ...own
      .filter((l) =>
        relative(l.request) ? !inside(DIST_DIR, l.resolved) : !ALLOWED.has(l.request),
      )
      .map((l) => `${l.phase}: ${l.request}`),
  ];
}

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function plant(body: string): string {
  // realpath: on macOS tmpdir() is a symlink, and the loader records the real path (review r2).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'resolve-purity-')));
  temporary.push(dir);
  const file = join(dir, 'plant.cjs');
  writeFileSync(file, body);
  return file;
}

describe('the LSP resolver in the chain loads no vscode module (U8 gate, purity proof)', () => {
  it(
    'resolves through ty with only its own modules, @cpg/model and node:url',
    { timeout: 20_000 },
    () => {
      const loaded = probe(DIST);
      expect(loaded.failure).toBeNull();
      expect(loaded.answers).toEqual(['resolved ty util.py `util.py`/helper().']);
      expect(violations(loaded)).toEqual([]);
    },
  );

  it('anti-vacuity: reports a vscode request', { timeout: 20_000 }, () => {
    const entry = plant(
      `module.exports = require(${JSON.stringify(DIST)});\ntry { require('vscode'); } catch {}\n`,
    );
    expect(violations(probe(entry))).toContain('vscode: vscode');
  });

  it('anti-vacuity: reports the package loading node:child_process', { timeout: 20_000 }, () => {
    const entry = plant(
      `module.exports = require(${JSON.stringify(DIST)});\nrequire('node:child_process');\n`,
    );
    const dir = entry.slice(0, entry.lastIndexOf('/'));
    expect(violations(probe(entry), dir)).toContain('require: node:child_process');
  });
});
