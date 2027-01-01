// Loop 15 decision 770 (sprint 15G): the system refuses to watch a folder, as Linux does when its table is full.
// The folder's time of change is compared then: nothing that ty may have read goes unseen. Nor when a watcher
// that was made fails later.
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createTyInputs } from './ty-inputs';

type Listener = (event: string, name: string | null) => void;
/** The watchers made, when the system makes any. */
const system = vi.hoisted(() => ({
  isMaking: false,
  made: [] as { path: string; tell: Listener; fail: () => void; isClosed: boolean }[],
}));
vi.mock('node:fs', async (load) => ({
  ...(await load<typeof import('node:fs')>()),
  watch: (path: string, _options: unknown, tell: Listener) => {
    if (system.isMaking) {
      const watcher = new EventEmitter();
      const entry = {
        path,
        tell,
        fail: () => void watcher.emit('error', new Error('EPERM')),
        isClosed: false,
      };
      system.made.push(entry);
      return Object.assign(watcher, {
        close() {
          entry.isClosed = true;
        },
      });
    }
    throw Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), {
      code: 'ENOSPC',
    });
  },
}));

const roots: string[] = [];
afterEach(() => {
  system.isMaking = false;
  system.made.length = 0;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('a stub that came and went is a movement, once; what stays is found by the next look', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cpg-ty-unwatched-'));
  roots.push(root);
  mkdirSync(join(root, 'pkg'));
  writeFileSync(join(root, 'pkg/lib.py'), '');
  const inputs = createTyInputs({
    root,
    directories: { '.': ['pkg/'], pkg: ['lib.py'] },
    revisions: new Map(),
    names: new Set(['pkg', 'lib']),
    outside: [],
  });
  expect(await inputs.differs()).toBeUndefined();
  expect(await inputs.moved()).toBe(false);
  writeFileSync(join(root, 'pkg/lib.pyi'), '');
  unlinkSync(join(root, 'pkg/lib.pyi'));
  expect([await inputs.moved(), await inputs.moved()]).toEqual([true, false]);
  writeFileSync(join(root, 'pkg/lib.pyi'), '');
  expect(await inputs.differs()).toBe('pkg/lib.pyi');
  expect(() => {
    inputs.close();
  }).not.toThrow();
});

it("the folder of the user's ty.toml: what else comes and goes there is nothing, another text is", async () => {
  const [root, home] = ['ws', 'home'].map((name) => {
    const path = mkdtempSync(join(tmpdir(), `cpg-ty-unwatched-${name}-`));
    roots.push(path);
    return path;
  });
  if (root === undefined || home === undefined) throw new Error('no folders');
  const user = join(home, 'ty.toml');
  const packages = join(home, 'site-packages');
  writeFileSync(user, 'a = 1\n');
  mkdirSync(packages);
  const inputs = createTyInputs({
    root,
    directories: { '.': [] },
    revisions: new Map(),
    names: new Set(['lib']),
    outside: [user, packages],
  });
  expect(await inputs.differs()).toBeUndefined();
  writeFileSync(join(home, '.history'), '');
  expect(await inputs.moved()).toBe(false);
  mkdirSync(join(packages, 'two'));
  rmSync(join(packages, 'two'), { recursive: true });
  expect(await inputs.moved()).toBe(true);
  writeFileSync(user, 'a = 2\n');
  expect(await inputs.moved()).toBe(true);
});

it('a watcher that fails is a movement, and the next look watches its folder again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cpg-ty-unwatched-'));
  roots.push(root);
  writeFileSync(join(root, 'lib.py'), '');
  system.isMaking = true;
  const inputs = createTyInputs({
    root,
    directories: { '.': ['lib.py'] },
    revisions: new Map(),
    names: new Set(['lib']),
    outside: [],
  });
  expect(await inputs.differs()).toBeUndefined();
  expect(await inputs.moved()).toBe(false);
  system.made[0]?.fail();
  expect([await inputs.moved(), await inputs.moved()]).toEqual([true, false]);
  expect(await inputs.differs()).toBeUndefined();
  expect(system.made.map(({ path, isClosed }) => [path, isClosed])).toEqual([
    [root, true],
    [root, false],
  ]);
  system.made[1]?.tell('rename', 'lib.pyi');
  expect(await inputs.moved()).toBe(true);
  inputs.close();
  expect(system.made.every(({ isClosed }) => isClosed)).toBe(true);
});
