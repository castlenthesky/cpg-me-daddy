// engine-run.ts (U6c.3a, BMO-58; controller decision 144) through the real engine. Expected values:
// python-path's documented answers (packages/resolve AGENTS.md, decisions 126 and 132), the ladder's
// range form (rungs 06 and 13), and engine-run.ts's doc comments. Nothing is captured from a run.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { NodeLocation, SourceRange, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import {
  NullResolver,
  unresolved,
  type RefSite,
  type ResolveBatch,
  type Resolver,
  type ResolverStatus,
} from '@cpg/resolve';
import { createParseService } from '@cpg/parse';
import { afterEach, describe, expect, it } from 'vitest';
import type { HarnessSite, ResolverAnswer } from './compare';
import { runEngine } from './engine-run';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const r = (sr: number, sc: number, er: number, ec: number): SourceRange => ({
  startRow: sr,
  startColumn: sc,
  endRow: er,
  endColumn: ec,
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-harness-'));
  roots.push(root);
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, path);
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
  return root;
}

const B_PY = 'def helper():\n    pass\n\n\nclass Base:\n    pass\n';
const C_PY = 'from b import helper\n\n\ndef other():\n    return helper()\n';
const A_PY = [
  'from b import helper, Base',
  'from c import other, missing',
  'import os',
  '',
  '',
  'class Child(Base, Exception):',
  '    def go(self):',
  '        helper()',
  '        self.go()',
  '        other()',
  '        nothere()',
  '        print()',
  '',
].join('\n');
const WORKSPACE = { 'a.py': A_PY, 'b.py': B_PY, 'c.py': C_PY };

const HELPER = '`b.py`/helper().';
const BASE = '`b.py`/Base#';
const OTHER = '`c.py`/other().';
const HELPER_DEF = { filePath: wp('b.py'), range: r(0, 0, 1, 8), nameRange: r(0, 4, 0, 10) };
// decision 193: a TYPE_DECL carries its name token (`Base` after `class `, b.py row 4)
const BASE_DEF = { filePath: wp('b.py'), range: r(4, 0, 5, 8), nameRange: r(4, 6, 4, 10) };
const OTHER_DEF = { filePath: wp('c.py'), range: r(3, 0, 4, 19), nameRange: r(3, 4, 3, 9) };
const to = (target: string, definition: NodeLocation): ResolverAnswer => ({
  status: 'resolved',
  target,
  definition,
});
const UNRESOLVED: ResolverAnswer = { status: 'unresolved' };
const PRINT: ResolverAnswer = { status: 'external', target: 'site:python-stdlib`print().' };
const s = (
  file: string,
  row: number,
  column: number,
  kind: HarnessSite['kind'],
  name: string,
  resolver: ResolverAnswer,
) => ({ site: { file: wp(file), row, column, kind, name }, resolver });

describe('runEngine (the default links: python-path, then null)', () => {
  it('reads each site its answer from the payload: one IMPORT or TYPE_DECL holds several', async () => {
    const run = await runEngine({ root: await tree(WORKSPACE), sourceRoots: 'auto' });
    expect(run.files).toStrictEqual(['a.py', 'b.py', 'c.py']);
    // C-EXTRACT pass-b order: statements in source order, an import's names in order, a class's
    // bases before its methods, and a CALL's call site before its receiver and receiver-type sites.
    expect(run.sites).toStrictEqual([
      s('a.py', 0, 14, 'import', 'helper', to(HELPER, HELPER_DEF)),
      s('a.py', 0, 22, 'import', 'Base', to(BASE, BASE_DEF)),
      s('a.py', 1, 14, 'import', 'other', to(OTHER, OTHER_DEF)),
      s('a.py', 1, 21, 'import', 'missing', UNRESOLVED),
      s('a.py', 2, 7, 'import', 'os', UNRESOLVED),
      s('a.py', 5, 12, 'base', 'Base', to(BASE, BASE_DEF)),
      s('a.py', 5, 18, 'base', 'Exception', {
        status: 'external',
        target: 'site:python-stdlib`Exception#',
      }),
      s('a.py', 7, 8, 'call', 'helper', to(HELPER, HELPER_DEF)),
      // BMO-244 part 2b (python-self.ts): go is defined in Child itself, so the definer is Child
      // (an unreadable Exception base after it does not refuse a definer that is C): resolved.
      s(
        'a.py',
        8,
        13,
        'call',
        'self.go',
        to('`a.py`/Child#go().', {
          filePath: wp('a.py'),
          range: r(6, 4, 11, 15),
          nameRange: r(6, 8, 6, 10),
        }),
      ),
      s('a.py', 8, 8, 'receiver', 'self', UNRESOLVED),
      s('a.py', 8, 8, 'receiver-type', 'self', UNRESOLVED),
      s('a.py', 9, 8, 'call', 'other', to(OTHER, OTHER_DEF)),
      s('a.py', 10, 8, 'call', 'nothere', UNRESOLVED),
      s('a.py', 11, 8, 'call', 'print', PRINT),
      s('c.py', 0, 14, 'import', 'helper', to(HELPER, HELPER_DEF)),
      s('c.py', 4, 11, 'call', 'helper', to(HELPER, HELPER_DEF)),
    ]);
  });

  it('keeps each file’s IMPORT ranges and every DEFINES target', async () => {
    const run = await runEngine({ root: await tree(WORKSPACE), sourceRoots: 'auto' });
    expect(run.importRanges.get('a.py')).toStrictEqual([
      r(0, 0, 0, 26),
      r(1, 0, 1, 28),
      r(2, 0, 2, 9),
    ]);
    expect(run.importRanges.get('c.py')).toStrictEqual([r(0, 0, 0, 20)]);
    expect(run.importRanges.get('b.py') ?? []).toStrictEqual([]);
    expect(run.definitions.get(HELPER)).toStrictEqual(HELPER_DEF);
    expect(run.definitions.get(BASE)).toStrictEqual(BASE_DEF);
    expect(run.definitions.get('`a.py`/Child#go().')).toStrictEqual({
      filePath: wp('a.py'),
      range: r(6, 4, 11, 15),
      nameRange: r(6, 8, 6, 10),
    });
    expect(run.definitions.has('site:python-stdlib`Exception#')).toBe(false);
  });

  it('reports the default chain healthy', async () => {
    const run = await runEngine({ root: await tree(WORKSPACE), sourceRoots: 'auto' });
    expect(run.degradation).toStrictEqual({
      state: 'pass',
      degradedBatches: 0,
      backendRestarts: 0,
      backend: 'ready',
      timedOutSites: 0,
    });
  });

  it('passes sourceRoots to python-path', async () => {
    const root = await tree({
      'lib/pkg/__init__.py': '',
      'lib/pkg/mod.py': 'def f():\n    pass\n',
      'app.py': 'from pkg.mod import f\n',
    });
    const absent = await runEngine({ root, sourceRoots: 'auto' });
    expect(absent.sites.map((x) => x.resolver)).toStrictEqual([UNRESOLVED]);
    const given = await runEngine({ root, sourceRoots: ['lib'] });
    expect(given.sites.map((x) => x.resolver.status)).toStrictEqual(['resolved']);
  });
});

/** A link that answers every site unresolved, with fixed diagnostics and status. */
class ScriptedLink implements Resolver {
  readonly id = 'scripted';
  readonly precision = 'syntactic' as const;
  readonly capabilities = {
    extensions: ['.py'],
    kinds: ['call', 'import', 'receiver', 'receiver-type', 'base'] as const,
    host: 'headless' as const,
    maxConcurrentFiles: 1,
  };
  constructor(
    private readonly diagnostics: Readonly<Record<string, { degraded: boolean; timedOut: number }>>,
    private readonly failOpen = false,
  ) {}
  open(): Promise<void> {
    return this.failOpen ? Promise.reject(new Error('boom')) : Promise.resolve();
  }
  fileChanged(): Promise<void> {
    return Promise.resolve();
  }
  resolve(filePath: WorkspacePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
    const d = this.diagnostics[filePath] ?? { degraded: false, timedOut: 0 };
    return Promise.resolve({
      resolutions: refs.map((ref) => unresolved(ref, this.id, 'timeout')),
      diagnostics: {
        resolverId: this.id,
        filePath,
        siteCount: refs.length,
        backend: 'warming',
        degraded: d.degraded,
        elapsedMs: 1,
        timedOutSites: d.timedOut,
      },
    });
  }
  status(): ResolverStatus {
    return { resolverId: this.id, state: 'warming', restarts: 3 };
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

const degradedLinks = (): readonly Resolver[] => [
  new ScriptedLink({
    'a.py': { degraded: true, timedOut: 2 },
    'c.py': { degraded: false, timedOut: 1 },
  }),
  new NullResolver(),
];
const failingLinks = (): readonly Resolver[] => [new ScriptedLink({}, true)];
const nullOnly = (): readonly Resolver[] => [new NullResolver()];

/** Answers the sites `answers` names (by `<file>:<row>:<column>:<kind>`), every other unresolved. */
class TargetLink implements Resolver {
  readonly id = 'target';
  readonly precision = 'syntactic' as const;
  readonly capabilities = {
    extensions: ['.py'],
    kinds: ['call', 'import', 'receiver', 'receiver-type', 'base'] as const,
    host: 'headless' as const,
    maxConcurrentFiles: 1,
  };
  constructor(
    private readonly answers: Readonly<Record<string, readonly ['resolved' | 'ambiguous', string]>>,
    private readonly timedOut: Readonly<Record<string, number>>,
  ) {}
  open(): Promise<void> {
    return Promise.resolve();
  }
  fileChanged(): Promise<void> {
    return Promise.resolve();
  }
  resolve(filePath: WorkspacePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
    return Promise.resolve({
      resolutions: refs.map((ref) => {
        const key = `${filePath}:${String(ref.position.row)}:${String(ref.position.column)}:${ref.kind}`;
        const answer = this.answers[key];
        return answer === undefined
          ? unresolved(ref, this.id, 'no-definition')
          : {
              refId: ref.id,
              status: answer[0],
              target: { fqn: answer[1] },
              resolvedBy: this.id,
              confidence: 0.5,
            };
      }),
      diagnostics: {
        resolverId: this.id,
        filePath,
        siteCount: refs.length,
        backend: 'ready',
        degraded: false,
        elapsedMs: 1,
        timedOutSites: this.timedOut[filePath] ?? 0,
      },
    });
  }
  status(): ResolverStatus {
    return { resolverId: this.id, state: 'ready', restarts: 0 };
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

const secondLinkAnswers = (): readonly Resolver[] => [
  new ScriptedLink({}),
  new TargetLink(
    {
      'a.py:0:14:import': ['resolved', HELPER],
      'a.py:0:22:import': ['resolved', BASE],
      'a.py:7:8:call': ['ambiguous', HELPER],
    },
    { 'a.py': 4 },
  ),
];

describe('runEngine with other links', () => {
  it('records every link: a later link’s targets and timed-out sites; each edge keeps its status', async () => {
    const run = await runEngine({
      root: await tree(WORKSPACE),
      sourceRoots: 'auto',
      links: secondLinkAnswers,
    });
    expect(run.sites.filter((x) => x.resolver.status !== 'unresolved')).toStrictEqual([
      s('a.py', 0, 14, 'import', 'helper', to(HELPER, HELPER_DEF)),
      s('a.py', 0, 22, 'import', 'Base', to(BASE, BASE_DEF)),
      s('a.py', 7, 8, 'call', 'helper', {
        status: 'ambiguous',
        target: HELPER,
        definition: HELPER_DEF,
      }),
      s('a.py', 11, 8, 'call', 'print', PRINT),
    ]);
    expect(run.degradation).toStrictEqual({
      state: 'pass',
      degradedBatches: 0,
      backendRestarts: 3,
      backend: 'warming',
      timedOutSites: 4,
    });
  });

  it('reads degradation from resolution-health and sums the links’ timed-out sites', async () => {
    const run = await runEngine({
      root: await tree(WORKSPACE),
      sourceRoots: 'auto',
      links: degradedLinks,
    });
    expect(run.degradation).toStrictEqual({
      state: 'fail',
      degradedBatches: 1,
      backendRestarts: 3,
      backend: 'warming',
      timedOutSites: 3,
    });
    // Every link answered unresolved: only the extractor's builtin CALLS edge (C-EXTRACT I11) ships.
    expect(run.sites.filter((x) => x.resolver.status !== 'unresolved')).toStrictEqual([
      s('a.py', 11, 8, 'call', 'print', PRINT),
    ]);
  });

  it('a site whose node holds no other site of its kind takes the edge that shipped', async () => {
    const root = await tree({ 'x.py': 'def f():\n    pass\n\n\nf()\n' });
    const run = await runEngine({ root, sourceRoots: 'auto', links: nullOnly });
    expect(run.sites).toStrictEqual([
      s(
        'x.py',
        4,
        0,
        'call',
        'f',
        to('`x.py`/f().', { filePath: wp('x.py'), range: r(0, 0, 1, 8), nameRange: r(0, 4, 0, 5) }),
      ),
    ]);
  });

  it('rejects when no pass result reaches resolution-health', async () => {
    await expect(
      runEngine({ root: await tree(WORKSPACE), sourceRoots: 'auto', links: failingLinks }),
    ).rejects.toThrow(/^resolution-health unreadable: the resolve pass failed: /);
  });
});

// Sprint 14X: the nightly job had no parser from 2026-12-03 on. Every file stayed at the FILE tier, so the harness
// counted no site at all and reported each golden row as `no-site`; the index's warning was read by nobody.
describe('runEngine when a file is not parsed (sprint 14X)', () => {
  it.each([
    ['the parser does not load', ['a.py', 'b.py', 'c.py'], 'runtime-unavailable', '3 python files'],
    ['one file fails', ['c.py'], 'internal', '1 python file'],
  ] as const)('%s: rejects with the warning of the index', async (_name, failing, code, files) => {
    const run = runEngine({
      root: await tree(WORKSPACE),
      sourceRoots: 'auto',
      createParseService: (options) => {
        const service = createParseService(options);
        return {
          ...service,
          parse: (request) =>
            failing.some((path) => path === request.key)
              ? Promise.resolve({ ok: false, error: { code, message: 'planted' } })
              : service.parse(request),
        };
      },
    });
    await expect(run).rejects.toThrow(
      `not every file was parsed: code tier: ${files} at the FILE tier only (${code}): ${failing[0]}: planted`,
    );
  });
});

/** Answers every site unresolved, after advancing `clock` by its file's cost from a microtask. */
class ClockLink extends ScriptedLink {
  constructor(
    private readonly clock: { t: number },
    private readonly costs: Readonly<Record<string, number>>,
  ) {
    super({});
  }
  override async resolve(filePath: WorkspacePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
    await Promise.resolve();
    this.clock.t += this.costs[filePath] ?? 0;
    return super.resolve(filePath, refs);
  }
}

describe('runEngine resolveMs (U6c.3b, decision 151b)', () => {
  it('sums each link’s resolve time per file, on the clock it is given, in pass order', async () => {
    const clock = { t: 50 };
    const run = await runEngine({
      root: await tree(WORKSPACE),
      sourceRoots: 'auto',
      links: () => [
        new ClockLink(clock, { 'a.py': 7, 'c.py': 13 }),
        new ClockLink(clock, { 'a.py': 100, 'c.py': 1000 }),
      ],
      now: () => clock.t,
    });
    // b.py has no ref site, so no link is asked about it.
    expect([...run.resolveMs]).toStrictEqual([
      ['a.py', 107],
      ['c.py', 1013],
    ]);
  });

  it('times the default links on the real clock', async () => {
    const run = await runEngine({ root: await tree(WORKSPACE), sourceRoots: 'auto' });
    expect([...run.resolveMs.keys()]).toStrictEqual(['a.py', 'c.py']);
    // performance.now(): every resolve takes some time, and sub-millisecond readings show
    // (neither a constant clock nor Date.now's whole milliseconds).
    const values = [...run.resolveMs.values()];
    expect(values.every((ms) => Number.isFinite(ms) && ms > 0)).toBe(true);
    expect(values.some((ms) => !Number.isInteger(ms))).toBe(true);
  });
});
