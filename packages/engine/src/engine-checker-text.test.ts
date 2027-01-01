// Loop 15 decision 770 (sprint 15G): a type checker's link has each file as the walk read it, whatever the disk
// says by the time the link asks. The links here are fakes built through EngineDeps; the real servers are
// engine-checker-race-real.test.ts's. What is expected is what the test wrote before the index, and the
// `revision_id` of the FILE row, which is the sha256 of the text its facts are of (C-WATCH INV-26).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { unresolved, type IndexedFiles, type Resolver } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckerLinkOptions, TyLinkOptions } from './checker';
import { createEngine, type EngineDeps } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function put(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }),
  );
}

/** A link that answers nothing and calls `atOpen` once it is opened, after the walk. */
const linkOf =
  (
    id: string,
    extensions: readonly string[],
    atOpen: (options: CheckerLinkOptions) => Promise<void>,
  ) =>
  (options: CheckerLinkOptions): Resolver => ({
    id,
    precision: 'checker',
    capabilities: { extensions, kinds: ['call'], host: 'headless', maxConcurrentFiles: 1 },
    open: () => atOpen(options),
    fileChanged: async () => {},
    resolve: async (filePath, refs) => ({
      resolutions: refs.map((ref) => unresolved(ref, id, 'no-definition')),
      diagnostics: {
        resolverId: id,
        filePath,
        siteCount: refs.length,
        backend: 'ready',
        degraded: false,
        elapsedMs: 0,
        timedOutSites: 0,
      },
    }),
    status: () => ({ resolverId: id, state: 'ready', restarts: 0 }),
    close: async () => {},
  });

type Which = 'python' | 'typescript';
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
/** ty's own among them, when the link is ty's. */
type Given = CheckerLinkOptions & Partial<Pick<TyLinkOptions, 'surroundings'>>;
interface More {
  /** Names that are symlinks, and to what. */
  readonly links?: Readonly<Record<string, string>>;
  /** Called with the link's options once it is open and `disk` is on the disk. */
  readonly atOpen?: (options: Given, root: string) => Promise<void>;
  /** What the disk has from the moment the walk is done, before anything else is read. */
  readonly walked?: Readonly<Record<string, string>>;
  readonly outsideOfTy?: EngineDeps['outsideOfTy'];
}

/**
 * An index of `files` during which, once the walk is done, `disk` replaces what the disk has (null: deleted).
 * `texts`: what the link's `readText` gives for each path asked, `gone` where it rejects.
 */
async function indexed(
  which: Which,
  files: Readonly<Record<string, string>>,
  disk: Readonly<Record<string, string | null>>,
  asked: readonly string[],
  { atOpen: look, links = {}, outsideOfTy, walked = {} }: More = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-checker-text-'));
  roots.push(root);
  await put(root, files);
  await Promise.all(Object.entries(links).map(([at, to]) => symlink(to, join(root, at))));
  const texts: Record<string, string> = {};
  const lists: IndexedFiles[] = [];
  let kept: CheckerLinkOptions | undefined;
  const readOf = (options: CheckerLinkOptions, path: string): Promise<string> =>
    (options.readText ?? (() => Promise.resolve('not given')))(join(root, path)).catch(
      () => 'gone',
    );
  const atOpen = async (options: CheckerLinkOptions): Promise<void> => {
    kept = options;
    for (const [path, text] of Object.entries(disk))
      // oxlint-disable-next-line no-await-in-loop -- one change after the other
      await (text === null ? rm(join(root, path)) : put(root, { [path]: text }));
    // oxlint-disable-next-line no-await-in-loop -- one read after the other
    for (const path of asked) texts[path] = await readOf(options, path);
    if (options.indexed !== undefined) lists.push(options.indexed());
    await look?.(options, root);
  };
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    {
      memoryStore: memory,
      ...(outsideOfTy === undefined ? {} : { outsideOfTy }),
      locateTy: () => ({ kind: 'found', command: '/opt/ty' }),
      createTy: linkOf('ty', ['.py', '.pyi'], atOpen),
      locateTypescript: () => ({ kind: 'found', command: '/opt/typescript.js' }),
      createTsChecker: linkOf('ts-checker', ['.ts', '.tsx', '.mts', '.cts'], atOpen),
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const checker = (on: Which) => ({ checker: which === on ? ('fill' as const) : ('off' as const) });
  await engine.index(
    {
      config: { root, resolve: { python: checker('python'), typescript: checker('typescript') } },
      session,
      resumeFrom: null,
    },
    ({ phase }) => {
      if (phase === 'walked')
        for (const [path, text] of Object.entries(walked)) writeFileSync(join(root, path), text);
    },
    new AbortController().signal,
  );
  const { nodes } = await memory.readAll();
  const revisions = new Map(
    nodes.flatMap(({ data, type }) =>
      type === 'FILE' ? [[String(data?.['path']), data?.['revision_id']] as const] : [],
    ),
  );
  const [first] = asked;
  const after = kept === undefined || first === undefined ? undefined : await readOf(kept, first);
  return { after, listed: lists[0], revisions, texts };
}

const PYTHON = {
  'lib.py': 'def make() -> int: ...\n',
  'stub.pyi': 'x: int\n',
  'app.py': 'from lib import make\nmake()\n',
  '.gitignore': 'out.py\n',
  'out.py': 'y = 1\n',
};
const TYPESCRIPT = {
  'tsconfig.json': '{ "include": ["**/*"] }\n',
  'src/app.ts': "import { make } from './lib';\nmake().go();\n",
  'src/lib.ts': 'export const make = () => ({ go() {} });\n',
  'src/old.js': 'exports.a = 1;\n',
  'src/view.tsx': 'export const view = 1;\n',
  'src/m.mts': 'export const m = 1;\n',
  'src/c.cts': 'export const c = 1;\n',
  'src/j.jsx': 'export const j = 1;\n',
  'src/e.mjs': 'export const e = 1;\n',
  'src/r.cjs': 'exports.r = 1;\n',
  'glob.d.ts': 'declare const made: number;\n',
  'package.json': '{ "name": "w" }\n',
};

describe('the texts a checker is given (decision 770)', () => {
  it.each<readonly [Which, Readonly<Record<string, string>>, readonly string[]]>([
    ['python', PYTHON, ['lib.py', 'stub.pyi', 'app.py']],
    ['typescript', TYPESCRIPT, Object.keys(TYPESCRIPT)],
  ])(
    '%s: each file as the walk read it, though it was saved or deleted since',
    async (which, files, read) => {
      const [first = '', ...rest] = read;
      const disk = Object.fromEntries(rest.map((path) => [path, 'changed since\n']));
      const { revisions, texts } = await indexed(which, files, { ...disk, [first]: null }, read);
      expect(texts).toEqual(Object.fromEntries(read.map((path) => [path, files[path]])));
      // By default a declaration file is left out of the graph, and read for its ambient names alone.
      for (const path of read.filter((name) => !name.endsWith('.d.ts')))
        expect(revisions.get(path)).toBe(sha(texts[path] ?? ''));
    },
  );

  it.each<readonly [Which, Readonly<Record<string, string>>, string, string]>([
    ['python', PYTHON, 'out.py', 'new.py'],
    ['typescript', { ...TYPESCRIPT, '.gitignore': 'out.ts\n', 'out.ts': '' }, 'out.ts', 'new.ts'],
  ])(
    '%s: no text of a file the walk left out, nor of one made since',
    async (which, files, left, made) => {
      const { texts } = await indexed(which, files, { [made]: 'z = 1\n' }, [left, made]);
      expect(texts).toEqual({ [left]: 'gone', [made]: 'gone' });
    },
  );

  it('a tsconfig that another extends, read again after the walk: the text its FILE is of (C-WATCH decision 711)', async () => {
    const second = '{ "compilerOptions": { "strict": true } }\n';
    const { revisions, texts } = await indexed(
      'typescript',
      {
        'tsconfig.json': '{ "extends": "./base.json", "include": ["**/*"] }\n',
        'base.json': '{}\n',
        'app.ts': 'export const a = 1;\n',
      },
      {},
      ['base.json'],
      { walked: { 'base.json': second } },
    );
    expect(texts).toEqual({ 'base.json': second });
    expect(revisions.get('base.json')).toBe(sha(second));
  });

  it('the texts are let go once the run is over', async () => {
    const { after, texts } = await indexed('python', PYTHON, {}, ['lib.py']);
    expect([texts['lib.py'], after]).toEqual([PYTHON['lib.py'], 'gone']);
  });
});

describe('the files a TypeScript server is told of (decision 770)', () => {
  it('every folder with its names as the walk found them, a symlink among them, and every file it read', async () => {
    const { listed } = await indexed(
      'typescript',
      { ...TYPESCRIPT, '.gitignore': 'out/\n', 'out/built.ts': '' },
      { 'src/lib.ts': null, 'src/new.ts': '' },
      [],
      { links: { 'src/linked.ts': '../glob.d.ts' } },
    );
    const sorted = Object.fromEntries(
      Object.entries(listed?.directories ?? {}).map(([dir, names]) => [dir, names.toSorted()]),
    );
    // A folder the walk does not enter is a name in the one above it, with no list of its own.
    expect(sorted).toEqual({
      '.': ['.gitignore', 'glob.d.ts', 'out/', 'package.json', 'src/', 'tsconfig.json'],
      src: [
        'app.ts',
        'c.cts',
        'e.mjs',
        'j.jsx',
        'lib.ts',
        'linked.ts/',
        'm.mts',
        'old.js',
        'r.cjs',
        'view.tsx',
      ],
    });
    expect(listed?.paths.toSorted()).toEqual(
      expect.arrayContaining(Object.keys(TYPESCRIPT).toSorted()),
    );
    expect(listed?.paths).not.toContain('out/built.ts');
    expect(listed?.paths).not.toContain('src/new.ts');
  });
});

const FDS = '/proc/self/fdinfo';
/** How many files and folders this process watches. */
const watched = (): number =>
  readdirSync(FDS)
    .map((fd) => {
      try {
        return readFileSync(join(FDS, fd), 'utf8').split('inotify wd').length - 1;
      } catch {
        return 0; // closed meanwhile
      }
    })
    .reduce((sum, n) => sum + n, 0);

/** What `differs` says in an index of `PYTHON`: at the first look, and after `change`. */
async function looks(
  change: (root: string) => Promise<void>,
  outsideOfTy?: EngineDeps['outsideOfTy'],
) {
  const said: (string | undefined)[] = [];
  const watches: number[] = [];
  const atOpen = async (options: Given, root: string): Promise<void> => {
    const { surroundings } = options;
    if (surroundings === undefined) throw new Error('nobody looks');
    said.push(await surroundings.differs());
    if (existsSync(FDS)) watches.push(watched());
    await change(root);
    said.push(await surroundings.differs());
  };
  const before = existsSync(FDS) ? watched() : 0;
  await indexed('python', PYTHON, {}, [], {
    atOpen,
    ...(outsideOfTy === undefined ? {} : { outsideOfTy }),
  });
  const after = existsSync(FDS) ? watched() : 0;
  return { after, before, said, watches };
}

describe('what ty reads itself (decision 770)', () => {
  it('is compared with what the walk found, for the names its imports say; the watch ends with the run', async () => {
    const { after, before, said, watches } = await looks((root) => put(root, { 'lib.pyi': '' }));
    expect(said).toEqual([undefined, 'lib.pyi']);
    for (const during of watches) expect(during).toBeGreaterThan(before);
    expect(after).toBe(before);
  });

  it('a name no import says is nothing', async () => {
    const { said } = await looks((root) => put(root, { 'fresh.pyi': '' }));
    expect(said).toEqual([undefined, undefined]);
  });

  it("outside the workspace it is what the host's `outsideOfTy` names", async () => {
    const outside = await mkdtemp(join(tmpdir(), 'cpg-checker-outside-'));
    roots.push(outside);
    const user = join(outside, 'ty.toml');
    const { said } = await looks(
      () => put(outside, { 'ty.toml': '' }),
      async () => [user],
    );
    expect(said).toEqual([undefined, user]);
  });
});
