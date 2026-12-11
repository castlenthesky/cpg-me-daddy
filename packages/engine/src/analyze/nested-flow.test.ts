// Engine flow rules (unreachable-code, constant-condition, always-raises) on nested TypeScript
// METHODs over a real indexed workspace (sprint 9N1, BMO-228 S5; controller decision 396). Every
// expected value is derived by hand from the rules' doc comments (unreachable-code.ts,
// constant-condition.ts, always-raises.ts), ANALYZE_DEFAULTS severities (types.ts), emit.ts node ids
// and the source lines below; never from running code.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import type { StoreTarget } from '../port';
import { alwaysRaises } from './always-raises';
import { constantConditions } from './constant-condition';
import { ANALYZE_DEFAULTS, type Finding } from './types';
import { unreachableCode } from './unreachable-code';

const FILE = 'flow/nested.ts';
const P = `file:${FILE}`;
const FILE_PY = 'flow/nested.py';
const P_PY = `file:${FILE_PY}`;
const TARGET: StoreTarget = { host: '127.0.0.1', port: 1, graph: 'nested-flow' };

const NESTED_TS = [
  'export function f(): number {', // 1
  '  function u(): number {', // 2
  '    return 1;', // 3
  '    k();', // 4
  '  }', // 5
  '  function c(): void {', // 6
  '    if (true) {', // 7
  '      k();', // 8
  '    }', // 9
  '  }', // 10
  '  function r(): never {', // 11
  "    throw new Error('x');", // 12
  '  }', // 13
  '  return u();', // 14
  '}', // 15
  '',
].join('\n');

const NESTED_PY = [
  'def f():', // 1
  '    def u():', // 2
  '        return 1', // 3
  '        k()', // 4
  '    def c():', // 5
  '        if True:', // 6
  '            k()', // 7
  '    def r():', // 8
  '        raise ValueError("x")', // 9
  '    return u()', // 10
  '',
].join('\n');

async function indexedPayload(spec: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-nested-flow-'));
  await Promise.all(
    Object.entries(spec).map(async ([path, text]) => {
      const abs = join(root, ...path.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
  try {
    const engine = createEngine({
      version: '0',
      consumers: { inspect: false, store: 'memory', vscode: false },
    });
    const session = await engine.connect(TARGET, { readOnly: false });
    try {
      const never = new AbortController().signal;
      await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
      return await engine.inspect(session, { root });
    } finally {
      await session.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const COVERAGE_SUFFIX = /; (?:calls in functions|calls|functions): .*$/;

/** Picked finding fields only (tolerant of an additive `coverage` field and trailing coverage suffix). */
const pick = (f: Finding) => ({
  ruleId: f.ruleId,
  severity: f.severity,
  file: f.file,
  at: `${String(f.range.startRow + 1)}:${String(f.range.startColumn)}`,
  nodeIds: f.nodeIds,
  message: f.message.replace(COVERAGE_SUFFIX, ''),
});

const want = (
  ruleId: string,
  severity: string,
  at: string,
  nodeIds: readonly string[],
  message: string,
  file = FILE,
) => ({ ruleId, severity, file, at, nodeIds, message });

describe('flow rules attribute findings to nested TypeScript METHODs (BMO-228 S5)', () => {
  let payload: GraphPayload;
  beforeAll(async () => {
    payload = await indexedPayload({ [FILE]: NESTED_TS });
  });

  it('unreachable-code: reports k() in nested u, none for f, skipped empty', () => {
    const outcome = unreachableCode(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(pick)).toEqual([
      want(
        'unreachable-code',
        'warning',
        '4:4',
        [`${P}:STATEMENT:f.u:0`, `${P}:METHOD:f.u`],
        'unreachable code in u: no path from its entry reaches this expression',
      ),
    ]);
    expect(outcome.skipped).toEqual({});
  });

  it('constant-condition: reports if (true) in nested c, none for f, skipped empty', () => {
    const outcome = constantConditions(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(pick)).toEqual([
      want(
        'constant-condition',
        'warning',
        '7:4',
        [`${P}:CONTROL_STRUCTURE:f.c:0`, `${P}:METHOD:f.c`],
        'constant condition in c: this if is always true',
      ),
    ]);
    expect(outcome.skipped).toEqual({});
  });

  it('always-raises: reports nested r at its name range, none for f, skipped empty', () => {
    const outcome = alwaysRaises(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(pick)).toEqual([
      want(
        'always-raises',
        'info',
        '11:11',
        [`${P}:METHOD:f.r`, `${P}:CONTROL_STRUCTURE:f.r:0`],
        'always raises: every path through r ends in a raise',
      ),
    ]);
    expect(outcome.skipped).toEqual({});
  });
});

describe('flow rules attribute findings to nested Python METHODs (BMO-202 S7, decision 402)', () => {
  let payload: GraphPayload;
  beforeAll(async () => {
    payload = await indexedPayload({ [FILE_PY]: NESTED_PY });
  });

  it('unreachable-code: reports k() in nested u, none for f, skipped empty', () => {
    const outcome = unreachableCode(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(pick)).toEqual([
      want(
        'unreachable-code',
        'warning',
        '4:8',
        [`${P_PY}:STATEMENT:f.u:0`, `${P_PY}:METHOD:f.u`],
        'unreachable code in u: no path from its entry reaches this expression',
        FILE_PY,
      ),
    ]);
    expect(outcome.skipped).toEqual({});
  });

  it('constant-condition: reports if True in nested c, none for f, skipped empty', () => {
    const outcome = constantConditions(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(pick)).toEqual([
      want(
        'constant-condition',
        'warning',
        '6:8',
        [`${P_PY}:CONTROL_STRUCTURE:f.c:0`, `${P_PY}:METHOD:f.c`],
        'constant condition in c: this if is always true',
        FILE_PY,
      ),
    ]);
    expect(outcome.skipped).toEqual({});
  });

  it('always-raises: reports nested r at its name range, none for f, skipped empty', () => {
    const outcome = alwaysRaises(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(pick)).toEqual([
      want(
        'always-raises',
        'info',
        '8:8',
        [`${P_PY}:METHOD:f.r`, `${P_PY}:CONTROL_STRUCTURE:f.r:0`],
        'always raises: every path through r ends in a raise',
        FILE_PY,
      ),
    ]);
    expect(outcome.skipped).toEqual({});
  });
});
