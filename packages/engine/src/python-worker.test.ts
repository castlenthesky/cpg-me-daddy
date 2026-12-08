// BMO-191 (sprint PV1a; controller decision 348d Q1, Q3 and its test rule): WORKER_SOURCE in a real
// CPython, through createPythonValidator over nodeProcessHost. It runs for every release 3.11 to 3.15
// this machine has as python3.Y on PATH (CI: whatever the runner has), and is skipped for the rest.
// Expected values are CPython's own SyntaxError for each input (the S1 forms table and the PV1 oracle
// run, reports/PV1-checkpoint.md), with the column rule of WORKER_SOURCE's doc comment (UTF-16 code
// units; a compiler error's byte offset read against the decoded line). Never from running cpg.

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProcessHost } from '@cpg/resolve';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeProcessHost } from './checker';
import {
  createPythonValidator,
  WORKER_SOURCE,
  type CheckOutcome,
  type PythonValidator,
} from './python-validity';
import type { PythonRelease } from './python-versions';

const RELEASES: readonly PythonRelease[] = ['3.11', '3.12', '3.13', '3.14', '3.15'];

/** Whether `command` runs as CPython `release` (round two: a stale shim on PATH is not one). */
function isCpython(command: string, release: PythonRelease): boolean {
  const r = spawnSync(
    command,
    [
      '-I',
      '-S',
      '-c',
      'import sys; print(sys.implementation.name, "%d.%d" % sys.version_info[:2])',
    ],
    { encoding: 'utf8', timeout: 10_000 },
  );
  return r.status === 0 && r.stdout === `cpython ${release}\n`;
}

/** The first python3.Y on this test process's PATH that runs as CPython 3.Y. */
function onPath(release: PythonRelease): string | undefined {
  for (const dir of (process.env['PATH'] ?? '').split(':')) {
    if (dir === '') continue;
    const candidate = join(dir, `python${release}`);
    try {
      if (statSync(candidate).isFile() && isCpython(candidate, release)) return candidate;
    } catch {
      // not here
    }
  }
  return undefined;
}

const PRESENT = RELEASES.flatMap((r) => {
  const command = onPath(r);
  return command === undefined ? [] : [[r, command] as const];
});

const validators: PythonValidator[] = [];
afterEach(() => {
  for (const v of validators.splice(0)) v.dispose();
});

/** A validator for `release` at `command`, counting its spawns. */
function validatorFor(release: PythonRelease, command: string) {
  const real = nodeProcessHost();
  let spawns = 0;
  const host: ProcessHost = {
    spawn(cmd, args, options) {
      spawns++;
      return real.spawn(cmd, args, options);
    },
  };
  const v = createPythonValidator({
    locate: (r) =>
      Promise.resolve(
        r === release
          ? { kind: 'found', command }
          : { kind: 'unavailable', reason: 'not this test' },
      ),
    host,
    cwd: tmpdir(),
  });
  validators.push(v);
  return { v, spawns: () => spawns };
}

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const rejected = (line: number, column: number, type: string, message: string): CheckOutcome => ({
  kind: 'rejected',
  line,
  column,
  type,
  message,
});
const ACCEPTED: CheckOutcome = { kind: 'accepted' };
const OUTSIDE = "'return' outside function";

/** [label, the file's bytes, CPython's verdict at every release 3.11 to 3.15]. */
const SAME_EVERYWHERE: readonly (readonly [string, Uint8Array, CheckOutcome])[] = [
  ['a compiler error at column 0', enc('return 1\n'), rejected(1, 0, 'SyntaxError', OUTSIDE)],
  // compiler errors: e.text is empty and the offset counts UTF-8 bytes of the line
  [
    'a compiler error after a two-byte character',
    enc("x = '\u00e9' ; return 1\n"),
    rejected(1, 10, 'SyntaxError', OUTSIDE),
  ],
  [
    'a compiler error after an astral character (2 UTF-16 units)',
    enc("x = '\u{1F600}' ; return 1\n"),
    rejected(1, 11, 'SyntaxError', OUTSIDE),
  ],
  [
    'a symtable error on line 2, after a two-byte character',
    enc("def f():\n    s = '\u00e9'; nonlocal q\n"),
    rejected(2, 13, 'SyntaxError', "no binding for nonlocal 'q' found"),
  ],
  // parser errors: the offset counts characters of e.text
  [
    'a parser error after two two-byte characters',
    enc("x = '\u00e9\u00e9' + )\n"),
    rejected(1, 11, 'SyntaxError', "unmatched ')'"),
  ],
  [
    'a parser error after an astral character',
    enc("x = '\u{1F600}' + )\n"),
    rejected(1, 11, 'SyntaxError', "unmatched ')'"),
  ],
  [
    'a TabError',
    enc('if x:\n\ty = 1\n        z = 2\n'),
    rejected(3, 0, 'TabError', 'inconsistent use of tabs and spaces in indentation'),
  ],
  [
    'an IndentationError',
    enc('x = 1\n    y = 2\n'),
    rejected(2, 3, 'IndentationError', 'unexpected indent'),
  ],
  [
    'a null byte',
    new Uint8Array([0x78, 0x20, 0x3d, 0x20, 0x31, 0x00, 0x0a]),
    rejected(1, 0, 'SyntaxError', 'source code string cannot contain null bytes'),
  ],
  [
    'a UTF-8 BOM before the error',
    new Uint8Array([0xef, 0xbb, 0xbf, ...enc('return 1\n')]),
    rejected(1, 0, 'SyntaxError', OUTSIDE),
  ],
  ['CRLF line ends', enc('x = 1\r\nreturn 2\r\n'), rejected(2, 0, 'SyntaxError', OUTSIDE)],
  [
    'a latin-1 coding declaration: the offset is read against the decoded line',
    new Uint8Array([...enc("# -*- coding: latin-1 -*-\nx = '"), 0xe9, ...enc("'; return 1\n")]),
    rejected(2, 9, 'SyntaxError', OUTSIDE),
  ],
  [
    "'await' outside a function",
    enc('await x\n'),
    rejected(1, 0, 'SyntaxError', "'await' outside function"),
  ],
  [
    'nonlocal at module level',
    enc('nonlocal q\n'),
    rejected(1, 0, 'SyntaxError', 'nonlocal declaration not allowed at module level'),
  ],
  [
    'iterable unpacking after keyword unpacking',
    enc('f(**x, *y)\n'),
    rejected(1, 5, 'SyntaxError', 'iterable argument unpacking follows keyword argument unpacking'),
  ],
  [
    'an unclosed bracket at the end of the file',
    enc('def f(\n'),
    rejected(1, 5, 'SyntaxError', "'(' was never closed"),
  ],
  // accepted: a SyntaxWarning is not an error and prints nothing; the code is compiled, never run
  ['an invalid escape (a SyntaxWarning only)', enc("x = '\\d'\n"), ACCEPTED],
  [
    'code that would exit if it ran',
    enc('import os\nos._exit(3)\nraise SystemExit(4)\n'),
    ACCEPTED,
  ],
  ['an empty file', new Uint8Array(), ACCEPTED],
];

// Controller C2 (PV1): with no CPython 3.11-3.15 on PATH the cases below cannot run, and the host
// tests fail; this case says why, so nothing is skipped silently.
const NO_CPYTHON =
  'no CPython 3.11 to 3.15 on PATH (python3.11 ... python3.15): the hosts judge every Python file with one, so these tests need one; install one (ubuntu-latest has python3.12)';
it('a CPython 3.11 to 3.15 is on PATH (controller C2: fail clearly, never skip silently)', () => {
  expect(PRESENT.length > 0 ? 'present' : NO_CPYTHON).toBe('present');
});

describe.runIf(PRESENT.length > 0)('WORKER_SOURCE in a real CPython (decision 348d)', () => {
  describe.each(PRESENT)('CPython %s', (release, command) => {
    it.each(SAME_EVERYWHERE)('%s', async (_label, bytes, want) => {
      const { v } = validatorFor(release, command);
      expect(await v.check(release, bytes)).toEqual(want);
    });

    it('one worker answers every file in turn, a MemoryError and an exit call included', async () => {
      const { v, spawns } = validatorFor(release, command);
      const deep = await v.check(release, enc(`x = ${'-'.repeat(100_000)}1\n`));
      // Not a SyntaxError: its message is str(e). From 3.12 CPython says why; 3.11's is empty.
      expect(deep).toEqual(
        rejected(
          1,
          0,
          'MemoryError',
          release === '3.11' ? '' : 'Parser stack overflowed - Python source too complex to parse',
        ),
      );
      for (const [, bytes, want] of SAME_EVERYWHERE) {
        // oxlint-disable-next-line no-await-in-loop -- one worker, one file at a time
        expect(await v.check(release, bytes)).toEqual(want);
      }
      expect(spawns()).toBe(1);
    });

    it.runIf(release !== '3.15')(
      'a duplicate argument (3.11 to 3.14; 3.15 renames it a parameter)',
      async () => {
        const { v } = validatorFor(release, command);
        expect(await v.check(release, enc('def f(a, a): pass\n'))).toEqual(
          rejected(1, 9, 'SyntaxError', "duplicate argument 'a' in function definition"),
        );
      },
    );

    it('from __future__ import braces: CPython says not a chance', async () => {
      const { v } = validatorFor(release, command);
      const r = await v.check(release, enc('from __future__ import braces\n'));
      expect(r.kind === 'rejected' ? [r.type, r.message, r.line] : r).toEqual([
        'SyntaxError',
        'not a chance',
        1,
      ]);
    });
  });
});

// ── round two (test review of c51dad4): WORKER_SOURCE run directly ──

/** A cold interpreter start, a line each way and an exit: more than vitest's 5 s on a loaded machine. */
const DIRECT_MS = 20_000;
const children: ChildProcessWithoutNullStreams[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
});

/** WORKER_SOURCE under `command` with `extra` flags; its stdout lines and stderr text as they come. */
function direct(command: string, extra: readonly string[]) {
  const child = spawn(command, ['-I', '-S', ...extra, '-c', WORKER_SOURCE], { cwd: tmpdir() });
  children.push(child);
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => (out += chunk));
  child.stderr.on('data', (chunk: string) => (err += chunk));
  let closed = false;
  const exited = new Promise<number | null>((resolve) =>
    child.on('close', (code) => {
      closed = true;
      resolve(code);
    }),
  );
  const isClosed = (): boolean => closed;
  const lines = async (n: number): Promise<string[]> => {
    const deadline = Date.now() + 10_000;
    while (out.split('\n').length - 1 < n && !isClosed() && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- polling the child's output
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return out.split('\n').slice(0, n);
  };
  return { child, lines, exited, stderr: () => err };
}

describe.runIf(PRESENT.length > 0)('WORKER_SOURCE run directly (round two)', () => {
  describe.each(PRESENT)('CPython %s', (release, command) => {
    it(
      'ignores warnings even under -W error: a SyntaxWarning is accepted and nothing reaches stderr',
      async () => {
        const w = direct(command, ['-W', 'error']);
        w.child.stdin.write(
          `${JSON.stringify({ id: 7, src: Buffer.from("x = '\\d'\n").toString('base64') })}\n`,
        );
        const [ready, answer] = await w.lines(2);
        expect(JSON.parse(ready ?? '')).toEqual({ ready: release, impl: 'cpython' });
        expect(JSON.parse(answer ?? '')).toEqual({ id: 7, ok: true });
        w.child.stdin.end();
        expect(await w.exited).toBe(0);
        expect(w.stderr()).toBe('');
      },
      DIRECT_MS,
    );

    it(
      'ends, exit 0, when its stdin closes',
      async () => {
        const w = direct(command, []);
        await w.lines(1);
        w.child.stdin.end();
        expect(await w.exited).toBe(0);
      },
      DIRECT_MS,
    );
  });
});
