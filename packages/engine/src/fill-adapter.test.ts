// BMO-161 post (decision 323b; gate coverage, sabotage F12): what fill's adapter forwards untouched.
// An index pass never calls fileChanged, so the engine tests cannot show it; the adapter still keeps
// the Resolver interface whole.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { ResolveBatch, Resolver } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { fillAdapter } from './fill-adapter';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const EMPTY: ResolveBatch = {
  resolutions: [],
  diagnostics: {
    resolverId: 'ty',
    filePath: wp('a.py'),
    siteCount: 0,
    backend: 'ready',
    degraded: false,
    elapsedMs: 0,
    timedOutSites: 0,
  },
};

describe('fillAdapter', () => {
  it('fileChanged (text and null) and status pass through to the wrapped checker', async () => {
    const calls: string[] = [];
    const checker: Resolver = {
      id: 'ty',
      precision: 'checker',
      capabilities: {
        extensions: ['.py'],
        kinds: ['call'],
        host: 'headless',
        maxConcurrentFiles: 1,
      },
      async open() {},
      async fileChanged(filePath, text) {
        calls.push(`fileChanged ${filePath} ${text === null ? 'null' : JSON.stringify(text)}`);
      },
      async resolve() {
        return EMPTY;
      },
      status: () => ({ resolverId: 'ty', state: 'degraded', restarts: 2 }),
      async close() {},
    };
    const fill = fillAdapter(checker);
    await fill.fileChanged(wp('a.py'), 'x = 1\n');
    await fill.fileChanged(wp('b.py'), null);
    expect(calls).toEqual(['fileChanged a.py "x = 1\\n"', 'fileChanged b.py null']);
    expect(fill.status()).toEqual({ resolverId: 'ty', state: 'degraded', restarts: 2 });
  });

  // Loop 15 decision 809: a checker that answers in rounds does so behind the adapter too.
  it('a later round passes through: what is to be asked again, and that it begins', async () => {
    // Its own state, as ty's link has.
    class Checker implements Resolver {
      rounds = 0;
      readonly id = 'ty';
      readonly precision = 'checker';
      readonly capabilities: Resolver['capabilities'] = {
        extensions: ['.py'],
        kinds: ['call'],
        host: 'headless',
        maxConcurrentFiles: 1,
      };
      async open() {}
      async fileChanged() {}
      resolve = async () => ({ ...EMPTY, again: ['a'] });
      async nextRound() {
        this.rounds += 1;
      }
      status = () => ({ resolverId: 'ty', state: 'ready', restarts: 0 }) as const;
      async close() {}
    }
    const checker = new Checker();
    const fill = fillAdapter(checker);
    expect((await fill.resolve(wp('a.py'), [])).again).toEqual(['a']);
    await fill.nextRound?.();
    expect(checker.rounds).toBe(1);
  });

  it('a checker without rounds has none behind it', () => {
    const checker: Resolver = {
      id: 'ty',
      precision: 'checker',
      capabilities: { extensions: ['.py'], kinds: [], host: 'headless', maxConcurrentFiles: 1 },
      async open() {},
      async fileChanged() {},
      resolve: async () => EMPTY,
      status: () => ({ resolverId: 'ty', state: 'ready', restarts: 0 }),
      async close() {},
    };
    expect('nextRound' in fillAdapter(checker)).toBe(false);
  });
});
