// Loop 15 decision 770 (sprint 15G): a type checker's link has each file as the walk read it, whatever the disk
// says by the time the link asks. The links here are fakes built through EngineDeps; the real servers are
// engine-checker-race-real.test.ts's. What is expected is what the test wrote before the index, and the
// `revision_id` of the FILE row, which is the sha256 of the text its facts are of (C-WATCH INV-26).
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { unresolved, type IndexedFiles, type Resolver } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckerLinkOptions } from './checker';
import { createEngine } from './engine';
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

/**
 * An index of `files` during which, once the walk is done, `disk` replaces what the disk has (null: deleted).
 * `texts`: what the link's `readText` gives for each path asked, `gone` where it rejects.
 */
async function indexed(
  which: Which,
  files: Readonly<Record<string, string>>,
  disk: Readonly<Record<string, string | null>>,
  asked: readonly string[],
  links: Readonly<Record<string, string>> = {},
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
  };
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    {
      memoryStore: memory,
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
    () => {},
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
      for (const path of read)
        expect(revisions.get(path)).toBe(
          createHash('sha256')
            .update(texts[path] ?? '')
            .digest('hex'),
        );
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
      { 'src/linked.ts': '../glob.d.ts' },
    );
    const sorted = Object.fromEntries(
      Object.entries(listed?.directories ?? {}).map(([dir, names]) => [dir, names.toSorted()]),
    );
    // A folder the walk does not enter is a name in the one above it, with no list of its own.
    expect(sorted).toEqual({
      '.': ['.gitignore', 'glob.d.ts', 'out/', 'package.json', 'src/', 'tsconfig.json'],
      src: ['app.ts', 'lib.ts', 'linked.ts/', 'old.js'],
    });
    expect(listed?.paths.toSorted()).toEqual(
      expect.arrayContaining(Object.keys(TYPESCRIPT).toSorted()),
    );
    expect(listed?.paths).not.toContain('out/built.ts');
    expect(listed?.paths).not.toContain('src/new.ts');
  });
});
