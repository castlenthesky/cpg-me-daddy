// tools/ladder-oracle.mjs (decision 346, sprint 9T): preflight checks on the ladder rungs before
// @cpg/resolve is built or any language server is started. Each test runs a copy of the script in a
// throwaway tree with no packages/resolve so execution can never proceed past the build step (the
// real ladder run spawns basedpyright and tsserver and stays out of `bun run check`).

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_SCRIPT = join(REPO, 'tools', 'ladder-oracle.mjs');

const CALL_EXPECTED =
  '[structural]\nMETHOD file:main.py:METHOD:helper name=helper kind=function params_count=0 range=1:0-2:8\nCALL file:main.py:CALL:$root:0 callee_name=helper args_count=0 kind=call range=4:0-4:8\n';
const CALL_WS = { 'main.py': 'def helper():\n    pass\n\nhelper()\n' };

const EMPTY_EXPECTED = '[structural]\nMODULE file:a.py:MODULE:$root name=a range=1:0-2:0\n';
const EMPTY_WS = { 'a.py': 'x = 1\n' };

const callRung = (withWs = true) => ({ expected: CALL_EXPECTED, ws: withWs ? CALL_WS : null });
const emptyRung = () => ({ expected: EMPTY_EXPECTED, ws: EMPTY_WS });

const roots = [];
const lockedDirs = [];

afterEach(() => {
  for (const dir of lockedDirs.splice(0)) chmodSync(dir, 0o700);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function plantTree(rungs, ladderFiles = {}) {
  // Real path: the script finds fixtures/ladder from import.meta.url, which node resolves through a
  // symlinked tmpdir (macOS /var -> /private/var), so the paths its messages name are real paths.
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cpg-ladder-oracle-')));
  roots.push(tmp);
  mkdirSync(join(tmp, 'tools'));
  copyFileSync(SOURCE_SCRIPT, join(tmp, 'tools', 'ladder-oracle.mjs'));
  const judge = 'loner-oracle-python.mjs'; // where basedpyright is looked for
  copyFileSync(join(REPO, 'tools', judge), join(tmp, 'tools', judge));
  symlinkSync(join(REPO, 'node_modules'), join(tmp, 'node_modules'), 'dir');
  const ladder = join(tmp, 'fixtures', 'ladder');
  mkdirSync(ladder, { recursive: true });
  for (const [name, text] of Object.entries(ladderFiles)) writeFileSync(join(ladder, name), text);
  for (const [name, spec] of Object.entries(rungs)) {
    const rungDir = join(ladder, name);
    mkdirSync(rungDir, { recursive: true });
    writeFileSync(join(rungDir, 'expected.cpg'), spec.expected);
    if (spec.ws !== null) {
      const wsDir = join(rungDir, 'ws');
      mkdirSync(wsDir, { recursive: true });
      for (const [file, text] of Object.entries(spec.ws)) writeFileSync(join(wsDir, file), text);
    }
  }
  return tmp;
}

const runCopy = (tmp, rungs = []) =>
  spawnSync(process.execPath, [join(tmp, 'tools', 'ladder-oracle.mjs'), ...rungs], {
    cwd: tmp,
    encoding: 'utf8',
    timeout: 60_000,
  });

const lines = (text) => text.split('\n').filter((line) => line !== '');

function requireUnreadable(dir) {
  let readable = false;
  try {
    readdirSync(dir);
    readable = true;
  } catch {
    // Expected: mode 0o000 denies directory reads for non-root users.
  }
  if (readable)
    throw new Error(`precondition failed: ${dir} is readable with mode 0o000 (running as root?)`);
}

function refusalProblems(r, mustInclude) {
  const problems = [];
  if (r.status !== 2) problems.push(`expected exit 2, got ${String(r.status)}`);
  if (r.stdout !== '') problems.push(`expected empty stdout, got ${JSON.stringify(r.stdout)}`);
  const errLines = lines(r.stderr);
  if (errLines.length === 0 || !errLines.every((line) => line.startsWith('ladder-oracle: ')))
    problems.push(
      `expected stderr lines starting "ladder-oracle: ", got ${JSON.stringify(r.stderr)}`,
    );
  if (r.stderr.includes('building @cpg/resolve failed'))
    problems.push('refusal did not run before building @cpg/resolve');
  for (const token of mustInclude) {
    if (!r.stderr.includes(token))
      problems.push(`stderr does not include ${token}: ${JSON.stringify(r.stderr)}`);
  }
  return problems;
}

it('finds basedpyright as the loner oracle does (CPG_BASEDPYRIGHT, else PATH): it is no dependency of cpg', () => {
  const text = readFileSync(SOURCE_SCRIPT, 'utf8');
  expect(text).toMatch(
    /import \{[^}]*\bserverCommand\b[^}]*\} from '\.\/loner-oracle-python\.mjs'/,
  );
  expect(text).not.toContain('basedpyright/package.json');
});

describe('ladder-oracle preflight checks (decision 346)', () => {
  it('exits 2 before building when an asked rung does not exist', { timeout: 60_000 }, () => {
    const tmp = plantTree({ '04-call': callRung() });
    const r = runCopy(tmp, ['99-none']);
    expect(refusalProblems(r, [join(tmp, 'fixtures', 'ladder', '99-none')])).toEqual([]);
  });

  it(
    'exits 2 before building when named rungs hold no CALL or IMPORT site in total',
    { timeout: 60_000 },
    () => {
      const tmp = plantTree({ '00-a': emptyRung(), '01-b': emptyRung() });
      const r = runCopy(tmp, ['00-a', '01-b']);
      expect(refusalProblems(r, ['00-a', '01-b'])).toEqual([]);
    },
  );

  it(
    'exits 2 before building when default rungs hold no CALL or IMPORT site in total',
    { timeout: 60_000 },
    () => {
      const tmp = plantTree({ '00-a': emptyRung() });
      const r = runCopy(tmp);
      expect(refusalProblems(r, ['00-a'])).toEqual([]);
    },
  );

  it(
    'exits 2 before building when no arguments are given and fixtures/ladder has no rung',
    { timeout: 60_000 },
    () => {
      const tmp = plantTree({}, { 'README.md': '# ladder\n' });
      const r = runCopy(tmp);
      expect(refusalProblems(r, [join(tmp, 'fixtures', 'ladder')])).toEqual([]);
    },
  );

  it(
    'exits 2 before building when a rung with a site has no ws directory',
    { timeout: 60_000 },
    () => {
      const tmp = plantTree({ '04-call': callRung(false) });
      const r = runCopy(tmp, ['04-call']);
      expect(refusalProblems(r, [join(tmp, 'fixtures', 'ladder', '04-call', 'ws')])).toEqual([]);
    },
  );

  it(
    'exits 2 before building when a rung with a site has an unreadable ws directory',
    { timeout: 60_000 },
    () => {
      const tmp = plantTree({ '04-call': callRung() });
      const wsDir = join(tmp, 'fixtures', 'ladder', '04-call', 'ws');
      chmodSync(wsDir, 0o000);
      lockedDirs.push(wsDir);
      try {
        requireUnreadable(wsDir);
        const r = runCopy(tmp, ['04-call']);
        expect(refusalProblems(r, [wsDir])).toEqual([]);
      } finally {
        chmodSync(wsDir, 0o700);
      }
    },
  );

  it(
    'accepts a site-less rung beside one with a site and proceeds to build (guard)',
    { timeout: 60_000 },
    () => {
      const tmp = plantTree({ '00-a': emptyRung(), '04-call': callRung() });
      const r = runCopy(tmp, ['00-a', '04-call']);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('ladder-oracle: building @cpg/resolve failed');
    },
  );
});
