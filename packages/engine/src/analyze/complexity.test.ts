// complexity (sprint 14A, loop 14 decision 647): the functions with the highest cognitive complexity. Expected
// values come by hand from the doc comment of complexity.ts, and each function's own numbers from the rules
// at the head of extract's cfg/complexity.ts. The first cases are small workspaces, indexed for real: what
// the rule reads is no use if the index does not write it. The ranking, the cap and what is left out are
// hand-built payloads.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import { analyze } from './analyze';
import { complexFunctions } from './complexity';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type ComplexitySettings } from './types';

const withRule = (settings: Partial<ComplexitySettings>): AnalyzeConfig => ({
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    complexity: { ...ANALYZE_DEFAULTS.rules.complexity, ...settings },
  },
});

async function indexed(files: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-complexity-'));
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      const abs = join(root, ...path.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
  const engine = createEngine({
    version: '0',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
  try {
    await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return await engine.inspect(session, { root });
  } finally {
    await session.close();
    await rm(root, { recursive: true, force: true });
  }
}

const messages = (payload: GraphPayload, config = ANALYZE_DEFAULTS): string[] =>
  complexFunctions(payload, config).findings.map(({ message }) =>
    message.replace('complex function: ', ''),
  );

/** Five ifs, each in the one before: 1 + 2 + 3 + 4 + 5 = 15, cyclomatic 6, nesting 5. */
const FIVE = ['if (n > 1)', 'if (n > 2)', 'if (n > 3)', 'if (n > 4)', 'if (n > 5)'].join(' ');
const FIVE_PY = [1, 2, 3, 4, 5].map((k) => `${'    '.repeat(k)}if n > ${String(k)}:`).join('\n');

describe('complexity on indexed workspaces', () => {
  it('the finding: at the name, on the METHOD, at info, in words; a function at the floor is none', async () => {
    const payload = await indexed({
      'src/a.ts': [
        'export {};',
        // 15 and one run of &&: 16, cyclomatic 7
        `function over(n: number, m: number): void {`,
        `  ${FIVE} {`,
        '    go(n && m);',
        '  }',
        '}',
        `function at(n: number): void { ${FIVE} go(n); }`,
        'interface Goes { go(n: number): void }',
        '',
      ].join('\n'),
      'src/b.py': 'def flat():\n    pass\n',
    });
    const method = payload.nodes.find((n) => n.type === 'METHOD' && n.name === 'over');
    const want = {
      ruleId: 'complexity',
      severity: 'info',
      message:
        'complex function: over has cognitive complexity 16 (p100, rank 1 of 3), cyclomatic 7, nesting 5, lines 5',
      file: 'src/a.ts',
      range: { startRow: 1, startColumn: 9, endRow: 1, endColumn: 13 },
      nodeIds: [method?.id ?? 'no METHOD'],
    };
    // Goes.go is a signature: no body, no number.
    const outcome = { findings: [want], skipped: { CFG: { 'no-body': 1 } } };
    expect(complexFunctions(payload, ANALYZE_DEFAULTS)).toStrictEqual(outcome);
    const { findings, skipped } = analyze(payload, ANALYZE_DEFAULTS);
    expect(findings.filter((f) => f.ruleId === 'complexity')).toStrictEqual([want]);
    expect(skipped.complexity).toStrictEqual(outcome.skipped);
  });

  it('adds 1 for a function that calls itself, and says so', async () => {
    const payload = await indexed({
      'a.ts': [
        `export function walk(n: number): void { ${FIVE} walk(n - 1); }`,
        `export class Tree { walk = (n: number): void => { ${FIVE} this.walk(n - 1); }; }`,
        '',
      ].join('\n'),
    });
    const numbers =
      'has cognitive complexity 16 (1 of it for recursion, p100, rank 1 of 2), cyclomatic 6, nesting 5, lines 1';
    expect(messages(payload)).toEqual([`walk ${numbers}`, `walk ${numbers}`]);
  });

  it('adds 1 for each function of a cycle through others, and none for one that only calls into it', async () => {
    const payload = await indexed({
      'a.py': [
        'from b import odd',
        '',
        'def even(n):',
        FIVE_PY,
        '                        odd(n - 1)',
        '',
        'def outside(n):',
        FIVE_PY,
        '                        even(n)',
        '',
      ].join('\n'),
      'b.py': [
        'from a import even',
        '',
        'def odd(n):',
        FIVE_PY,
        '                        even(n - 1)',
        '',
      ].join('\n'),
    });
    const numbers =
      'has cognitive complexity 16 (1 of it for recursion, p100, rank 1 of 3), cyclomatic 6, nesting 5, lines 7';
    expect(messages(payload)).toEqual([`even ${numbers}`, `odd ${numbers}`]);
  });

  // Decision 502: a guess is never counted. `x` may be anything, so nothing says that this is a recursion.
  it('adds nothing for a call of the same name that the graph does not link', async () => {
    const payload = await indexed({
      'a.ts': `export function scan(n: number, x: any): void { ${FIVE} x.scan(n - 1, x); }\n`,
    });
    expect(complexFunctions(payload, ANALYZE_DEFAULTS)).toEqual({ findings: [], skipped: {} });
  });

  // The call stands in forEach's callback, a METHOD that walk does not call; and a class is no function.
  it.each([
    [
      'in a callback',
      `export function walk(n: number, xs: number[]): void { ${FIVE} xs.forEach((x) => walk(x, xs)); }`,
    ],
    [
      'of the class whose constructor it is in',
      `export class K { constructor(n: number) { ${FIVE} new K(n - 1); } }`,
    ],
  ])('adds nothing for a call %s', async (_name, source) => {
    expect(messages(await indexed({ 'a.ts': `${source}\n` }))).toEqual([]);
  });
});

/** A graph of METHODs. */
class Methods {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];

  /** A METHOD `<file>#<name>` that starts at `line`, on `lines` lines; no numbers with a null score. */
  add(
    ref: string,
    line: number,
    score: number | null,
    more: Readonly<{ data?: Readonly<Record<string, unknown>>; lines?: number }> = {},
  ): this {
    const [file = '', name = ''] = ref.split('#');
    const numbers =
      score === null
        ? {}
        : { cognitive_complexity: score, cyclomatic_complexity: 9, max_nesting_depth: 4 };
    this.nodes.push({
      id: ref,
      type: 'METHOD',
      name,
      data: {
        file,
        range: `${String(line)}:0-${String(line + (more.lines ?? 1) - 1)}:80`,
        name_range: `${String(line)}:4-${String(line)}:9`,
        ...numbers,
        ...more.data,
      },
    });
    return this;
  }

  /** A CALL in `from` with a CALLS edge of `status` to the SYMBOL that `to` DEFINES. */
  call(from: string, to: string, status = 'resolved'): this {
    const call = `${from}->${to}`;
    this.nodes.push({ id: call, type: 'CALL', data: {} }, { id: `S:${to}`, type: 'SYMBOL' });
    this.edges.push(
      { source: call, target: from, type: 'IN_SCOPE' },
      { source: call, target: `S:${to}`, type: 'CALLS', data: { status } },
      { source: to, target: `S:${to}`, type: 'DEFINES' },
    );
    return this;
  }

  get payload(): GraphPayload {
    return { seq: 0, nodes: this.nodes, edges: this.edges };
  }
}

/** `<name> <score> (<place>)` of each finding, in order. */
const places = (graph: Methods, settings: Partial<ComplexitySettings> = {}): string[] =>
  messages(graph.payload, withRule(settings)).map((message) =>
    message.replace(/^(\S+) has cognitive complexity (\d+) (\([^)]*\)).*$/, '$1 $2 $3'),
  );
const skippedOf = (graph: Methods, settings: Partial<ComplexitySettings> = {}) =>
  complexFunctions(graph.payload, withRule(settings)).skipped;

/** f at the floor, and g. */
const pair = () => new Methods().add('a.ts#f', 1, 15).add('a.ts#g', 2, 0);

/** A name that starts at `column` of line 1. */
const at = (column: number) => ({ data: { name_range: `1:${String(column)}-1:99` } });

/** `count` METHODs that start on line 1 of dist.js, the first with a score of 40, and one on line 9. */
const onOneLine = (count: number): Methods => {
  const graph = new Methods().add('src/a.ts#f', 1, 20).add('dist.js#far', 9, 30);
  for (let k = 0; k < count; k += 1) graph.add(`dist.js#m${String(k)}`, 1, k === 0 ? 40 : 0);
  return graph;
};

describe('complexity: the score, the place and the message', () => {
  // Ten scores. Rank: 1 more than the number above. p: the share no higher, rounded down: 10, 9, 9 and
  // 7 of 10.
  it('ranks among every METHOD that has a number, those under the floor too', () => {
    const graph = new Methods();
    [20, 18, 3, 16, 0, 18, 2, 1, 15, 0].forEach((score, k) => {
      graph.add(`a.ts#f${String(k)}`, k + 1, score);
    });
    expect(places(graph)).toEqual([
      'f0 20 (p100, rank 1 of 10)',
      'f1 18 (p90, rank 2 of 10)',
      'f3 16 (p70, rank 4 of 10)',
      'f5 18 (p90, rank 2 of 10)',
    ]);
  });

  it('rounds the percentile down', () => {
    const graph = new Methods().add('a.ts#f', 1, 30).add('a.ts#g', 2, 20).add('a.ts#h', 3, 1);
    // 2 of 3 is 66.67.
    expect(places(graph)).toEqual(['f 30 (p100, rank 1 of 3)', 'g 20 (p66, rank 2 of 3)']);
  });

  it('rounds it down from the exact share', () => {
    // 29 of 50 is 58 exactly, and 57.99999999999999 as 29 / 50 * 100.
    const graph = new Methods().add('a.ts#f', 100, 16);
    for (let k = 1; k <= 28; k += 1) graph.add(`a.ts#low${String(k)}`, k, 0);
    for (let k = 1; k <= 21; k += 1) graph.add(`b.ts#high${String(k)}`, k, 20);
    expect(places(graph)[0]).toBe('f 16 (p58, rank 22 of 50)');
  });

  it('writes every number', () => {
    const graph = new Methods().add('a.ts#f', 3, 17, {
      lines: 40,
      data: { cyclomatic_complexity: 12, max_nesting_depth: 3 },
    });
    expect(messages(graph.payload)).toEqual([
      'f has cognitive complexity 17 (p100, rank 1 of 1), cyclomatic 12, nesting 3, lines 40',
    ]);
  });

  it('reports what is above maxCognitive, never what is at it, at the severity set', () => {
    const graph = new Methods().add('a.ts#f', 1, 11).add('a.ts#g', 2, 10).add('a.ts#h', 3, 1);
    expect(places(graph)).toEqual([]);
    expect(places(graph, { maxCognitive: 10 })).toEqual(['f 11 (p100, rank 1 of 3)']);
    expect(places(graph, { maxCognitive: 0 })).toHaveLength(3);
    const { findings } = complexFunctions(
      graph.payload,
      withRule({ maxCognitive: 10, severity: 'error' }),
    );
    expect(findings.map(({ severity }) => severity)).toEqual(['error']);
  });

  it('counts the 1 for recursion in the rank and against the floor', () => {
    const graph = new Methods()
      .add('a.ts#f', 1, 15)
      .add('a.ts#g', 2, 16)
      .add('a.ts#h', 3, 15)
      .call('a.ts#f', 'a.ts#f');
    expect(places(graph)).toEqual([
      'f 16 (1 of it for recursion, p100, rank 1 of 3)',
      'g 16 (p100, rank 1 of 3)',
    ]);
  });

  it('a function in more than one cycle, or that calls itself in one too, has 1 for them all', () => {
    const graph = new Methods()
      .add('a.ts#f', 1, 20)
      .add('a.ts#g', 2, 0)
      .add('a.ts#h', 3, 0)
      .call('a.ts#f', 'a.ts#f')
      .call('a.ts#f', 'a.ts#g')
      .call('a.ts#g', 'a.ts#f')
      .call('a.ts#f', 'a.ts#h')
      .call('a.ts#h', 'a.ts#f');
    expect(places(graph)).toEqual(['f 21 (1 of it for recursion, p100, rank 1 of 3)']);
  });

  it('finds a cycle through others, and not what the cycle calls', () => {
    const graph = new Methods()
      .add('a.ts#f', 1, 15)
      .add('a.ts#g', 2, 0)
      .add('a.ts#h', 3, 0)
      .add('a.ts#leaf', 4, 15)
      .call('a.ts#f', 'a.ts#g')
      .call('a.ts#g', 'a.ts#h')
      .call('a.ts#h', 'a.ts#f')
      .call('a.ts#g', 'a.ts#leaf');
    expect(places(graph)).toEqual(['f 16 (1 of it for recursion, p100, rank 1 of 4)']);
  });

  it.each<[string, number | null, object]>([
    ['a.ts#damaged', null, { CFG: { 'no-tier': 1 } }],
    ['vendor/b.js#g', 0, {}],
  ])('a cycle through %s, which has no rank, is one', (other, score, skipped) => {
    const graph = new Methods()
      .add('a.ts#f', 1, 15)
      .add(other, 2, score)
      .call('a.ts#f', other)
      .call(other, 'a.ts#f');
    expect(places(graph)).toEqual(['f 16 (1 of it for recursion, p100, rank 1 of 1)']);
    expect(skippedOf(graph)).toStrictEqual(skipped);
  });

  it('a call of an overloaded function is one of its body, whichever comes first', () => {
    const graph = new Methods()
      .add('a.ts#sig', 1, null, { data: { bodiless: true } })
      .add('a.ts#f', 2, 15);
    graph.edges.push({ source: 'a.ts#sig', target: 'S:a.ts#f', type: 'DEFINES' });
    graph.call('a.ts#f', 'a.ts#f');
    expect(places(graph)).toEqual(['f 16 (1 of it for recursion, p100, rank 1 of 1)']);
    expect(skippedOf(graph)).toStrictEqual({ CFG: { 'no-body': 1 } });
  });

  it('a cycle needs each of its calls resolved: neither an ambiguous one nor a mention closes it', () => {
    const guessed = pair().call('a.ts#f', 'a.ts#g', 'ambiguous').call('a.ts#g', 'a.ts#f');
    expect(places(guessed)).toEqual([]);
    const mentioned = pair().call('a.ts#f', 'a.ts#g').call('M:a.ts', 'a.ts#f');
    mentioned.edges.push({
      source: 'a.ts#g',
      target: 'S:a.ts#f',
      type: 'REFERENCES',
      data: { status: 'resolved' },
    });
    expect(places(mentioned)).toEqual([]);
  });

  it.each(['ambiguous', 'unresolved', ''])('a CALLS edge of status %j makes no cycle', (status) => {
    const graph = new Methods().add('a.ts#f', 1, 15).call('a.ts#f', 'a.ts#f', status);
    expect(places(graph)).toEqual([]);
  });

  it('a call at module level, or in a class body, is no function of a cycle', () => {
    const graph = new Methods().add('a.ts#f', 1, 15).call('M:a.ts', 'a.ts#f');
    graph.nodes.push({ id: 'M:a.ts', type: 'MODULE', data: { file: 'a.ts', range: '1:0-9:0' } });
    graph.call('a.ts#f', 'M:a.ts');
    expect(places(graph)).toEqual([]);
  });

  it('a METHOD given twice is one', () => {
    const graph = new Methods().add('a.ts#f', 1, 20).add('a.ts#f', 1, 20).add('a.ts#g', 2, 1);
    expect(places(graph)).toEqual(['f 20 (p100, rank 1 of 2)']);
  });
});

describe('complexity: a METHOD with no number', () => {
  it('is counted, a signature apart, and is in no rank', () => {
    const graph = new Methods()
      .add('a.ts#f', 1, 20)
      .add('a.ts#damaged', 2, null)
      .add('a.ts#using', 3, null)
      .add('a.ts#signature', 4, null, { data: { bodiless: true } });
    expect(places(graph)).toEqual(['f 20 (p100, rank 1 of 1)']);
    expect(skippedOf(graph)).toStrictEqual({ CFG: { 'no-body': 1, 'no-tier': 2 } });
  });

  it('a METHOD whose number is 0 has one', () => {
    const graph = new Methods().add('a.ts#f', 1, 20).add('a.ts#g', 2, 0);
    expect(places(graph)).toEqual(['f 20 (p100, rank 1 of 2)']);
    expect(skippedOf(graph)).toStrictEqual({});
  });
});

describe('complexity: the top', () => {
  // By score, then file, line and column: b20, a18 (line 2), a18 (line 9), b18, c16.
  const graph = new Methods()
    .add('c.ts#c16', 1, 16)
    .add('b.ts#b18', 1, 18)
    .add('a.ts#late', 9, 18)
    .add('b.ts#b20', 7, 20)
    .add('a.ts#early', 2, 18)
    .add('a.ts#low', 1, 15);

  it.each<[number, string[], number | undefined]>([
    [1, ['b20'], 4],
    [2, ['early', 'b20'], 3],
    [3, ['early', 'late', 'b20'], 2],
    [4, ['early', 'late', 'b18', 'b20'], 1],
    [5, ['early', 'late', 'b18', 'b20', 'c16'], undefined],
    [0, ['early', 'late', 'b18', 'b20', 'c16'], undefined],
  ])('%i: the highest, in place order, and the rest counted', (top, found, below) => {
    expect(places(graph, { top }).map((line) => line.split(' ')[0])).toEqual(found);
    expect(skippedOf(graph, { top })).toStrictEqual(
      below === undefined ? {} : { METHOD: { 'below-top': below } },
    );
  });

  it('two at one score and line go by column, then id', () => {
    const tied = new Methods()
      .add('a.ts#z', 1, 20, at(30))
      .add('a.ts#y', 1, 20, at(10))
      .add('a.ts#x', 1, 20, at(30));
    expect(places(tied, { top: 1 })).toEqual(['y 20 (p100, rank 1 of 3)']);
    expect(places(tied, { top: 2 }).map((line) => line.split(' ')[0])).toEqual(['y', 'x']);
  });

  it('a function the cap leaves out still ranks', () => {
    expect(places(graph, { top: 1 })).toEqual(['b20 20 (p100, rank 1 of 6)']);
  });

  it('is 25 unless set', () => {
    const many = new Methods();
    for (let k = 1; k <= 27; k += 1) many.add(`a.ts#f${String(k)}`, k, 20);
    const { findings, skipped } = complexFunctions(many.payload, ANALYZE_DEFAULTS);
    expect(findings).toHaveLength(25);
    expect(skipped).toStrictEqual({ METHOD: { 'below-top': 2 } });
  });
});

describe('complexity: code that nobody here reads', () => {
  it('20 functions that start on one line make a bundle: none of its file is a finding or in a rank', () => {
    expect(places(onOneLine(20))).toEqual(['f 20 (p100, rank 1 of 1)']);
    expect(skippedOf(onOneLine(20))).toStrictEqual({ METHOD: { bundled: 2 } });
  });

  it('19 do not', () => {
    expect(places(onOneLine(19))).toEqual([
      'm0 40 (p100, rank 1 of 21)',
      'far 30 (p95, rank 2 of 21)',
      'f 20 (p90, rank 3 of 21)',
    ]);
    expect(skippedOf(onOneLine(19))).toStrictEqual({});
  });

  it('a METHOD with no number is one of the 20', () => {
    const graph = onOneLine(19).add('dist.js#damaged', 1, null);
    expect(places(graph)).toEqual(['f 20 (p100, rank 1 of 1)']);
    expect(skippedOf(graph)).toStrictEqual({ CFG: { 'no-tier': 1 }, METHOD: { bundled: 2 } });
  });

  it('nor do 20 on 20 lines, nor 10 on line 1 of each of two files', () => {
    const spread = new Methods().add('a.ts#f', 30, 20);
    for (let k = 1; k <= 20; k += 1) spread.add(`a.ts#m${String(k)}`, k, 0);
    expect(places(spread)).toEqual(['f 20 (p100, rank 1 of 21)']);
    const two = new Methods().add('a.ts#f', 1, 20);
    for (let k = 1; k <= 19; k += 1) two.add(`${k % 2 === 0 ? 'a' : 'b'}.ts#m${String(k)}`, 1, 0);
    expect(places(two)).toEqual(['f 20 (p100, rank 1 of 20)']);
  });

  it.each([
    'vendor/a.js',
    'lib/vendor/jquery/a.js',
    'src/vendored/a.ts',
    'pip/_vendor/rich/a.py',
    'third_party/a.py',
  ])('%s is vendored: not a finding, in no rank, counted', (file) => {
    const graph = new Methods().add('src/a.ts#f', 1, 20).add(`${file}#g`, 1, 40);
    expect(places(graph)).toEqual(['f 20 (p100, rank 1 of 1)']);
    expect(skippedOf(graph)).toStrictEqual({ METHOD: { vendored: 1 } });
  });

  it.each([
    'vendors/a.ts',
    'src/vendor.ts',
    'src/vendor_api/a.py',
    'src/my-vendor/a.ts',
    'vendoring/a.py',
    'third_party.py',
  ])('%s is not', (file) => {
    const graph = new Methods().add(`${file}#g`, 1, 40);
    expect(places(graph)).toEqual(['g 40 (p100, rank 1 of 1)']);
    expect(skippedOf(graph)).toStrictEqual({});
  });

  it('counts only what would be a finding, 1 for recursion included, a bundle first', () => {
    const graph = new Methods()
      .add('vendor/a.js#low', 1, 15)
      .add('vendor/a.js#recursive', 2, 15)
      .call('vendor/a.js#recursive', 'vendor/a.js#recursive')
      .add('vendor/a.js#nothing', 3, null)
      .add('vendor/b.js#high', 2, 40);
    for (let k = 0; k < 20; k += 1) graph.add(`vendor/b.js#m${String(k)}`, 1, 0);
    expect(skippedOf(graph)).toStrictEqual({
      CFG: { 'no-tier': 1 },
      METHOD: { bundled: 1, vendored: 1 },
    });
  });

  it('they take no place in the top', () => {
    const graph = new Methods()
      .add('vendor/a.js#g', 1, 40)
      .add('a.ts#f', 1, 20)
      .add('a.ts#h', 2, 19);
    expect(places(graph, { top: 1 })).toEqual(['f 20 (p100, rank 1 of 2)']);
    expect(skippedOf(graph, { top: 1 })).toStrictEqual({ METHOD: { 'below-top': 1, vendored: 1 } });
  });
});
