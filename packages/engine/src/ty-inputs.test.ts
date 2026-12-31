// Loop 15 decisions 770 and C2 point 2 (sprint 15G): what may cost ty its turn is a name that an import of the
// workspace can reach, or a configuration file whose content changed. Nothing else is. On real folders: the
// expected answers follow from what each test does to them, never from running the code.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTyInputs, type TyInputs } from './ty-inputs';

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

describe('what is not as the walk found it', () => {
  it.each<readonly [string, (root: string) => void, string | undefined]>([
    ['nothing changed', () => {}, undefined],
    ['a stub beside an imported module', (r) => writeFileSync(join(r, 'lib.pyi'), ''), 'lib.pyi'],
    ['a folder over an imported module', (r) => mkdirSync(join(r, 'lib')), 'lib/'],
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
    mkdirSync(join(packages, 'two'));
    expect(await inputs.differs()).toBe(packages);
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
      'so many at once that the system drops some names: it may have',
      (r) => {
        for (let i = 0; i < 9000; i += 1) touch(join(r, `t${String(i)}.tmp`));
      },
      true,
    ],
  ])('%s', async (_, change, expected) => {
    const { inputs, root } = await lookedAt();
    change(root);
    expect(await inputs.moved()).toBe(expected);
    // Each call speaks of the time since the last.
    expect(await inputs.moved()).toBe(false);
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

  it('close ends the watch, twice as once', async () => {
    const { inputs } = await lookedAt();
    inputs.close();
    expect(() => inputs.close()).not.toThrow();
  });
});
