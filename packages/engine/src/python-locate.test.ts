// BMO-191 (sprint PV1a; controller decision 348d Q1): where each CPython release is, for the hosts:
// CPG_PYTHON_3_Y, then python3.Y on PATH, then `uv python find`. A fake filesystem and a scripted uv,
// so no case depends on what this machine has. Expected values come from locateCpython's doc comment.

import type { ProcessHost } from '@cpg/resolve';
import type { TimerApi } from '@cpg/watch';
import { describe, expect, it } from 'vitest';
import { locateCpython, UV_BUDGET_MS, type PythonLocation } from './python-validity';

const CWD = '/tmp/away';
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface UvRun {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  killed: boolean;
  out(text: string): void;
  exit(code: number | null): void;
}

/** A host whose every child is a uv the test speaks for. */
function uvHost() {
  const runs: UvRun[] = [];
  const host: ProcessHost = {
    spawn(command, args, options) {
      const outs: ((chunk: Uint8Array) => void)[] = [];
      const exits: ((code: number | null) => void)[] = [];
      let exited = false;
      const run: UvRun = {
        command,
        args,
        cwd: options?.cwd,
        killed: false,
        out: (text) => {
          for (const l of outs) l(new TextEncoder().encode(text));
        },
        exit: (code) => {
          if (exited) return;
          exited = true;
          for (const l of exits) l(code);
        },
      };
      runs.push(run);
      return {
        write() {},
        onStdout: (l) => void outs.push(l),
        onExit: (l) => void exits.push(l),
        kill() {
          run.killed = true;
          queueMicrotask(() => run.exit(null));
        },
      };
    },
  };
  return { host, runs };
}

function manualTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  const timers: TimerApi = {
    setTimeout(fn, ms) {
      const id = next++;
      due.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      if (typeof handle === 'number') due.delete(handle);
    },
  };
  return {
    timers,
    async advance(ms: number): Promise<void> {
      now += ms;
      for (const [id, t] of [...due.entries()].toSorted(([, a], [, b]) => a.at - b.at)) {
        if (t.at > now) continue;
        due.delete(id);
        t.fn();
        // oxlint-disable-next-line no-await-in-loop -- each firing settles before the next
        await flush();
      }
    },
  };
}

/** locateCpython over `env` and the files in `files`, with a scripted uv. */
function locator(env: Readonly<Record<string, string | undefined>>, files: readonly string[]) {
  const { host, runs } = uvHost();
  const t = manualTimers();
  const set = new Set(files);
  const locate = locateCpython(env, (p) => set.has(p), host, { cwd: CWD, timers: t.timers });
  return { locate, runs, ...t };
}

const found = (command: string): PythonLocation => ({ kind: 'found', command });
const none = (reason: string): PythonLocation => ({ kind: 'unavailable', reason });

describe('1. CPG_PYTHON_3_Y', () => {
  it('names a file: found there, ahead of PATH and uv', async () => {
    const l = locator({ CPG_PYTHON_3_12: '/opt/py/bin/python', PATH: '/usr/bin:/u' }, [
      '/opt/py/bin/python',
      '/usr/bin/python3.12',
      '/u/uv',
    ]);
    expect(await l.locate('3.12')).toEqual(found('/opt/py/bin/python'));
    expect(l.runs).toEqual([]);
  });

  it('names no file: unavailable, and PATH and uv are never asked', async () => {
    const l = locator({ CPG_PYTHON_3_12: '/nonexistent/python', PATH: '/usr/bin:/u' }, [
      '/usr/bin/python3.12',
      '/u/uv',
    ]);
    expect(await l.locate('3.12')).toEqual(
      none('CPG_PYTHON_3_12 is /nonexistent/python, which is not a file'),
    );
    expect(l.runs).toEqual([]);
  });

  it('empty: as if unset, so PATH is asked', async () => {
    const l = locator({ CPG_PYTHON_3_12: '', PATH: '/usr/bin' }, ['/usr/bin/python3.12']);
    expect(await l.locate('3.12')).toEqual(found('/usr/bin/python3.12'));
  });

  it("each release reads its own name: CPG_PYTHON_3_11 says nothing of 3.15's", async () => {
    const l = locator({ CPG_PYTHON_3_11: '/opt/py311', CPG_PYTHON_3_15: '/opt/py315', PATH: '' }, [
      '/opt/py311',
      '/opt/py315',
    ]);
    expect([await l.locate('3.11'), await l.locate('3.15')]).toEqual([
      found('/opt/py311'),
      found('/opt/py315'),
    ]);
  });
});

describe('2. python3.Y on PATH', () => {
  it('the first directory that has it, in PATH order', async () => {
    const l = locator({ PATH: '/a:/b:/c' }, ['/b/python3.13', '/c/python3.13']);
    expect(await l.locate('3.13')).toEqual(found('/b/python3.13'));
  });

  it('an empty PATH entry is skipped, not read as the current directory', async () => {
    const l = locator({ PATH: ':/b' }, ['python3.13', '/python3.13', '/b/python3.13']);
    expect(await l.locate('3.13')).toEqual(found('/b/python3.13'));
  });

  it('only python3.Y itself: python3 and python3.1 are not 3.13', async () => {
    const l = locator({ PATH: '/a' }, ['/a/python3', '/a/python3.1', '/a/python']);
    expect(await l.locate('3.13')).toEqual(none('no CPython 3.13 found'));
  });
});

describe('3. uv python find', () => {
  it('no python3.Y on PATH: the first uv on PATH is asked, without downloads, in the given cwd', async () => {
    const l = locator({ PATH: '/a:/u1:/u2' }, ['/u1/uv', '/u2/uv']);
    const p = l.locate('3.14');
    await flush();
    expect(l.runs.map((r) => [r.command, r.args, r.cwd])).toEqual([
      ['/u1/uv', ['python', 'find', '--no-python-downloads', 'cpython@3.14'], CWD],
    ]);
    l.runs[0]?.out('/home/me/.local/share/uv/python/cpython-3.14.2/bin/pyth');
    l.runs[0]?.out('on3.14  \n');
    l.runs[0]?.exit(0);
    expect(await p).toEqual(found('/home/me/.local/share/uv/python/cpython-3.14.2/bin/python3.14'));
  });

  it.each([
    ['exit 2 (uv found none)', 2, ''],
    ['exit 0 with nothing printed', 0, ''],
    ['exit 0 with a blank line', 0, '   \n'],
    ['a signal', null, '/x/python3.14\n'],
    // round two: the exit code decides, not the output; and only the first line is read
    ['exit 2 with a path printed', 2, '/x/python3.14\n'],
    ['exit 0 with a blank first line', 0, '\n/x/python3.14\n'],
  ])('%s: unavailable, no CPython found', async (_label, code, text) => {
    const l = locator({ PATH: '/u' }, ['/u/uv']);
    const p = l.locate('3.14');
    await flush();
    if (text !== '') l.runs[0]?.out(text);
    l.runs[0]?.exit(code);
    expect(await p).toEqual(none('no CPython 3.14 found'));
  });

  it('no exit within 10000 ms: killed, and unavailable with the budget named', async () => {
    const l = locator({ PATH: '/u' }, ['/u/uv']);
    let settled: PythonLocation | undefined;
    void l.locate('3.11').then((r) => (settled = r));
    await flush();
    await l.advance(UV_BUDGET_MS - 1);
    expect(settled).toBeUndefined();
    await l.advance(1);
    expect(settled).toEqual(none('uv python find 3.11 did not answer within 10000 ms'));
    expect(l.runs[0]?.killed).toBe(true);
    expect(UV_BUDGET_MS).toBe(10_000);
  });

  it('python3.Y on PATH wins over uv: uv is not run', async () => {
    const l = locator({ PATH: '/u:/b' }, ['/u/uv', '/b/python3.12']);
    expect(await l.locate('3.12')).toEqual(found('/b/python3.12'));
    expect(l.runs).toEqual([]);
  });
});

describe('4. nothing', () => {
  it.each([
    ['PATH has neither', { PATH: '/a:/b' }],
    ['PATH is empty', { PATH: '' }],
    ['PATH is unset', {}],
  ])('%s: unavailable, no CPython found, nothing run', async (_label, env) => {
    const l = locator(env, ['/a/python3.11']);
    expect(await l.locate('3.12')).toEqual(none('no CPython 3.12 found'));
    expect(l.runs).toEqual([]);
  });
});

describe('3. uv python find: only the first line (round two)', () => {
  it('exit 0 with more lines: the first line, trimmed, is the interpreter', async () => {
    const l = locator({ PATH: '/u' }, ['/u/uv']);
    const p = l.locate('3.13');
    await flush();
    l.runs[0]?.out(' /p/python3.13 \nwarning: something else\n');
    l.runs[0]?.exit(0);
    expect(await p).toEqual(found('/p/python3.13'));
  });
});
