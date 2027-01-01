// REAL (loop 15 decision 770, sprint 15G). What ty reads of the disk itself and cannot be given: which modules
// a folder holds, and its configuration. An index is right only while these are what its walk found.
import { createHash } from 'node:crypto';
import { readFileSync, watch, type FSWatcher } from 'node:fs';
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import type { IndexedFiles, TySurroundings } from '@cpg/resolve';
import { namesOf } from './walker/walker';

export interface TyInputsOptions {
  readonly root: string;
  /** The folders the walk listed, with their names. */
  readonly directories: IndexedFiles['directories'];
  /** The sha256 of `pyproject.toml` and `ty.toml` in the root as the walk read them; absent: not there. */
  readonly revisions: ReadonlyMap<string, string>;
  /** Every part of every module and name that an import of the workspace says. */
  readonly names: ReadonlySet<string>;
  /** Files and folders outside the workspace that ty reads (`outsideOfTy`). */
  readonly outside: readonly string[];
}

export interface TyInputs extends TySurroundings {
  readonly close: () => void;
}

const CONFIGURATION: ReadonlySet<string> = new Set(['pyproject.toml', 'ty.toml']);
/** macOS may tell of a file that went and came again in one event, as of one that was replaced. */
const IS_REPLACING_ONE_EVENT = process.platform !== 'darwin';
/**
 * How many events Linux keeps for a process that does not read them. It drops the rest, and node says nothing of
 * that, so with as many in one turn of the event loop some may be missing.
 */
function queueLimit(): number {
  try {
    return Number(readFileSync('/proc/sys/fs/inotify/max_queued_events', 'utf8')) || 16_384;
  } catch {
    return 16_384; // no Linux, or no /proc: its default
  }
}

const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The names in a folder, as the walk spells them; none when it cannot be listed. */
const listed = async (path: string): Promise<readonly string[]> =>
  namesOf(await readdir(path, { withFileTypes: true }).catch(() => []));

const digest = async (path: string): Promise<string | undefined> => {
  const bytes = await readFile(path).catch(() => undefined);
  return bytes && createHash('sha256').update(bytes).digest('hex');
};

/** What is at a path outside the workspace: a folder's names, a file's hash. */
const stateOf = async (path: string): Promise<string | undefined> =>
  (await stat(path).catch(() => undefined))?.isDirectory() === true
    ? (await listed(path)).toSorted().join('\n')
    : digest(path);

/** `id`: the folder itself, whatever took its name since. `stamp` moves whenever a name comes to it or goes. */
async function stampOf(path: string): Promise<{ readonly id: string; readonly stamp: string }> {
  const of = await stat(path, { bigint: true }).catch(() => undefined);
  return { id: `${String(of?.dev)}:${String(of?.ino)}`, stamp: String(of?.mtimeNs) };
}

/** A folder being watched: `id` tells it from another that took its place. */
interface Watched {
  readonly id: string;
  /** Absent: the system refuses to watch it, and `stamp` is compared. */
  readonly watcher?: FSWatcher;
  stamp: string;
}

/**
 * REAL. `names` decides what a folder of the workspace holds for ty: `<name>.py`, `<name>.pyi`, a folder `<name>`
 * or `<name>-stubs`, and, whatever the names, `__init__` and `__builtins__`. Everything else may come and go.
 *
 * Folders are watched by the operating system, which names what came or went. One it refuses to watch (a full
 * watch table) is compared by its time of change instead, which any name moves, a temporary file's too. Not so
 * the folder of a file outside the workspace, a home folder say, where names come and go all the time.
 */
export function createTyInputs(options: TyInputsOptions): TyInputs {
  const { directories, names, outside, revisions, root } = options;
  const queue = queueLimit();
  const inRoot = new Set(directories['.']);
  /** A configuration the walk found and did not read (left out, too large, a symlink) is held to the first look. */
  const unread = [...CONFIGURATION].filter(
    (name) => !revisions.has(name) && (inRoot.has(name) || inRoot.has(`${name}/`)),
  );
  const kept = [...outside, ...unread.map((name) => join(root, name))];
  const watches = new Map<string, Watched>();
  /** For each folder to watch, whether an event in it is a movement. */
  const counting = new Map<string, (event: string, name: string) => boolean>();
  /** The folders that ty lists; the others hold a file it reads. */
  const read = new Set<string>();
  /** The imported files whose name came or went, and how often. */
  const renamed = new Map<string, number>();
  let before: ReadonlyMap<string, string | undefined> | undefined;
  let hasMoved = false;
  let burst = 0;

  /** Whether an import may lead to `name`, spelled with its `/` or, by an event, without. */
  const isImported = (name: string): boolean => {
    const stem = name
      .replace(/\/$/, '')
      .replace(/\.pyi?$/, '')
      .replace(/-stubs$/, '');
    return stem === '__init__' || stem === '__builtins__' || names.has(stem);
  };
  const modulesOf = (all: readonly string[]): readonly string[] =>
    all.filter((name) => /\.pyi?$|\/$/.test(name) && isImported(name));

  /** The folders with an imported module somewhere below: when one goes, that goes with it. */
  const leading = new Set<string>();
  for (const [path, all] of Object.entries(directories))
    if (modulesOf(all).length > 0)
      for (let at = path; at !== '.'; at = dirname(at)) leading.add(at);

  /** Whether an event in the folder `path` of the workspace is a movement for ty. */
  function countsIn(path: string, event: string, name: string): boolean {
    if (path === '.' && CONFIGURATION.has(name)) return true;
    if (event !== 'rename') return false;
    const at = join(path, name);
    if (leading.has(at)) return true;
    if (!isImported(name)) return false;
    // One event for a file the walk found may be another text in its place (`areReplaced`).
    const isFile = directories[path]?.includes(name) === true && IS_REPLACING_ONE_EVENT;
    if (isFile) renamed.set(at, (renamed.get(at) ?? 0) + 1);
    return !isFile;
  }

  /** Whether each file whose name came or went did so once and is there: it was replaced, never absent. */
  const areReplaced = async (): Promise<boolean> => {
    const all = [...renamed];
    renamed.clear();
    const are = await Promise.all(
      all.map(async ([path, times]) => {
        if (times > 1) return false;
        return (await lstat(join(root, path)).catch(() => undefined))?.isFile() === true;
      }),
    );
    return !are.includes(false);
  };

  /** Watches each folder that is not watched yet, or that another one took the place of. */
  async function watchAll(): Promise<void> {
    await Promise.all(
      [...counting].map(async ([path, counts]) => {
        const { id, stamp } = await stampOf(path);
        const was = watches.get(path);
        if (was?.id === id) return;
        was?.watcher?.close();
        const watcher = watchFolder(path, counts);
        watches.set(path, { id, stamp, ...(watcher === undefined ? {} : { watcher }) });
      }),
    );
  }

  function watchFolder(
    path: string,
    counts: (event: string, name: string) => boolean,
  ): FSWatcher | undefined {
    try {
      const watcher = watch(path, { persistent: false }, (event, name) => {
        if (burst === 0) setImmediate(() => (burst = 0));
        burst += 1;
        if (burst >= queue || name === null || counts(event, name)) hasMoved = true;
      });
      // Nobody knows what happened since; the next look watches the folder again.
      watcher.on('error', () => {
        hasMoved = true;
        watcher.close();
        watches.delete(path);
      });
      return watcher;
    } catch {
      return undefined;
    }
  }

  /** Before anything is read: what changes after its own look is a movement. */
  async function start(): Promise<void> {
    for (const path of Object.keys(directories)) {
      read.add(join(root, path));
      counting.set(join(root, path), (event, name) => countsIn(path, event, name));
    }
    for (const path of outside) {
      const isFolder = (await stat(path).catch(() => undefined))?.isDirectory() === true;
      if (isFolder) read.add(path);
      const [folder, others] = isFolder ? [path] : [dirname(path), counting.get(dirname(path))];
      counting.set(folder, (event, name) =>
        isFolder ? event === 'rename' : name === basename(path) || others?.(event, name) === true,
      );
    }
    await watchAll();
    before = new Map(
      await Promise.all(kept.map(async (path) => [path, await stateOf(path)] as const)),
    );
  }

  /** Whether a folder that ty lists and nobody watches has another time of change than at the last call. */
  async function haveStampsMoved(): Promise<boolean> {
    const moved = await Promise.all(
      [...watches].map(async ([path, at]) => {
        if (at.watcher !== undefined || !read.has(path)) return false;
        const { stamp } = await stampOf(path);
        const isOther = stamp !== at.stamp;
        at.stamp = stamp;
        return isOther;
      }),
    );
    return moved.includes(true);
  }

  async function outsideDiffers(): Promise<string | undefined> {
    const all = await Promise.all(
      [...(before ?? [])].map(async ([path, was]) => ((await stateOf(path)) === was ? [] : [path])),
    );
    const path = all.flat()[0];
    return path?.startsWith(`${root}/`) === true ? path.slice(root.length + 1) : path;
  }

  return {
    async differs() {
      if (before === undefined) await start();
      else await watchAll();
      for (const name of CONFIGURATION)
        if (!unread.includes(name) && (await digest(join(root, name))) !== revisions.get(name))
          return name;
      const all = await Promise.all(
        Object.entries(directories).map(async ([path, was]) => {
          const [then, now] = [modulesOf(was), modulesOf(await listed(join(root, path)))];
          return [
            ...now.filter((name) => !then.includes(name)),
            ...then.filter((name) => !now.includes(name)),
          ].map((name) => (path === '.' ? name : `${path}/${name}`));
        }),
      );
      return all.flat()[0] ?? outsideDiffers();
    },
    async moved() {
      // Two turns: the second one has read every event there was at the call.
      await turn();
      await turn();
      const was = hasMoved;
      hasMoved = false;
      const answers = [
        was,
        !(await areReplaced()),
        await haveStampsMoved(),
        (await outsideDiffers()) !== undefined,
      ];
      return answers.includes(true);
    },
    close() {
      for (const { watcher } of watches.values()) watcher?.close();
      watches.clear();
    },
  };
}

/** The folders `dir` holds whose name `matches`; none when it cannot be listed. */
const foldersOf = async (dir: string, matches: RegExp): Promise<readonly string[]> =>
  (await readdir(dir).catch(() => []))
    .filter((name) => matches.test(name))
    .map((name) => join(dir, name));

/**
 * What ty 1.5 reads outside the walk's folders, started in `env` on `root`: `pyproject.toml` and `ty.toml` in
 * every folder above, the user's `ty/ty.toml`, and the installed packages, of the active environment, of
 * `.venv`, and of the first `python3` on PATH. Those that are not there are named all the same.
 */
export async function outsideOfTy(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<readonly string[]> {
  const above: string[] = [];
  for (let dir = dirname(root); ; dir = dirname(dir)) {
    above.push(...[...CONFIGURATION].map((name) => join(dir, name)));
    if (dir === dirname(dir)) break;
  }
  const { APPDATA, CONDA_PREFIX, HOME, PATH, VIRTUAL_ENV, XDG_CONFIG_HOME } = env;
  const settings =
    XDG_CONFIG_HOME ?? APPDATA ?? (HOME === undefined ? undefined : join(HOME, '.config'));
  const onPath = (PATH ?? '').split(delimiter).filter((dir) => dir !== '');
  const isThere = await Promise.all(
    onPath.map((dir) =>
      stat(join(dir, 'python3')).then(
        () => true,
        () => false,
      ),
    ),
  );
  const python = onPath[isThere.indexOf(true)];
  const prefixes = [VIRTUAL_ENV, CONDA_PREFIX, join(root, '.venv'), python && dirname(python)];
  const libraries = await Promise.all(
    prefixes
      .flatMap((prefix) => (prefix ? [join(prefix, 'lib'), join(prefix, 'local', 'lib')] : []))
      .map((lib) => foldersOf(lib, /^python3/)),
  );
  const packages = await Promise.all(
    libraries.flat().map((dir) => foldersOf(dir, /^(?:site|dist)-packages$/)),
  );
  return [
    ...above,
    ...(settings === undefined ? [] : [join(settings, 'ty', 'ty.toml')]),
    join(root, '.venv', 'pyvenv.cfg'),
    ...packages.flat(),
  ];
}
