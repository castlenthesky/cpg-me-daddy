// walkWorkspace on real tmp trees. A checked-in node_modules/ or dist/ fixture would be gitignored,
// so every tree is materialized at runtime. Expected values come from the BMO-79 acceptance list
// and the WalkStats contract in walker.ts.

import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { git, gitTree, pathWithGit, removeTrees } from '../../test/support/git-tree';
import { DEFAULT_EXCLUDES, NEVER_SOURCE } from './defaults';
import type { WalkOptions, WalkResult } from './walker';
import { walkWorkspace } from './walker';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string | Uint8Array>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-walker-'));
  roots.push(root);
  for (const [path, contents] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, contents);
  }
  return root;
}

const LANG: Readonly<Record<string, string>> = { '.ts': 'typescript', '.py': 'python' };
const languageOf = (path: string): string | undefined => LANG[path.slice(path.lastIndexOf('.'))];

const walk = (root: string, o: Partial<WalkOptions> = {}): Promise<WalkResult> =>
  walkWorkspace({ root, languageOf, ...o });
const paths = (r: Pick<WalkResult, 'files'>): string[] => r.files.map((f) => f.path);
const sha256 = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex');
const wp = (path: string): WorkspacePath => {
  if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
  return path;
};

describe('walkWorkspace', () => {
  it('prunes an excluded directory before descending into it', async () => {
    const root = await tree({
      'node_modules/pkg/index.js': '',
      'a/node_modules/x.js': '',
      'src/a.ts': '',
    });
    const r = await walk(root);
    expect(paths(r)).toEqual(['src/a.ts']);
    expect(r.directories.map((d) => d.path)).toEqual(['.', 'a', 'src']);
    // filesSeen counts nothing under node_modules: the walker never listed it.
    expect(r.stats).toMatchObject({ directoriesSkipped: 2, directoriesVisited: 3, filesSeen: 1 });
  });

  it('descends depth-first with entries sorted by UTF-16 code unit in each directory', async () => {
    const root = await tree({ 'b.py': '', 'a/z.ts': '', 'a.py': '', 'C.txt': '', 'a/b/y.ts': '' });
    const r = await walk(root);
    expect(paths(r)).toEqual(['C.txt', 'a/b/y.ts', 'a/z.ts', 'a.py', 'b.py']);
    expect(r.directories.map((d) => d.path)).toEqual(['.', 'a', 'a/b']);
  });

  // Loop 14 decision 665: the reader of outside-names.ts asks for some files of the workspace.
  it('reads the files that `only` names, asked of files alone, and counts the rest as excluded', async () => {
    const root = await tree({ 'a.ts': 'a', 'b/c.ts': 'c', 'b/d.py': 'd' });
    const asked: string[] = [];
    const read: string[] = [];
    const r = await walk(root, {
      only: (path) => {
        asked.push(path);
        return path.endsWith('.ts');
      },
      onFile: ({ path }) => {
        read.push(path);
        return Promise.resolve();
      },
    });
    expect(paths(r)).toEqual(['a.ts', 'b/c.ts']);
    expect(read).toEqual(['a.ts', 'b/c.ts']);
    expect(asked.toSorted()).toEqual(['a.ts', 'b/c.ts', 'b/d.py']);
    expect(r.stats).toMatchObject({ filesSeen: 3, filesExcluded: 1 });
  });

  it('`only` brings back no file that is excluded', async () => {
    const root = await tree({ 'a.ts': '', 'node_modules/m.ts': '' });
    expect(paths(await walk(root, { only: () => true }))).toEqual(['a.ts']);
  });

  it('NEVER_SOURCE is DEFAULT_EXCLUDES but for the folders and files that can hold source', () => {
    expect(DEFAULT_EXCLUDES).toEqual(expect.arrayContaining([...NEVER_SOURCE]));
    for (const glob of ['**/build/**', '**/*.d.ts', '**/*.test.ts', '**/__tests__/**']) {
      expect(DEFAULT_EXCLUDES).toContain(glob);
      expect(NEVER_SOURCE).not.toContain(glob);
    }
  });

  it('skips file and directory symlinks without following them', async () => {
    const root = await tree({ 'real/a.ts': '' });
    await symlink(join(root, 'real'), join(root, 'linked-dir'));
    await symlink(join(root, 'real', 'a.ts'), join(root, 'linked.ts'));
    const r = await walk(root);
    expect(paths(r)).toEqual(['real/a.ts']);
    expect(r.stats.symlinksSkipped).toBe(2);
  });

  it('admits a file at the size cap and skips one byte over it', async () => {
    const root = await tree({ 'at.txt': '1234', 'over.txt': '12345' });
    const r = await walk(root, { maxFileSizeBytes: 4 });
    expect(paths(r)).toEqual(['at.txt']);
    expect(r.stats.filesTooLarge).toBe(1);
  });

  it('skips files over the 2 MB default cap', async () => {
    const root = await tree({ 'big.txt': 'x'.repeat(2 * 1024 * 1024 + 1), 'ok.txt': 'x' });
    expect(paths(await walk(root))).toEqual(['ok.txt']);
  });

  it('emits every non-ignored file, with language null when no grammar claims it', async () => {
    const root = await tree({ 'a.ts': '', 'b.py': '', 'README.md': '' });
    const r = await walk(root);
    expect(r.files.map((f) => [f.path, f.language])).toEqual([
      ['README.md', null],
      ['a.ts', 'typescript'],
      ['b.py', 'python'],
    ]);
    expect(r.stats.filesUnsupported).toBe(1);
  });

  it('mints revision_id as the sha256 of the raw bytes, so CRLF and LF differ', async () => {
    const root = await tree({ 'crlf.txt': 'a\r\nb\r\n', 'empty.txt': '', 'lf.txt': 'a\nb\n' });
    const r = await walk(root);
    expect(r.files.map((f) => [f.path, f.revision_id, f.sizeBytes])).toEqual([
      ['crlf.txt', sha256('a\r\nb\r\n'), 6],
      ['empty.txt', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 0],
      ['lf.txt', sha256('a\nb\n'), 4],
    ]);
  });

  it('hashes bytes that are not valid UTF-8 as bytes, not as a decoded string', async () => {
    const bytes = Uint8Array.from([0xff, 0xfe, 0x00, 0xc3]);
    const r = await walk(await tree({ 'bin.dat': bytes }));
    // Decoding first would replace 0xff/0xfe/0xc3 with U+FFFD and hash different bytes.
    expect(r.files.map((f) => [f.revision_id, f.sizeBytes])).toEqual([[sha256(bytes), 4]]);
    expect(sha256(bytes)).not.toBe(sha256(Buffer.from(bytes).toString('utf8')));
  });

  // Root reads through any permission, so the unreadable file is only unreadable for a normal user.
  it.skipIf(process.getuid?.() === 0)(
    'counts an admitted but unreadable file as failed (I-20)',
    async () => {
      const root = await tree({ 'a.ts': '', 'locked.ts': 'x' });
      await chmod(join(root, 'locked.ts'), 0o000);
      const { files, stats } = await walk(root);
      await chmod(join(root, 'locked.ts'), 0o600);
      expect(files.map((f) => f.path)).toEqual(['a.ts']);
      expect(stats).toMatchObject({ filesSeen: 2, filesFailed: 1, filesExcluded: 0 });
    },
  );

  it('accounts for every file seen (I-20)', async () => {
    const root = await tree({
      'a.ts': '',
      'types.d.ts': '',
      'notes.md': '',
      'big.py': 'xxxxxxxx',
      'dist/out.js': '',
    });
    const { files, stats } = await walk(root, { maxFileSizeBytes: 4 });
    expect(paths({ files })).toEqual(['a.ts', 'notes.md']);
    expect(stats).toMatchObject({
      filesSeen: 4,
      filesExcluded: 1,
      filesTooLarge: 1,
      filesFailed: 0,
      filesUnsupported: 1,
      directoriesSkipped: 1,
    });
    expect(stats.filesSeen).toBe(
      files.length + stats.filesExcluded + stats.filesTooLarge + stats.filesFailed,
    );
  });

  it('honours include and exclude overrides in place of the defaults', async () => {
    const root = await tree({ 'a.ts': '', 'b.py': '', 'gen/c.ts': '', 'dist/d.ts': '' });
    const r = await walk(root, { include: ['**/*.ts'], exclude: ['/gen/'] });
    expect(paths(r)).toEqual(['a.ts', 'dist/d.ts']);
    expect(r.stats).toMatchObject({ filesExcluded: 1, directoriesSkipped: 1 });
  });

  it('gives every entry a WorkspacePath and its parent directory', async () => {
    const root = await tree({ 'top.ts': '', 'a/b/c.ts': '' });
    const r = await walk(root);
    expect(r.files.map((f) => [f.path, f.parent])).toEqual([
      ['a/b/c.ts', 'a/b'],
      ['top.ts', '.'],
    ]);
    expect(r.directories.map((d) => [d.path, d.parent])).toEqual([
      ['.', undefined],
      ['a', '.'],
      ['a/b', 'a'],
    ]);
  });
});

// U6a.3-2 (controller decision 100): the walker's one read is the engine's one read, so its bytes are
// handed on through `onFile` instead of being re-read. Written from WalkOptions.onFile's doc.
describe('walkWorkspace onFile: the byte hand-off', () => {
  const BIN = Uint8Array.from([0xef, 0xbb, 0xbf, 0xff, 0x0a]);

  it('hands every emitted file, with the bytes its revision_id hashes, once each and in walk order', async () => {
    const root = await tree({
      'b.py': 'b = 1\n',
      'a/z.ts': 'z',
      'C.dat': BIN,
      'big.py': '#'.repeat(11),
      'node_modules/x.js': 'x',
    });
    const seen: { readonly file: unknown; readonly bytes: Uint8Array }[] = [];
    const r = await walk(root, {
      maxFileSizeBytes: 10,
      onFile: async (file, bytes) => {
        seen.push({ file, bytes });
      },
    });
    expect(paths(r)).toEqual(['C.dat', 'a/z.ts', 'b.py']);
    expect(seen.map((s) => s.file)).toEqual(r.files);
    expect(seen.map((s) => [sha256(s.bytes), [...s.bytes]])).toEqual([
      [sha256(BIN), [...BIN]],
      [sha256('z'), [...Buffer.from('z')]],
      [sha256('b = 1\n'), [...Buffer.from('b = 1\n')]],
    ]);
  });

  it('awaits each call before the walk moves on to the next entry', async () => {
    const root = await tree({ 'a.py': 'a', 'b.py': 'b', 'c/d.py': 'd' });
    const log: string[] = [];
    await walk(root, {
      // round two (review 4): the walk's own per-file step is logged too, so a walker that walks
      // everything first and calls the hook afterwards (holding every file's bytes) fails
      languageOf: (path) => {
        log.push(`lang ${path}`);
        return languageOf(path);
      },
      onFile: async (file) => {
        log.push(`start ${file.path}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.push(`end ${file.path}`);
      },
    });
    expect(log).toEqual([
      'lang a.py',
      'start a.py',
      'end a.py',
      'lang b.py',
      'start b.py',
      'end b.py',
      'lang c/d.py',
      'start c/d.py',
      'end c/d.py',
    ]);
  });

  it('a rejection rejects the walk', async () => {
    const root = await tree({ 'a.py': 'a', 'b.py': 'b' });
    const calls: string[] = [];
    const walked = walk(root, {
      onFile: async (file) => {
        calls.push(file.path);
        if (file.path === 'a.py') throw new Error('hook failed on a.py');
      },
    });
    await expect(walked).rejects.toThrow('hook failed on a.py');
    expect(calls).toEqual(['a.py']);
  });

  // Root reads through any permission, so the unreadable file is only unreadable for a normal user.
  it.skipIf(process.getuid?.() === 0)('is not called for a file it could not read', async () => {
    const root = await tree({ 'a.py': 'a', 'locked.py': 'x' });
    await chmod(join(root, 'locked.py'), 0o000);
    const calls: string[] = [];
    const r = await walk(root, {
      onFile: async (file) => {
        calls.push(file.path);
      },
    });
    await chmod(join(root, 'locked.py'), 0o600);
    expect([calls, r.stats.filesFailed]).toEqual([['a.py'], 1]);
  });
});

// BMO-188 (controller decisions 348b, 348c): what the walk cannot read is listed, never dropped, and
// only a path confirmed gone counts as not there. Root reads through any permission, so these run
// only for a normal user; every chmod is undone in `finally`, before the tree is removed.
const AS_ROOT = process.getuid?.() === 0;
const denied = (syscall: string, path: string): string =>
  `EACCES: permission denied, ${syscall} '${path}'`;

describe('walkWorkspace and what it cannot read (BMO-188)', () => {
  it.skipIf(AS_ROOT)(
    'lists a locked directory and a locked file, in walk order, and counts them',
    async () => {
      const root = await tree({ 'a.py': 'a', 'a/locked/d.py': 'd', 'a/ok.py': 'o', 'b.py': 'b' });
      await chmod(join(root, 'a/locked'), 0o000);
      await chmod(join(root, 'a.py'), 0o000);
      try {
        const r = await walk(root);
        // Walk order: 'a' (a directory) before 'a.py'; in code units 'a.py' comes first.
        expect(r.unreadable).toEqual([
          { path: 'a/locked', entry: 'directory', reason: denied('scandir', 'a/locked') },
          { path: 'a.py', entry: 'file', reason: denied('open', 'a.py') },
        ]);
        expect(paths(r)).toEqual(['a/ok.py', 'b.py']);
        expect(r.directories).toEqual([
          { path: '.', parent: undefined },
          { path: 'a', parent: '.' },
          { path: 'a/locked', parent: 'a', unreadable: denied('scandir', 'a/locked') },
        ]);
        expect(r.stats).toMatchObject({
          directoriesVisited: 3,
          directoriesUnreadable: 1,
          filesSeen: 3,
          filesFailed: 1,
        });
      } finally {
        await chmod(join(root, 'a/locked'), 0o755);
        await chmod(join(root, 'a.py'), 0o644);
      }
    },
  );

  it.skipIf(AS_ROOT)(
    'a locked root is listed as unreadable and nothing under it is seen',
    async () => {
      const root = await tree({ 'a.py': 'a', 'src/b.py': 'b' });
      await chmod(root, 0o000);
      try {
        const r = await walk(root);
        expect([r.files, r.skippedDirectories]).toEqual([[], []]);
        expect(r.directories).toEqual([
          { path: '.', parent: undefined, unreadable: denied('scandir', '.') },
        ]);
        expect(r.unreadable).toEqual([
          { path: '.', entry: 'directory', reason: denied('scandir', '.') },
        ]);
        expect(r.stats).toMatchObject({
          directoriesVisited: 1,
          directoriesUnreadable: 1,
          filesSeen: 0,
        });
      } finally {
        await chmod(root, 0o755);
      }
    },
  );

  it('a root that does not exist is the root with nothing under it, not unreadable', async () => {
    const r = await walk(join(await tree({}), 'nope'));
    expect([r.files, r.directories, r.unreadable]).toEqual([
      [],
      [{ path: '.', parent: undefined }],
      [],
    ]);
    expect(r.stats).toMatchObject({
      directoriesVisited: 1,
      directoriesUnreadable: 0,
      filesSeen: 0,
    });
  });

  it('a file and a directory deleted mid-walk are gone: neither seen, failed nor listed', async () => {
    const root = await tree({ 'a.py': 'a', 'b/c.py': 'c', 'e.py': 'e' });
    const r = await walk(root, {
      onFile: async (file) => {
        if (file.path !== 'a.py') return;
        await rm(join(root, 'b'), { recursive: true });
        await rm(join(root, 'e.py'));
      },
    });
    expect(paths(r)).toEqual(['a.py']);
    expect(r.directories).toEqual([{ path: '.', parent: undefined }]);
    expect(r.unreadable).toEqual([]);
    expect(r.stats).toMatchObject({ directoriesVisited: 1, filesSeen: 1, filesFailed: 0 });
    expect(r.stats.filesSeen).toBe(
      r.files.length + r.stats.filesExcluded + r.stats.filesTooLarge + r.stats.filesFailed,
    );
  });

  it.skipIf(AS_ROOT)(
    'a locked .gitignore is listed once and the walk goes on without its rules',
    async () => {
      const root = await tree({ '.gitignore': 'ignored/\n', 'ignored/x.py': 'x', 'a.py': 'a' });
      await chmod(join(root, '.gitignore'), 0o000);
      try {
        const r = await walk(root);
        expect(r.unreadable).toEqual([
          { path: '.gitignore', entry: 'file', reason: denied('open', '.gitignore') },
        ]);
        expect(paths(r)).toEqual(['a.py', 'ignored/x.py']);
        expect([r.skippedDirectories, r.stats.filesFailed]).toEqual([[], 1]);
      } finally {
        await chmod(join(root, '.gitignore'), 0o644);
      }
    },
  );

  // Here .gitignore is not admitted, so only its rules read can name it: an excluded file is never read.
  it.skipIf(AS_ROOT)(
    'a locked .gitignore the walk does not admit is still listed by its rules read',
    async () => {
      const root = await tree({ 'pkg/.gitignore': 'gen/\n', 'pkg/gen/x.py': 'x', 'a.py': 'a' });
      await chmod(join(root, 'pkg/.gitignore'), 0o000);
      try {
        const r = await walk(root, { include: ['**/*.py'] });
        expect(r.unreadable).toEqual([
          { path: 'pkg/.gitignore', entry: 'file', reason: denied('open', 'pkg/.gitignore') },
        ]);
        expect(paths(r)).toEqual(['a.py', 'pkg/gen/x.py']);
        expect(r.stats).toMatchObject({ filesSeen: 3, filesExcluded: 1, filesFailed: 0 });
      } finally {
        await chmod(join(root, 'pkg/.gitignore'), 0o644);
      }
    },
  );
});

describe('walkWorkspace and .gitignore', () => {
  it('prunes what the root and nested .gitignore files ignore, and reports what it pruned', async () => {
    const root = await tree({
      '.gitignore': 'secret/\n*.log\n',
      'secret/a.ts': '',
      'x.log': '',
      'pkg/.gitignore': 'gen/\n!keep.log\n',
      'pkg/gen/b.ts': '',
      'pkg/keep.log': '',
      'gen/c.ts': '',
      'node_modules/m.js': '',
    });
    const r = await walk(root);
    expect(paths(r)).toEqual(['.gitignore', 'gen/c.ts', 'pkg/.gitignore', 'pkg/keep.log']);
    expect(r.skippedDirectories).toEqual(['node_modules', 'pkg/gen', 'secret']);
    expect(r.stats).toMatchObject({ directoriesSkipped: 3, filesExcluded: 1 });
  });

  it('does not let `include` bring back a gitignored file', async () => {
    const root = await tree({ '.gitignore': 'a.ts\n', 'a.ts': '', 'b.ts': '' });
    expect(paths(await walk(root, { include: ['**/*.ts'] }))).toEqual(['b.ts']);
  });

  it('does not follow a symlinked .gitignore, as git does not', async () => {
    const root = await tree({ rules: 'a.ts\n', 'a.ts': '' });
    await symlink(join(root, 'rules'), join(root, '.gitignore'));
    expect(paths(await walk(root))).toEqual(['a.ts', 'rules']);
  });
});

// Loop 14 decision 670: a tracked file is never ignored.
describe('walkWorkspace and what git tracks', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await removeTrees();
  });

  it("zod's shape: the tracked package.json is walked, the built ones are not", async () => {
    const root = await gitTree(
      {
        '.gitignore': '**/package.json\n',
        'z/package.json': '{"name":"z"}',
        'z/v4/package.json': '{"name":"built"}',
        'z/a.ts': '',
      },
      ['.gitignore', 'z/package.json', 'z/a.ts'],
    );
    const r = await walk(root);
    expect(paths(r)).toEqual(['.gitignore', 'z/a.ts', 'z/package.json']);
    expect(r.trackedIgnored).toEqual({ paths: ['z/package.json'] });
    expect(r.stats).toMatchObject({ filesSeen: 4, filesExcluded: 1 });
  });

  it('enters an ignored directory for a tracked file, and prunes the rest of it', async () => {
    const root = await gitTree(
      {
        '.gitignore': 'gen/\n',
        'gen/kept/a.ts': '',
        'gen/kept/b.ts': '',
        'gen/more/c.ts': '',
        'gen/d.ts': '',
      },
      ['gen/kept/a.ts'],
    );
    const r = await walk(root);
    expect(paths(r)).toEqual(['.gitignore', 'gen/kept/a.ts']);
    expect(r.directories.map(({ path }) => path)).toEqual(['.', 'gen', 'gen/kept']);
    expect(r.skippedDirectories).toEqual(['.git', 'gen/more']);
    // What a watch asks after the walk.
    expect(r.gitignore.ignores(wp('gen/kept/a.ts'), false)).toBe(false);
    expect(r.gitignore.ignores(wp('gen/d.ts'), false)).toBe(true);
  });

  it('the default excludes, a given `exclude` and `include` still apply to a tracked file', async () => {
    const root = await gitTree(
      { '.gitignore': '*\n', 'node_modules/m.ts': '', 'a.ts': '', 'b.ts': '', 'c.py': '' },
      ['node_modules/m.ts', 'a.ts', 'b.ts', 'c.py'],
    );
    expect(paths(await walk(root))).toEqual(['a.ts', 'b.ts', 'c.py']);
    expect(paths(await walk(root, { include: ['**/*.ts'], exclude: ['**/b.ts'] }))).toEqual([
      'a.ts',
      'node_modules/m.ts',
    ]);
  });

  it('walks exactly the files git calls tracked or not ignored', async () => {
    const files = {
      '.gitignore': '*.log\n!important.log\nbuild/\n/only\ndocs/**/draft\n',
      'pkg/.gitignore': '!build/\nlocal/\n',
      'a.log': '',
      'important.log': '',
      'build/o.js': '',
      'build/sub/p.js': '',
      'pkg/build/o.js': '',
      'pkg/build/x.log': '',
      'pkg/local/f': '',
      'pkg/local/g/h': '',
      'docs/a/draft': '',
      'docs/a/final': '',
      only: '',
      'src/only': '',
    };
    const tracked = ['a.log', 'build/sub/p.js', 'pkg/local/g/h', 'only', 'src/only'];
    const root = await gitTree(files, tracked);
    // `-c` tracked, `-o` not tracked, of these only what no .gitignore ignores.
    const theirs = git(root, 'ls-files', '-c', '-o', '-z', '--exclude-per-directory=.gitignore')
      .split('\0')
      .filter(Boolean);
    expect(theirs).toContain('build/sub/p.js');
    expect(theirs).not.toContain('build/o.js');
    const r = await walk(root, { exclude: ['.git/'] });
    expect(paths(r).toSorted()).toEqual(theirs.toSorted());
  });

  it('git that fails: the patterns decide alone, and the result says why', async () => {
    const root = await gitTree({ '.gitignore': '*.log\n', 'a.log': '', 'b.ts': '' }, ['a.log']);
    vi.stubEnv('PATH', await pathWithGit('echo "fatal: boom" >&2; exit 128'));
    const r = await walk(root);
    expect(paths(r)).toEqual(['.gitignore', 'b.ts']);
    expect(r.trackedIgnored).toEqual({
      paths: [],
      failure: expect.stringContaining('fatal: boom'),
    });
  });

  it("takes an earlier walk's answer, and does not ask again", async () => {
    const root = await gitTree({ '.gitignore': '*.log\n', 'a.log': '', 'b.log': '' }, ['a.log']);
    const trackedIgnored = { paths: ['b.log'] };
    const r = await walk(root, { trackedIgnored });
    expect(paths(r)).toEqual(['.gitignore', 'b.log']);
    expect(r.trackedIgnored).toEqual(trackedIgnored);
  });
});

describe('walkWorkspace and tests', () => {
  const testPaths = [
    'tests/helper.py',
    'pkg/test/a.ts',
    'src/__tests__/a.ts',
    'src/__mocks__/b.ts',
    'src/__snapshots__/a.snap',
    'e2e/login.ts',
    'src/a.test.ts',
    'src/a.spec.tsx',
    'src/a.test.js',
    'src/a.spec.jsx',
    'src/a.test.mjs',
    'src/a.spec.cjs',
    'src/a.test.mts',
    'src/a.spec.cts',
    'src/a.test-d.ts',
    'app/test_models.py',
    'app/models_test.py',
    'app/conftest.py',
    // BMO-223: a file under a directory whose name ends in "-tests" is excluded by the walk.
    'host-tests/webgl.ts',
    'apps/vscode/host-tests/spikes/samples.ts',
    'packages/a/integration-tests/deep/x.ts',
    'e2e-tests/login.ts',
    '-tests/a.ts',
    // BMO-223: a spike file is excluded wherever it is, in every language (**/*.spike.*).
    'src/a.spike.ts',
    'src/a.spike.tsx',
    'b.spike.mjs',
    'lib/c.spike.js',
    'lib/c.spike.jsx',
    'lib/c.spike.cjs',
    'lib/c.spike.mts',
    'lib/c.spike.cts',
    'deep/x/y.render.spike.ts',
    'src/a.spike.py',
    'src/a.spike.json',
    'docs/a.spike.md',
    // Loop 13 decisions 636 and 637: a C# test project's folder, named after what it tests, in any case.
    'src/Acme.Data.Tests/A.cs',
    'Acme.Test/A.cs',
    'src/Acme.UnitTests/deep/A.cs',
    'Acme.IntegrationTests/A.cs',
    'Acme.FunctionalTests/A.cs',
    'src/xunit.v3.core.tests/A.cs',
    'lower.test/A.cs',
    'lower.unittests/A.cs',
    'lower.integrationTests/A.cs',
    'lower.functionaltests/A.cs',
    'LOUD.TESTS/A.cs',
  ];
  // Names that only resemble a test's.
  const productPaths = [
    'src/contest.py',
    'src/latest.ts',
    'src/openapi.spec.json',
    'src/protest/a.ts',
    'src/spec/a.ts',
    'src/test.ts',
    'src/testing/render.ts',
    'src/testing_utils.py',
    'src/Button.stories.tsx',
    // BMO-223: names that only resemble a *-tests directory stay in.
    'tests-utils/a.ts',
    'src/contests/a.ts',
    'src/latests/a.ts',
    'src/my-tests.ts',
    'src/host-tests.ts',
    'src/host-tests',
    'src/tests-host/a.ts',
    // BMO-223: names that only resemble a spike file stay in.
    'src/spike.ts',
    'src/a-spike.ts',
    'src/a.spikes.ts',
    'src/spikes/a.ts',
    // BMO-223: existing product paths and fixtures stay walked.
    'src/fixtures/a.ts',
    'fixtures/ladder/x.py',
    'src/index.ts',
    'src/keep.ts',
    // Names that only resemble a C# test project's: no dot before the word, or more after it.
    'Testing.Core/A.cs',
    'Contest/A.cs',
    'Acme.Contest/A.cs',
    'tests.helpers/A.cs',
    'Acme.Tests.Helpers/A.cs',
    'Acme.Testing/A.cs',
    'AcmeTests/A.cs',
    'UnitTests/A.cs',
    'src/Acme.Tests.cs',
    'src/Data.Tests',
    // Nothing is named before the dot: a hidden folder.
    'examples/.test/a.ts',
  ];
  const spec = Object.fromEntries([...testPaths, ...productPaths].map((path) => [path, '']));

  it('leaves common test files and directories out by default', async () => {
    const root = await tree(spec);
    expect(paths(await walk(root)).toSorted()).toEqual(productPaths.toSorted());
  });

  it('keeps them when a given `exclude` replaces the defaults', async () => {
    const root = await tree(spec);
    expect(paths(await walk(root, { exclude: [] })).toSorted()).toEqual(
      [...testPaths, ...productPaths].toSorted(),
    );
  });

  // BMO-223: a list handed straight to the walker is the whole list, new patterns included.
  it('walks host-tests and spike files when exclude is [] (BMO-223)', async () => {
    const root = await tree({
      'host-tests/a.ts': '',
      'src/a.spike.ts': '',
      'src/b.ts': '',
    });
    expect(paths(await walk(root, { exclude: [] })).toSorted()).toEqual([
      'host-tests/a.ts',
      'src/a.spike.ts',
      'src/b.ts',
    ]);
  });

  // BMO-91: a list handed straight to walkWorkspace is the whole list.
  it('walks test and host-tests files when exclude is [] (BMO-91)', async () => {
    const root = await tree({
      'src/a.test.ts': '',
      'host-tests/a.ts': '',
      'src/b.ts': '',
      '.cpg/state.json': '',
    });
    expect(paths(await walk(root, { exclude: [] })).toSorted()).toEqual([
      '.cpg/state.json',
      'host-tests/a.ts',
      'src/a.test.ts',
      'src/b.ts',
    ]);
  });

  // BMO-223: case-sensitive patterns: a name that differs only in case stays in (own tree, so no case-insensitive file system folds it into a lower-case sibling).
  it('keeps names that differ from the new patterns only in case (BMO-223)', async () => {
    const root = await tree({
      'Host-Tests/a.ts': '',
      'src/A.Spike.ts': '',
      'src/keep.ts': '',
    });
    expect(paths(await walk(root)).toSorted()).toEqual(
      ['Host-Tests/a.ts', 'src/A.Spike.ts', 'src/keep.ts'].toSorted(),
    );
  });

  // BMO-91: .cpg/ is a built-in exclude at any depth.
  it.each<[string, readonly string[]]>([
    ['.cpg/state.json', ['src/keep.ts']],
    ['.cpg/data/graph.ts', ['src/keep.ts']],
    ['pkg/.cpg/x.py', ['src/keep.ts']],
    ['src/.cpgrc', ['src/.cpgrc', 'src/keep.ts']],
    ['src/cpg/a.ts', ['src/cpg/a.ts', 'src/keep.ts']],
    ['src/x.cpg/a.ts', ['src/keep.ts', 'src/x.cpg/a.ts']],
  ])('.cpg/ default exclude: %s -> %j (BMO-91)', async (path, expected) => {
    const root = await tree({ [path]: '', 'src/keep.ts': '' });
    expect(paths(await walk(root)).toSorted()).toEqual(expected);
  });
});
