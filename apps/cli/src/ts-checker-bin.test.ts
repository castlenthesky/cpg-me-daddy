// U9.1.3 (controller decision 542): the CLI is the composition root that tells the engine where
// typescript is, by locateTypescript over its own environment (CPG_TYPESCRIPT, else the workspace's
// node_modules/typescript); the engine reads no environment itself. Driven through the built bin
// (apps/cli/dist), `cpg verify --format=json` (it indexes first), so the server runs as shipped:
// `node -e TS_CHECKER_SOURCE <typescript>` from the bundle. Expected values: the warning and detail
// texts decision 542 fixes, and ts-path's rules by hand on the fixture: `new Svc()` and `make()`
// resolve through the file's own definers; `make().get()` is a call-result receiver whose callee
// declares no return type (rule 5d: receiver-unknown), which TypeScript links to Svc#get.
// Nothing is captured from cpg.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const APP = join(__dirname, '..');
const TYPESCRIPT = join(__dirname, '../../../node_modules/typescript');
const MAIN =
  'export class Svc {\n  get(): number {\n    return 1;\n  }\n}\nfunction make() {\n  return new Svc();\n}\nmake().get();\n';
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noEmit: true } });
const FILL =
  'version: 1\nresolve: { per_file_ms: 60000, per_site_ms: 20000, typescript: { checker: fill } }\n';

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
  const root = await mkdtemp(join(tmpdir(), 'cpg-ts-checker-bin-'));
  dirs.push(root);
  await mkdir(join(root, '.git'));
  await writeFile(join(root, 'main.ts'), MAIN);
  await writeFile(join(root, 'tsconfig.json'), TSCONFIG);
  if (config !== undefined) await writeFile(join(root, 'cpg.config.yaml'), config);
  return root;
}

/** `cpg verify --format=json <root>` with the caller's CPG_* removed and `extra` set. */
async function verify(
  root: string,
  extra: Readonly<Record<string, string>>,
): Promise<{ err: string; health: string }> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('CPG_')) delete env[name];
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
  await new Promise<number | null>((resolve) => proc.on('close', resolve));
  const doc: unknown = JSON.parse(out);
  const body = isRecord(doc) ? doc['body'] : undefined;
  const checks = isRecord(body) ? body['checks'] : undefined;
  const row = Array.isArray(checks)
    ? checks.find((c: unknown) => isRecord(c) && c['id'] === 'resolution-health')
    : undefined;
  const detail = isRecord(row) ? row['detail'] : undefined;
  if (typeof detail !== 'string') throw new Error(`no resolution-health detail: ${out} ${err}`);
  return { err, health: detail };
}

describe('cpg finds typescript for the engine (decision 542 over its own environment)', () => {
  it(
    'the switch off: CPG_TYPESCRIPT is not looked at, nothing said',
    { timeout: 60_000 },
    async () => {
      const r = await verify(await workspace(), { CPG_TYPESCRIPT: TYPESCRIPT });
      expect(r.err).not.toContain('typescript');
      expect(r.health).toContain('edges CALLS 2, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health).toMatch(/; backend ready, restarts 0$/);
    },
  );

  it(
    'no CPG_TYPESCRIPT and no node_modules: warned, the reason in resolution-health, ts-path answers',
    { timeout: 60_000 },
    async () => {
      const r = await verify(await workspace(FILL), {});
      const reason = 'no node_modules/typescript in the workspace; set CPG_TYPESCRIPT';
      expect(r.err).toContain(
        `cpg: warning: typescript unavailable: ${reason}; TypeScript resolves with ts-path\n`,
      );
      expect(r.health).toContain('edges CALLS 2, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health.endsWith(`; checker ts-checker unavailable: ${reason}`)).toBe(true);
    },
  );

  it(
    "CPG_TYPESCRIPT naming this repository's typescript: the checker answers make().get()",
    { timeout: 120_000 },
    async () => {
      const r = await verify(await workspace(FILL), { CPG_TYPESCRIPT: TYPESCRIPT });
      expect(r.err).not.toContain('typescript unavailable');
      expect(r.health).toContain('edges CALLS 3, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health).toContain('degradedBatches 0, timedOutSites 0');
      expect(r.health.endsWith('; checker ts-checker on')).toBe(true);
    },
  );

  it(
    "no CPG_TYPESCRIPT: the workspace's own node_modules/typescript is found",
    { timeout: 120_000 },
    async () => {
      const root = await workspace(FILL);
      await mkdir(join(root, 'node_modules'));
      await symlink(TYPESCRIPT, join(root, 'node_modules', 'typescript'));
      const r = await verify(root, {});
      expect(r.err).not.toContain('typescript unavailable');
      expect(r.health).toContain('edges CALLS 3, IMPORTS 0, INHERITS_FROM 0');
      expect(r.health.endsWith('; checker ts-checker on')).toBe(true);
    },
  );
});
