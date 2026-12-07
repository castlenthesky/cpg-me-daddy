// REAL (BMO-172, sprint CI3; controller decisions 335 and 335b): what tools/prove-gates.mjs does so
// that a run killed partway (SIGKILL, a CI cancel, a session ending) never leaves its plants behind for
// the next run to fail, or pass, on. A case declares the probe files it may create (`probes`) and the
// files it may move aside (`asides`), and edits a tracked file only through plantEdit, which journals
// the edit before making it. A run keeps a record of itself in its checkout (RECORD). A record whose
// pid is dead is a killed run, and startRun cleans up after it before anything else happens.
// Nothing here removes a path that no case declares, that the record does not name, or that git has
// in HEAD; nothing touches a tracked file except to put back the text a journaled edit replaced.

import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

/** The run record, relative to the checkout: ignored by git and by every gate, kept by `bun run clean`. */
export const RECORD = 'node_modules/.cache/cpg/prove-gates-run.json';

/** Every probe's last path segment starts with this, so no declaration can name a real file. */
export const PROBE_PREFIX = '__gate_probe';

/** Writes the record atomically: a flushed temporary file, renamed over RECORD. */
function writeRecord(root, rec) {
  const path = join(root, RECORD);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    writeSync(fd, JSON.stringify(rec));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

/** Reads the record: null when there is none; throws when it does not parse. */
function readRecord(root) {
  const path = join(root, RECORD);
  if (!existsSync(path)) return null;
  const rec = JSON.parse(readFileSync(path, 'utf8')) ?? {};
  return {
    ...rec,
    edits: rec.edits ?? [],
    workers: rec.workers ?? [],
    shards: rec.shards ?? [],
    pool: rec.pool ?? null,
  };
}

/** The record, or a throw when there is none (outside a run). */
function needRecord(root) {
  const rec = readRecord(root);
  if (!rec) throw new Error('prove-gates: there is no run record; this is outside a run');
  return rec;
}

/** The existing repo-relative paths a probe names. */
function expandProbe(root, probe) {
  const at = probe.lastIndexOf('/');
  const dir = at < 0 ? '' : probe.slice(0, at);
  const last = probe.slice(at + 1);
  if (!last.endsWith('*')) return existsSync(join(root, probe)) ? [probe] : [];
  const prefix = last.slice(0, -1);
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((name) => name.startsWith(prefix))
    .toSorted()
    .map((name) => (dir ? `${dir}/${name}` : name));
}

/** Every existing probe path of every case, in check order, each once. */
function existingProbes(root, cases) {
  const seen = new Set();
  for (const c of cases)
    for (const probe of c.probes ?? []) for (const p of expandProbe(root, probe)) seen.add(p);
  return [...seen];
}

const hasIndex = (path) => (f) => f === path || f.startsWith(`${path}/`);

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code !== 'ESRCH';
  }
}

/**
 * One journaled edit of a tracked file: its text before the edit, and the text the run wrote.
 * @typedef {{ file: string, original: string, planted: string }} Edit
 */

/**
 * The run record. `pid` is the run's process. `edits` journals the tracked files it has edited and
 * not yet restored, in the order it first edited them. A `--jobs` run also records `pool` (the
 * absolute temporary directory holding its worker checkouts; null otherwise), `workers` (each worker
 * checkout's absolute path, `<pool>/w<i>`, recorded before `git worktree add` runs for it) and
 * `shards` (each shard process's pid, recorded right after it is spawned).
 * @typedef {{ pid: number, edits: Edit[], pool: string | null, workers: string[], shards: number[] }} RunRecord
 */

/**
 * Checks the cases' probe declarations. A case's `probes` (optional) lists paths relative to the
 * checkout, `/`-separated. A probe's last segment is either a name, which names exactly that path, or
 * a name prefix followed by one trailing `*`, which names every entry of that directory whose name
 * starts with the prefix. Returns one line per probe whose last segment does not start with
 * PROBE_PREFIX, in case order and then declaration order:
 * `case "<name>" declares probe <probe>, which is not named __gate_probe*`. Empty when every
 * declaration is good. prove-gates calls it before reading its arguments and exits 2 on any line.
 * @param {{ name: string, probes?: string[] }[]} cases
 * @returns {string[]}
 */
export function declarationProblems(cases) {
  const out = [];
  for (const c of cases)
    for (const probe of c.probes ?? [])
      if (!probe.slice(probe.lastIndexOf('/') + 1).startsWith(PROBE_PREFIX))
        out.push(`case "${c.name}" declares probe ${probe}, which is not named ${PROBE_PREFIX}*`);
  return out;
}

/**
 * Removes, without a word, every existing path under `root` that a probe in `probes` names (see
 * declarationProblems), a directory with everything in it. A path or directory that does not exist
 * is not an error. Every case's teardown calls it with the case's own `probes`.
 * @param {string} root
 * @param {string[]} probes
 */
export function removeProbes(root, probes) {
  for (const probe of probes)
    for (const path of expandProbe(root, probe))
      rmSync(join(root, path), { recursive: true, force: true });
}

/**
 * Starts a run in the checkout at `root`: cleans up after a killed run, then writes this run's record,
 * `{ pid: process.pid, edits: [], pool: null, workers: [], shards: [] }`. It first checks everything
 * that can refuse, and only then acts, so a refusal changes nothing: no file, no index entry, no
 * worktree, no record, and nothing logged. Returns null when the run may go ahead, else the refusal
 * (prove-gates prints it after `prove-gates: ` and exits 2).
 *
 * A pid is alive when it is a positive integer other than process.pid and `process.kill(pid, 0)`
 * does not fail with ESRCH.
 *
 * Checks, in this order; the first that fails is the refusal:
 * 1. The record, when it exists, must parse as JSON:
 *    `cannot read node_modules/.cache/cpg/prove-gates-run.json (<the error's message>); check it, then delete it`.
 * 2. Its pid must not be alive: `pid <pid> is running prove-gates in this checkout; wait for it`.
 * 3. No pid in its `shards` may be alive, checked in order:
 *    `shard pid <pid> of a killed run is still running in <pool>; let it finish or stop it, then run again`.
 * 4. A non-null `pool` must be an absolute path whose last segment starts with `cpg-gates-`, and each
 *    of its `workers`, in order, must be a path directly inside `pool`; the first that is not is named:
 *    `the run record names <path>, which is not a worker checkout of prove-gates; check it, then delete node_modules/.cache/cpg/prove-gates-run.json`.
 * 5. Each journaled edit, in order, must find its file (relative to root) holding exactly `planted`
 *    or exactly `original`. Anything else, a missing file included:
 *    `<file> holds a planted edit from a killed run but has changed since; restore it by hand, then delete node_modules/.cache/cpg/prove-gates-run.json`.
 * 6. Each existing probe path (every case's `probes`, all cases, not only the ones this run will run;
 *    in case order, then declaration order, then each `*` probe's matches by name; each path once).
 *    Git is asked only when there is at least one: `git ls-files` says which are in the index, and
 *    `git diff --cached --diff-filter=A` which of those are only staged (added since HEAD). A git
 *    command that fails: `cannot ask git about <path>: <its stderr, trimmed>`. A path with any file in
 *    the index that is not only staged is committed:
 *    `<path> is a probe path but is committed; a probe must never be in HEAD`.
 *
 * Then it acts, logging each line through `log` in this order:
 * 1. With a record (its pid dead): `prove-gates: run pid <pid> was killed in this checkout; cleaning up after it`.
 * 2. Each edit whose file holds `planted`, in journal order, gets `original` written back:
 *    `prove-gates: restored <file> (planted edit left by a killed run)`. An edit whose file holds
 *    `original` is dropped without a word.
 * 3. Each case's `asides` (optional; paths relative to root, in case order): when `<path>.prove-gates`
 *    exists and `<path>` does not, the first is renamed to the second:
 *    `prove-gates: put back <path> (moved aside by a killed run)`. When both exist, neither is touched.
 * 4. Each of the record's `workers`, in order, is removed with `git worktree remove --force <path>`
 *    (which also drops a registration whose directory is gone); when git refuses (the path is not a
 *    registered worktree) and the directory exists, the directory is removed instead. Either way:
 *    `prove-gates: removed worker checkout <path> (left by a killed run)`; a worker that is neither
 *    registered nor on disk gets no line. Then the pool directory, when it exists, is removed:
 *    `prove-gates: removed <pool> (left by a killed run)`. No other worktree, directory or
 *    registration is touched, and nothing is pruned.
 * 5. Each existing probe path, in the order of check 6: one only staged is unstaged
 *    (`git rm --cached -r -q -f`) and removed: `prove-gates: unstaged and removed <path> (probe left by a killed run)`;
 *    any other is removed: `prove-gates: removed <path> (probe left by a killed run)`.
 * 6. This run's record replaces the old one.
 * Probes and asides are cleaned up with or without a record (a run before BMO-172 kept none).
 *
 * Every write of the record goes to a temporary file that is flushed to disk and then renamed over
 * RECORD (its directory is made when missing), so a kill leaves the old record or the new one, never
 * a part of one. The same holds for every function below that writes it.
 * @param {string} root
 * @param {{ name: string, probes?: string[], asides?: string[] }[]} cases
 * @param {(line: string) => void} log
 * @returns {string | null}
 */
export function startRun(root, cases, log) {
  let rec = null;
  try {
    rec = readRecord(root);
  } catch (e) {
    return `cannot read ${RECORD} (${e.message}); check it, then delete it`;
  }
  if (rec) {
    if (isAlive(rec.pid))
      return `pid ${rec.pid} is running prove-gates in this checkout; wait for it`;
    for (const pid of rec.shards)
      if (isAlive(pid))
        return `shard pid ${pid} of a killed run is still running in ${rec.pool}; let it finish or stop it, then run again`;
    const notWorker = (path) =>
      `the run record names ${path}, which is not a worker checkout of prove-gates; check it, then delete ${RECORD}`;
    if (rec.pool !== null) {
      if (
        typeof rec.pool !== 'string' ||
        !isAbsolute(rec.pool) ||
        !basename(rec.pool).startsWith('cpg-gates-')
      )
        return notWorker(rec.pool);
      for (const w of rec.workers)
        if (typeof w !== 'string' || !isAbsolute(w) || dirname(w) !== rec.pool) return notWorker(w);
    } else if (rec.workers.length > 0) return notWorker(rec.workers[0]);
    for (const e of rec.edits) {
      let text = null;
      try {
        text = readFileSync(join(root, e.file), 'utf8');
      } catch {
        // missing: refused below
      }
      if (text !== e.planted && text !== e.original)
        return `${e.file} holds a planted edit from a killed run but has changed since; restore it by hand, then delete ${RECORD}`;
    }
  }
  const probes = existingProbes(root, cases);
  const staged = new Set();
  if (probes.length > 0) {
    const git = (args, first) => {
      const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      if (r.status !== 0)
        return { fail: `cannot ask git about ${first}: ${(r.stderr ?? '').trim()}` };
      return { list: r.stdout.split('\0').filter(Boolean) };
    };
    const indexed = git(['ls-files', '-z', '--', ...probes], probes[0]);
    if (indexed.fail) return indexed.fail;
    const withIndex = probes.filter((path) => indexed.list.some(hasIndex(path)));
    if (withIndex.length > 0) {
      const added = git(
        ['diff', '--cached', '--name-only', '-z', '--diff-filter=A', '--', ...withIndex],
        withIndex[0],
      );
      if (added.fail) return added.fail;
      for (const path of withIndex) {
        const files = indexed.list.filter(hasIndex(path));
        if (files.every((f) => added.list.includes(f))) staged.add(path);
        else return `${path} is a probe path but is committed; a probe must never be in HEAD`;
      }
    }
  }

  if (rec) {
    log(`prove-gates: run pid ${rec.pid} was killed in this checkout; cleaning up after it`);
    for (const e of rec.edits) {
      const file = join(root, e.file);
      if (readFileSync(file, 'utf8') === e.planted) {
        writeFileSync(file, e.original);
        log(`prove-gates: restored ${e.file} (planted edit left by a killed run)`);
      }
    }
  }
  for (const c of cases)
    for (const path of c.asides ?? []) {
      const aside = join(root, `${path}.prove-gates`);
      if (existsSync(aside) && !existsSync(join(root, path))) {
        renameSync(aside, join(root, path));
        log(`prove-gates: put back ${path} (moved aside by a killed run)`);
      }
    }
  if (rec) {
    for (const dir of rec.workers) {
      const r = spawnSync('git', ['worktree', 'remove', '--force', dir], { cwd: root });
      if (r.status === 0) {
        log(`prove-gates: removed worker checkout ${dir} (left by a killed run)`);
      } else if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
        log(`prove-gates: removed worker checkout ${dir} (left by a killed run)`);
      }
    }
    if (rec.pool !== null && existsSync(rec.pool)) {
      rmSync(rec.pool, { recursive: true, force: true });
      log(`prove-gates: removed ${rec.pool} (left by a killed run)`);
    }
  }
  for (const path of probes) {
    if (staged.has(path)) {
      const r = spawnSync('git', ['rm', '--cached', '-r', '-q', '-f', '--', path], {
        cwd: root,
        encoding: 'utf8',
      });
      if (r.status !== 0) throw new Error(`git rm --cached ${path}: ${(r.stderr ?? '').trim()}`);
      rmSync(join(root, path), { recursive: true, force: true });
      log(`prove-gates: unstaged and removed ${path} (probe left by a killed run)`);
    } else {
      rmSync(join(root, path), { recursive: true, force: true });
      log(`prove-gates: removed ${path} (probe left by a killed run)`);
    }
  }
  writeRecord(root, { pid: process.pid, edits: [], pool: null, workers: [], shards: [] });
  return null;
}

/**
 * Ends the run at `root`: deletes its record, unless the record still journals an edit, which is left
 * for the next run to restore or refuse on. prove-gates calls it whenever a run that startRun let go
 * ahead exits on its own (`process.on('exit')`).
 * @param {string} root
 */
export function endRun(root) {
  let rec;
  try {
    rec = readRecord(root);
  } catch {
    return;
  }
  if (!rec || rec.edits.length > 0) return;
  rmSync(join(root, RECORD), { force: true });
}

/**
 * Edits the tracked file `file` (relative to root) to `text`, journaling first. It reads the file's
 * current text; when the record journals no edit of `file`, it appends
 * `{ file, original: <current text>, planted: text }`, else it sets that edit's `planted` to `text`
 * (its `original` stays the text from before the first edit). It writes the record, flushed to disk,
 * and only then the file. Throws, writing nothing, when there is no record (outside a run) or the
 * file cannot be read.
 * @param {string} root
 * @param {string} file
 * @param {string} text
 */
export function plantEdit(root, file, text) {
  const rec = needRecord(root);
  const current = readFileSync(join(root, file), 'utf8');
  const seen = rec.edits.find((e) => e.file === file);
  if (seen) seen.planted = text;
  else rec.edits.push({ file, original: current, planted: text });
  writeRecord(root, rec);
  writeFileSync(join(root, file), text);
}

/**
 * Writes every journaled edit's `original` back to its file, the last journaled first, then empties
 * the record's `edits`. Does nothing when there is no record or it journals nothing. Every case's
 * teardown calls it first: before its probes are removed and before its own `cleanup()`, so a
 * cleanup that rebuilds sees the restored source.
 * @param {string} root
 */
export function restoreEdits(root) {
  const rec = readRecord(root);
  if (!rec || rec.edits.length === 0) return;
  for (const e of rec.edits.toReversed()) writeFileSync(join(root, e.file), e.original);
  rec.edits = [];
  writeRecord(root, rec);
}

/**
 * Records the `--jobs` pool directory (absolute) in the run's record, right after it is made.
 * @param {string} root
 * @param {string} pool
 */
export function recordPool(root, pool) {
  const rec = needRecord(root);
  rec.pool = pool;
  writeRecord(root, rec);
}

/**
 * Appends a worker checkout's absolute path to the record's `workers`, before `git worktree add` runs
 * for it.
 * @param {string} root
 * @param {string} dir
 */
export function recordWorker(root, dir) {
  const rec = needRecord(root);
  rec.workers.push(dir);
  writeRecord(root, rec);
}

/**
 * Appends a shard process's pid to the record's `shards`, right after it is spawned.
 * @param {string} root
 * @param {number} pid
 */
export function recordShard(root, pid) {
  const rec = needRecord(root);
  rec.shards.push(pid);
  writeRecord(root, rec);
}
