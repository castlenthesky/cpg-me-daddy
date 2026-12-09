// ChainResolver.loads (BMO-204, controller decisions 354 and 354a: the optional Resolver.loads asked
// through the chain, whatever link answers the sites). Expected values are written from chain.ts's
// `loads` doc: the first link, in chain order, that has `loads` and whose extensions include the
// file's answers; no such link, an empty map.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, ModuleQuestion, ResolveContext, Resolver } from './contract';
import { ChainResolver } from './chain';
import { unresolved } from './resolution';

interface Asked {
  readonly link: string;
  readonly file: string;
  readonly questions: readonly ModuleQuestion[];
  readonly ctx: ResolveContext | undefined;
}

/**
 * A link answering every site no-resolver; with `loads`, it answers each question `[<id>.py]`, or
 * with `empty` an empty map.
 */
function link(
  id: string,
  extensions: readonly string[],
  asked: Asked[],
  options: {
    readonly loads?: boolean;
    readonly empty?: boolean;
    readonly precision?: Resolver['precision'];
    readonly rejects?: string;
  } = {},
): Resolver {
  const base: Resolver = {
    id,
    precision: options.precision ?? 'syntactic',
    capabilities: { extensions, kinds: ['import'], host: 'headless', maxConcurrentFiles: 1 },
    open: async () => {},
    fileChanged: async () => {},
    resolve: async (filePath, refs) => ({
      resolutions: refs.map((ref) => unresolved(ref, id, 'no-resolver')),
      diagnostics: {
        resolverId: id,
        filePath,
        siteCount: refs.length,
        backend: 'ready',
        degraded: false,
        elapsedMs: 0,
        timedOutSites: 0,
      },
    }),
    status: () => ({ resolverId: id, state: 'ready', restarts: 0 }),
    close: async () => {},
  };
  if (options.loads !== true) return base;
  return {
    ...base,
    loads: async (filePath, questions, ctx) => {
      asked.push({ link: id, file: filePath, questions, ctx });
      if (options.rejects !== undefined) throw new Error(options.rejects);
      if (options.empty === true) return new Map();
      return new Map(questions.map((q) => [q.id, [wsPath(`${id}.py`)]]));
    },
  };
}

/** The links here read no lookup. */
const NO_DEFINITIONS: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: () => undefined,
  hasSymbol: () => false,
  isIndexed: () => false,
  importBindings: () => [],
  dunderAll: () => undefined,
};

const QUESTIONS: readonly ModuleQuestion[] = [
  { id: 'i#0', nodeId: 'i', module: 'pkg', relativeDepth: 0 },
  { id: 'j', nodeId: 'j', module: './x', relativeDepth: 0 },
];

async function opened(links: readonly Resolver[]): Promise<ChainResolver> {
  const chain = new ChainResolver(links);
  await chain.open({ rootPath: '/ws', definitions: NO_DEFINITIONS });
  return chain;
}

describe('ChainResolver.loads', () => {
  it('a checker link in front with no loads is passed over: the next link that has loads answers', async () => {
    const asked: Asked[] = [];
    const chain = await opened([
      link('checker', ['.py'], asked, { precision: 'checker' }),
      link('py', ['.py'], asked, { loads: true }),
    ]);
    const got = await chain.loads(wsPath('a/b.py'), QUESTIONS);
    expect([...got]).toEqual([
      ['i#0', ['py.py']],
      ['j', ['py.py']],
    ]);
  });

  it("only the first link with loads covering the file's extension is asked, with the same questions and ctx", async () => {
    const asked: Asked[] = [];
    const chain = await opened([
      link('ts', ['.ts', '.tsx'], asked, { loads: true }),
      link('py1', ['.py'], asked, { loads: true }),
      link('py2', ['.py'], asked, { loads: true }),
    ]);
    const ctx: ResolveContext = {};
    const got = await chain.loads(wsPath('a/b.py'), QUESTIONS, ctx);
    expect(asked.map((a) => a.link)).toEqual(['py1']);
    expect(asked[0]?.file).toBe('a/b.py');
    expect(asked[0]?.questions).toBe(QUESTIONS);
    expect(asked[0]?.ctx).toBe(ctx);
    expect(got.get('i#0')).toEqual(['py1.py']);
    await chain.loads(wsPath('web/page.tsx'), QUESTIONS);
    expect(asked.map((a) => a.link)).toEqual(['py1', 'ts']);
  });

  // Round two (review): the first covering link's answer is the chain's, empty or not.
  it('the first covering link answers with an empty map: that is the answer, no later link is asked', async () => {
    const asked: Asked[] = [];
    const chain = await opened([
      link('py1', ['.py'], asked, { loads: true, empty: true }),
      link('py2', ['.py'], asked, { loads: true }),
    ]);
    expect((await chain.loads(wsPath('a/b.py'), QUESTIONS)).size).toBe(0);
    expect(asked.map((a) => a.link)).toEqual(['py1']);
  });

  // Round two (review): from the last `.` of the last segment, so a dotted name keeps its extension.
  it('the extension is from the last `.`: `a.test.py` is a `.py` file', async () => {
    const asked: Asked[] = [];
    const chain = await opened([link('py', ['.py'], asked, { loads: true })]);
    const got = await chain.loads(wsPath('tests/a.test.py'), QUESTIONS);
    expect(got.get('i#0')).toEqual(['py.py']);
    expect(asked.map((a) => a.file)).toEqual(['tests/a.test.py']);
  });

  it("no link has loads for the file's extension: an empty map, and no link is asked", async () => {
    const asked: Asked[] = [];
    const chain = await opened([
      link('py', ['.py'], asked, { loads: true }),
      link('checker', ['.ts'], asked),
    ]);
    expect((await chain.loads(wsPath('main.ts'), QUESTIONS)).size).toBe(0);
    expect(asked).toEqual([]);
  });

  it("the extension is the last segment's: `pkg.py/mod` has none, so no `.py` link is asked", async () => {
    const asked: Asked[] = [];
    const chain = await opened([link('py', ['.py'], asked, { loads: true })]);
    expect((await chain.loads(wsPath('pkg.py/mod'), QUESTIONS)).size).toBe(0);
    expect(asked).toEqual([]);
  });

  it("the answering link's rejection is the chain's", async () => {
    const asked: Asked[] = [];
    const chain = await opened([link('py', ['.py'], asked, { loads: true, rejects: 'boom' })]);
    await expect(chain.loads(wsPath('a.py'), QUESTIONS)).rejects.toThrow('boom');
  });

  it('rejects workspace-not-open before open and after close, asking no link', async () => {
    const asked: Asked[] = [];
    const links = [link('py', ['.py'], asked, { loads: true })];
    const chain = new ChainResolver(links);
    await expect(chain.loads(wsPath('a.py'), QUESTIONS)).rejects.toThrow('workspace-not-open');
    await chain.open({ rootPath: '/ws', definitions: NO_DEFINITIONS });
    await chain.close();
    await expect(chain.loads(wsPath('a.py'), QUESTIONS)).rejects.toThrow('workspace-not-open');
    expect(asked).toEqual([]);
  });
});
