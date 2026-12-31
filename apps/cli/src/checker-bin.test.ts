// The CLI is the composition root that tells the engine where the Python checker is, over its own environment;
// the engine reads none itself. Driven through the built bin (apps/cli/dist, which `tsc -b` builds before vitest
// in `bun run check`), `cpg verify --format=json` (it indexes first) over ladder rung 08. Expected values: the
// warning and detail texts of decisions 301 and 677, rung 08's [resolution] (one CALLS edge without a checker,
// two with one). Nothing is captured from cpg.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const APP = join(__dirname, '..');
const BIN = join(__dirname, '../../../node_modules/.bin/basedpyright-langserver');
/** Rung 08 with g unpacked, which python-path leaves open (BMO-265) and the checker answers. */
const UNPACKED =
  'class Greeter:\n    def greet(self):\n        pass\n\n\ndef main():\n    (g,) = (Greeter(),)\n    g.greet()\n';
const AUTO_FILE = 'version: 1\nresolve: { python: { checker: off, basedpyright: auto } }\n';
/** Budgets a loaded machine meets, so a cold server times nothing out (they reach the link). */
const AUTO_GENEROUS =
  'version: 1\nresolve: { checker: { per_file_ms: 60000, per_site_ms: 20000 }, python: { checker: off, basedpyright: auto } }\n';
/** Loop 15 decision 696: ty is on by default, so no checker at all is a file's choice. */
const OFF_FILE = 'version: 1\nresolve: { python: { checker: off } }\n';
/** The real ty: CI has it (decision 677, D7) and fails here without it; a laptop may skip. */
const TY = process.env['CPG_TY'] ?? '';
const NO_TY = TY === '' && process.env['CI'] === undefined;

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

async function binPath(): Promise<string> {
  const pkg: unknown = JSON.parse(await readFile(join(APP, 'package.json'), 'utf8'));
  const bin = isRecord(pkg) ? pkg['bin'] : undefined;
  const entry = isRecord(bin) ? bin['cpg'] : undefined;
  if (typeof entry !== 'string') throw new Error('apps/cli/package.json has no cpg bin');
  return join(APP, entry);
}

async function workspace(config?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-checker-bin-'));
  dirs.push(root);
  await mkdir(join(root, '.git'));
  await writeFile(join(root, 'main.py'), UNPACKED);
  if (config !== undefined) await writeFile(join(root, 'cpg.config.yaml'), config);
  return root;
}

/** `cpg verify --format=json <root>` with the caller's CPG_* removed and `extra` set. */
async function verify(
  root: string,
  extra: Readonly<Record<string, string>>,
): Promise<{ code: number | null; err: string; health: string }> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('CPG_')) delete env[name];
  env['CPG_TY'] = '/nowhere/ty'; // no download, and no ty of the machine's
  Object.assign(env, extra);
  const proc = spawn(process.execPath, [await binPath(), 'verify', '--format=json', root], {
    cwd: root,
    env,
    stdio: 'pipe',
  });
  let out = '';
  let err = '';
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => (out += chunk));
  proc.stderr.on('data', (chunk: string) => (err += chunk));
  const code = await new Promise<number | null>((resolve) => proc.on('close', resolve));
  const doc: unknown = JSON.parse(out);
  const body = isRecord(doc) ? doc['body'] : undefined;
  const checks = isRecord(body) ? body['checks'] : undefined;
  const row = Array.isArray(checks)
    ? checks.find((c: unknown) => isRecord(c) && c['id'] === 'resolution-health')
    : undefined;
  const detail = isRecord(row) ? row['detail'] : undefined;
  if (typeof detail !== 'string') throw new Error(`no resolution-health detail: ${out} ${err}`);
  return { code, err, health: detail };
}

describe('the Python checker of a workspace with no configuration is ty (loop 15 decision 696)', () => {
  it(
    'CPG_TY naming no file: warned, the reason in resolution-health, python-path answers; no word of basedpyright',
    { timeout: 60_000 },
    async () => {
      const root = await workspace();
      const r = await verify(root, {
        CPG_TY: '/nonexistent/cpg-ty',
        CPG_BASEDPYRIGHT: '/nonexistent/cpg-bp',
      });
      const reason = 'CPG_TY is /nonexistent/cpg-ty, which is not a file';
      expect(r.err).toContain(
        `cpg: warning: ty unavailable: ${reason}; Python resolves with python-path.`,
      );
      expect(r.err).not.toContain('basedpyright');
      expect(r.health).toContain('edges CALLS 1, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health.endsWith(`; checker ty unavailable: ${reason}`)).toBe(true);
    },
  );

  it(
    'the switch off: neither CPG_TY nor CPG_BASEDPYRIGHT is looked at, nothing said',
    { timeout: 60_000 },
    async () => {
      const root = await workspace(OFF_FILE);
      const r = await verify(root, {
        CPG_TY: '/nonexistent/cpg-ty',
        CPG_BASEDPYRIGHT: '/nonexistent/cpg-bp',
      });
      expect(r.err).not.toMatch(/\bty\b|basedpyright/);
      expect(r.health).toContain('edges CALLS 1, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health).toMatch(/; backend ready, restarts 0$/);
    },
  );

  it.skipIf(NO_TY)(
    'ty answers g.greet() (skipped when CPG_TY is not set)',
    { timeout: 120_000 },
    async () => {
      const root = await workspace();
      const r = await verify(root, { CPG_TY: TY });
      expect(r.err).not.toContain('ty unavailable');
      expect(r.health).toContain('edges CALLS 2, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health).toContain('degradedBatches 0, timedOutSites 0');
      expect(r.health.endsWith(`; checker ty on, ${TY} (named by CPG_TY)`)).toBe(true);
    },
  );
});

describe('cpg finds basedpyright for the engine (decision 141 over its own environment)', () => {
  it(
    'CPG_BASEDPYRIGHT naming no file: warned, the reason in resolution-health, python-path answers',
    { timeout: 60_000 },
    async () => {
      const root = await workspace(AUTO_FILE);
      const r = await verify(root, { CPG_BASEDPYRIGHT: '/nonexistent/cpg-bp' });
      const reason = 'CPG_BASEDPYRIGHT is /nonexistent/cpg-bp, which is not a file';
      expect(r.err).toContain(
        `cpg: warning: basedpyright unavailable: ${reason}; Python resolves with python-path\n`,
      );
      expect(r.health).toContain('edges CALLS 1, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health.endsWith(`; checker basedpyright unavailable: ${reason}`)).toBe(true);
    },
  );

  it.skipIf(!existsSync(BIN))(
    'CPG_BASEDPYRIGHT naming the server: the checker answers g.greet() (skipped without bun install)',
    { timeout: 120_000 },
    async () => {
      const root = await workspace(AUTO_GENEROUS);
      const r = await verify(root, { CPG_BASEDPYRIGHT: BIN });
      expect(r.err).not.toContain('basedpyright unavailable');
      expect(r.health).toContain('edges CALLS 2, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health).toContain('degradedBatches 0, timedOutSites 0');
      expect(r.health.endsWith('; checker basedpyright on')).toBe(true);
    },
  );

  // Round two (reviews A1, B1): the CLI hands the lookup its whole environment, PATH included.
  it.skipIf(!existsSync(BIN))(
    'no CPG_BASEDPYRIGHT, the server on PATH: found there (skipped without bun install)',
    { timeout: 120_000 },
    async () => {
      const root = await workspace(AUTO_GENEROUS);
      const r = await verify(root, { PATH: `${dirname(BIN)}:${process.env['PATH'] ?? ''}` });
      expect(r.err).not.toContain('basedpyright unavailable');
      expect(r.health).toContain('edges CALLS 2, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health.endsWith('; checker basedpyright on')).toBe(true);
    },
  );
});
