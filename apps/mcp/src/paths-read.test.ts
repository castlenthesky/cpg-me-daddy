// readDisk's step 4 when the read itself fails after realpath and stat succeeded (U10.1 part 1b.2,
// paths.ts doc): ENOENT, the file gone between stat and read, is `missing`; any other error is
// `unreadable`. That race cannot be staged on a real disk, so only readFile is replaced here: realpath
// and stat stay real, on real files. Added after sabotage (paths.ts mutant 12 survived without it).

import type * as Fs from 'node:fs/promises';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readDisk } from './paths';

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof Fs>();
  return { ...real, readFile: vi.fn<typeof real.readFile>(real.readFile) };
});

const coded = (code: string): Error => Object.assign(new Error(code), { code });

describe('readDisk when the read fails', () => {
  let top = '';

  beforeAll(async () => {
    top = await mkdtemp(join(tmpdir(), 'cpg-mcp-paths-read-'));
    await writeFile(join(top, 'a.py'), 'x = 1\n');
  });

  afterAll(async () => {
    await rm(top, { recursive: true, force: true });
  });

  it('reads the real file when nothing fails', async () => {
    expect(await readDisk(top, 'a.py')).toStrictEqual({
      kind: 'file',
      sha256: createHash('sha256').update('x = 1\n').digest('hex'),
    });
  });

  it('is missing when the file is gone by the time it is read (ENOENT)', async () => {
    vi.mocked(readFile).mockRejectedValueOnce(coded('ENOENT'));
    expect(await readDisk(top, 'a.py')).toStrictEqual({ kind: 'missing' });
  });

  it.each([['EACCES'], ['EIO'], ['ENOTDIR']])(
    'is unreadable when the read fails with %s',
    async (code) => {
      vi.mocked(readFile).mockRejectedValueOnce(coded(code));
      expect(await readDisk(top, 'a.py')).toStrictEqual({ kind: 'unreadable' });
    },
  );

  it('is unreadable when the read rejects with something that is not an error', async () => {
    vi.mocked(readFile).mockRejectedValueOnce('boom');
    expect(await readDisk(top, 'a.py')).toStrictEqual({ kind: 'unreadable' });
    vi.mocked(readFile).mockRejectedValueOnce(null);
    expect(await readDisk(top, 'a.py')).toStrictEqual({ kind: 'unreadable' });
  });
});
