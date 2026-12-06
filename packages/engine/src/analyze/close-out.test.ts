// The Python close-out (U6c.2d, BMO-148; sprint 61). Controller decision 164b (owner decision 1C):
// import-cycle leaves out an IMPORT marked is_main_only (an import in the body of `if __name__ ==
// "__main__":`), tallied as skipped `main-only`, exactly as decision 152 does for type-only imports;
// platform branches and `try/except ImportError` fallbacks still count, and unresolved-import still
// checks a main-only import. Decision 164a: unresolved-import flags name-not-exported again, now that
// decision 137 gives tuple targets and `type` aliases their MEMBERs. Expected values come from the
// decisions, graph.ts's importsModuleEdges doc and the two rules' docs, applied by hand to each payload
// and to each workspace's Python source (rows and columns 0-based, counted from the source). Nothing is
// captured from running the rules.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import type { StoreTarget } from '../port';
import { importsModuleEdges, indexGraph } from './graph';
import { importCycles } from './import-cycle';
import { ANALYZE_DEFAULTS, type AnalyzeConfig } from './types';
import { unresolvedImports } from './unresolved-import';

const MOD = (file: string): string => `file:${file}:MODULE:$root`;

/**
 * A hand-built payload: one MODULE per file, and per `from>to:n:flags` entry one module-level IMPORT
 * of `from` (id `file:<from>:IMPORT:$root:<n>`, range row n) whose one name wrote no edge and carries
 * `target_module` `to` (a whole-module import), flags `t` (is_type_only) and `m` (is_main_only).
 */
function payload(files: readonly string[], imports: readonly string[]): GraphPayload {
  const nodes: GraphNode[] = files.map((file) => ({
    id: MOD(file),
    type: 'MODULE',
    data: { file, range: '1:0-50:0' },
  }));
  const edges: GraphEdge[] = [];
  for (const entry of imports) {
    const [from = '', rest = ''] = entry.split('>');
    const [to = '', n = '0', flags = ''] = rest.split(':');
    const id = `file:${from}:IMPORT:$root:${n}`;
    nodes.push({
      id,
      type: 'IMPORT',
      data: {
        file: from,
        range: `${String(Number(n) + 1)}:0-${String(Number(n) + 1)}:9`,
        source_text: to.replace(/\.py$/, ''),
        imported_names: [],
        is_type_only: flags.includes('t'),
        ...(flags.includes('m') ? { is_main_only: true } : {}),
        resolution_status: ['unresolved'],
        resolution_reason: ['module-binding'],
        target_module: [to],
      },
    });
    edges.push({ source: MOD(from), target: id, type: 'DECLARES' });
  }
  return { seq: 0, nodes, edges };
}

const FILES = ['a.py', 'b.py', 'c.py'];
const edgesOf = (p: GraphPayload, options: Parameters<typeof importsModuleEdges>[2]) =>
  importsModuleEdges(indexGraph(p), 'module-level', options);

const edge = (from: string, to: string) => ({
  from: MOD(from),
  to: MOD(to),
  via: `file:${from}:IMPORT:$root:0`,
});

describe('importsModuleEdges: skipMainOnly (decision 164b)', () => {
  // a -> b plain, b -> c main-only, c -> a main-only and type-only.
  const p = payload(FILES, ['a.py>b.py:0', 'b.py>c.py:0:m', 'c.py>a.py:0:tm']);

  it('leaves out a main-only IMPORT and counts it main-only; a type-only one counts type-only first', () => {
    expect(edgesOf(p, { wholeModule: true, skipTypeOnly: true, skipMainOnly: true })).toStrictEqual(
      {
        edges: [edge('a.py', 'b.py')],
        skipped: { 'main-only': 1, 'type-only': 1 },
      },
    );
  });

  it('skipMainOnly alone: both marked IMPORTs count main-only', () => {
    expect(edgesOf(p, { wholeModule: true, skipMainOnly: true })).toStrictEqual({
      edges: [edge('a.py', 'b.py')],
      skipped: { 'main-only': 2 },
    });
  });

  it('without it a main-only IMPORT is an edge like any other (anti-vacuity)', () => {
    expect(edgesOf(p, { wholeModule: true, skipTypeOnly: true })).toStrictEqual({
      edges: [edge('a.py', 'b.py'), edge('b.py', 'c.py')],
      skipped: { 'type-only': 1 },
    });
  });
});

describe('import-cycle leaves main-only imports out (decision 164b)', () => {
  it('a cycle that closes only through a main-only import is none; skipped main-only', () => {
    const p = payload(FILES, ['a.py>b.py:0', 'b.py>a.py:0:m', 'c.py>a.py:0']);
    expect(importCycles(p, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { IMPORTS: { 'main-only': 1 } },
    });
  });

  it('the same cycle without the mark is one finding (anti-vacuity)', () => {
    const p = payload(FILES, ['a.py>b.py:0', 'b.py>a.py:0', 'c.py>a.py:0']);
    expect(importCycles(p, ANALYZE_DEFAULTS).findings.map((f) => f.message)).toEqual([
      'import cycle: a.py -> b.py -> a.py',
    ]);
  });

  it('a second, unmarked import closing the same cycle still counts', () => {
    const p = payload(FILES, ['a.py>b.py:0', 'b.py>a.py:0:m', 'b.py>a.py:1']);
    const got = importCycles(p, ANALYZE_DEFAULTS);
    expect([got.findings.map((f) => f.message), got.skipped]).toStrictEqual([
      ['import cycle: a.py -> b.py -> a.py'],
      { IMPORTS: { 'main-only': 1 } },
    ]);
  });
});

// ── engine fixtures: Python workspaces indexed in memory ──

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function indexedPayload(spec: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-close-out-'));
  roots.push(root);
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
  const engine = createEngine({
    version: '0',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect(TARGET, { readOnly: false });
  const never = new AbortController().signal;
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
  return engine.inspect(session, { root });
}

const dataOf = (p: GraphPayload, id: string) => p.nodes.find((n) => n.id === id)?.data;

/**
 * dh/: stdlib's difflib -> heapq -> doctest -> difflib, where heapq imports doctest only under
 * `if __name__ == "__main__":` (CPython 3.12 heapq.py:600-602): no cycle. pl/: a.py imports b only
 * under a platform branch, and b imports a: a cycle. tx/: a.py imports b in a `try` with an
 * `except ImportError` fallback, and b imports a: a cycle.
 */
const CYCLES: Readonly<Record<string, string>> = {
  'dh/__init__.py': '',
  'dh/difflib.py': 'from dh.heapq import nlargest\n',
  'dh/heapq.py':
    'def nlargest():\n    pass\n\n\nif __name__ == "__main__":\n    import dh.doctest\n',
  'dh/doctest.py': 'import dh.difflib\n',
  'pl/__init__.py': '',
  'pl/a.py':
    'import sys\n\nif sys.platform == "win32":\n    from pl.b import f\n\n\ndef g():\n    pass\n',
  'pl/b.py': 'from pl.a import g\n\n\ndef f():\n    pass\n',
  'tx/__init__.py': '',
  'tx/a.py':
    'try:\n    from tx.b import f\nexcept ImportError:\n    f = None\n\n\ndef g():\n    pass\n',
  'tx/b.py': 'from tx.a import g\n\n\ndef f():\n    pass\n',
};

describe('import-cycle on an indexed payload (decision 164b)', () => {
  it('the main-only cycle is gone; the platform-branch and try/except cycles stay', async () => {
    const p = await indexedPayload(CYCLES);
    // Preconditions: heapq's guarded import is marked and found its module (only the mark leaves it
    // out): since sprint 93a (decision 303) a resolved IMPORTS edge to doctest.py's own SYMBOL, so
    // its carrier names that SYMBOL and holds no target_module (INV-28). The platform-branch import
    // is not marked.
    const guarded = dataOf(p, 'file:dh/heapq.py:IMPORT:$root:0');
    expect([
      guarded?.['is_main_only'],
      guarded?.['target_symbol'],
      guarded?.['target_module'],
    ]).toEqual([true, ['`dh/doctest.py`/'], undefined]);
    expect(dataOf(p, 'file:pl/a.py:IMPORT:$root:1')).not.toHaveProperty('is_main_only');

    expect(importCycles(p, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: pl/a.py -> pl/b.py -> pl/a.py',
          file: 'pl/a.py',
          range: { startRow: 3, startColumn: 4, endRow: 3, endColumn: 22 },
          nodeIds: ['file:pl/a.py:IMPORT:$root:1', MOD('pl/a.py'), MOD('pl/b.py')],
        },
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: tx/a.py -> tx/b.py -> tx/a.py',
          file: 'tx/a.py',
          range: { startRow: 1, startColumn: 4, endRow: 1, endColumn: 22 },
          nodeIds: ['file:tx/a.py:IMPORT:$root:0', MOD('tx/a.py'), MOD('tx/b.py')],
        },
      ],
      // pl/a.py's sys is not indexed.
      skipped: { IMPORTS: { 'module-not-found': 1, 'main-only': 1 } },
    });
  });
});

/**
 * nx/defs.py binds A, B, C by a nested tuple target with a star, D by a list target, E by a PEP 695
 * alias, and K's p and q at class level (decision 137); nx/use.py imports the five and K (resolved),
 * a name defs.py never binds (name-not-exported, decision 164a), and under `if __name__ ==
 * "__main__":` (decision 164b, still checked) a missing name and a missing relative module.
 */
const NAMES: Readonly<Record<string, string>> = {
  'nx/__init__.py': '',
  'nx/defs.py':
    'A, (B, *C) = 1, (2, 3, 4)\n[D] = [5]\ntype E = int\n\n\nclass K:\n    p, q = 1, 2\n',
  'nx/use.py':
    'from nx.defs import A, B, C, D, E\nfrom nx.defs import missing\nfrom nx.defs import K\n\n\n' +
    'if __name__ == "__main__":\n    from nx.defs import gone\n    from .absent import z\n',
};

const nameFinding = (n: number, row: number, start: number, end: number, message: string) => ({
  ruleId: 'unresolved-import',
  severity: 'warning',
  message: `unresolved import: ${message}`,
  file: 'nx/use.py',
  range: { startRow: row, startColumn: start, endRow: row, endColumn: end },
  nodeIds: [`file:nx/use.py:IMPORT:$root:${String(n)}`],
});

describe('unresolved-import on an indexed payload (decisions 137, 164a, 164b)', () => {
  it('tuple-target and alias names resolve; an unbound name and the main-only broken imports are flagged', async () => {
    const p = await indexedPayload(NAMES);
    const members = p.nodes
      .filter((n) => n.type === 'MEMBER')
      .map((n) => n.id.replace('file:nx/defs.py:MEMBER:', ''))
      .toSorted();
    expect(members).toEqual(['A', 'B', 'C', 'D', 'E', 'K.p', 'K.q']);
    expect(unresolvedImports(p, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        nameFinding(1, 1, 0, 27, 'missing from nx.defs (name-not-exported)'),
        nameFinding(3, 6, 4, 28, 'gone from nx.defs (name-not-exported)'),
        nameFinding(4, 7, 4, 25, 'z from .absent (module-not-found)'),
      ],
      // A, B, C, D, E and K.
      skipped: { IMPORTS: { resolved: 6 } },
    });
  });

  it("name-not-exported takes the config's severity", async () => {
    const p = await indexedPayload(NAMES);
    const config: AnalyzeConfig = {
      rules: {
        ...ANALYZE_DEFAULTS.rules,
        'unresolved-import': { enabled: true, severity: 'error' },
      },
    };
    const got = unresolvedImports(p, config).findings.map((f) => `${f.severity} ${f.message}`);
    expect(got).toEqual([
      'error unresolved import: missing from nx.defs (name-not-exported)',
      'error unresolved import: gone from nx.defs (name-not-exported)',
      'error unresolved import: z from .absent (module-not-found)',
    ]);
  });
});
