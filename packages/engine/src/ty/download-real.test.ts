// Sprint 15D (loop 15 decision 696): the one test that reaches the internet. It holds the pins against the
// release's own sha256.sum and against each of its eight archives, then lets the finder download, check and run the build for this machine. It runs
// only with CPG_TY_DOWNLOAD_TEST=1, which one Linux job of CI sets (tools/ci-workflows.test.mjs).
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { TY_VERSION } from '@cpg/resolve';
import { describe, expect, it, onTestFinished } from 'vitest';
import { sha256 } from '../../test/support/ty-release';
import { fileInArchive } from './archive';
import { tyFinder } from './find';
import { TY_PINS, TY_RELEASES } from './release';

const TIMEOUT = 600_000;

describe.skipIf(process.env['CPG_TY_DOWNLOAD_TEST'] !== '1')(
  'the real release (CPG_TY_DOWNLOAD_TEST=1)',
  () => {
    it(
      'its own sha256.sum has each archive we pin, with our sum, and each holds the program we pin',
      { timeout: TIMEOUT },
      async () => {
        const answer = await fetch(`${TY_RELEASES}/${TY_VERSION}/sha256.sum`);
        expect(answer.status).toBe(200);
        const theirs = new Map(
          (await answer.text())
            .trim()
            .split('\n')
            .map((line) => line.split(/\s+\*?/))
            .map(([sum, name]) => [name, sum]),
        );
        const builds = Object.values(TY_PINS[TY_VERSION]).filter((build) => build !== undefined);
        expect(builds).toHaveLength(8);
        for (const { name, bytes, sha256: ours, program } of builds) {
          expect([name, theirs.get(`ty-${name}`)]).toEqual([name, ours]);
          // oxlint-disable-next-line no-await-in-loop -- 18 MB each: one at a time
          const got = await fetch(`${TY_RELEASES}/${TY_VERSION}/ty-${name}`);
          // oxlint-disable-next-line no-await-in-loop -- the same
          const archive = Buffer.from(await got.arrayBuffer());
          // oxlint-disable-next-line no-await-in-loop -- the same
          const ty = await fileInArchive(archive, name);
          expect([name, archive.length, sha256(archive), sha256(ty ?? Buffer.alloc(0))]).toEqual([
            name,
            bytes,
            ours,
            program,
          ]);
        }
      },
    );

    it(
      'is downloaded once, is the pinned program, and runs here',
      { timeout: TIMEOUT },
      async () => {
        const cache = await mkdtemp(join(tmpdir(), 'cpg ty real-'));
        onTestFinished(() => rm(cache, { recursive: true, force: true }));
        const { HTTPS_PROXY, https_proxy, NO_PROXY, no_proxy } = process.env;
        const env = { XDG_CACHE_HOME: cache, HTTPS_PROXY, https_proxy, NO_PROXY, no_proxy };
        const said: string[] = [];
        const ask = { signal: new AbortController().signal, download: true };
        const find = () => tyFinder({ env, say: (line) => said.push(line) })(ask);
        const found = await find();
        expect(found).toMatchObject({ kind: 'found', how: `ty ${TY_VERSION}, downloaded by cpg` });
        if (found.kind !== 'found') return;
        // CI's Linux and a developer's: a build for another C library would run here all the same.
        const target = basename(dirname(found.command));
        const libc = process.platform === 'linux' ? '-gnu' : '';
        expect(target).toBe(`${process.platform}-${process.arch}${libc}`);
        expect(sha256(await readFile(found.command))).toBe(TY_PINS[TY_VERSION][target]?.program);
        const version = execFileSync(found.command, ['--version'], { encoding: 'utf8' });
        expect(version).toMatch(new RegExp(`^ty ${TY_VERSION.replaceAll('.', '\\.')}\\b`));
        expect(await find()).toEqual(found);
        expect(said).toHaveLength(1);
      },
    );
  },
);
