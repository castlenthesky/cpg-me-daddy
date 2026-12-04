// U7.1.1 (controller decisions 237, 239; ND-9, F-4, VD-21): a save re-resolves exactly the held
// files whose recorded reads it changes, and after every save the watched store equals a fresh
// index of the same tree. The expected sets are derived by hand from the layered fixtures' imports
// and the links' documented reads, never captured from a run:
// - python-path (python-path.ts): a from-import of N from module M asks M for N (`symbolNamed`), and
//   M's import bindings only when M defines no N; a wildcard's `__all__` (`dunderAll`) is read only
//   when a name is looked up through it; a module is found by asking whether candidate paths are
//   indexed; a call or base of one name follows its own file's binding; a receiver call reads nothing.
// - ts-path (ts-path.ts): a name from module M reads M's whole export table and import bindings, so
//   any change to either reaches every file importing from M.
// - each answer's target is asked `hasSymbol` (applyResolutions), so a removed definer reaches it.
// A file with no ref site is never asked (ChainResolver asks no link about it): such a file is in
// no expected set even when the batch saved it.

import { cp, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWorkspacePath, type GraphPayload, type WorkspacePath } from '@cpg/model';
import type { Resolver } from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine, defaultResolvers } from './engine';
import type { StoreTarget, WatchEvent } from './port';
import type { ResolverOptions } from './resolve-pass';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
const PY = join(__dirname, '../../../fixtures/resolver/python-layered/ws');
const TS = join(__dirname, '../../../fixtures/resolver/ts-layered/ws');

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

type Backend = WatchBackend & { fire(...events: RawWatchEvent[]): void };
function fakeBackend(): Backend {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const capabilities = {
    id: 'fake',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  return {
    capabilities,
    async subscribe(_root, events) {
      onEvents = events;
      return { capabilities, close: async () => void (onEvents = undefined) };
    },
    fire: (...events) => onEvents?.(events),
  };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const sortedEntries = (data: Readonly<Record<string, unknown>> | undefined): string =>
  JSON.stringify(Object.entries(data ?? {}).toSorted(([x], [y]) => byText(x, y)));
/** Every node with its properties (but the write's `version` and `indexed_at`) and every edge. */
function shapeOf(g: GraphPayload): string[] {
  const nodes = g.nodes.map((n) => {
    const { version: _version, indexed_at: _at, ...rest } = n.data ?? {};
    return `${n.id} ${sortedEntries(rest)}`;
  });
  const edges = g.edges.map(
    (e) => `${e.source} -${String(e.type)}-> ${e.target} ${sortedEntries(e.data)}`,
  );
  return [...nodes, ...edges].toSorted(byText);
}

async function freshIndex(root: string): Promise<string[]> {
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, noop, never);
  return shapeOf(await memory.readAll());
}

/** The lines one graph has and the other lacks: `-` the watch's, `+` the fresh index's. */
function differences(ours: readonly string[], fresh: readonly string[]): string[] {
  const inFresh = new Set(fresh);
  const inWatched = new Set(ours);
  return [
    ...ours.filter((l) => !inFresh.has(l)).map((l) => `- ${l}`),
    ...fresh.filter((l) => !inWatched.has(l)).map((l) => `+ ${l}`),
  ];
}

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

/**
 * The default chain, each link noting the files it is asked about. `peek`, asked once per pass:
 * when true, each link reads the lookup in open(), outside a resolve call (an untracked read).
 */
const counting =
  (asked: Set<string>, peek: () => boolean = () => false) =>
  (o: ResolverOptions): readonly Resolver[] => {
    const peeking = peek();
    return defaultResolvers(o).map((link): Resolver => ({
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      open: async (ws) => {
        if (peeking) ws.definitions.isIndexed(wp('src/main.py'));
        await link.open(ws);
      },
      fileChanged: (path, text) => link.fileChanged(path, text),
      resolve: (path, refs, ctx) => {
        asked.add(path);
        return link.resolve(path, refs, ctx);
      },
      status: () => link.status(),
      close: () => link.close(),
    }));
  };

type BatchEvent = Extract<WatchEvent, { kind: 'batch' }>;

/** One edit: replace `[from, to]` in `file` (toggled back when `to` is there), write, or delete. */
interface Edit {
  readonly file: string;
  readonly swap?: readonly [string, string];
  readonly text?: string;
  readonly deleted?: true;
}

async function watched(fixture: string, peek?: () => boolean) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cascade-'));
  roots.push(root);
  await cp(fixture, root, { recursive: true });
  const asked = new Set<string>();
  const memory: MemoryStore = createMemoryStore();
  const backend = fakeBackend();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore: memory, watchBackend: backend, createResolvers: counting(asked, peek) },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = () => events.filter((e): e is BatchEvent => e.kind === 'batch');

  /** Applies `edits` as one batch; the files the links were asked about in it, sorted. */
  async function save(...edits: readonly Edit[]): Promise<string[]> {
    const fired: RawWatchEvent[] = [];
    for (const edit of edits) {
      const abs = join(root, edit.file);
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      const was = await readFile(abs, 'utf8').catch(() => undefined);
      let kind: RawWatchEvent['kind'] = was === undefined ? 'created' : 'changed';
      if (edit.deleted === true) {
        // oxlint-disable-next-line no-await-in-loop -- one file after the other
        await unlink(abs);
        kind = 'deleted';
      } else if (edit.text !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- one file after the other
        await writeFile(abs, edit.text);
      } else if (edit.swap !== undefined && was !== undefined) {
        const [from, to] = edit.swap;
        const next = was.includes(to) ? was.replace(to, from) : was.replace(from, to);
        if (next === was) throw new Error(`${edit.file}: neither side of the swap is there`);
        // oxlint-disable-next-line no-await-in-loop -- one file after the other
        await writeFile(abs, next);
      }
      fired.push({ kind, path: abs, entry: 'file', observedAt: Date.now() });
    }
    asked.clear();
    const before = batches().length;
    backend.fire(...fired);
    await until(
      () => batches().length > before,
      `a batch for ${edits.map((e) => e.file).join(', ')}`,
    );
    return [...asked].toSorted(byText);
  }

  /** The watched store against a fresh index of the tree as it is now. */
  const drift = async (): Promise<string[]> =>
    differences(shapeOf(await memory.readAll()), await freshIndex(root));

  /** The FILE node's interface_hash. */
  const hashOf = async (path: string): Promise<unknown> =>
    (await memory.readAll()).nodes.find((n) => n.id === `file:${path}`)?.data?.['interface_hash'];

  const exists = (path: string): Promise<boolean> =>
    readFile(join(root, path)).then(
      () => true,
      () => false,
    );

  return {
    root,
    save,
    drift,
    hashOf,
    exists,
    original: (path: string) => readFile(join(fixture, path), 'utf8'),
  };
}

interface Step {
  readonly label: string;
  readonly edit: Edit;
  /** The files the batch asks the links about. */
  readonly asked: readonly string[];
  /** interface_hash of the edited file across the step, when the step is about it. */
  readonly hash?: 'same' | 'changed';
}

/** Runs `steps` in order; per step, `[label, asked, hash verdict?, drift lines]`. */
async function run(fixture: string, steps: readonly Step[]) {
  const w = await watched(fixture);
  const got: unknown[] = [];
  const want: unknown[] = [];
  for (const step of steps) {
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const hashBefore = await w.hashOf(step.edit.file);
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const asked = await w.save(step.edit);
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const hashAfter = await w.hashOf(step.edit.file);
    const hash = step.hash === undefined ? [] : [hashBefore === hashAfter ? 'same' : 'changed'];
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    got.push([step.label, asked, ...hash, await w.drift()]);
    want.push([step.label, step.asked, ...(step.hash === undefined ? [] : [step.hash]), []]);
  }
  return { got, want };
}

// ── Python: fixtures/resolver/python-layered/ws ──

const DB = 'src/database/db.py';
const MAIN = 'src/main.py';
const SERVICE = 'src/services/item_service.py';
const ROUTES = 'src/api/routes.py';
const GREETING = 'src/services/greeting.py';
const GREET = 'def greet_user(user_name: str):\n    return f"Hello, {user_name}"\n';

const PY_STEPS: readonly Step[] = [
  {
    label: 'a body-only edit',
    edit: { file: DB, swap: ['"Database not connected"', '"DB not connected"'] },
    asked: [DB],
    hash: 'same',
  },
  {
    // main.py and item_service.py import Database from database.db; routes.py imports only
    // item_service's own classes.
    label: 'an export rename',
    edit: { file: DB, swap: ['class Database:', 'class Database2:'] },
    asked: [DB, MAIN, SERVICE],
    hash: 'changed',
  },
  {
    label: 'the rename undone',
    edit: { file: DB, swap: ['class Database:', 'class Database2:'] },
    asked: [DB, MAIN, SERVICE],
    hash: 'changed',
  },
  {
    // A METHOD's signature: no default-chain answer reads a signature (receiver calls read nothing).
    label: 'a parameter-signature edit',
    edit: {
      file: DB,
      swap: ['def connect(self) -> None:', 'def connect(self, retries: int = 0) -> None:'],
    },
    asked: [DB],
    hash: 'changed',
  },
  {
    // Nobody asks item_service for `helper`.
    label: 'a new export',
    edit: {
      file: SERVICE,
      swap: ['class ItemService:', 'def helper():\n    pass\n\n\nclass ItemService:'],
    },
    asked: [SERVICE],
    hash: 'changed',
  },
  {
    label: 'main imports a private name greeting lacks',
    edit: {
      file: MAIN,
      swap: ['import sys\n', 'import sys\nfrom services.greeting import _hidden\n'],
    },
    asked: [MAIN],
  },
  {
    // Decision 239: an underscore name never enters interface_hash, yet main asked for it.
    label: 'greeting defines the private name',
    edit: { file: GREETING, text: `${GREET}\n\ndef _hidden():\n    return greet_user("x")\n` },
    asked: [MAIN, GREETING],
    hash: 'same',
  },
  {
    label: 'routes star-imports greeting',
    edit: {
      file: ROUTES,
      swap: [
        'from typing import Dict, Any, List, Optional\n',
        'from typing import Dict, Any, List, Optional\nfrom services.greeting import *\n',
      ],
    },
    asked: [ROUTES],
  },
  {
    // routes defines no greet_user, so main asks routes' bindings, then greeting through the star.
    label: 'main imports greet_user from routes',
    edit: { file: MAIN, swap: ['import sys\n', 'import sys\nfrom api.routes import greet_user\n'] },
    asked: [MAIN],
  },
  {
    // Decision 239: __all__ never enters interface_hash, yet main read greeting's through the star.
    label: 'greeting gains __all__',
    edit: {
      file: GREETING,
      text: `__all__ = ['_hidden']\n${GREET}\n\ndef _hidden():\n    return greet_user("x")\n`,
    },
    asked: [MAIN, GREETING],
    hash: 'same',
  },
  {
    label: 'db.py deleted',
    edit: { file: DB, deleted: true },
    asked: [MAIN, SERVICE],
  },
];

// ── TypeScript: fixtures/resolver/ts-layered/ws ──

const T_DB = 'src/database/db.ts';
const T_MAIN = 'src/main.ts';
const T_SERVICE = 'src/services/item_service.ts';
const T_LIMITS = 'src/services/limits.ts';
const T_ROUTES = 'src/api/routes.ts';
const T_CONFIG = 'src/config.ts';
const ROUTES_DB = "import { Database } from '../database/db';";

const TS_STEPS: readonly Step[] = [
  {
    // A configuration change resolves every held file whole (each file with a ref site).
    label: 'tsconfig.json changes',
    edit: {
      file: 'tsconfig.json',
      swap: ['{ "compilerOptions": {', '{ "compilerOptions": { "baseUrl": ".",'],
    },
    asked: [T_ROUTES, T_CONFIG, T_DB, T_MAIN, T_SERVICE, T_LIMITS],
  },
  {
    label: 'a body-only edit',
    edit: { file: T_DB, swap: ['return [...this.rows];', 'return this.rows.slice();'] },
    asked: [T_DB],
    hash: 'same',
  },
  {
    label: 'a helper that is not exported',
    edit: {
      file: T_DB,
      swap: [
        'const MAX_ROWS = 1000;',
        'const MAX_ROWS = 1000;\nfunction helper(): number {\n  return MAX_ROWS;\n}\nvoid helper;',
      ],
    },
    asked: [T_DB],
    hash: 'same',
  },
  {
    // db.ts's export table changes: main (#db), item_service and limits import from it.
    label: 'an export rename',
    edit: { file: T_DB, swap: ['export class Database {', 'export class Database2 {'] },
    asked: [T_DB, T_MAIN, T_SERVICE, T_LIMITS],
    hash: 'changed',
  },
  {
    label: 'the rename undone',
    edit: { file: T_DB, swap: ['export class Database {', 'export class Database2 {'] },
    asked: [T_DB, T_MAIN, T_SERVICE, T_LIMITS],
    hash: 'changed',
  },
  {
    // main (@/api/routes) and limits import from routes.
    label: 'a new export',
    edit: {
      file: T_ROUTES,
      swap: ['export type Handler', 'export const VERSION = 1;\nexport type Handler'],
    },
    asked: [T_ROUTES, T_MAIN, T_LIMITS],
    hash: 'changed',
  },
  {
    // route's parameters: the export table names it, never its signature.
    label: 'a parameter-signature edit',
    edit: {
      file: T_ROUTES,
      swap: ['path: string): Handler', 'path: string, strict = false): Handler'],
    },
    asked: [T_ROUTES],
    hash: 'changed',
  },
  {
    // Nobody asked whether alt.ts is indexed, and it has no ref site of its own.
    label: 'alt.ts created',
    edit: { file: 'src/database/alt.ts', text: 'export class Database {}\n' },
    asked: [],
  },
  {
    label: 'routes re-exports Database from db',
    edit: {
      file: T_ROUTES,
      swap: [
        "import { ItemService } from '../services/item_service';",
        `import { ItemService } from '../services/item_service';\n${ROUTES_DB}\nexport { Database };`,
      ],
    },
    asked: [T_ROUTES, T_MAIN, T_LIMITS],
    hash: 'changed',
  },
  {
    label: 'limits imports Database through routes',
    edit: {
      file: T_LIMITS,
      swap: [
        "import type { Handler } from '../api/routes';",
        "import type { Handler } from '../api/routes';\nimport { Database } from '../api/routes';\nvoid Database;",
      ],
    },
    asked: [T_LIMITS],
  },
  {
    // routes' export table is unchanged; its import bindings, which main and limits read, are not.
    label: 'routes re-points the re-export to alt',
    edit: { file: T_ROUTES, swap: [ROUTES_DB, "import { Database } from '../database/alt';"] },
    asked: [T_ROUTES, T_MAIN, T_LIMITS],
  },
  {
    // routes no longer imports db.
    label: 'db.ts deleted',
    edit: { file: T_DB, deleted: true },
    asked: [T_MAIN, T_SERVICE, T_LIMITS],
  },
  {
    // The importers asked whether db.ts is indexed.
    label: 'db.ts created again',
    edit: { file: T_DB, text: 'export class Database {}\n' },
    asked: [T_MAIN, T_SERVICE, T_LIMITS],
  },
];

const sortedSteps = (steps: readonly Step[]): Step[] =>
  steps.map((s) => ({ ...s, asked: s.asked.toSorted(byText) }));

describe('the cascade on the layered fixtures (U7.1.1, decision 237 (b))', () => {
  it('Python: each save asks exactly its readers, and the store equals a fresh index after each', async () => {
    const { got, want } = await run(PY, sortedSteps(PY_STEPS));
    expect(got).toEqual(want);
  }, 120_000);

  it('TypeScript: each save asks exactly its readers, and the store equals a fresh index after each', async () => {
    const { got, want } = await run(TS, sortedSteps(TS_STEPS));
    expect(got).toEqual(want);
  }, 120_000);
});

describe('reads the watch cannot trust (U7.1.1)', () => {
  it('a link that reads the lookup outside a resolve call: every save resolves every held file, until a pass records its reads', async () => {
    let passes = 0;
    // The index's pass and the first save's pass peek; the passes after do not.
    const w = await watched(PY, () => {
      passes += 1;
      return passes <= 2;
    });
    // Every Python file with a ref site (greeting.py and the __init__.py files have none).
    const everyFile = [ROUTES, DB, MAIN, SERVICE];
    const body = { file: DB, swap: ['"Database not connected"', '"DB not connected"'] } as const;
    expect(await w.save(body)).toEqual(everyFile);
    expect(await w.save(body)).toEqual(everyFile);
    expect(await w.save(body)).toEqual([DB]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);
});

describe('reads the watch trusts again (U7.1.1, post-implementation: sabotage watch #16)', () => {
  it('after an index pass with untrusted reads, the first pass that records them all is held: an export rename then reaches every importer', async () => {
    let passes = 0;
    // Only the index's pass peeks.
    const w = await watched(PY, () => {
      passes += 1;
      return passes <= 1;
    });
    const everyFile = [ROUTES, DB, MAIN, SERVICE];
    const body = { file: DB, swap: ['"Database not connected"', '"DB not connected"'] } as const;
    const rename = { file: DB, swap: ['class Database:', 'class Database2:'] } as const;
    expect(await w.save(body)).toEqual(everyFile);
    expect(await w.save(rename)).toEqual([DB, MAIN, SERVICE]);
    expect(await w.drift()).toEqual([]);
  }, 60_000);
});

// ── decision 237 (d): seeded save sequences keep the watch equal to a fresh index ──

/** A test-local LCG (Numerical Recipes constants): the same seed, the same sequence. */
function lcg(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % n;
  };
}

/** Each pool entry toggles one edit; a delete entry deletes the file, or writes it back. */
const PY_POOL: readonly Edit[] = [
  PY_STEPS[0]?.edit,
  PY_STEPS[1]?.edit,
  PY_STEPS[3]?.edit,
  PY_STEPS[4]?.edit,
  PY_STEPS[5]?.edit,
  PY_STEPS[7]?.edit,
  {
    file: GREETING,
    swap: [
      'return f"Hello, {user_name}"\n',
      'return f"Hello, {user_name}"\n\n\ndef _hidden():\n    return greet_user("x")\n',
    ],
  },
  { file: GREETING, swap: ['def greet_user(', "__all__ = ['_hidden']\ndef greet_user("] },
  { file: MAIN, swap: ['import os\n', 'import os\nfrom api.routes import greet_user\n'] },
  { file: DB, deleted: true },
].filter((e): e is Edit => e !== undefined);

const TS_POOL: readonly Edit[] = [
  ...TS_STEPS.slice(0, 11)
    .map((s) => s.edit)
    .filter((e) => e.text === undefined),
  { file: 'src/database/alt.ts', deleted: true },
  { file: T_DB, deleted: true },
];

/** A file the fixture lacks, written back by a delete entry. */
const TS_ORIGINALS: Readonly<Record<string, string>> = {
  'src/database/alt.ts': 'export class Database {}\n',
};

async function seeded(fixture: string, pool: readonly Edit[], seed: number, saves: number) {
  const w = await watched(fixture);
  const next = lcg(seed);
  const tally = { cascaded: 0, alone: 0, drift: [] as string[] };
  for (let i = 0; i < saves; i += 1) {
    const edits: Edit[] = [];
    // One or two edits in a batch, never two on one file.
    for (const _ of next(3) === 0 ? [0, 1] : [0]) {
      const pick = pool[next(pool.length)];
      if (pick === undefined || edits.some((e) => e.file === pick.file)) continue;
      // oxlint-disable-next-line no-await-in-loop -- the tree as it is now
      const present = await w.exists(pick.file);
      if (pick.deleted === true) {
        const original = TS_ORIGINALS[pick.file] ?? (await w.original(pick.file));
        edits.push(present ? pick : { file: pick.file, text: original });
      } else if (present) {
        // oxlint-disable-next-line no-await-in-loop -- the tree as it is now
        const text = await readFile(join(w.root, pick.file), 'utf8');
        const [from, to] = pick.swap ?? ['', ''];
        if (text.includes(from) || text.includes(to)) edits.push(pick);
      }
    }
    if (edits.length === 0) continue;
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const asked = await w.save(...edits);
    const saved = new Set(edits.map((e) => e.file));
    if (asked.some((path) => !saved.has(path))) tally.cascaded += 1;
    else tally.alone += 1;
    // oxlint-disable-next-line no-await-in-loop -- one save after the other
    const lines = await w.drift();
    if (lines.length > 0)
      tally.drift.push(
        `save ${String(i)} (${[...saved].join(', ')}): ${lines.slice(0, 5).join(' | ')}`,
      );
  }
  return tally;
}

describe('decision 237 (d): the watch equals a fresh index after every seeded save', () => {
  const FIXTURES = { Python: [PY, PY_POOL], TypeScript: [TS, TS_POOL] } as const;
  it.each([
    ['Python', 89],
    ['Python', 237],
    ['TypeScript', 89],
    ['TypeScript', 239],
  ] as const)(
    '%s, seed %i',
    async (name, seed) => {
      const [fixture, pool] = FIXTURES[name];
      const tally = await seeded(fixture, pool, seed, 10);
      expect(tally.drift).toEqual([]);
      // Anti-vacuity: some saves reached other files, and some reached none.
      expect(tally.cascaded).toBeGreaterThan(0);
      expect(tally.alone).toBeGreaterThan(0);
    },
    120_000,
  );
});
