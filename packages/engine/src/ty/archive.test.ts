// Sprint 15D: the readers of a release archive by themselves (C-RESOLVE: one file is taken out, by its exact
// name; what the reader does not know is refused, never repaired). The archives are built by the tar and zip
// formats' own rules in ../../test/support/ty-release.
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { tarGz, zip } from '../../test/support/ty-release';
import { fileInArchive } from './archive';

const TAR = 'x86_64-unknown-linux-gnu.tar.gz';
const ZIP = 'x86_64-pc-windows-msvc.zip';
const name = 'ty-x86_64-unknown-linux-gnu/ty';
const body = Buffer.from('the program');

describe('fileInArchive: a tar', () => {
  it('a link of the name is not the file, which stands after it', async () => {
    const tar = tarGz([
      { name, type: '2', link: '/bin/sh' },
      { name, body },
    ]);
    expect(await fileInArchive(tar, TAR)).toEqual(body);
  });

  it('one that is cut off inside the file holds none', async () => {
    const whole = gunzipSync(tarGz([{ name, body }]));
    const cut = gzipSync(whole.subarray(0, 512 + body.length - 1));
    expect(await fileInArchive(cut, TAR)).toBeUndefined();
  });

  it('what stands after its end is not of it', async () => {
    const after = Buffer.concat([Buffer.alloc(1024), gunzipSync(tarGz([{ name, body }]))]);
    expect(await fileInArchive(gzipSync(after), TAR)).toBeUndefined();
  });
});

describe('fileInArchive: a zip', () => {
  it('bytes that are no zip hold no file', async () => {
    expect(await fileInArchive(Buffer.alloc(200, 1), ZIP)).toBeUndefined();
  });

  it('an entry before it may have an extra field and a comment', async () => {
    const entries = [
      { name: 'README', body, extra: 'more', comment: 'a comment' },
      { name: 'ty.exe', body },
    ];
    expect(await fileInArchive(zip(entries), ZIP)).toEqual(body);
  });

  it('the mark of its end may stand in the file too: the last one counts', async () => {
    const marked = Buffer.from(`a PK\u0005\u0006 ${'b'.repeat(30)}`);
    expect(await fileInArchive(zip([{ name: 'ty.exe', body: marked }], true), ZIP)).toEqual(marked);
  });
});
