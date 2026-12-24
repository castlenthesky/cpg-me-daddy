// A tracked file is never ignored (loop 14 decision 670), at every place that applies the .gitignore rules: the
// index, its walk for ambient .d.ts files, the watch that follows it, verify, and this extension's probe. One
// workspace, one list of files written by hand, so that no two of them can drift apart.

import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  createEngine,
  DEFAULT_EXCLUDES,
  DEFAULT_INCLUDES,
  DEFAULT_MAX_FILE_SIZE_BYTES,
  type WatchEvent,
} from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RawWatchEvent, WatchBackend } from './engine-protocol';
import { workspaceProbe, type WorkspaceFileSystem } from './workspace-probe';

const TARGET = { host: 'localhost', port: 6382, graph: 'cpg' };
const CARRYING = 'declare global { interface Console { x: Foo } }\n';
const INERT = 'export interface Local { a: string }\n';

const FILES = {
  '.gitignore': '**/package.json\ngen/\n*.local.ts\nenv.d.ts\n',
  'package.json': '{"name":"root","private":true}',
  'z/package.json': '{"name":"z"}',
  'z/v4/package.json': '{"name":"built"}',
  'gen/kept.ts': 'export const kept = 1;\n',
  'gen/dropped.ts': 'export const dropped = 1;\n',
  'gen/deep/dropped.ts': 'export const deep = 1;\n',
  'src/a.local.ts': 'export const a = 1;\n',
  'src/b.local.ts': 'export const b = 1;\n',
  'src/env.d.ts': CARRYING,
  'src/use.ts': "export function f() { console.log('x'); }\n",
};
const TRACKED = [
  '.gitignore',
  'package.json',
  'z/package.json',
  'gen/kept.ts',
  'src/a.local.ts',
  'src/env.d.ts',
  'src/use.ts',
];
/** Every tracked file but the .d.ts, which the default excludes leave out of the graph. */
const EXPECTED = TRACKED.filter((path) => !path.endsWith('.d.ts')).toSorted();

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
);
const git = (root: string, ...args: readonly string[]): void =>
  void execFileSync('git', ['-C', root, ...args], { env, stdio: 'ignore' });

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-tracked-'));
  roots.push(root);
  for (const [path, text] of Object.entries(FILES)) {
    const at = join(root, path);
    // oxlint-disable-next-line no-await-in-loop -- a few small files
    await mkdir(dirname(at), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- a few small files
    await writeFile(at, text);
  }
  git(root, 'init', '-q');
  git(root, 'add', '-f', '--', ...TRACKED);
  return root;
}

function fakeBackend(): WatchBackend & { fire(...events: readonly RawWatchEvent[]): void } {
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

/** vscode.workspace.fs on `root`, with VS Code's type numbers. */
const diskFileSystem = (root: string): WorkspaceFileSystem => ({
  readDirectory: async (path) =>
    (await readdir(join(root, path), { withFileTypes: true })).map(
      (entry) => [entry.name, entry.isDirectory() ? 2 : 1] as const,
    ),
  size: async (path) => (await lstat(join(root, path))).size,
  readFile: (path) => readFile(join(root, path)),
});

const filesOf = ({ nodes }: GraphPayload): string[] =>
  nodes.flatMap(({ type, data }) => (type === 'FILE' ? [String(data?.['path'])] : [])).toSorted();
/** How the graph answers `console.log('x')`: unknown when an ambient .d.ts gives Console a member of its own. */
const consoleCall = ({ nodes }: GraphPayload): unknown =>
  nodes.find(({ type, data }) => type === 'CALL' && data?.['file'] === 'src/use.ts')?.data?.[
    'resolution_reason'
  ];

describe('a file that git tracks and a .gitignore matches', () => {
  it('is in the index, the ambient walk, the watch, verify and the probe alike', async () => {
    const root = await workspace();
    const config = {
      version: '0',
      consumers: { inspect: false, store: 'memory', vscode: false },
    } as const;

    // An index alone, and its ambient walk: a watch would look at the .d.ts again by itself.
    const alone = createEngine(config);
    const once = await alone.connect(TARGET, { readOnly: false });
    await alone.index(
      { config: { root }, session: once, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    const indexed = await alone.inspect(once, { root });
    expect(filesOf(indexed)).toEqual(EXPECTED);
    expect(consoleCall(indexed)).toBe('receiver-unknown');

    const backend = fakeBackend();
    const engine = createEngine(config, { watchBackend: backend });
    const session = await engine.connect(TARGET, { readOnly: false });
    const graph = (): Promise<GraphPayload> => engine.inspect(session, { root });
    const verified = async (): Promise<unknown> =>
      (await engine.verify(session, { root }, null)).checks.find(
        ({ id }) => id === 'filesystem-reconciliation',
      );
    const probe = workspaceProbe(diskFileSystem(root), {
      root,
      include: DEFAULT_INCLUDES,
      exclude: DEFAULT_EXCLUDES,
      maxFileSizeBytes: DEFAULT_MAX_FILE_SIZE_BYTES,
    });

    const events: WatchEvent[] = [];
    const controller = new AbortController();
    controllers.push(controller);
    running.push(
      engine.watch(
        { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 }, session },
        (event) => events.push(event),
        controller.signal,
      ),
    );
    await until(() => events.some(({ kind }) => kind === 'ready'), 'ready');

    // What the watch starts with, verify and the probe.
    expect(filesOf(await graph())).toEqual(EXPECTED);
    expect(consoleCall(await graph())).toBe('receiver-unknown');
    expect(await verified()).toMatchObject({ state: 'pass', observed: 6, expected: 6 });
    expect((await probe.listFiles()).toSorted()).toEqual(EXPECTED);

    // The watch: a save of each kind of file.
    const saved = async (texts: Readonly<Record<string, string>>): Promise<string[]> => {
      const before = events.length;
      await Promise.all(
        Object.entries(texts).map(([path, text]) => writeFile(join(root, path), text)),
      );
      backend.fire(
        ...Object.keys(texts).map((path): RawWatchEvent => ({
          kind: 'changed',
          path: join(root, path),
          entry: 'file',
          observedAt: Date.now(),
        })),
      );
      const batches = (): (WatchEvent & { kind: 'batch' })[] =>
        events.slice(before).filter((event) => event.kind === 'batch');
      await until(() => batches().length > 0, 'a batch');
      return batches().flatMap(({ changes }) => changes.map(({ path }) => path));
    };
    expect(
      (
        await saved({
          'gen/kept.ts': 'export const kept = 2;\n',
          'gen/dropped.ts': 'export const dropped = 2;\n',
          'gen/deep/dropped.ts': 'export const deep = 2;\n',
          'src/a.local.ts': 'export const a = 2;\n',
          'src/b.local.ts': 'export const b = 2;\n',
          'z/v4/package.json': '{"name":"built again"}',
        })
      ).toSorted(),
    ).toEqual(['gen/kept.ts', 'src/a.local.ts']);
    await saved({ 'src/env.d.ts': INERT, 'src/use.ts': `${FILES['src/use.ts']}\n` });
    expect(consoleCall(await graph())).toBe('external-root');
    expect(filesOf(await graph())).toEqual(EXPECTED);
    expect(await verified()).toMatchObject({ state: 'pass', observed: 6, expected: 6 });
    expect((await probe.listFiles()).toSorted()).toEqual(EXPECTED);

    // C-WATCH's limit: a file added to git during a watch stays out until the next index.
    git(root, 'add', '-f', 'gen/dropped.ts');
    const late = await saved({
      'gen/dropped.ts': 'export const dropped = 3;\n',
      'gen/kept.ts': 'export const kept = 3;\n',
    });
    expect(late).toEqual(['gen/kept.ts']);
    expect(filesOf(await graph())).toEqual(EXPECTED);
    expect(await verified()).toMatchObject({ state: 'fail', localisedTo: ['gen'] });
    expect(await probe.listFiles()).toContain('gen/dropped.ts');
  }, 60_000);

  it("the probe asks the workspace's own repository, whatever the editor's environment names", async () => {
    const root = await workspace();
    const other = await mkdtemp(join(tmpdir(), 'cpg-tracked-other-'));
    roots.push(other);
    git(other, 'init', '-q');
    vi.stubEnv('GIT_DIR', join(other, '.git'));
    try {
      const probe = workspaceProbe(diskFileSystem(root), {
        root,
        include: DEFAULT_INCLUDES,
        exclude: DEFAULT_EXCLUDES,
        maxFileSizeBytes: DEFAULT_MAX_FILE_SIZE_BYTES,
      });
      expect((await probe.listFiles()).toSorted()).toEqual(EXPECTED);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
