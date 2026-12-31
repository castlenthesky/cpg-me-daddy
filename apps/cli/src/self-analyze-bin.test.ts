// BMO-222 (owner decision 371): `cpg analyze` on the repository itself, through the built bin (which
// `tsc -b` builds before vitest in `bun run check`), reports nothing from the fixtures or the VS Code
// host tests: no finding located in them or counting their nodes, no undeclared-dependency for the
// resolver fixture's planted `@layered/services`, and no community naming a package a fixture
// declares. The exit code is not asserted (owner decision 371): a real warning elsewhere may exit 3.
// Expected values come from the repository's own manifests, never from running cpg.

import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const REPO = resolve(__dirname, '../../..');
const BIN = join(REPO, 'apps/cli/dist/main.js');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const procs: ReturnType<typeof spawn>[] = [];
afterEach(() => {
  for (const p of procs.splice(0))
    if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL');
});

/** Every `name` a package.json under fixtures/ declares. */
function fixturePackages(): string[] {
  const names: string[] = [];
  for (const entry of readdirSync(join(REPO, 'fixtures'), { recursive: true, encoding: 'utf8' })) {
    if (!entry.endsWith('package.json') || entry.includes('node_modules')) continue;
    const json: unknown = JSON.parse(readFileSync(join(REPO, 'fixtures', entry), 'utf8'));
    const name = isRecord(json) ? json['name'] : undefined;
    if (typeof name === 'string') names.push(name);
  }
  return names;
}

interface Finding {
  readonly ruleId: string;
  readonly message: string;
  readonly file: string;
  readonly nodeIds: readonly string[];
}

const isFinding = (v: unknown): v is Finding =>
  isRecord(v) &&
  typeof v['ruleId'] === 'string' &&
  typeof v['message'] === 'string' &&
  typeof v['file'] === 'string' &&
  Array.isArray(v['nodeIds']);

/** `cpg analyze --format=json REPO` through the built bin, with the caller's CPG_* variables removed. */
async function analyzeRepo(): Promise<readonly Finding[]> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('CPG_')) delete env[name];
  env['CPG_TY'] = '/nowhere/ty'; // no download, and no ty of the machine's
  const proc = spawn(process.execPath, [BIN, 'analyze', '--format=json', REPO], {
    cwd: REPO,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push(proc);
  let out = '';
  let err = '';
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => (out += chunk));
  proc.stderr.on('data', (chunk: string) => (err += chunk));
  const code = await new Promise<number | null>((done) => proc.on('close', (c) => done(c)));
  let doc: unknown;
  try {
    doc = JSON.parse(out);
  } catch {
    throw new Error(`cpg analyze exited ${String(code)} with no document: ${err}`);
  }
  const findings = isRecord(doc) && isRecord(doc['body']) ? doc['body']['findings'] : undefined;
  if (!Array.isArray(findings) || !findings.every(isFinding))
    throw new Error(`not an analyze report: ${out.slice(0, 500)}`);
  return findings;
}

describe('cpg analyze on the repository itself (BMO-222)', () => {
  it('reports nothing from the fixtures or the VS Code host tests', async () => {
    const declared = fixturePackages();
    // anti-vacuity: the fixtures do declare packages, the planted one among them
    expect(declared).toContain('@layered/services');
    const findings = await analyzeRepo();
    // anti-vacuity: the analysis ran over the repo and named its communities
    expect(findings.some((f) => f.ruleId === 'community')).toBe(true);
    const touching = findings.filter((f) =>
      [f.file, f.message, ...f.nodeIds].some(
        (s) => s.includes('fixtures/') || s.includes('apps/vscode/host-tests/'),
      ),
    );
    expect(touching).toEqual([]);
    const planted = findings.filter(
      (f) => f.ruleId === 'undeclared-dependency' && f.message.includes('@layered/services'),
    );
    expect(planted).toEqual([]);
    const named = findings.filter(
      (f) => f.ruleId === 'community' && declared.some((name) => f.message.includes(name)),
    );
    expect(named).toEqual([]);
  }, 300_000);
});
