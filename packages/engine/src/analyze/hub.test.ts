// U6d.1c (BMO-144 acceptance 3, 6 and 7; sprint 53 letter c): the hub rule. Expected values: the doc
// comment of analyze/hub.ts and letter c, worked by hand from each table below (the counts are in the
// comments). Nothing is captured from running hubs.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { allCallsCoverage, callsInFunctionsCoverage, withCoverage } from './coverage';
import { indexGraph } from './graph';
import { hubs } from './hub';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding, type HubSettings } from './types';

const MOD = (file: string): string => `M:${file}`;
const SYM = (ref: string): string => `S:${ref}`;
const fileOfRef = (ref: string): string => ref.split('#')[0] ?? '';

/** `<ref>` resolved, `<ref>?` resolved to a SYMBOL nothing defines, `<ref>@<status>`, `<ref>@` with no status. */
function callee(spec: string): { readonly ref: string; readonly status: string | undefined } {
  if (spec.endsWith('?')) return { ref: `gone:${spec.slice(0, -1)}`, status: 'resolved' };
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
    if (verb === 'def' || verb === 'class' || verb === 'member') {
      const file = fileOfRef(first);
      const name = first.slice(file.length + 1);
      const [from, at = ''] = second.includes('-') ? second.split('-') : [undefined, second];
      const [line = 0, col = 4] = at.split(':').map(Number);
      const start = from === undefined ? line : Number(from);
      const data =
        verb === 'def'
          ? {
              file,
              range: `${start}:0-${line + 1}:0`,
              name_range: `${line}:${col}-${line}:${col + name.length}`,
            }
          : { file, range: `${line}:0-${line + 5}:0` };
      const type = verb === 'def' ? 'METHOD' : verb === 'class' ? 'TYPE_DECL' : 'MEMBER';
      this.module(file);
      this.node(first, type, data, name);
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
      const reason = second.startsWith('-') && second.length > 1 ? second.slice(1) : undefined;
      this.node(id, 'CALL', {
        file,
        range: `${this.serial}:0-${this.serial}:20`,
        ...(reason === undefined ? {} : { resolution_reason: reason }),
      });
      if (first !== '-')
        for (const site of first.split('+')) this.edge(id, 'IN_SCOPE', this.site(site));
      if (second.startsWith('-')) return;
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
 * - `def <file>#<name> [<start>-]<line>[:<col>] [<ref>]`: a METHOD its file's MODULE DECLARES, named at
 *   (line, col; col 4 by default), its range from line <start> (default <line>), that DEFINES S:<ref>
 *   (its own ref by default).
 * - `class <file>#<name> <line>`: a TYPE_DECL, at line:0 with no name range, that DEFINES its SYMBOL.
 * - `import <site> <to>[@<status>]`: an IMPORT that the site DECLARES (`<file>`: its MODULE;
 *   `<file>#<name>`: that METHOD), with an IMPORTS edge to S:<to>, the SYMBOL <to>'s MODULE DEFINES;
 *   `-`: no edge.
 * - `call <site>[+<site>] <callee>[,<callee>]`: a CALL with an IN_SCOPE edge to each site in order (`-`:
 *   none) and a CALLS edge to S:<callee> for each callee; `-`: no edge.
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

/** A METHOD row without what it says of its confidence (loop 14 decision 657): confidence.test.ts has that. */
function stripCoverage(finding: Finding): Finding {
  const { coverage: _coverage, confidence: _confidence, ...rest } = finding;
  return { ...rest, message: rest.message.replace(' at least ', ' ').replace(/; .*$/, '') };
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

/** The payload with node ids renamed, `old=new` pairs (`-`: none), at every edge end too. */
function renamed(payload: GraphPayload, renames: string): GraphPayload {
  const pairs = renames === '-' ? [] : renames.split(',');
  const map = new Map(
    pairs.map((pair) => pair.split('=')).map(([from = '', to = '']) => [from, to]),
  );
  const id = (x: string): string => map.get(x) ?? x;
  return {
    ...payload,
    nodes: payload.nodes.map((n) => ({ ...n, id: id(n.id) })),
    edges: payload.edges.map((x) => ({ ...x, source: id(x.source), target: id(x.target) })),
  };
}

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

// ── METHODs: fan-in f 6 (g h k M:b.py q z), p 4 and q 4 (f g h r: q DEFINES p's SYMBOL too), r 3
//    (k r q), k 2 (M:b.py z), z 1 (h: a CALL's first IN_SCOPE only); the class Box has 4 callers (h
//    M:b.py M:c.py p) but is no METHOD. Fan-out h 4 (f p Box z), g 2, k 2, r 2 (r p), q 2, z 2, p 1, f 1
//    (only p is usable). ──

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
  call b.py#r c.py#p        # round two: r's fan-out (2) counts its recursive call
  call c.py b.py#Box        # round two: Box's callers outnumber r's, but Box is no METHOD
  call b.py b.py#Box
  call c.py#p b.py#Box
  call a.py#h+b.py#k c.py#z # round two: two IN_SCOPE edges, the first is the caller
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

  it('METHOD rankings: distinct callers and usable callees, top 4 (k, q and z are cut)', () => {
    const got = hubs(graph(METHODS), withHub({ top: 4, minCount: 2 }));
    expect(got.findings.map((f) => show(stripCoverage(f)))).toStrictEqual(
      lines(`
        hub/warning a.py 9:4-9:5 method f: fan-in 6 (distinct callers) | a.py#f M:b.py a.py#g a.py#h b.py#k c.py#q c.py#z
        hub/warning a.py 19:4-19:5 method g: fan-out 2 (distinct callees) | a.py#g S:a.py#f S:c.py#p
        hub/warning a.py 29:4-29:5 method h: fan-out 4 (distinct callees) | a.py#h S:a.py#f S:b.py#Box S:c.py#p S:c.py#z
        hub/warning b.py 4:4-4:5 method k: fan-out 2 (distinct callees) | b.py#k S:a.py#f S:b.py#r
        hub/warning b.py 14:4-14:5 method r: fan-in 3 (distinct callers) | b.py#r b.py#k b.py#r c.py#q
        hub/warning b.py 14:4-14:5 method r: fan-out 2 (distinct callees) | b.py#r S:b.py#r S:c.py#p
        hub/warning c.py 2:4-2:5 method p: fan-in 4 (distinct callers) | c.py#p a.py#f a.py#g a.py#h b.py#r
        hub/warning c.py 7:4-7:5 method q: fan-in 4 (distinct callers) | c.py#q a.py#f a.py#g a.py#h b.py#r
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

  // BMO-266 (controller decision 510d): an ambiguous call has an edge per candidate and is one call.
  it('skipped: a CALL adds one per reason, however many of its edges give it', () => {
    const got = hubs(
      graph(`
        def a.py#f 10
        def a.py#g 20
        call a.py#f a.py#f@ambiguous,a.py#g@ambiguous,b.py#h@ambiguous
        call a.py#f a.py#g@ambiguous
        call a.py#f a.py#gone?,a.py#lost?,x@external,y@external
      `),
      withHub({ top: 4, minCount: 1 }),
    );
    // Loop 14 decision 657: f and g have no sure caller, and f may be one of each: with minCount 1, a row each.
    expect(got.skipped).toStrictEqual({
      CALLS: { ambiguous: 2, 'no-definer': 1, external: 1 },
      METHOD: { 'name-candidates-over-cut': 2 },
      IMPORTS: {},
    });
    expect(got.findings).toEqual([]);
  });

  it('skipped: each CALL with no CALLS edge adds one; a CALL id is read once (sabotage #10, #14)', () => {
    // Post-implementation: two CALLs with no edge, one with an external edge, each node given twice.
    const p = graph('def a.py#f 10; call a.py#f -; call a.py#f -; call a.py#f ext.py#x@external');
    const twice = { ...p, nodes: [...p.nodes, ...p.nodes.filter((n) => n.type === 'CALL')] };
    expect(hubs(twice, withHub({})).skipped).toStrictEqual({
      CALLS: { 'no-edge': 2, external: 1 },
      IMPORTS: {},
    });
  });

  it('ANALYZE_DEFAULTS: severity info, top 10, minCount 5', () => {
    expect(
      hubs(graph(METHODS), ANALYZE_DEFAULTS).findings.map((f) => show(stripCoverage(f))),
    ).toStrictEqual([
      'hub/info a.py 9:4-9:5 method f: fan-in 6 (distinct callers) | a.py#f M:b.py a.py#g a.py#h b.py#k c.py#q c.py#z',
    ]);
  });

  it('top 0 or less keeps nothing, the tally still counted; minCount 0 lets count 0 in, the first node of an id', () => {
    const tally = hubs(graph(METHODS), withHub({ top: 4, minCount: 2 })).skipped;
    for (const top of [0, -1]) {
      const none = hubs(graph(METHODS), withHub({ top, minCount: 0 }));
      expect(none).toStrictEqual({ findings: [], skipped: tally });
    }
    // Round two: a second node of each id, named and placed apart, must not replace the first.
    const lone = graph('def a.py#f 10');
    const moved = { range: '50:0-60:0', name_range: '50:4-50:9' };
    const shadows = lone.nodes.map((n) => ({ ...n, name: 'other', data: { ...n.data, ...moved } }));
    const twice = { ...lone, nodes: [...lone.nodes, ...shadows] };
    expect(
      hubs(twice, withHub({ top: 10, minCount: 0 })).findings.map((f) => show(stripCoverage(f))),
    ).toStrictEqual(
      lines(`
        hub/warning a.py ${M} module a.py: fan-in 0 (modules that import it) | M:a.py
        hub/warning a.py ${M} module a.py: fan-out 0 (modules it imports) | M:a.py
        hub/warning a.py 9:4-9:5 method f: fan-in 0 (distinct callers) | a.py#f
        hub/warning a.py 9:4-9:5 method f: fan-out 0 (distinct callees) | a.py#f
      `),
    );
  });

  it('a node with no location takes no place; a node with no name is named by its id', () => {
    // f has 2 callers, g and h 1 each; f's range is unreadable and g has no name. Round two: a.py has
    // 2 importers and b.py 1, and a.py's MODULE range is unreadable.
    const p = graph(`
      def a.py#f 10; def a.py#g 20; def a.py#h 30
      call x.py a.py#f; call y.py a.py#f; call x.py a.py#g; call x.py a.py#h
      import x.py a.py; import y.py a.py; import x.py b.py
    `);
    const nodes = p.nodes.map((n): GraphNode => {
      if (n.id === 'a.py#f') return { ...n, data: { file: 'a.py', range: 'garbage' } };
      if (n.id === MOD('a.py')) return { ...n, data: { file: 'a.py', range: 'garbage' } };
      if (n.id !== 'a.py#g') return n;
      const { name: _name, ...unnamed } = n;
      return unnamed;
    });
    expect(
      hubs({ ...p, nodes }, withHub({ top: 1, minCount: 1 })).findings.map((f) =>
        show(stripCoverage(f)),
      ),
    ).toStrictEqual(
      lines(`
        hub/warning a.py 19:4-19:5 method a.py#g: fan-in 1 (distinct callers) | a.py#g M:x.py
        hub/warning b.py ${M} module b.py: fan-in 1 (modules that import it) | M:b.py M:x.py
        hub/warning x.py ${M} module x.py: fan-out 2 (modules it imports) | M:x.py M:a.py M:b.py
      `),
    );
  });

  // Each row: two candidates tie on everything before the key, top 1 keeps one, and (round two) the
  // winner never has the lesser id: where the file starts the id, the ids are renamed (`old=new`). The
  // expected ids are each finding's nodeIds[0], in compareFindings order.
  const TIES = `
    count, highest first | def a.py#lo 5; def z.py#hi 5; call x.py a.py#lo; call x.py z.py#hi; call y.py z.py#hi | -  | z.py#hi
    file, code-unit order | def a.py#m 5; def B.py#n 50; call x.py a.py#m; call x.py B.py#n | a.py#m=k1,B.py#n=k2 | k2
    row before column | def a.py#zearly 5:9; def a.py#late 6:0; call x.py a.py#late; call x.py a.py#zearly | - | a.py#zearly
    column | def a.py#z4 5:4; def a.py#c9 5:9; call x.py a.py#c9; call x.py a.py#z4 | - | a.py#z4
    name range, not range | def a.py#za 5:9; def a.py#b 4-6:4; call x.py a.py#za; call x.py a.py#b | - | a.py#za
    id | def a.py#y2 5:4; def a.py#y1 5:4; call x.py a.py#y2; call x.py a.py#y1 | - | a.py#y1
    module file | import x.py b.py; import y.py B.py | M:B.py=M2,M:b.py=M1,M:x.py=M3,M:y.py=M0 | M2 M3
  `;

  it.each(lines(TIES).map((row) => row.split('|').map((cell) => cell.trim())))(
    'ties break by %s',
    (_key, table, renames, want) => {
      const payload = renamed(graph(table ?? ''), renames ?? '-');
      const got = hubs(payload, withHub({ top: 1, minCount: 1 }));
      expect(got.findings.map((f) => f.nodeIds[0])).toStrictEqual((want ?? '').split(' '));
    },
  );
});

// BMO-224 (decisions 372, 392): call coverage on hub METHOD findings over every CALL.
const P1 = `
  def a.py#f 1; def a.py#g 3; def a.py#h 5; class a.py#K 7; member a.py#v 9
  import b.py a.py
  call a.py#f a.py#g
  call a.py#f a.py#h,a.py#g
  call a.py#g os@external
  call a.py#g x@unresolved
  call a.py#h -receiver-unknown
  call a.py a.py#f
  call a.py#h a.py#v
  call a.py#h a.py#K,y@external
  call a.py#g a.py#zz?
`;

const P1_HUB_COVERAGE = { seen: 4, total: 9, unit: 'calls' } as const;
const P1_PLUS_COVERAGE = { seen: 5, total: 10, unit: 'calls' } as const;

describe('hub: call coverage (BMO-224)', () => {
  // catches: dividing by zero; a row of an empty base with no coverage
  it("no calls at all (hub's base)", () => {
    const got = hubs(graph('def a.py#f 1'), withHub({ minCount: 0, top: 10 }));
    const methodFindings = got.findings.filter((x) => x.message.startsWith('method '));
    const moduleFindings = got.findings.filter((x) => x.message.startsWith('module '));
    expect(methodFindings.map((x) => x.message)).toStrictEqual([
      'method f: fan-in 0 (distinct callers); no unresolved call names it',
      'method f: fan-out 0 (distinct callees); it makes no call',
    ]);
    expect(moduleFindings.map((x) => x.message)).toStrictEqual([
      'module a.py: fan-in 0 (modules that import it)',
      'module a.py: fan-out 0 (modules it imports)',
    ]);
    expect(methodFindings.map((x) => x.coverage)).toStrictEqual([
      { seen: 0, total: 0, unit: 'calls' },
      { seen: 0, total: 0, unit: 'calls' },
    ]);
    expect(moduleFindings.map((x) => 'coverage' in x)).toStrictEqual([false, false]);
  });

  // catches: hub using the in-function base (3 of 8); hub dropping module-level c6
  it("hub METHOD findings carry hub's own coverage over every CALL", () => {
    const got = hubs(graph(P1), withHub({ minCount: 1, top: 10 }));
    const methodFindings = got.findings.filter((x) => x.message.startsWith('method '));
    const moduleFindings = got.findings.filter((x) => x.message.startsWith('module '));
    expect(methodFindings).toHaveLength(5);
    // Loop 14 decision 657: each row speaks of its own calls, no longer of the workspace's. h's three calls:
    // one with no edge, v, and K. The other two rows that count callees are f's (both resolved).
    expect(methodFindings.map((x) => x.message)).toStrictEqual([
      'method f: fan-in 1 (distinct callers); no unresolved call names it',
      'method f: fan-out 2 (distinct callees); all 2 of its calls are resolved',
      'method g: fan-in 1 (distinct callers); no unresolved call names it',
      'method h: fan-in 1 (distinct callers); no unresolved call names it',
      'method h: fan-out 2 (distinct callees); 1 of its 3 calls is unresolved, with no name the workspace has',
    ]);
    expect(methodFindings.map((x) => x.coverage)).toStrictEqual([
      P1_HUB_COVERAGE,
      P1_HUB_COVERAGE,
      P1_HUB_COVERAGE,
      P1_HUB_COVERAGE,
      P1_HUB_COVERAGE,
    ]);
    expect(moduleFindings).toHaveLength(2);
    expect(
      moduleFindings.map(
        (x) =>
          x.message.endsWith('(modules that import it)') ||
          x.message.endsWith('(modules it imports)'),
      ),
    ).toStrictEqual([true, true]);
    expect(moduleFindings.map((x) => 'coverage' in x)).toStrictEqual([false, false]);
  });

  // catches: hub's base counting only CALLs with an IN_SCOPE edge
  it("a CALL with no IN_SCOPE edge counts in hub's base", () => {
    const got = hubs(graph(`${P1}\ncall - a.py#f`), withHub({ minCount: 1, top: 10 }));
    const methodFindings = got.findings.filter((x) => x.message.startsWith('method '));
    expect(methodFindings).toHaveLength(5);
    expect(methodFindings.map((x) => x.coverage)).toStrictEqual([
      P1_PLUS_COVERAGE,
      P1_PLUS_COVERAGE,
      P1_PLUS_COVERAGE,
      P1_PLUS_COVERAGE,
      P1_PLUS_COVERAGE,
    ]);
  });
});

// BMO-224 round two (grok's review of 1d506b7): hub's base over every CALL counts CALL nodes. The same Q as
// centrality.test.ts: all CALLs 6, R = {q1,q2,q3,q5} = 4 (q5's caller is a MODULE, still resolved), E = {q4} = 1.
// METHOD findings with minCount 1: fan-in g {f, g}, fan-in h {a.py}, fan-out f {g}, fan-out g {g}.
const Q = `
  def a.py#f 1; def a.py#g 3; def a.py#h 5
  call a.py#f a.py#g
  call a.py#f a.py#g
  call a.py#g a.py#g
  call a.py#h os@external,sys@external
  call a.py+a.py#g a.py#h
  call a.py#h+a.py x@unresolved
`;

describe('hub: call coverage counts CALL nodes (BMO-224 round two)', () => {
  // catches: E counted from external CALLS edges (2 external); a recursive or repeated call left out of R;
  // a CALL whose first IN_SCOPE is a MODULE left out of hub's base
  it('a repeated pair, a recursive call, two external edges, a module-scoped first IN_SCOPE', () => {
    const got = hubs(graph(Q), withHub({ minCount: 1, top: 10 }));
    const methods = got.findings.filter((x) => x.message.startsWith('method '));
    expect(methods.map((x) => x.message).toSorted()).toStrictEqual([
      'method f: fan-out 1 (distinct callees); all 2 of its calls are resolved',
      'method g: fan-in 2 (distinct callers); no unresolved call names it',
      'method g: fan-out 1 (distinct callees); its only call is resolved',
      'method h: fan-in 1 (distinct callers); no unresolved call names it',
    ]);
    expect(methods.map((x) => x.coverage)).toStrictEqual(
      methods.map(() => ({ seen: 4, total: 6, unit: 'calls' })),
    );
  });
});

// BMO-224, after the implementation (sabotage of 997cf12: two survivors in coverage.ts). A METHOD's fan-out
// counts a MEMBER callee, so a hub METHOD finding can see none of its base. By hand from the spec's Bases:
// 12 CALLs (f->v, f->os external, ten with no CALLS edge); R = 0 (v is a MEMBER, neither METHOD nor
// TYPE_DECL), E = 1; shares 0/12 = 0 and 1/12 = 0.0833 (three significant digits; since loop 14 decision 657
// community alone writes them). f's own calls: v's and the external one have an answer, ten have none.
const MEMBER_CALLS = `
  def a.py#f 1; member a.py#v 3
  call a.py#f a.py#v
  call a.py#f os@external
  call a.py#f -; call a.py#f -; call a.py#f -; call a.py#f -; call a.py#f -
  call a.py#f -; call a.py#f -; call a.py#f -; call a.py#f -; call a.py#f -
`;

describe('hub: coverage that sees none of its base (BMO-224, after the implementation)', () => {
  // catches: "none" written when seen is 0 (it means total 0); toFixed(3) for three significant digits
  it('a METHOD finding with seen 0 of 12 and a share under 0.1', () => {
    const got = hubs(graph(MEMBER_CALLS), withHub({ minCount: 1, top: 10 }));
    const methods = got.findings.filter((x) => x.message.startsWith('method '));
    expect(methods.map((x) => [x.message, x.coverage])).toStrictEqual([
      [
        'method f: fan-out 1 (distinct callees); 10 of its 12 calls are unresolved, with no name the workspace has',
        { seen: 0, total: 12, unit: 'calls' },
      ],
    ]);
    const base = callsInFunctionsCoverage(indexGraph(graph(MEMBER_CALLS)));
    expect(methods.map((x) => withCoverage({ ...x, message: 'text' }, base).message)).toStrictEqual(
      ['text; calls in functions: 0 of 12 resolved (0), 1 external (0.0833)'],
    );
  });
});

// BMO-224 decision 395, after the implementation (found by the outward probe of da2dcab: TS and JS write
// an external answer as an edgeless CALL with resolution_status 'external', its carrier, so E read 0 on
// every TS/JS workspace). E = CALLs not in R with an `external` CALLS edge OR resolution_status 'external'.
// By hand, statements 1-2 are the defs, so the CALLs are call3..call8:
// call3 f->g (R); call4 f->g with status external (R wins: not E); call5 edgeless, reason builtin, status
// external (E: the 1857 builtins' shape); call6 edgeless, status external, no reason (E); call7 edgeless,
// reason receiver-unknown, status unresolved (neither); call8 f->os external edge (E).
// T = 6, R = 2, E = 3. Of f's six calls only call7 has no answer. Findings in compareFindings order (f at
// line 1, then g at line 3).
const CARRIER = `
  def a.py#f 1; def a.py#g 3
  call a.py#f a.py#g
  call a.py#f a.py#g
  call a.py#f -builtin
  call a.py#f -
  call a.py#f -receiver-unknown
  call a.py#f os@external
`;
const CARRIER_STATUS: Readonly<Record<string, string>> = {
  call4: 'external',
  call5: 'external',
  call6: 'external',
  call7: 'unresolved',
};

const withCarrierStatus = (payload: GraphPayload): GraphPayload => ({
  ...payload,
  nodes: payload.nodes.map((n): GraphNode => {
    const status = CARRIER_STATUS[n.id];
    return status === undefined ? n : { ...n, data: { ...n.data, resolution_status: status } };
  }),
});

describe('hub: an external carrier counts as external (BMO-224 decision 395, after the implementation)', () => {
  // catches: E from external CALLS edges only (1 external); E from resolution_reason 'external' or the
  // edgeless key (misses the builtin and reads 1 or 2); E counting a CALL already in R (4 external)
  it('edgeless CALLs whose resolution_status is external count in E; R wins', () => {
    const got = hubs(withCarrierStatus(graph(CARRIER)), withHub({ minCount: 1, top: 10 }));
    const methods = got.findings.filter((x) => x.message.startsWith('method '));
    expect(methods.map((x) => [x.message, x.coverage])).toStrictEqual([
      [
        'method f: fan-out 1 (distinct callees); 1 of its 6 calls is unresolved, with no name the workspace has',
        { seen: 2, total: 6, unit: 'calls' },
      ],
      [
        'method g: fan-in 1 (distinct callers); no unresolved call names it',
        { seen: 2, total: 6, unit: 'calls' },
      ],
    ]);
    expect(allCallsCoverage(indexGraph(withCarrierStatus(graph(CARRIER))))).toStrictEqual({
      seen: 2,
      total: 6,
      external: 3,
      unit: 'calls',
    });
  });
});
