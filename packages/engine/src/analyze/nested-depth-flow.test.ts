// Engine unreachable-code rule on a depth-two nested TypeScript METHOD over a real indexed
// workspace (sprint 9N2, BMO-181 S1; controller decision 399). Every expected value is derived by
// hand from BMO-181 criterion S1, unreachable-code.ts's doc comment (ruleId, message format,
// nodeIds order, skipped tally), ANALYZE_DEFAULTS severity (types.ts), emit.ts node ids and the
// source lines below; never from running code.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import type { StoreTarget } from '../port';
import { ANALYZE_DEFAULTS, type Finding } from './types';
import { unreachableCode } from './unreachable-code';

const FILE = 'flow/depth.ts';
const P = `file:${FILE}`;
const TARGET: StoreTarget = { host: '127.0.0.1', port: 1, graph: 'nested-depth-flow' };

const DEPTH_TS = [
  'export function g() {', // 1
  '  const inner = (x: number) => {', // 2
  '    function deeper() {', // 3
  '      return 2;', // 4
  '      k();', // 5
  '    }', // 6
  '    return deeper() + x;', // 7
  '  };', // 8
  '  return inner(1);', // 9
  '}', // 10
  '',
].join('\n');

async function indexedPayload(spec: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-nested-depth-flow-'));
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

describe('unreachable-code on a depth-two nested TypeScript METHOD (BMO-181 S1, decision 399)', () => {
  let payload: GraphPayload;
  beforeAll(async () => {
    payload = await indexedPayload({ [FILE]: DEPTH_TS });
  });

  it('reports unreachable k() in depth-two deeper at 5:6, with none skipped', () => {
    const outcome = unreachableCode(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map(pick)).toEqual([
      {
        ruleId: 'unreachable-code',
        severity: 'warning',
        file: FILE,
        at: '5:6',
        nodeIds: [`${P}:STATEMENT:g.inner.deeper:0`, `${P}:METHOD:g.inner.deeper`],
        message: 'unreachable code in deeper: no path from its entry reaches this expression',
      },
    ]);
    expect(outcome.skipped).toEqual({});
  });
});
