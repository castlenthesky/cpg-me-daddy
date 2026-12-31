// BMO-191 (sprint PV1a; controller decision 348d Q1, Q4): the CLI is the composition root that tells
// the engine where CPython is (locateCpython over its own environment: CPG_PYTHON_3_Y, then python3.Y
// on PATH, then uv); the engine reads no environment itself. Driven through the built bin
// (apps/cli/dist, which `tsc -b` builds before vitest in `bun run check`). CPG_PYTHON_3_11 naming no
// file is unavailable on any machine, so the first cases are deterministic everywhere; the last runs
// where some python3.Y is on PATH. Expected texts come from decision 348d and python-validity.ts.
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const APP = join(__dirname, '..');
const PROJ = (spec: string): string => `[project]\nname = "p"\nrequires-python = "${spec}"\n`;

/** A spawned bin indexes cold and may ask uv: more than vitest's 5 s (round two). */
const BIN_MS = 60_000;

const dirs: string[] = [];
const procs: ChildProcess[] = [];
afterEach(async () => {
  for (const proc of procs.splice(0)) proc.kill();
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

async function workspace(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-py-validity-bin-'));
  dirs.push(root);
  await mkdir(join(root, '.git'));
  // These cases are about CPython alone: without ty no warning is ty's.
  const noTy = 'version: 1\nresolve: { python: { checker: off } }\n';
  await writeFile(join(root, 'cpg.config.yaml'), noTy);
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text);
  return root;
}

/** `cpg <args>` with the caller's CPG_* removed and `extra` set. */
async function cpg(
  args: readonly string[],
  cwd: string,
  extra: Readonly<Record<string, string>>,
): Promise<{ code: number | null; out: string[]; err: string[]; stdout: string }> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('CPG_')) delete env[name];
  Object.assign(env, extra);
  const proc = spawn(process.execPath, [await binPath(), ...args], { cwd, env, stdio: 'pipe' });
  procs.push(proc);
  let out = '';
  let err = '';
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => (out += chunk));
  proc.stderr.on('data', (chunk: string) => (err += chunk));
  const code = await new Promise<number | null>((resolve) => proc.on('close', resolve));
  return { code, out: out.split('\n'), err: err.split('\n'), stdout: out };
}

describe('cpg tells the engine where CPython is (decision 348d Q1)', () => {
  it(
    'CPG_PYTHON_3_11 naming no file: the declared 3.11 floor is unchecked, named once in a warning',
    async () => {
      const root = await workspace({
        'pyproject.toml': PROJ('>=3.11'),
        'a.py': 'x = 1\n',
        'b.py': 'y = 2\n',
      });
      const bogus = join(root, 'no-such-python');
      const r = await cpg(['index', '--dry-run', root], root, { CPG_PYTHON_3_11: bogus });
      const reason = `CPG_PYTHON_3_11 is ${bogus}, which is not a file`;
      expect(r.code).toBe(0);
      expect(r.out.filter((l) => l.startsWith('damaged '))).toEqual([
        `damaged a.py 1:0 unchecked 3.11: ${reason}`,
        `damaged b.py 1:0 unchecked 3.11: ${reason}`,
      ]);
      expect(r.out.filter((l) => l.startsWith('cpython '))).toEqual([
        `cpython 3.11 none judged=0 not-judged=2 unchecked=2 reason=${reason}`,
      ]);
      expect(r.err.filter((l) => l.startsWith('cpg: warning: '))).toEqual([
        `cpg: warning: ${reason}: 2 files unchecked; set CPG_PYTHON_3_11 or install it`,
      ]);
    },
    BIN_MS,
  );

  it(
    'verify --format=json: the same warning on stderr and in the document',
    async () => {
      const root = await workspace({ 'pyproject.toml': PROJ('>=3.11'), 'a.py': 'x = 1\n' });
      const bogus = join(root, 'no-such-python');
      const r = await cpg(['verify', '--format=json', root], root, { CPG_PYTHON_3_11: bogus });
      const warning = `CPG_PYTHON_3_11 is ${bogus}, which is not a file: 1 file unchecked; set CPG_PYTHON_3_11 or install it`;
      expect(r.err).toContain(`cpg: warning: ${warning}`);
      const doc: unknown = JSON.parse(r.stdout);
      expect(isRecord(doc) && isRecord(doc['body']) ? doc['body']['warnings'] : undefined).toEqual([
        warning,
      ]);
    },
    BIN_MS,
  );

  it(
    'index --format=json: the FILE list carries the unchecked text, and python.validity is on',
    async () => {
      const root = await workspace({ 'pyproject.toml': PROJ('>=3.11'), 'a.py': 'x = 1\n' });
      const bogus = join(root, 'no-such-python');
      const r = await cpg(['index', '--dry-run', '--format=json', root], root, {
        CPG_PYTHON_3_11: bogus,
      });
      const doc: unknown = JSON.parse(r.stdout);
      const body = isRecord(doc) ? doc['body'] : undefined;
      expect(body).toMatchObject({
        files: [
          {
            path: 'a.py',
            syntaxError: `1:0 unchecked 3.11: CPG_PYTHON_3_11 is ${bogus}, which is not a file`,
          },
        ],
        python: {
          validity: {
            state: 'on',
            releases: [
              {
                release: '3.11',
                interpreter: null,
                reason: `CPG_PYTHON_3_11 is ${bogus}, which is not a file`,
                judged: 0,
                notJudged: 1,
                unchecked: 1,
              },
            ],
          },
        },
      });
    },
    BIN_MS,
  );
});

/** The first python3.Y (3.11 to 3.15) on PATH, as locateCpython's step 2 finds it. */
function firstOnPath(): { release: string; command: string } | undefined {
  for (const release of ['3.11', '3.12', '3.13', '3.14', '3.15']) {
    for (const dir of (process.env['PATH'] ?? '').split(':')) {
      if (dir === '') continue;
      const command = join(dir, `python${release}`);
      try {
        if (statSync(command).isFile()) return { release, command };
      } catch {
        // not here
      }
    }
  }
  return undefined;
}
const PRESENT = firstOnPath();

// Controller C2 (PV1): the bin judges every Python file with a CPython it finds; without one on PATH
// the case below cannot run, and this case says why, so nothing is skipped silently.
const NO_CPYTHON =
  'no CPython 3.11 to 3.15 on PATH (python3.11 ... python3.15): the hosts judge every Python file with one, so these tests need one; install one (ubuntu-latest has python3.12)';
it('a CPython 3.11 to 3.15 is on PATH (controller C2: fail clearly, never skip silently)', () => {
  expect(PRESENT === undefined ? NO_CPYTHON : 'present').toBe('present');
});

describe.runIf(PRESENT !== undefined)('cpg with a real CPython on PATH', () => {
  it(
    "a file CPython rejects is a damaged line with CPython's message; a valid file is not",
    async () => {
      const { release, command } = PRESENT ?? { release: '', command: '' };
      const root = await workspace({
        'pyproject.toml': PROJ(`==${release}.*`),
        'ok.py': 'x = 1\n',
        'r.py': 'return 1\n',
      });
      const r = await cpg(['index', '--dry-run', root], root, {});
      expect(r.code).toBe(0);
      expect(r.out.filter((l) => l.startsWith('damaged '))).toEqual([
        `damaged r.py 1:0 rejected ${release} SyntaxError: 'return' outside function`,
      ]);
      expect(r.out).toContain(`cpython ${release} ${command} judged=2 not-judged=0 unchecked=0`);
    },
    BIN_MS,
  );
});
