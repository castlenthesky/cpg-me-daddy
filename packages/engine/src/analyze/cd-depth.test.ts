// cd-depth (sprint 14B, loop 14 decision 651): the lines that conditions not around them decide. Expected
// values come by hand from the doc comment of cd-depth.ts, and each line's conditions from that of
// conditions.ts. Every case is a small workspace, indexed for real.

import { describe, expect, it } from 'vitest';
import { indexWith } from '../../test/support/indexed';
import { createEngine } from '../engine';
import { analyze } from './analyze';
import { hiddenConditions } from './cd-depth';
import {
  ANALYZE_DEFAULTS,
  type AnalyzeConfig,
  type CdDepthSettings,
  type RuleOutcome,
} from './types';

const indexed = (files: Readonly<Record<string, string>>) =>
  indexWith(
    createEngine({
      version: '0',
      consumers: { inspect: false, store: 'memory', vscode: false },
    }),
    files,
  );

/** The rule as it is tested here, whatever ships as its default: 4 hidden conditions, buried exits or not. */
const TESTED = { enabled: true, severity: 'info', minHidden: 4, minBuried: 0, top: 25 } as const;

const withRule = (settings: Partial<CdDepthSettings> = {}, maxCognitive = 15): AnalyzeConfig => ({
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    complexity: { ...ANALYZE_DEFAULTS.rules.complexity, maxCognitive },
    'cd-depth': { ...TESTED, ...settings },
  },
});

const run = async (
  files: Readonly<Record<string, string>>,
  settings: Partial<CdDepthSettings> = {},
  maxCognitive = 15,
): Promise<RuleOutcome> => hiddenConditions(await indexed(files), withRule(settings, maxCognitive));

/** `<file>:<line> <hidden of conditions> <name>` of each finding, in order. */
const found = ({ findings }: RuleOutcome): string[] =>
  findings.map(({ file, range, message }) => {
    const [, all, name, hidden] =
      /: (\d+) conditions? decides? whether line \d+ of (\S+) runs, (\d+|none) of them/.exec(
        message,
      ) ?? [];
    const count = hidden === 'none' ? all : hidden;
    return `${file}:${String(range.startRow + 1)} ${count} of ${all} ${name}`;
  });

/** `count` guards in a row. */
const guards = (count: number, exit = 'return;'): string =>
  Array.from({ length: count }, (_, k) => `  if (m.g${String(k)}) ${exit}`).join('\n');
/** A function of `count` guards and then `last`, on line `count` + 2. */
const guarded = (count: number, last = 'go(m);', name = 'send', exit = 'return;'): string =>
  `export function ${name}(m: any): any {\n${guards(count, exit)}\n  ${last}\n}\n`;

/** Two guards, an exit under two ifs, then the line: four hidden conditions, one exit buried. */
const buried = (exit: string): string => `export function send(m: any) {
  if (!m.a) return;
  if (!m.b) return;
  if (m.c) {
    if (m.d) ${exit};
  }
  const to = m.e;
  go(to);
}
`;

/** Three guards, a try whose handler is `handler`, then the call. */
const tried = (handler: string) => `export function f(m: any) {
${guards(3)}
  try { risky(m); } catch (e) { ${handler} }
  go(m);
}
`;

/** Four guards on eight lines, then `last`. */
const python = (last: string) =>
  `def f(m):\n${[1, 2, 3, 4].map((k) => `    if m.g${String(k)}:\n        return\n`).join('')}    ${last}\n`;

const names = (outcome: RuleOutcome) => found(outcome).map((line) => line.split(' ').at(-1));
/** `guarded` on one line. */
const onOneLine = (name: string) => guarded(4, 'go(m);', name).replaceAll('\n', ' ');

// Four guards are 4, and each if in the one before 1, 2, 3 and so on: 4 + 1 + 2 + 3 + 4 = 14, and the
// run of && 1 more.
const nested = (last: string) => `export function f(m: any) {
${guards(4)}
  if (m.a) if (m.b) if (m.c) if (m.d) ${last};
  go(m);
}
`;

/** Four ifs in a try, the exit of the first and three throws, and the handler. */
const thrown = (first: string) => `export function f(m: any) {
  try {
    if (m.a) ${first};
    if (m.b) throw new Error();
    if (m.c) throw new Error();
    if (m.d) throw new Error();
  } catch (e) { report(e); }
}
`;

/** Four guards, then `loop` on line 6 and a call on line 7. */
const looped = (loop: string) => `export function f(m: any) {
${guards(4)}
  ${loop}
    go(i);
}
`;

const filler = (count: number) =>
  Array.from({ length: count }, (_, k) => `function f${String(k)}() {}`).join(' ');

describe('cd-depth: the finding', () => {
  it('at the line, at info, naming the METHOD and the hidden conditions, in words', async () => {
    const payload = await indexed({ 'src/a.ts': buried('return') });
    const control = payload.nodes
      .filter((n) => n.data?.['control_structure_type'] === 'IF')
      .map((n) => n.id)
      .toSorted();
    // The conditions of the lines: 0 and 1 for each guard and its return, so 0, 1, 1, 2; then 2, 3, 4 for
    // the two ifs and the return; 4 and 4 after them. 21 over 9.
    const want = {
      ruleId: 'cd-depth',
      severity: 'info',
      message:
        'hidden conditions: 4 conditions decide whether line 8 of send runs, none of them around it; exits at lines 2, 3, 5 skip it; depth max 4, mean 2.3, nesting 2',
      file: 'src/a.ts',
      range: { startRow: 7, startColumn: 2, endRow: 7, endColumn: 9 },
    };
    const outcome = hiddenConditions(payload, withRule());
    expect(outcome).toMatchObject({ findings: [want], skipped: {} });
    expect(outcome.findings[0]).not.toHaveProperty('coverage');
    const [line, method, ...conditions] = outcome.findings[0]?.nodeIds ?? [];
    expect(payload.nodes.find((n) => n.id === line)?.type).toBe('STATEMENT');
    expect(method).toBe(payload.nodes.find((n) => n.type === 'METHOD')?.id);
    expect(conditions).toHaveLength(4);
    expect(conditions.toSorted()).toEqual(control);

    const all = analyze(payload, withRule());
    expect(all.findings.filter((f) => f.ruleId === 'cd-depth')).toStrictEqual(outcome.findings);
    expect(all.skipped['cd-depth']).toStrictEqual({});
  });

  it('counts the conditions around the line apart, and names the conditions in source order', async () => {
    const source = `export function f(m: any, xs: any[]) {
  for (const x of xs) {
${guards(4, 'continue;')}
    go(x);
  }
}
`;
    const payload = await indexed({ 'a.ts': source });
    const { findings } = hiddenConditions(payload, withRule());
    // 0 for the loop; 1 and 2, 2 and 3, 3 and 4, 4 and 5 for the guards; 5. 29 over 10.
    expect(findings.map((f) => f.message)).toEqual([
      'hidden conditions: 5 conditions decide whether line 7 of f runs, 4 of them not around it; exits at lines 3, 4, 5, 6 skip it; depth max 5, mean 2.9, nesting 2',
    ]);
    const rows = findings[0]?.nodeIds.slice(2);
    const guardIds = [3, 4, 5, 6].map((row) => {
      const at = payload.nodes.find(
        (n) =>
          n.data?.['control_structure_type'] === 'IF' &&
          String(n.data?.['range']).startsWith(`${String(row)}:`),
      );
      return at?.id ?? `no IF at ${String(row)}`;
    });
    expect(rows).toEqual(guardIds);
  });

  it('one condition and one exit are said as one', async () => {
    const { findings } = await run({ 'a.ts': guarded(1) }, { minHidden: 1 });
    // 0, 1 and 1: 2 over 3.
    expect(findings.map((f) => f.message)).toEqual([
      'hidden conditions: 1 condition decides whether line 3 of send runs, none of them around it; the exit at line 2 skips it; depth max 1, mean 0.7, nesting 1',
    ]);
  });

  it.each([
    [5, 'exits at lines 2, 3, 4, 5, 6 skip it'],
    [6, 'exits at lines 2, 3, 4, 5, 6 and 1 more skip it'],
    [8, 'exits at lines 2, 3, 4, 5, 6 and 3 more skip it'],
  ])('names five lines of %i', async (count, words) => {
    const { findings } = await run({ 'a.ts': guarded(count) });
    expect(findings[0]?.message).toContain(`; ${words}; `);
  });

  it('names a line with two exits once', async () => {
    const source = `export function f(m: any) {
  if (m.a) return; if (m.b) return;
  if (m.c) return; if (m.d) throw new Error();
  go(m);
}
`;
    const { findings } = await run({ 'a.ts': source });
    expect(findings[0]?.message).toContain('; exits at lines 2, 3 skip it; ');
  });

  it('the mean has one decimal, 0 too', async () => {
    const source = guarded(4, 'go(m);', 'f').replace('{\n', '{\n  const x = m.x;\n');
    const { findings } = await run({ 'a.ts': source });
    // 0; 0 and 1, 1 and 2, 2 and 3, 3 and 4; 4. 20 over 10.
    expect(findings[0]?.message).toContain('; depth max 4, mean 2.0, nesting 1');
  });

  it('is at the severity set', async () => {
    const { findings } = await run({ 'a.ts': guarded(4) }, { severity: 'warning' });
    expect(findings.map((f) => f.severity)).toEqual(['warning']);
  });
});

describe('cd-depth: which lines', () => {
  it('four hidden conditions and not three, unless set', async () => {
    const files = { 'a.ts': guarded(3), 'b.ts': guarded(4) };
    expect(found(await run(files))).toEqual(['b.ts:6 4 of 4 send']);
    expect(found(await run(files, { minHidden: 3 }))).toHaveLength(2);
    expect(found(await run(files, { minHidden: 5 }))).toEqual([]);
  });

  it('conditions around the line are not hidden', async () => {
    const source = `export function f(m: any) {
  if (m.a) return;
  if (m.b) return;
  if (m.c) return;
  if (m.d) { if (m.e) { if (m.f) { go(m); } } }
}
`;
    expect(found(await run({ 'a.ts': source }))).toEqual([]);
    expect(found(await run({ 'a.ts': source }, { minHidden: 3 }))).toEqual(['a.ts:5 3 of 6 f']);
  });

  it('a try whose handlers never skip the line adds none', async () => {
    expect(found(await run({ 'a.ts': tried('log(e);') }))).toEqual([]);
    expect(found(await run({ 'a.ts': tried('return;') }))).toEqual(['a.ts:6 4 of 4 f']);
  });

  it.each([
    ['a return', 'return m;'],
    ['a list of checks, its last line true', 'return true;', 'return false;'],
    ['a throw', 'throw new Error();'],
    ['a declaration', 'const x = go(m);'],
    ['an if', 'if (m.z) { }'],
  ])('%s is no line that does something', async (_name, last, exit = 'return;') => {
    expect(found(await run({ 'a.ts': guarded(4, last, 'f', exit) }))).toEqual([]);
  });

  it('an assignment is one in TypeScript, and not in Python', async () => {
    const files = {
      'a.ts': guarded(4, 'm.sent = 1;'),
      'b.py': python('m.sent = 1'),
      'c.py': python('m.send()'),
    };
    expect(found(await run(files))).toEqual(['a.ts:6 4 of 4 send', 'c.py:10 4 of 4 f']);
  });

  it('one finding a METHOD: the line with the most, the first of those', async () => {
    const source = `export function f(m: any) {
${guards(4)}
  first(m);
  if (m.x) return;
  second(m);
  third(m);
}
`;
    expect(found(await run({ 'a.ts': source }))).toEqual(['a.ts:8 5 of 5 f']);
  });

  it('with minBuried, that many silent exits stand under two of them', async () => {
    const twice = buried('return').replace('if (m.d)', 'if (m.f) return; if (m.d)');
    const files = {
      'flat.ts': guarded(4),
      'loud.ts': buried('throw new Error()'),
      'silent.ts': buried('return'),
      'twice.ts': twice,
    };
    const flat = ['flat.ts:6 4 of 4 send', 'loud.ts:8 4 of 4 send', 'silent.ts:8 4 of 4 send'];
    expect(found(await run(files))).toEqual([...flat, 'twice.ts:8 5 of 5 send']);
    expect(found(await run(files, { minBuried: 1 }))).toEqual([
      'silent.ts:8 4 of 4 send',
      'twice.ts:8 5 of 5 send',
    ]);
    expect(found(await run(files, { minBuried: 2 }))).toEqual(['twice.ts:8 5 of 5 send']);
  });

  it('the line is the one with the most of those with buried exits enough', async () => {
    const source = `export function f(m: any) {
  if (m.k) {
${guards(4)}
    one(m);
    return;
  }
  if (m.c) { if (m.d) return; }
  two(m);
}
`;
    const files = { 'a.ts': source };
    // Below m.k, one() has the four guards hidden, none of them under two; two() has m.k, m.c and m.d.
    expect(found(await run(files, { minHidden: 3 }))).toEqual(['a.ts:7 4 of 5 f']);
    expect(found(await run(files, { minHidden: 3, minBuried: 1 }))).toEqual(['a.ts:11 3 of 3 f']);
  });

  it('a line that no exit skips is none: each throw leads to it', async () => {
    const none = { findings: [], skipped: {} };
    expect(await run({ 'a.ts': thrown('throw new Error()') })).toStrictEqual(none);
    expect(found(await run({ 'a.ts': thrown('return') }))).toEqual(['a.ts:7 4 of 5 f']);
  });

  it('the head of a for (;;) is no line that does something, an update that is all it does is', async () => {
    const head = looped('for (let i = 0; i < m.n; i += 1)');
    expect(found(await run({ 'a.ts': head }))).toEqual(['a.ts:7 4 of 5 f']);
    const all = looped('for (; m.next(); m.step());');
    expect(found(await run({ 'a.ts': all }))).toEqual(['a.ts:6 4 of 5 f']);
  });

  it('a buried jump that leads on to the line is none of them', async () => {
    // The break stands under the loop and two ifs, all hidden conditions of the line: it keeps the throw away.
    const source = `export function f(m: any, xs: any[]) {
${guards(4)}
  for (const x of xs) { if (x.a) { if (x.b) break; } if (x.c) throw new Error(); }
  go(m);
}
`;
    expect(found(await run({ 'a.ts': source }))).toEqual(['a.ts:7 8 of 8 f']);
    expect(found(await run({ 'a.ts': source }, { minBuried: 1 }))).toEqual([]);
  });
});

describe('cd-depth: the top', () => {
  // By hidden conditions, then file, line and column: b 6, a 5 (line 1), a 5 (line 9), c 5, a 4.
  const files = {
    'a.ts': `${guarded(5, 'go(m);', 'early')}${guarded(5, 'go(m);', 'late')}${guarded(4, 'go(m);', 'low')}`,
    'b.ts': guarded(6, 'go(m);', 'most'),
    'c.ts': guarded(5, 'go(m);', 'other'),
  };

  it.each<[number, string[], number | undefined]>([
    [1, ['most'], 4],
    [2, ['early', 'most'], 3],
    [3, ['early', 'late', 'most'], 2],
    [4, ['early', 'late', 'most', 'other'], 1],
    [5, ['early', 'late', 'low', 'most', 'other'], undefined],
    [0, ['early', 'late', 'low', 'most', 'other'], undefined],
  ])('%i: the most, in place order, and the rest counted', async (top, listed, below) => {
    const outcome = await run(files, { top });
    expect(names(outcome)).toEqual(listed);
    expect(outcome.skipped).toStrictEqual(
      below === undefined ? {} : { METHOD: { 'below-top': below } },
    );
  });

  it('two at one count and line go by column', async () => {
    const outcome = await run({ 'a.ts': `${onOneLine('z')}${onOneLine('y')}\n` }, { top: 1 });
    expect(names(outcome)).toEqual(['z']);
  });
});

describe('cd-depth: what is left out, and counted', () => {
  it('a METHOD with no body and one with no tier, never as 0', async () => {
    const outcome = await run({
      'a.ts': `interface Goes { go(n: number): void }
export function f(m: any) {
  using held = open(m);
${guards(4)}
  go(held);
}
`,
    });
    expect(outcome).toStrictEqual({
      findings: [],
      skipped: { CFG: { 'no-body': 1, 'no-tier': 1 } },
    });
  });

  it('a METHOD with an endless loop, whose other lines are judged', async () => {
    const outcome = await run({
      'a.ts': `export function f(m: any) {
  if (m.loop) { while (true) { tick(); } }
${guards(4)}
  go(m);
}
export function g() { while (true) { tick(); } }
`,
    });
    expect(found(outcome)).toEqual(['a.ts:7 4 of 4 f']);
    expect(outcome.skipped).toStrictEqual({ CFG: { 'endless-loop': 2 } });
  });

  it('a METHOD with a jump to a label that goes to a finally', async () => {
    const outcome = await run({
      'a.ts': `export function f(m: any, xs: any[]) {
${guards(4)}
  outer: for (const x of xs) {
    for (const y of x) {
      try { if (y) continue outer; } finally { close(y); }
    }
  }
  go(m);
}
`,
    });
    expect(outcome).toStrictEqual({ findings: [], skipped: { CFG: { 'finally-label': 1 } } });
  });

  it('a function above the floor of complexity, not one at it', async () => {
    const at = { 'a.ts': nested('go(m.x && m.y)') };
    const above = { 'a.ts': nested('go(m.x && m.y || m.z)') };
    // The call in the ifs has the four guards hidden too, and comes first.
    expect(found(await run(at))).toEqual(['a.ts:6 4 of 8 f']);
    expect((await run(at)).skipped).toStrictEqual({});
    expect(await run(above)).toStrictEqual({ findings: [], skipped: { METHOD: { complex: 1 } } });
    expect(found(await run(above, {}, 16))).toHaveLength(1);
    expect((await run(at, {}, 14)).skipped).toStrictEqual({ METHOD: { complex: 1 } });
  });

  it('the 1 that complexity adds for recursion is not in it', async () => {
    const files = { 'a.ts': nested('f(m.x && m.y)') };
    expect(found(await run(files))).toEqual(['a.ts:6 4 of 8 f']);
    expect((await run(files)).skipped).toStrictEqual({});
  });

  it('is left out whether or not complexity is on', async () => {
    const payload = await indexed({ 'a.ts': nested('go(m.x && m.y || m.z)') });
    const { rules } = withRule();
    const off = { rules: { ...rules, complexity: { ...rules.complexity, enabled: false } } };
    const { findings, skipped } = hiddenConditions(payload, off);
    expect({ findings, skipped }).toStrictEqual({
      findings: [],
      skipped: { METHOD: { complex: 1 } },
    });
  });

  it('a function with too few buried exits is not counted', async () => {
    expect(await run({ 'vendor/a.ts': guarded(4) }, { minBuried: 1 })).toStrictEqual({
      findings: [],
      skipped: {},
    });
  });

  it('a function above it with no such line is not counted', async () => {
    const source = nested('go(m.x && m.y || m.z)');
    expect(await run({ 'a.ts': source }, { minHidden: 5 })).toStrictEqual({
      findings: [],
      skipped: {},
    });
  });

  it('a function in a bundle, or in a directory of other people, before how complex it is', async () => {
    const complex = nested('go(m.x && m.y || m.z)');
    const outcome = await run({
      'bundle.ts': `${filler(20)}\n${guarded(4)}`,
      'nineteen.ts': `${filler(19)}\n${guarded(4)}`,
      'vendor/a.ts': guarded(4),
      'vendor/b.ts': complex,
      'vendor/bundle.ts': `${filler(20)}\n${complex}`,
      'vendors/a.ts': guarded(4),
    });
    expect(found(outcome)).toEqual(['nineteen.ts:7 4 of 4 send', 'vendors/a.ts:6 4 of 4 send']);
    expect(outcome.skipped).toStrictEqual({ METHOD: { bundled: 2, vendored: 2 } });
  });

  it('those left out take no place in the top', async () => {
    const outcome = await run(
      { 'a.ts': guarded(4), 'b.ts': guarded(4), 'vendor/a.ts': guarded(9) },
      { top: 1 },
    );
    expect(found(outcome)).toEqual(['a.ts:6 4 of 4 send']);
    expect(outcome.skipped).toStrictEqual({ METHOD: { 'below-top': 1, vendored: 1 } });
  });
});
