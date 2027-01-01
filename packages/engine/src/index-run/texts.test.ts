// Loop 15 decision 770 (sprint 15G): the texts an index keeps for its checkers. Expected values are the bytes each
// test hands in.
import { isWorkspacePath, WORKSPACE_ROOT, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { textsFor } from './texts';

const pathOf = (path: string): WorkspacePath => {
  if (!isWorkspacePath(path)) throw new Error(path);
  return path;
};
const PY = pathOf('a.py');
const TS = pathOf('src/b.d.ts');
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
type On = 'fill' | 'off';
const config = (python: On, typescript: On, root = '/ws') => ({
  root,
  resolve: { python: { checker: python }, typescript: { checker: typescript } },
});

describe('the texts kept for the checkers', () => {
  it('none is kept for a run without a checker', () => {
    expect(textsFor(config('off', 'off'))).toBeUndefined();
    expect(textsFor({ root: '/ws' })).toBeUndefined();
  });

  it.each<readonly [On, On, readonly string[]]>([
    ['fill', 'off', [PY]],
    ['off', 'fill', [TS]],
    ['fill', 'fill', [PY, TS]],
  ])('python %s, typescript %s: %j', (python, typescript, expected) => {
    const texts = textsFor(config(python, typescript));
    for (const path of [PY, TS, pathOf('notes.md')]) texts?.add(path, bytes('x'));
    expect(texts?.indexed().paths).toEqual(expected);
  });

  it('the first text stays, for the facts are of it, until the file is said to be read as another', async () => {
    const texts = textsFor(config('off', 'fill'));
    texts?.add(TS, bytes('first é'));
    texts?.add(TS, bytes('of the second walk, for ambient names'));
    expect(await texts?.readText('/ws/src/b.d.ts')).toBe('first é');
    texts?.replace(TS, bytes('again'));
    expect(await texts?.readText('/ws/src/b.d.ts')).toBe('again');
  });

  it('a file read again that is no checker’s is not kept', async () => {
    const texts = textsFor(config('fill', 'off'));
    texts?.replace(TS, bytes('again'));
    await expect(texts?.readText('/ws/src/b.d.ts')).rejects.toThrow('src/b.d.ts');
  });

  it.each(['/ws', '/ws/'])('a path is the root’s (%s) or nobody’s', async (root) => {
    const texts = textsFor(config('fill', 'off', root));
    texts?.add(PY, bytes('x = 1'));
    expect(await texts?.readText('/ws/a.py')).toBe('x = 1');
    await expect(texts?.readText('/other/a.py')).rejects.toThrow('/other/a.py');
  });

  it('nothing is left once they are dropped', async () => {
    const texts = textsFor(config('fill', 'off'));
    texts?.add(PY, bytes('x = 1'));
    texts?.setWalk({ files: [], names: new Map([[WORKSPACE_ROOT, ['a.py']]]) });
    expect(texts?.indexed().directories).toEqual({ '.': ['a.py'] });
    texts?.drop();
    expect(texts?.indexed()).toEqual({ directories: {}, paths: [] });
    await expect(texts?.readText('/ws/a.py')).rejects.toThrow('a.py');
  });
});
