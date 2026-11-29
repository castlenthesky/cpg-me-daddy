// U6d.1c (BMO-144 acceptance 3, 6 and 7; sprint 53 letter c): the hub rule. Expected values: the doc
// comment of analyze/hub.ts and letter c, worked by hand from each table below (the counts are in the
// comments). Nothing is captured from running hubs.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { hubs } from './hub';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding, type HubSettings } from './types';

const MOD = (file: string): string => `M:${file}`;
const SYM = (ref: string): string => `S:${ref}`;
const fileOfRef = (ref: string): string => ref.split('#')[0] ?? '';

/** `<ref>` resolved, `<ref>@<status>`, `<ref>@` with no status. */
function callee(spec: string): { readonly ref: string; readonly status: string | undefined } {
  const at = spec.indexOf('@');
  if (at === -1) return { ref: spec, status: 'resolved' };
  const status = spec.slice(at + 1);
  return { ref: spec.slice(0, at), status: status === '' ? undefined : status };
}

class Graph {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  private readonly ids = new Set<string>();
  private serial = 0;

  node(id: string, type: string, data: Readonly<Record<string, unknown>>, name?: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.add(id);
    this.nodes.push(name === undefined ? { id, type, data } : { id, type, name, data });
    return true;
  }

  edge(source: string, type: string, target: string, status?: string): void {
    const data = status === undefined ? undefined : { status };
    this.edges.push(data === undefined ? { source, target, type } : { source, target, type, data });
  }

  /** A MODULE at 1:0 that DEFINES S:<file>, named apart from its file. */
  module(file: string): void {
    const name = file.replace(/\.py$/, '').replaceAll('/', '.');
    if (this.node(MOD(file), 'MODULE', { file, range: '1:0-300:0' }, name)) {
      this.edge(MOD(file), 'DEFINES', SYM(file));
    }
  }

  /** The scope a site names: `<file>` its MODULE, `<file>#<name>` that METHOD. */
  site(site: string): string {
    this.module(fileOfRef(site));
    return site.includes('#') ? site : MOD(site);
  }

  statement(text: string): void {
    const [verb = '', first = '', second = '', third] = text.split(/\s+/);
    this.serial += 1;
    const id = `${verb}${this.serial}`;
    if (verb === 'def' || verb === 'class') {
      const file = fileOfRef(first);
      const name = first.slice(file.length + 1);
      const [line = 0, col = 4] = second.split(':').map(Number);
      const data =
        verb === 'def'
          ? {
              file,
              range: `${line}:0-${line + 1}:0`,
              name_range: `${line}:${col}-${line}:${col + name.length}`,
            }
          : { file, range: `${line}:0-${line + 5}:0` };
      this.module(file);
      this.node(first, verb === 'def' ? 'METHOD' : 'TYPE_DECL', data, name);
      this.edge(MOD(file), 'DECLARES', first);
      this.edge(first, 'DEFINES', SYM(third ?? first));
    } else if (verb === 'import') {
      const scope = this.site(first);
      this.node(id, 'IMPORT', {
        file: fileOfRef(first),
        range: `${this.serial}:0-${this.serial}:20`,
      });
      this.edge(scope, 'DECLARES', id);
      if (second === '-') return;
      const { ref, status } = callee(second);
      if (status === 'resolved') this.module(ref);
      this.edge(id, 'IMPORTS', SYM(ref), status);
    } else if (verb === 'call') {
      const file = first === '-' ? 'nowhere.py' : fileOfRef(first);
      this.node(id, 'CALL', { file, range: `${this.serial}:0-${this.serial}:20` });
      if (first !== '-') this.edge(id, 'IN_SCOPE', this.site(first));
      if (second === '-') return;
      for (const spec of second.split(',')) {
        const { ref, status } = callee(spec);
        this.edge(id, 'CALLS', SYM(ref), status);
      }
    } else {
      throw new Error(`unknown statement: ${text}`);
    }
  }
}

/**
 * One statement per line or per `;`, `#` starts a comment:
 * - `def <file>#<name> <line>[:<col>] [<ref>]`: a METHOD its file's MODULE DECLARES, named at (line,
 *   col; col 4 by default), that DEFINES S:<ref> (its own ref by default).
 * - `class <file>#<name> <line>`: a TYPE_DECL, at line:0 with no name range, that DEFINES its SYMBOL.
 * - `import <site> <to>[@<status>]`: an IMPORT that the site DECLARES (`<file>`: its MODULE;
 *   `<file>#<name>`: that METHOD), with an IMPORTS edge to S:<to>, the SYMBOL <to>'s MODULE DEFINES;
 *   `-`: no edge.
 * - `call <site> <callee>[,<callee>]`: a CALL IN_SCOPE of the site (`-`: none) with a CALLS edge to
 *   S:<callee> for each callee; `-`: no edge.
 */
function graph(table: string): GraphPayload {
  const g = new Graph();
  for (const raw of table.split(/[\n;]/)) {
    const text = raw.replace(/#\s.*$/, '').trim();
    if (text !== '') g.statement(text);
  }
  return { seq: 0, nodes: g.nodes, edges: g.edges };
}

/** A finding as one line: rule/severity file start-end message | nodeIds. */
function show(f: Finding): string {
  const r = f.range;
  const range = `${r.startRow}:${r.startColumn}-${r.endRow}:${r.endColumn}`;
  return `${f.ruleId}/${f.severity} ${f.file} ${range} ${f.message} | ${f.nodeIds.join(' ')}`;
}

const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

const withHub = (hub: Partial<HubSettings>): AnalyzeConfig => ({
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    hub: { ...ANALYZE_DEFAULTS.rules.hub, severity: 'warning', ...hub },
  },
});

// ── modules: fan-in B 4 (g a c d; g only from a function), c 3 (a d g), d 2 (a c), e 1, a 1 (d), g 0;
//    fan-out a 4 (e d c B), d 3 (B a c), c 2 (B d), g 2 (B c), e 0, B 0. ──

const MODULES = `
  def g.py#run 4
  import g.py#run B.py      # an import in a function counts (R6)
  import d.py B.py
  import d.py a.py
  import a.py e.py
  import a.py d.py
  import a.py c.py
  import a.py B.py
  import c.py B.py
  import c.py d.py
  import d.py B.py          # a second import of B by d: one importer
  import d.py c.py
  import g.py c.py
  import e.py ext.py@external
  import g.py#run -         # in a function, no IMPORTS edge
  import e.py e.py          # a self-import is no ModuleEdge
`;

const M = '0:0-299:0';

// ── METHODs: fan-in f 6 (g h k M:b.py q z), r 3 (k r q), p 3 and q 3 (f g h: q DEFINES p's SYMBOL too),
//    k 2 (M:b.py z); fan-out h 3 (f p Box), g 2, k 2, q 2, z 2, r 1, f 1 (only p is usable). ──

const METHODS = `
  def a.py#f 10
  def a.py#g 20
  def a.py#h 30
  def b.py#k 5
  def b.py#r 15
  class b.py#Box 40
  def c.py#p 3
  def c.py#q 8 c.py#p
  def c.py#z 12
  call a.py#g a.py#f
  call a.py#g a.py#f        # g calls f twice: one caller
  call a.py#g c.py#p
  call a.py#g c.py#p@       # an edge with no status
  call a.py#h a.py#f
  call a.py#h c.py#p
  call a.py#h b.py#Box      # a class's SYMBOL is a callee
  call b.py#k b.py#r
  call b.py#k a.py#f
  call b.py#r b.py#r        # recursive: r is its own caller
  call b.py a.py#f          # at module level: the MODULE is the caller
  call b.py b.py#k
  call - a.py#f             # no IN_SCOPE: no caller
  call - ext.py#w@external
  call a.py#f c.py#p,ext.py#x@external
  call a.py#f a.py#gone     # resolved, but nothing DEFINES it
  call a.py#f c.py#p@ambiguous
  call a.py#f -             # no CALLS edge
  call c.py#q a.py#f
  call c.py#q b.py#r
  call c.py#z a.py#f
  call c.py#z b.py#k
`;

describe('hub (BMO-144 acceptance 3; letter c)', () => {
  it('module rankings: distinct importers and imports, R6 any-level, top 2 by count', () => {
    const got = hubs(graph(MODULES), withHub({ top: 2, minCount: 2 }));
    expect(got.findings.map(show)).toStrictEqual(
      lines(`
        hub/warning B.py ${M} module B.py: fan-in 4 (modules that import it) | M:B.py M:a.py M:c.py M:d.py M:g.py
        hub/warning a.py ${M} module a.py: fan-out 4 (modules it imports) | M:a.py M:B.py M:c.py M:d.py M:e.py
        hub/warning c.py ${M} module c.py: fan-in 3 (modules that import it) | M:c.py M:a.py M:d.py M:g.py
        hub/warning d.py ${M} module d.py: fan-out 3 (modules it imports) | M:d.py M:B.py M:a.py M:c.py
      `),
    );
  });

  it('with room in the ranking: a count at minCount enters, one below does not', () => {
    const got = hubs(graph(MODULES), withHub({ top: 10, minCount: 2 }));
    expect(got.findings.map(show)).toStrictEqual(
      lines(`
        hub/warning B.py ${M} module B.py: fan-in 4 (modules that import it) | M:B.py M:a.py M:c.py M:d.py M:g.py
        hub/warning a.py ${M} module a.py: fan-out 4 (modules it imports) | M:a.py M:B.py M:c.py M:d.py M:e.py
        hub/warning c.py ${M} module c.py: fan-in 3 (modules that import it) | M:c.py M:a.py M:d.py M:g.py
        hub/warning c.py ${M} module c.py: fan-out 2 (modules it imports) | M:c.py M:B.py M:d.py
        hub/warning d.py ${M} module d.py: fan-in 2 (modules that import it) | M:d.py M:a.py M:c.py
        hub/warning d.py ${M} module d.py: fan-out 3 (modules it imports) | M:d.py M:B.py M:a.py M:c.py
        hub/warning g.py ${M} module g.py: fan-out 2 (modules it imports) | M:g.py M:B.py M:c.py
      `),
    );
  });

  it('METHOD rankings: distinct callers and usable callees, top 4 (k and z are fifth)', () => {
    const got = hubs(graph(METHODS), withHub({ top: 4, minCount: 2 }));
    expect(got.findings.map(show)).toStrictEqual(
      lines(`
        hub/warning a.py 9:4-9:5 method f: fan-in 6 (distinct callers) | a.py#f M:b.py a.py#g a.py#h b.py#k c.py#q c.py#z
        hub/warning a.py 19:4-19:5 method g: fan-out 2 (distinct callees) | a.py#g S:a.py#f S:c.py#p
        hub/warning a.py 29:4-29:5 method h: fan-out 3 (distinct callees) | a.py#h S:a.py#f S:b.py#Box S:c.py#p
        hub/warning b.py 4:4-4:5 method k: fan-out 2 (distinct callees) | b.py#k S:a.py#f S:b.py#r
        hub/warning b.py 14:4-14:5 method r: fan-in 3 (distinct callers) | b.py#r b.py#k b.py#r c.py#q
        hub/warning c.py 2:4-2:5 method p: fan-in 3 (distinct callers) | c.py#p a.py#f a.py#g a.py#h
        hub/warning c.py 7:4-7:5 method q: fan-in 3 (distinct callers) | c.py#q a.py#f a.py#g a.py#h
        hub/warning c.py 7:4-7:5 method q: fan-out 2 (distinct callees) | c.py#q S:a.py#f S:b.py#r
      `),
    );
  });

  it("skipped: every CALL's edges by status, no-definer and no-edge; IMPORTS at any level", () => {
    const config = withHub({ top: 4, minCount: 2 });
    expect(hubs(graph(METHODS), config).skipped).toStrictEqual({
      CALLS: { unknown: 1, external: 2, 'no-definer': 1, ambiguous: 1, 'no-edge': 1 },
      IMPORTS: {},
    });
    expect(hubs(graph(MODULES), config).skipped).toStrictEqual({
      CALLS: {},
      IMPORTS: { external: 1, 'no-edge': 1 },
    });
  });

  it('ANALYZE_DEFAULTS: severity info, top 10, minCount 5', () => {
    expect(hubs(graph(METHODS), ANALYZE_DEFAULTS).findings.map(show)).toStrictEqual([
      'hub/info a.py 9:4-9:5 method f: fan-in 6 (distinct callers) | a.py#f M:b.py a.py#g a.py#h b.py#k c.py#q c.py#z',
    ]);
  });

  it('top 0 keeps nothing; minCount 0 lets count 0 in, once per id', () => {
    const zero = hubs(graph(METHODS), withHub({ top: 0, minCount: 0 }));
    expect(zero.findings).toStrictEqual([]);
    const lone = graph('def a.py#f 10');
    const twice = { ...lone, nodes: [...lone.nodes, ...lone.nodes] };
    expect(hubs(twice, withHub({ top: 10, minCount: 0 })).findings.map(show)).toStrictEqual(
      lines(`
        hub/warning a.py ${M} module a.py: fan-in 0 (modules that import it) | M:a.py
        hub/warning a.py ${M} module a.py: fan-out 0 (modules it imports) | M:a.py
        hub/warning a.py 9:4-9:5 method f: fan-in 0 (distinct callers) | a.py#f
        hub/warning a.py 9:4-9:5 method f: fan-out 0 (distinct callees) | a.py#f
      `),
    );
  });

  it('a node with no location takes no place; a node with no name is named by its id', () => {
    // f has 2 callers, g and h 1 each; f's range is unreadable and g has no name.
    const p = graph(`
      def a.py#f 10; def a.py#g 20; def a.py#h 30
      call x.py a.py#f; call y.py a.py#f; call x.py a.py#g; call x.py a.py#h
    `);
    const nodes = p.nodes.map((n): GraphNode => {
      if (n.id === 'a.py#f') return { ...n, data: { file: 'a.py', range: 'garbage' } };
      if (n.id !== 'a.py#g') return n;
      const { name: _name, ...unnamed } = n;
      return unnamed;
    });
    expect(
      hubs({ ...p, nodes }, withHub({ top: 1, minCount: 1 })).findings.map(show),
    ).toStrictEqual([
      'hub/warning a.py 19:4-19:5 method a.py#g: fan-in 1 (distinct callers) | a.py#g M:x.py',
    ]);
  });

  // Each row: two candidates tie on everything before the key, top 1 keeps one. The expected ids are
  // each finding's nodeIds[0], in compareFindings order.
  const TIES = `
    count, highest first   | def a.py#lo 5; def z.py#hi 5; call x.py a.py#lo; call x.py z.py#hi; call y.py z.py#hi | z.py#hi
    file, code-unit order  | def a.py#m 5; def B.py#n 50; call x.py a.py#m; call x.py B.py#n                     | B.py#n
    row before column      | def a.py#late 6:0; def a.py#early 5:9; call x.py a.py#late; call x.py a.py#early  | a.py#early
    column                 | def a.py#c9 5:9; def a.py#c4 5:4; call x.py a.py#c9; call x.py a.py#c4            | a.py#c4
    id                     | def a.py#y2 5:4; def a.py#y1 5:4; call x.py a.py#y2; call x.py a.py#y1            | a.py#y1
    module file            | import x.py b.py; import y.py B.py                                                | M:B.py M:x.py
  `;

  it.each(lines(TIES).map((row) => row.split('|').map((cell) => cell.trim())))(
    'ties break by %s',
    (_key, table, want) => {
      const got = hubs(graph(table ?? ''), withHub({ top: 1, minCount: 1 }));
      expect(got.findings.map((f) => f.nodeIds[0])).toStrictEqual((want ?? '').split(' '));
    },
  );
});
