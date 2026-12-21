// discoverConfigFile over real directories (loop 13, sprint 13A). Expected values come from C-CLI's
// workspace_root and the function's doc comment: the nearest file at or above the directory, stopping at
// (and not above) a directory holding `.git`.

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverConfigFile } from './discover';

const FILE = 'cpg.config.yaml';
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** A fresh directory holding `paths`: one ending in `/` is a directory, any other an empty file. */
async function tree(...paths: readonly string[]): Promise<string> {
  const top = await mkdtemp(join(tmpdir(), 'cpg-discover-'));
  dirs.push(top);
  for (const path of paths) {
    const at = join(top, path);
    await mkdir(path.endsWith('/') ? at : dirname(at), { recursive: true });
    if (!path.endsWith('/')) await writeFile(at, '');
  }
  return top;
}

describe('discoverConfigFile', () => {
  it("is the directory's own file before an ancestor's", async () => {
    const top = await tree('.git/', FILE, `a/${FILE}`);
    expect(await discoverConfigFile(join(top, 'a'))).toBe(join(top, 'a', FILE));
  });

  it('climbs to the nearest ancestor that has one, the directory holding .git included', async () => {
    const top = await tree('.git/', FILE, 'a/b/');
    expect(await discoverConfigFile(join(top, 'a/b'))).toBe(join(top, FILE));
  });

  it.each(['repo/.git/', 'repo/.git'])('never looks above a directory holding %s', async (git) => {
    const top = await tree(FILE, git, 'repo/a/');
    expect(await discoverConfigFile(join(top, 'repo/a'))).toBeNull();
  });

  it('stops at a .git that is a dangling link: the entry is there', async () => {
    const top = await tree(FILE, 'repo/a/');
    await symlink(join(top, 'gone'), join(top, 'repo/.git'));
    expect(await discoverConfigFile(join(top, 'repo/a'))).toBeNull();
  });

  it('passes over a directory of that name, and takes a link to a file', async () => {
    const top = await tree('.git/', 'real.yaml', `a/${FILE}/`);
    await symlink(join(top, 'real.yaml'), join(top, FILE));
    expect(await discoverConfigFile(join(top, 'a'))).toBe(join(top, FILE));
  });

  it("is null at the file system's root when nothing is there", async () => {
    expect(await discoverConfigFile(parse(tmpdir()).root)).toBeNull();
  });
});
