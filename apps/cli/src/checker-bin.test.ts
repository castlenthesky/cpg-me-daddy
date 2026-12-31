// The CLI is the composition root that tells the engine where the Python checker is, over its own environment;
// the engine reads none itself. Driven through the built bin (apps/cli/dist, which `tsc -b` builds before vitest
// in `bun run check`), `cpg verify --format=json` (it indexes first) over ladder rung 08. Expected values: the
// warning and detail texts of decisions 301 and 677, rung 08's [resolution] (one CALLS edge without a checker,
// two with one). Nothing is captured from cpg.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const APP = join(__dirname, '..');
/** Rung 08 with g unpacked, which python-path leaves open (BMO-265) and the checker answers. */
const UNPACKED =
  'class Greeter:\n    def greet(self):\n        pass\n\n\ndef main():\n    (g,) = (Greeter(),)\n    g.greet()\n';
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
    'CPG_TY naming no file: warned, the reason in resolution-health, python-path answers',
    { timeout: 60_000 },
    async () => {
      const root = await workspace();
      const r = await verify(root, { CPG_TY: '/nonexistent/cpg-ty' });
      const reason = 'CPG_TY is /nonexistent/cpg-ty, which is not a file';
      expect(r.err).toContain(
        `cpg: warning: ty unavailable: ${reason}; Python resolves with python-path.`,
      );
      expect(r.health).toContain('edges CALLS 1, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health.endsWith(`; checker ty unavailable: ${reason}`)).toBe(true);
    },
  );

  it('the switch off: CPG_TY is not looked at, nothing said', { timeout: 60_000 }, async () => {
    const root = await workspace(OFF_FILE);
    const r = await verify(root, { CPG_TY: '/nonexistent/cpg-ty' });
    expect(r.err).not.toMatch(/\bty\b/);
    expect(r.health).toContain('edges CALLS 1, IMPORTS 0, INHERITS_FROM 0');
    expect(r.health).toMatch(/; backend ready, restarts 0$/);
  });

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

  // Round two of sprint 91a (reviews A1, B1): the CLI hands the lookup its whole environment, PATH included.
  it.skipIf(NO_TY)(
    'no CPG_TY, ty on PATH: found there, nothing downloaded (skipped when CPG_TY is not set)',
    { timeout: 120_000 },
    async () => {
      const root = await workspace();
      const PATH = `${dirname(TY)}:${process.env['PATH'] ?? ''}`;
      const r = await verify(root, { CPG_TY: '', CPG_TY_DOWNLOAD: 'off', PATH });
      expect(r.err).not.toMatch(/ty unavailable|downloading/);
      expect(r.health).toContain('edges CALLS 2, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health).toContain(`; checker ty on, ${TY}`);
    },
  );
});

// Loop 15 decisions 696 and 753: a file that still names basedpyright stops every verb that reads it, in one line
// that says what to write instead. Nothing is indexed and nothing is downloaded.
describe('a configuration file from before ty', () => {
  it.each([['config'], ['verify'], ['analyze']])('cpg %s: exit 2, one line', async (verb) => {
    const root = await workspace('version: 1\nresolve: { python: { basedpyright: off } }\n');
    const env = { ...process.env, CPG_TY: '/nowhere/ty', CPG_CONFIG: undefined };
    const proc = spawn(process.execPath, [await binPath(), verb, root], {
      cwd: root,
      env,
      stdio: 'pipe',
    });
    let out = '';
    let err = '';
    proc.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    proc.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
    expect(await new Promise((resolve) => proc.on('close', resolve))).toBe(2);
    expect(out).toBe('');
    expect(err.trimEnd().split('\n')).toHaveLength(1);
    expect(err).toContain(`${join(root, 'cpg.config.yaml')}: resolve.python.basedpyright: `);
    for (const part of [
      'ty replaced basedpyright',
      'resolve.python.checker: fill',
      'resolve.python.checker: off',
      'nothing has to be installed',
    ])
      expect(err).toContain(part);
  });
});
