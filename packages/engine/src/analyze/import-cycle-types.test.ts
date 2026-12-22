// import-cycle: cycles of type-only imports (loop 13 decision 587, item 4, reading A of S1/C1): a cycle
// whose every edge is type-only is one finding at `info` whatever the config; a type-only edge is an
// IMPORT with `is_type_only`, or with `type_specifiers_only` (every specifier `type`). A cycle that a
// value import takes part in keeps what it had: the config's severity when it closes without an
// `is_type_only` import (decision 152 leaves those out), nothing when it needs one. Expected values are
// applied by hand to the tables below.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import { importCycles } from './import-cycle';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding, type FindingSeverity } from './types';

const MOD = (file: string): string => `file:${file}:MODULE:$root`;
const FN = (file: string): string => `\`${file}\`/f().`;

/**
 * One IMPORT per line, `<file>:<line> <kind> <target>`: `value`, `type` (is_type_only), `inline`
 * (type_specifiers_only), each with a resolved IMPORTS edge to the target's `f`; `type*` a whole-module
 * type import (the carrier's target_module, no edge); `lazy` a deferred import() in a function; `fn-type`
 * a type import in a function body.
 */
function graph(table: string): GraphPayload {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const module = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const method = `file:${file}:METHOD:f`;
    nodes.push(
      { id: MOD(file), type: 'MODULE', data: { file, range: '1:0-100:0' } },
      { id: method, type: 'METHOD', data: { file, range: '90:0-91:8' } },
      { id: FN(file), type: 'SYMBOL', data: { fqn: FN(file) } },
    );
    edges.push(
      { source: MOD(file), target: method, type: 'DECLARES' },
      { source: method, target: FN(file), type: 'DEFINES' },
    );
  };
  for (const row of table.trim().split('\n')) {
    const [site = '', kind = '', target = ''] = row.trim().split(/\s+/);
    const [file = '', line = ''] = site.split(':');
    module(file);
    module(target);
    const id = `${file}:${line}`;
    const inFunction = kind === 'lazy' || kind === 'fn-type';
    nodes.push({
      id,
      type: 'IMPORT',
      data: {
        file,
        range: `${line}:0-${line}:30`,
        is_type_only: kind === 'type' || kind === 'type*' || kind === 'fn-type',
        ...(kind === 'inline' ? { type_specifiers_only: true } : {}),
        ...(kind === 'lazy' ? { is_dynamic: true, is_deferred: true } : {}),
        ...(kind === 'type*'
          ? {
              resolution_status: ['unresolved'],
              resolution_reason: ['module-binding'],
              target_module: [target],
            }
          : {}),
      },
    });
    edges.push({
      source: inFunction ? `file:${file}:METHOD:f` : MOD(file),
      target: id,
      type: 'DECLARES',
    });
    if (kind !== 'type*') {
      edges.push({ source: id, target: FN(target), type: 'IMPORTS', data: { status: 'resolved' } });
    }
  }
  return { seq: 0, nodes, edges };
}

const at = (severity: FindingSeverity): AnalyzeConfig => ({
  rules: { ...ANALYZE_DEFAULTS.rules, 'import-cycle': { enabled: true, severity } },
});
/** `<file>:<line> <severity> <message> [<nodeIds, a MODULE as its file>]`, line 1-based. */
const row = (f: Finding): string =>
  `${f.file}:${String(f.range.startRow + 1)} ${f.severity} ${f.message} [${f.nodeIds
    .map((id) => id.replace(/^file:(.*):MODULE:\$root$/, '$1'))
    .join(' ')}]`;
const cycles = (table: string, severity: FindingSeverity = 'error'): string[] =>
  importCycles(graph(table), at(severity)).findings.map(row);

describe('import-cycle: a cycle whose every edge is type-only is info (decision 587)', () => {
  it.each([
    ['import type both ways', 'type', 'type'],
    ['every specifier type both ways', 'inline', 'inline'],
    ['one of each', 'type', 'inline'],
    ['one of each, the other way', 'inline', 'type'],
    ['a whole-module import type', 'type*', 'type'],
  ])('%s', (_name, there, back) => {
    for (const severity of ['error', 'warning', 'info'] as const) {
      expect(cycles(`a.ts:3 ${there} b.ts\nb.ts:5 ${back} a.ts`, severity)).toEqual([
        'a.ts:3 info type-only import cycle: a.ts -> b.ts -> a.ts [a.ts:3 a.ts b.ts]',
      ]);
    }
  });

  it('names the shortest cycle through the least file, and the rest of the component', () => {
    expect(
      cycles(`
        c.ts:1 type b.ts
        b.ts:1 type c.ts
        a.ts:7 type b.ts
        a.ts:4 type b.ts
        b.ts:2 inline a.ts`),
    ).toEqual([
      "a.ts:4 info type-only import cycle: a.ts -> b.ts -> a.ts (3 modules in the cycle's component: a.ts, b.ts, c.ts) [a.ts:4 a.ts b.ts c.ts]",
    ]);
  });

  it('is located at a type-only import, though the same hop has a value import before it', () => {
    expect(cycles('a.ts:1 value b.ts\na.ts:2 type b.ts\nb.ts:1 type a.ts')).toEqual([
      'a.ts:2 info type-only import cycle: a.ts -> b.ts -> a.ts [a.ts:2 a.ts b.ts]',
    ]);
  });

  // r2: a component is told from its own edges, whatever leaves it or lies around it.
  it('a value import that leaves the component does not make it a load-time one', () => {
    expect(cycles('a.ts:1 inline b.ts\nb.ts:1 inline a.ts\na.ts:2 value c.ts')).toEqual([
      'a.ts:1 info type-only import cycle: a.ts -> b.ts -> a.ts [a.ts:1 a.ts b.ts]',
    ]);
  });

  it('inline imports both ways inside a larger type-only component: one finding', () => {
    expect(
      cycles('a.ts:1 inline b.ts\nb.ts:1 inline a.ts\nb.ts:2 type c.ts\nc.ts:1 type b.ts'),
    ).toEqual([
      "a.ts:1 info type-only import cycle: a.ts -> b.ts -> a.ts (3 modules in the cycle's component: a.ts, b.ts, c.ts) [a.ts:1 a.ts b.ts c.ts]",
    ]);
  });

  it('a lazy import between modules of one inline-type component adds no finding', () => {
    expect(
      cycles('a.ts:1 inline b.ts\nb.ts:1 inline c.ts\nc.ts:1 inline a.ts\na.ts:2 lazy c.ts'),
    ).toEqual([
      'a.ts:1 info type-only import cycle: a.ts -> b.ts -> c.ts -> a.ts [a.ts:1 a.ts b.ts c.ts]',
    ]);
  });

  // r2: the edges of an import type come out without the counts an ordinary edge or carrier gives.
  it('counts type-only once and nothing else, whatever the import type resolved to', () => {
    const { nodes, edges } = graph('a.ts:1 type b.ts\na.ts:2 type b.ts\na.ts:3 type b.ts');
    const payload: GraphPayload = {
      seq: 0,
      nodes: nodes.map((n) =>
        n.id === 'a.ts:2'
          ? {
              ...n,
              data: {
                ...n.data,
                resolution_status: ['unresolved'],
                resolution_reason: ['module-not-found'],
                target_module: [''],
              },
            }
          : n,
      ),
      edges: edges.flatMap((e) => {
        if (e.type !== 'IMPORTS') return [e];
        return e.source === 'a.ts:1' ? [{ ...e, data: { status: 'external' } }] : [];
      }),
    };
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { IMPORTS: { 'type-only': 3 } },
    });
  });

  it('counts every import type under type-only, as before, whether it is in a cycle or not', () => {
    const table = 'a.ts:1 type b.ts\nb.ts:1 type a.ts\nc.ts:1 type a.ts\nd.ts:1 inline a.ts';
    expect(importCycles(graph(table), ANALYZE_DEFAULTS).skipped).toStrictEqual({
      IMPORTS: { 'type-only': 3 },
    });
  });
});

describe('import-cycle: a mixed cycle keeps what it had (decision 587, reading A)', () => {
  it.each(['type', 'type*'])('a value import closed only by an %s one: no finding', (back) => {
    expect(cycles(`a.ts:1 value b.ts\nb.ts:1 ${back} a.ts`)).toEqual([]);
  });

  it("a value import closed by an inline type one: the config's severity", () => {
    const table = 'a.ts:1 value b.ts\nb.ts:1 inline a.ts';
    expect([cycles(table), cycles(table, 'warning')]).toEqual([
      ['a.ts:1 error import cycle: a.ts -> b.ts -> a.ts [a.ts:1 a.ts b.ts]'],
      ['a.ts:1 warning import cycle: a.ts -> b.ts -> a.ts [a.ts:1 a.ts b.ts]'],
    ]);
  });

  // Post-implementation (sabotage): the mark is `true`, as every optional mark of the schema is.
  it('an IMPORT whose type_specifiers_only is not true is a value import', () => {
    const { nodes, edges } = graph('a.ts:1 inline b.ts\nb.ts:1 inline a.ts');
    const payload = {
      seq: 0,
      nodes: nodes.map((n) =>
        n.id === 'b.ts:1' ? { ...n, data: { ...n.data, type_specifiers_only: false } } : n,
      ),
      edges,
    };
    expect(importCycles(payload, at('error')).findings.map(row)).toEqual([
      'a.ts:1 error import cycle: a.ts -> b.ts -> a.ts [a.ts:1 a.ts b.ts]',
    ]);
  });

  it("one value import anywhere in the component: one finding at the config's severity", () => {
    // a -> b -> c -> a is type-only, and a -> c -> a goes through the value import.
    expect(
      cycles('a.ts:1 inline b.ts\nb.ts:1 inline c.ts\nc.ts:1 inline a.ts\na.ts:2 value c.ts'),
    ).toEqual([
      "a.ts:2 error import cycle: a.ts -> c.ts -> a.ts (3 modules in the cycle's component: a.ts, b.ts, c.ts) [a.ts:2 a.ts c.ts b.ts]",
    ]);
  });

  it('a value import in the component but not on the cycle named: as before', () => {
    // a <-> b is type-only and b <-> c holds the value import: one component, named from a.
    expect(
      cycles('a.ts:1 inline b.ts\nb.ts:1 inline a.ts\nb.ts:2 value c.ts\nc.ts:1 inline b.ts'),
    ).toEqual([
      "a.ts:1 error import cycle: a.ts -> b.ts -> a.ts (3 modules in the cycle's component: a.ts, b.ts, c.ts) [a.ts:1 a.ts b.ts c.ts]",
    ]);
  });

  it('a value cycle whose modules import types both ways too: the value cycle alone', () => {
    expect(
      cycles('a.ts:1 value b.ts\nb.ts:1 value a.ts\na.ts:2 type b.ts\nb.ts:2 type a.ts'),
    ).toEqual(['a.ts:1 error import cycle: a.ts -> b.ts -> a.ts [a.ts:1 a.ts b.ts]']);
  });

  it('a value import beside an inline type one on the same hop: a load-time cycle', () => {
    expect(cycles('a.ts:1 inline b.ts\na.ts:2 value b.ts\nb.ts:1 inline a.ts')).toEqual([
      'a.ts:1 error import cycle: a.ts -> b.ts -> a.ts [a.ts:1 a.ts b.ts]',
    ]);
  });

  it('a type-only cycle between two value cycles: one finding each', () => {
    expect(
      cycles(`
        a.ts:1 value b.ts
        b.ts:1 value a.ts
        c.ts:1 value d.ts
        d.ts:1 value c.ts
        b.ts:2 type c.ts
        c.ts:2 type b.ts`),
    ).toEqual([
      'a.ts:1 error import cycle: a.ts -> b.ts -> a.ts [a.ts:1 a.ts b.ts]',
      'b.ts:2 info type-only import cycle: b.ts -> c.ts -> b.ts [b.ts:2 b.ts c.ts]',
      'c.ts:1 error import cycle: c.ts -> d.ts -> c.ts [c.ts:1 c.ts d.ts]',
    ]);
  });

  it('a type-only cycle that leaves a value cycle: one finding each', () => {
    expect(
      cycles('a.ts:1 value b.ts\nb.ts:1 value a.ts\nb.ts:2 type c.ts\nc.ts:1 type b.ts'),
    ).toEqual([
      'a.ts:1 error import cycle: a.ts -> b.ts -> a.ts [a.ts:1 a.ts b.ts]',
      'b.ts:2 info type-only import cycle: b.ts -> c.ts -> b.ts [b.ts:2 b.ts c.ts]',
    ]);
  });
});

describe('import-cycle: what is no type-only cycle', () => {
  it.each([
    ['a chain that does not come back', 'a.ts:1 type b.ts\nb.ts:1 type c.ts'],
    ['a module importing its own types', 'a.ts:1 type a.ts'],
    ['a type import in a function body', 'a.ts:1 type b.ts\nb.ts:1 fn-type a.ts'],
    ['a lazy import closed by an import type', 'a.ts:1 lazy b.ts\nb.ts:1 type a.ts'],
  ])('%s', (_name, table) => {
    expect(cycles(table)).toEqual([]);
  });

  it('a lazy import closed by an inline type import is the deferred cycle it was', () => {
    expect(cycles('a.ts:1 lazy b.ts\nb.ts:1 inline a.ts')).toEqual([
      'a.ts:1 info deferred import cycle: a.ts ~> b.ts -> a.ts [a.ts:1 a.ts b.ts]',
    ]);
  });
});

it('import-cycle on an indexed workspace: type-only, inline, mixed and value cycles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cpg-type-cycles-'));
  const files = {
    'type/a.ts': "import type { B } from './b';\nexport interface A { b: B }\n",
    'type/b.ts': "import type { A } from './a';\nexport interface B { a: A }\n",
    'inline/a.ts': "import { type B } from './b';\nexport interface A { b: B }\n",
    'inline/b.ts': "import { type A } from './a';\nexport interface B { a: A }\n",
    'mixed/a.ts':
      "import { b } from './b';\nexport interface A { b: number }\nexport const a = b;\n",
    'mixed/b.ts': "import type { A } from './a';\nexport const b = 1;\nexport type B = A;\n",
    'value/a.ts': "import { b } from './b';\nexport function a() { return b; }\n",
    'value/b.ts': "import { a } from './a';\nexport function b() { return a; }\n",
  };
  try {
    for (const [path, text] of Object.entries(files)) {
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      await mkdir(dirname(join(root, path)), { recursive: true });
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      await writeFile(join(root, path), text);
    }
    const engine = createEngine({
      version: '0',
      consumers: { inspect: false, store: 'memory', vscode: false },
    });
    const target = { host: '127.0.0.1', port: 0, graph: 'type-cycles' };
    const session = await engine.connect(target, { readOnly: false });
    const { signal } = new AbortController();
    await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, signal);
    const payload = await engine.inspect(session, { root });
    expect(
      importCycles(payload, ANALYZE_DEFAULTS).findings.map((f) => `${f.severity} ${f.message}`),
    ).toEqual([
      'info type-only import cycle: inline/a.ts -> inline/b.ts -> inline/a.ts',
      'info type-only import cycle: type/a.ts -> type/b.ts -> type/a.ts',
      'warning import cycle: value/a.ts -> value/b.ts -> value/a.ts',
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
