// Loop 15 decisions 770 and C2 point 2 (sprint 15G): what may cost ty its turn is a name that an import of the
// workspace can reach, or a configuration file whose content changed. Nothing else is. On real folders: the
// expected answers follow from what each test does to them, never from running the code.
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTyInputs, outsideOfTy, type TyInputs } from './ty-inputs';

const roots: string[] = [];
const made: TyInputs[] = [];
afterEach(() => {
  for (const inputs of made.splice(0)) inputs.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PYPROJECT = '[project]\nrequires-python = ">=3.12"\n';
const TREE = {
  'app.py': 'from lib import make\nfrom pkg.sub import go\n',
  'lib.py': '',
  'pkg/__init__.py': '',
  'pkg/sub.py': '',
  'pyproject.toml': PYPROJECT,
};
const DIRECTORIES = {
  '.': ['app.py', 'lib.py', 'pkg/', 'pyproject.toml'],
  pkg: ['__init__.py', 'sub.py'],
};
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

function folder(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-ty-inputs-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** The inputs of `TREE` as the walk found it, over the disk as `since` left it, watched from its first look. */
async function lookedAt(
  since: (root: string) => void = () => {},
  outside: readonly string[] = [],
): Promise<{ inputs: TyInputs; first: string | undefined; root: string }> {
  const root = folder(TREE);
  since(root);
  const inputs = createTyInputs({
    root,
    directories: DIRECTORIES,
    revisions: new Map([['pyproject.toml', sha(PYPROJECT)]]),
    names: new Set(['lib', 'make', 'pkg', 'sub', 'go']),
    outside,
  });
  made.push(inputs);
  return { root, inputs, first: await inputs.differs() };
}

const touch = (path: string): void => {
  writeFileSync(path, '');
  unlinkSync(path);
};

/** The other text comes under another name, which then takes the file's place: no moment without the file. */
const replace = (path: string, text: string): void => {
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
};

/** How many events Linux keeps for a process that does not read them; it drops the rest. 0: no such limit here. */
const LIMIT = '/proc/sys/fs/inotify/max_queued_events';
const QUEUED = existsSync(LIMIT) ? Number(readFileSync(LIMIT, 'utf8')) : 0;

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

describe('what is not as the walk found it', () => {
  it.each<readonly [string, (root: string) => void, string | undefined]>([
    ['nothing changed', () => {}, undefined],
    ['a stub beside an imported module', (r) => writeFileSync(join(r, 'lib.pyi'), ''), 'lib.pyi'],
    ['a folder over an imported module', (r) => mkdirSync(join(r, 'lib')), 'lib/'],
    [
      'an imported package that is gone',
      (r) => rmSync(join(r, 'pkg'), { recursive: true }),
      'pkg/',
    ],
    ['the stubs of an imported package', (r) => mkdirSync(join(r, 'lib-stubs')), 'lib-stubs/'],
    [
      'the builtins of the project, which every file sees',
      (r) => writeFileSync(join(r, '__builtins__.pyi'), ''),
      '__builtins__.pyi',
    ],
    [
      'the stub of a package',
      (r) => writeFileSync(join(r, 'pkg/__init__.pyi'), ''),
      'pkg/__init__.pyi',
    ],
    [
      // As the walk spells what is no regular file.
      'a stub that is a symlink',
      (r) => symlinkSync(join(r, 'app.py'), join(r, 'lib.pyi')),
      'lib.pyi/',
    ],
    ['an imported module gone', (r) => unlinkSync(join(r, 'pkg/sub.py')), 'pkg/sub.py'],
    [
      'a package that lost its __init__.py',
      (r) => unlinkSync(join(r, 'pkg/__init__.py')),
      'pkg/__init__.py',
    ],
    ['ty.toml created', (r) => writeFileSync(join(r, 'ty.toml'), ''), 'ty.toml'],
    [
      'pyproject.toml with another text',
      (r) => writeFileSync(join(r, 'pyproject.toml'), 'x = 1\n'),
      'pyproject.toml',
    ],
    ['pyproject.toml gone', (r) => unlinkSync(join(r, 'pyproject.toml')), 'pyproject.toml'],
    [
      'pyproject.toml written again, the same text',
      (r) => writeFileSync(join(r, 'pyproject.toml'), PYPROJECT),
      undefined,
    ],
    [
      'an imported module with another text: ty is given that',
      (r) => writeFileSync(join(r, 'lib.py'), 'x = 1\n'),
      undefined,
    ],
    ['a module that no import names', (r) => writeFileSync(join(r, 'fresh.py'), ''), undefined],
    [
      'a file that is no module, with an imported name',
      (r) => writeFileSync(join(r, 'lib.txt'), ''),
      undefined,
    ],
    [
      "an editor's files",
      (r) => {
        for (const name of ['.lib.py.swp', 'lib.py~', 'lib.py.tmp.1234', '4913', '#lib.py#'])
          writeFileSync(join(r, name), '');
      },
      undefined,
    ],
  ])('%s', async (_, since, expected) => {
    expect((await lookedAt(since)).first).toBe(expected);
  });

  it('later looks see what changed since the first', async () => {
    const { inputs, root } = await lookedAt();
    writeFileSync(join(root, 'lib.pyi'), '');
    expect(await inputs.differs()).toBe('lib.pyi');
    unlinkSync(join(root, 'lib.pyi'));
    expect(await inputs.differs()).toBeUndefined();
  });

  it("outside the workspace it is what the first look found: the user's ty.toml, and the installed packages", async () => {
    const other = folder({ 'ty.toml': 'a = 1\n', 'site-packages/one/__init__.py': '' });
    const user = join(other, 'ty.toml');
    const packages = join(other, 'site-packages');
    const { inputs, first } = await lookedAt(() => {}, [user, packages, join(other, 'none.toml')]);
    expect(first).toBeUndefined();
    writeFileSync(user, 'a = 1\n');
    expect(await inputs.differs()).toBeUndefined();
    writeFileSync(user, 'a = 2\n');
    expect(await inputs.differs()).toBe(user);
    writeFileSync(user, 'a = 1\n');
    writeFileSync(join(other, 'none.toml'), '');
    expect(await inputs.differs()).toBe(join(other, 'none.toml'));
    unlinkSync(join(other, 'none.toml'));
    mkdirSync(join(packages, 'two'));
    expect(await inputs.differs()).toBe(packages);
  });
});

describe('a configuration the walk listed and did not read: too large, a symlink, left out', () => {
  it('is what the first look found, and is said by its path in the workspace', async () => {
    const root = folder({ ...TREE, 'ty.toml': 'a = 1\n' });
    const inputs = createTyInputs({
      root,
      directories: { ...DIRECTORIES, '.': [...DIRECTORIES['.'], 'ty.toml'] },
      revisions: new Map([['pyproject.toml', sha(PYPROJECT)]]),
      names: new Set(['lib']),
      outside: [],
    });
    made.push(inputs);
    expect(await inputs.differs()).toBeUndefined();
    writeFileSync(join(root, 'ty.toml'), 'a = 2\n');
    expect(await inputs.differs()).toBe('ty.toml');
  });
});

describe('what came and went meanwhile', () => {
  it.each<readonly [string, (root: string) => void, boolean]>([
    ['nothing', () => {}, false],
    ['a stub beside an imported module', (r) => touch(join(r, 'lib.pyi')), true],
    [
      'a folder over an imported module',
      (r) => {
        mkdirSync(join(r, 'lib'));
        rmSync(join(r, 'lib'), { recursive: true });
      },
      true,
    ],
    [
      'an imported module, moved away and back',
      (r) => {
        renameSync(join(r, 'pkg/sub.py'), join(r, 'pkg/x'));
        renameSync(join(r, 'pkg/x'), join(r, 'pkg/sub.py'));
      },
      true,
    ],
    ['ty.toml', (r) => touch(join(r, 'ty.toml')), true],
    [
      'another text in pyproject.toml',
      (r) => {
        writeFileSync(join(r, 'pyproject.toml'), 'x = 1\n');
        writeFileSync(join(r, 'pyproject.toml'), PYPROJECT);
      },
      true,
    ],
    [
      'another text in an imported module: ty was given it',
      (r) => {
        writeFileSync(join(r, 'lib.py'), 'x = 1\n');
        writeFileSync(join(r, 'lib.py'), '');
      },
      false,
    ],
    ['a module that no import names', (r) => touch(join(r, 'fresh.py')), false],
    [
      "200 of an editor's or an agent's temporary files, in two folders",
      (r) => {
        for (let i = 0; i < 100; i += 1) {
          touch(join(r, `lib.py.tmp.${String(i)}`));
          touch(join(r, 'pkg', `.sub.py.${String(i)}.swp`));
        }
      },
      false,
    ],
    [
      'an imported module replaced in one step by another text: ty was given it',
      (r) => replace(join(r, 'lib.py'), 'x = 1\n'),
      false,
    ],
    [
      'an imported module deleted, and written again',
      (r) => {
        unlinkSync(join(r, 'lib.py'));
        writeFileSync(join(r, 'lib.py'), '');
      },
      true,
    ],
    ['an imported module deleted, and not back', (r) => unlinkSync(join(r, 'lib.py')), true],
    [
      // In turn: Linux tells of two changes of one file in a row as one.
      'two imported modules written in turn, in place',
      (r) => {
        for (let i = 0; i < 3; i += 1)
          for (const name of ['lib.py', 'pkg/sub.py'])
            writeFileSync(join(r, name), `x = ${String(i)}\n`);
      },
      false,
    ],
    ['a pyproject.toml below the root', (r) => touch(join(r, 'pkg/pyproject.toml')), false],
    ['the stubs of an imported package', (r) => touch(join(r, 'lib-stubs')), true],
    ['the builtins of the project', (r) => touch(join(r, '__builtins__.pyi')), true],
  ])('%s', async (_, change, expected) => {
    const { inputs, root } = await lookedAt();
    change(root);
    expect(await inputs.moved()).toBe(expected);
    // Each call speaks of the time since the last.
    expect(await inputs.moved()).toBe(false);
  });

  it.skipIf(QUEUED === 0 || QUEUED > 100_000)(
    'so many at once that the system drops some names: something may have',
    async () => {
      const { inputs, root } = await lookedAt();
      // Two events each: it comes, it goes.
      for (let i = 0; i < QUEUED / 2 + 500; i += 1) touch(join(root, `t${String(i)}.tmp`));
      expect(await inputs.moved()).toBe(true);
      expect(await inputs.moved()).toBe(false);
    },
  );

  it('a folder that was replaced, the same files in it: it is watched as the one before', async () => {
    const { inputs, root } = await lookedAt();
    renameSync(join(root, 'pkg'), join(root, 'old'));
    mkdirSync(join(root, 'pkg'));
    for (const name of DIRECTORIES.pkg) writeFileSync(join(root, 'pkg', name), '');
    expect(await inputs.moved()).toBe(true);
    expect(await inputs.differs()).toBeUndefined();
    touch(join(root, 'pkg/sub.pyi'));
    expect(await inputs.moved()).toBe(true);
  });

  it('a folder no import names, with an imported module in it, moved away and back', async () => {
    const root = folder({ 'src/deep/lib.py': '', 'docs/x.py': '' });
    const inputs = createTyInputs({
      root,
      directories: {
        '.': ['docs/', 'src/'],
        docs: ['x.py'],
        src: ['deep/'],
        'src/deep': ['lib.py'],
      },
      revisions: new Map(),
      names: new Set(['lib']),
      outside: [],
    });
    made.push(inputs);
    await inputs.differs();
    const thereAndBack = (path: string): void => {
      renameSync(join(root, path), join(root, 'away'));
      renameSync(join(root, 'away'), join(root, path));
    };
    thereAndBack('docs');
    expect(await inputs.moved()).toBe(false);
    thereAndBack('src');
    expect(await inputs.moved()).toBe(true);
  });

  it('a package that was installed and removed again', async () => {
    const packages = join(folder({ 'site-packages/one/__init__.py': '' }), 'site-packages');
    const { inputs } = await lookedAt(() => {}, [packages]);
    mkdirSync(join(packages, 'two'));
    rmSync(join(packages, 'two'), { recursive: true });
    expect(await inputs.moved()).toBe(true);
  });

  it('a change before the first look is no movement: the look itself judges it', async () => {
    const { first, inputs } = await lookedAt((root) => touch(join(root, 'lib.pyi')));
    expect([first, await inputs.moved()]).toEqual([undefined, false]);
  });

  it("the user's ty.toml, changed and back", async () => {
    const user = join(folder({ 'ty.toml': 'a = 1\n' }), 'ty.toml');
    const { inputs } = await lookedAt(() => {}, [user]);
    writeFileSync(user, 'a = 2\n');
    writeFileSync(user, 'a = 1\n');
    expect(await inputs.moved()).toBe(true);
  });

  it.skipIf(!existsSync(FDS))('close ends the watch, twice as once', async () => {
    const before = watched();
    const { inputs } = await lookedAt();
    expect(watched()).toBeGreaterThan(before);
    inputs.close();
    inputs.close();
    expect(watched()).toBe(before);
  });
});

describe('where ty reads outside the workspace', () => {
  const HOME = {
    'usr/bin/python3': '',
    'usr/lib/python3/dist-packages/one.py': '',
    'other/bin/python3': '',
    'other/lib/python3.9/site-packages/one.py': '',
    'active/lib/python3.12/site-packages/one.py': '',
    'conda/lib/python3.11/site-packages/one.py': '',
    'a/ws/.venv/lib/python3.13/site-packages/one.py': '',
  };
  it('its configuration above and the user’s, and the packages of every Python it may take', async () => {
    const home = folder(HOME);
    const at = (path: string): string => join(home, path);
    const found = await outsideOfTy(at('a/ws'), {
      CONDA_PREFIX: at('conda'),
      PATH: [at('nowhere'), at('usr/bin'), at('other/bin')].join(delimiter),
      VIRTUAL_ENV: at('active'),
      XDG_CONFIG_HOME: at('config'),
    });
    expect(found).toEqual(
      expect.arrayContaining([
        at('a/pyproject.toml'),
        at('a/ty.toml'),
        at('pyproject.toml'),
        at('ty.toml'),
        at('config/ty/ty.toml'),
        at('active/lib/python3.12/site-packages'),
        at('conda/lib/python3.11/site-packages'),
        at('a/ws/.venv/lib/python3.13/site-packages'),
        at('usr/lib/python3/dist-packages'),
      ]),
    );
    // The root's own are the walk's. The second python3 on PATH is never run.
    expect(found).not.toContain(at('a/ws/ty.toml'));
    expect(found).not.toContain(at('other/lib/python3.9/site-packages'));
  });

  it('without XDG_CONFIG_HOME the user’s is under ~/.config; with nothing set there is none', async () => {
    const home = folder({ 'ws/app.py': '' });
    const root = join(home, 'ws');
    expect(await outsideOfTy(root, { HOME: home })).toContain(join(home, '.config/ty/ty.toml'));
    const bare = await outsideOfTy(root, {});
    expect(bare).toContain(join(home, 'ty.toml'));
    expect(bare.filter((path) => path.includes('.config'))).toEqual([]);
  });
});
