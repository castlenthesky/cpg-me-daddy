// U6d.1c (BMO-144 acceptance 5 and 7): the size rule. Expected values: the doc comment of
// analyze/size.ts (R7: above the threshold, never at it), worked by hand from the table below (the
// counts are in its comments). Nothing is captured from running sizeSmells.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import { sizeSmells } from './size';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding, type SizeSettings } from './types';

const MOD = (file: string): string => `M:${file}`;
const TYPES: Readonly<Record<string, string>> = {
  def: 'METHOD',
  class: 'TYPE_DECL',
  member: 'MEMBER',
};

class Sizes {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  private readonly ids = new Set<string>();

  node(id: string, type: string, data: Readonly<Record<string, unknown>>, name?: string): void {
    if (this.ids.has(id)) return;
    this.ids.add(id);
    this.nodes.push(name === undefined ? { id, type, data } : { id, type, name, data });
  }

  edge(source: string, type: string, target: string): void {
    this.edges.push({ source, target, type });
  }

  /**
   * `<kind> <file>#<path> <line> [n=<count>|n=?<text>] [loose] [twice] [noname]`. The node's id is
   * `<file>#<path>`, its name the path's last segment; the node `<file>#<path minus its last segment>`
   * DECLARES it, or the file's MODULE when the path has one segment (`loose`: nothing does; `twice`:
   * two DECLARES edges; `inline`: a METHOD with `inline: true`). def: a METHOD named at line:4, with `params_count` n and n PARAM nodes
   * (`n=?9`: the string '9'); class: a TYPE_DECL at line:0 with no name range; member: a MEMBER.
   * `import <file>[#<path>] <line>` and `call ...` add an IMPORT or a CALL in that scope.
   */
  statement(text: string): void {
    const [kind = '', ref = '', lineText = '', ...flags] = text.split(/\s+/);
    const [file = '', path = ''] = ref.split('#');
    const line = Number(lineText);
    const dot = path.lastIndexOf('.');
    const parent = dot === -1 ? MOD(file) : `${file}#${path.slice(0, dot)}`;
    this.node(MOD(file), 'MODULE', { file, range: '1:0-300:0' }, file.replace(/\.py$/, ''));
    if (kind === 'import' || kind === 'call') {
      const id = `${file}:${kind}:${line}`;
      const owner = path === '' ? MOD(file) : ref;
      this.node(id, kind.toUpperCase(), { file, range: `${line}:0-${line}:20` });
      if (kind === 'import') this.edge(owner, 'DECLARES', id);
      else this.edge(id, 'IN_SCOPE', owner);
      return;
    }
    const name = path.slice(dot + 1);
    const data: Record<string, unknown> = { file, range: `${line}:0-${line + 3}:0` };
    if (kind === 'member') data['range'] = `${line}:4-${line}:20`;
    if (kind === 'def') data['name_range'] = `${line}:4-${line}:${4 + name.length}`;
    if (flags.includes('inline')) data['inline'] = true;
    const n = flags.find((flag) => flag.startsWith('n='))?.slice(2);
    const params = n === undefined || n.startsWith('?') ? 0 : Number(n);
    if (n !== undefined) data['params_count'] = n.startsWith('?') ? n.slice(1) : params;
    this.node(ref, TYPES[kind] ?? kind, data, flags.includes('noname') ? undefined : name);
    if (!flags.includes('loose')) this.edge(parent, 'DECLARES', ref);
    if (flags.includes('twice')) this.edge(parent, 'DECLARES', ref);
    for (let i = 0; i < params; i += 1) {
      this.node(`${ref}(${i})`, 'PARAM', { file, range: `${line}:${10 + i}-${line}:${11 + i}` });
      this.edge(ref, 'HAS_PARAM', `${ref}(${i})`);
    }
  }
}

function sizes(table: string): GraphPayload {
  const b = new Sizes();
  for (const raw of table.split('\n')) {
    const text = raw.replace(/#\s.*$/, '').trim();
    if (text !== '') b.statement(text);
  }
  return { seq: 0, nodes: b.nodes, edges: b.edges };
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

const withSize = (size: Partial<SizeSettings>): AnalyzeConfig => ({
  rules: { ...ANALYZE_DEFAULTS.rules, size: { ...ANALYZE_DEFAULTS.rules.size, ...size } },
});

// maxParams 3, maxClassMembers 4, maxModuleDeclarations 6: three distinct values, none a default.
const SMALL = withSize({
  severity: 'error',
  maxParams: 3,
  maxClassMembers: 4,
  maxModuleDeclarations: 6,
});

// big.py 17 declarations (above 6); Big 5 members and methods (above 4), Inner 5 (above), Edge 4 (at).
// few.py 7 (above; Z is DECLARED by nothing and k.bare by a METHOD: its file holds both); mid.py 6 (at);
// small.py 1. Parameters: wide and Edge.m 4 (above 3; Edge.m's `self` among them), edge 3 (at), k 2,
// odd the string '9', k.bare none, lost 9 but unlocated.
const TABLE = `
  class big.py#Big 1
  def big.py#Big.m 5 n=1
  member big.py#Big.C 4         # round two: C sorts before a in code units, after it in a locale
  member big.py#Big.b 3
  def big.py#Big.n 6 n=1
  member big.py#Big.a 2         # declared out of id order
  class big.py#Big.Inner 7      # a nested class is not one of Big's members
  member big.py#Big.Inner.x 8   # nor are its members; round two: they make Inner a large class
  member big.py#Big.Inner.y 8
  member big.py#Big.Inner.u 8
  member big.py#Big.Inner.v 8
  member big.py#Big.Inner.w 8
  class big.py#Edge 20
  member big.py#Edge.a 21 twice # two DECLARES edges, one member
  member big.py#Edge.b 22
  def big.py#Edge.m 23 n=4      # round two: a class's METHOD, self counted
  def big.py#Edge.n 24 n=1
  import big.py#Edge 25         # an import in a class body is not a member
  def few.py#wide 3 n=4
  def few.py#edge 6 n=3
  def few.py#k 9 n=2
  def few.py#odd 12 n=?9
  def few.py#k.bare 15          # round two: nested in a function; few.py is above 6 only with it
  def few.py#lost 18 n=9
  member few.py#Z 20 loose
  def mid.py#f 1 n=3
  def mid.py#f.inner 2 n=0      # nested in a function: still a declaration of the module
  class mid.py#C 4
  member mid.py#C.a 5
  member mid.py#X 8
  member mid.py#Y 9
  import mid.py 10              # IMPORTs, CALLs and PARAMs are not declarations
  import mid.py#f 11
  call mid.py 12
  member small.py#S 1
`;

// big.py's 17 declarations in code-unit order (`C` and `I` before `a`, `Big` before `Edge`).
const BIG_DECLS =
  `big.py#Big big.py#Big.C big.py#Big.Inner big.py#Big.Inner.u big.py#Big.Inner.v big.py#Big.Inner.w
  big.py#Big.Inner.x big.py#Big.Inner.y big.py#Big.a big.py#Big.b big.py#Big.m big.py#Big.n big.py#Edge
  big.py#Edge.a big.py#Edge.b big.py#Edge.m big.py#Edge.n`
    .split(/\s+/)
    .join(' ');

const FEW_DECLS = 'few.py#Z few.py#edge few.py#k few.py#k.bare few.py#lost few.py#odd few.py#wide';

/** The payload with one node's range unreadable and its name range gone; the rest of its data kept. */
function unlocate(payload: GraphPayload, id: string): GraphPayload {
  const nodes = payload.nodes.map((n): GraphNode => {
    if (n.id !== id) return n;
    const kept = Object.entries(n.data ?? {}).filter(([key]) => key !== 'name_range');
    return { ...n, data: { ...Object.fromEntries(kept), range: 'garbage' } };
  });
  return { ...payload, nodes };
}

// lost (9 parameters, above every maxParams here) has no readable location: no finding at it.
const PAYLOAD = unlocate(sizes(TABLE), 'few.py#lost');

describe('size (BMO-144 acceptance 5; R7)', () => {
  it('each smell above its threshold; at and below it, none', () => {
    const got = sizeSmells(PAYLOAD, SMALL);
    expect(got.findings.map(show)).toStrictEqual(
      lines(`
        size/error big.py 0:0-3:0 large class: Big has 5 members and methods (more than 4) | big.py#Big big.py#Big.C big.py#Big.a big.py#Big.b big.py#Big.m big.py#Big.n
        size/error big.py 0:0-299:0 large module: big.py has 17 declarations (more than 6) | M:big.py ${BIG_DECLS}
        size/error big.py 6:0-9:0 large class: Inner has 5 members and methods (more than 4) | big.py#Big.Inner big.py#Big.Inner.u big.py#Big.Inner.v big.py#Big.Inner.w big.py#Big.Inner.x big.py#Big.Inner.y
        size/error big.py 22:4-22:5 long parameter list: m has 4 parameters (more than 3) | big.py#Edge.m
        size/error few.py 0:0-299:0 large module: few.py has 7 declarations (more than 6) | M:few.py ${FEW_DECLS}
        size/error few.py 2:4-2:8 long parameter list: wide has 4 parameters (more than 3) | few.py#wide
      `),
    );
    expect(got.skipped).toStrictEqual({});
  });

  it('a node with no name is named by its id, one with no location gives none; ANALYZE_DEFAULTS flag none of the table', () => {
    // Round two: an unnamed TYPE_DECL, and anon.py's 7 declarations in a MODULE with no location.
    const table = `
      def anon.py#q 2 n=5 noname
      class anon.py#K 4 noname
      member anon.py#K.a 5
      member anon.py#K.b 5
      member anon.py#K.c 5
      member anon.py#K.d 5
      member anon.py#K.e 5
    `;
    const anon = unlocate(sizes(table), MOD('anon.py'));
    expect(sizeSmells(anon, SMALL).findings.map(show)).toStrictEqual(
      lines(`
        size/error anon.py 1:4-1:5 long parameter list: anon.py#q has 5 parameters (more than 3) | anon.py#q
        size/error anon.py 3:0-6:0 large class: anon.py#K has 5 members and methods (more than 4) | anon.py#K anon.py#K.a anon.py#K.b anon.py#K.c anon.py#K.d anon.py#K.e
      `),
    );
    expect(sizeSmells(PAYLOAD, ANALYZE_DEFAULTS)).toStrictEqual({ findings: [], skipped: {} });
  });

  it('each distinct id once, its first node', () => {
    const p = sizes('def a.py#w 3 n=4\nclass a.py#K 5\nmember a.py#K.a 6\nmember a.py#K.b 7');
    // Round two: the second node of each id is named, placed and counted apart from the first.
    const moved = { range: '50:0-60:0', name_range: '50:4-50:9', params_count: 9 };
    const shadows = p.nodes.map((n) => ({ ...n, name: 'other', data: { ...n.data, ...moved } }));
    const twice = { ...p, nodes: [...p.nodes, ...shadows] };
    const config = withSize({ maxParams: 3, maxClassMembers: 1, maxModuleDeclarations: 3 });
    expect(sizeSmells(twice, config).findings.map(show)).toStrictEqual(
      lines(`
        size/info a.py 0:0-299:0 large module: a.py has 4 declarations (more than 3) | M:a.py a.py#K a.py#K.a a.py#K.b a.py#w
        size/info a.py 2:4-2:5 long parameter list: w has 4 parameters (more than 3) | a.py#w
        size/info a.py 4:0-7:0 large class: K has 2 members and methods (more than 1) | a.py#K a.py#K.a a.py#K.b
      `),
    );
  });
});

// A1 (decision 415): an inline METHOD (an object-literal function member, `inline: true`) is DECLARED
// by its MODULE but is no declaration of the module: `large module` leaves it out. It stays a METHOD
// for every other smell (long parameter list). Counts by hand: inl.ts holds a, b, m1, m2 (4, above 3)
// and three inline METHODs; few.ts holds a and m (2) and three inline METHODs (5 if they counted).
describe('inline METHODs and large module (A1, decision 415)', () => {
  const INLINE = `
    def inl.ts#a 1
    def inl.ts#b 2
    member inl.ts#m1 3
    member inl.ts#m2 4
    def inl.ts#r1 5 n=5 inline
    def inl.ts#r2 6 inline
    def inl.ts#r3 7 inline
    def few.ts#a 1
    def few.ts#r1 2 inline
    def few.ts#r2 3 inline
    def few.ts#r3 4 inline
    member few.ts#m 5
  `;
  const config = withSize({
    severity: 'error',
    maxParams: 3,
    maxClassMembers: 4,
    maxModuleDeclarations: 3,
  });

  it('counts only the declarations that bind a name; an inline METHOD keeps its long parameter list', () => {
    expect(sizeSmells(sizes(INLINE), config).findings.map(show)).toStrictEqual(
      lines(`
        size/error inl.ts 0:0-299:0 large module: inl.ts has 4 declarations (more than 3) | M:inl.ts inl.ts#a inl.ts#b inl.ts#m1 inl.ts#m2
        size/error inl.ts 4:4-4:6 long parameter list: r1 has 5 parameters (more than 3) | inl.ts#r1
      `),
    );
  });
});

// Sabotage survivors (A1, decision 415), by the same doc: an inline METHOD is skipped, not a stop
// (mix.ts: a named def after an inline one still counts, 5 above 4); the module counts K, a-d, 5.
// Amended by decision 422 (BMO-236): `large class` leaves the inline METHOD out too, so K DECLARES
// a, b, c, d and the inline h and counts 4, not above 4: no large-class line (it was 5 before).
describe('inline METHODs: skipped one by one, and only by large module (A1, decision 415)', () => {
  const TABLE2 = `
    def mix.ts#r1 1 inline
    def mix.ts#a 2
    def mix.ts#b 3
    def mix.ts#c 4
    def mix.ts#d 5
    def mix.ts#e 6
    class cls.ts#K 10
    member cls.ts#K.a 11
    member cls.ts#K.b 12
    def cls.ts#K.c 13
    def cls.ts#K.d 14
    def cls.ts#K.h 15 inline
  `;
  const config = withSize({
    severity: 'error',
    maxParams: 3,
    maxClassMembers: 4,
    maxModuleDeclarations: 4,
  });

  it('a named def after an inline one counts; a class leaves out its inline METHOD (decision 422)', () => {
    expect(sizeSmells(sizes(TABLE2), config).findings.map(show)).toStrictEqual(
      lines(`
        size/error cls.ts 0:0-299:0 large module: cls.ts has 5 declarations (more than 4) | M:cls.ts cls.ts#K cls.ts#K.a cls.ts#K.b cls.ts#K.c cls.ts#K.d
        size/error mix.ts 0:0-299:0 large module: mix.ts has 5 declarations (more than 4) | M:mix.ts mix.ts#a mix.ts#b mix.ts#c mix.ts#d mix.ts#e
      `),
    );
  });
});

// Decision 422 (BMO-236): `large class` counts the MEMBERs and the METHODs that are not inline
// (`inline: true` binds no name). c.ts: C counts a, b, m (3, at 3, not above); its two inline METHODs
// would make it 5. d.ts: an inline METHOD before the named ones is skipped, not a stop; D counts a, b,
// m, n (4, above 3) and lists only them.
describe('large class leaves out inline METHODs (decision 422, BMO-236)', () => {
  const TABLE3 = `
    class c.ts#C 1
    member c.ts#C.a 2
    member c.ts#C.b 3
    def c.ts#C.m 4
    def c.ts#C.h1 5 inline
    def c.ts#C.h2 6 inline
    class d.ts#D 1
    def d.ts#D.h0 2 inline
    member d.ts#D.a 3
    member d.ts#D.b 4
    def d.ts#D.m 5
    def d.ts#D.n 6
    def d.ts#D.h1 7 inline
  `;
  const config = withSize({
    severity: 'error',
    maxParams: 3,
    maxClassMembers: 3,
    maxModuleDeclarations: 50,
  });

  it('counts MEMBERs and non-inline METHODs only', () => {
    expect(sizeSmells(sizes(TABLE3), config).findings.map(show)).toStrictEqual(
      lines(`
        size/error d.ts 0:0-3:0 large class: D has 4 members and methods (more than 3) | d.ts#D d.ts#D.a d.ts#D.b d.ts#D.m d.ts#D.n
      `),
    );
  });
});

async function indexedTs(path: string, text: string): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-size-'));
  await writeFile(join(root, path), text);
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

// BMO-236 acceptance 3 (decision 422), through the real extractor: a class with 8 arrow-function
// fields, each holding an object with 2 function members. Each field is a MEMBER and an inline METHOD
// of the class (PR 110's decision 417); the object's members are inline METHODs too. The class counts
// its 8 MEMBERs: no large-class finding at maxClassMembers 15; at 7, `Big has 8`, at its name `Big`.
const FIELDS_TS = `export class Big {\n${[1, 2, 3, 4, 5, 6, 7, 8]
  .map(
    (i) => `  f${String(i)} = () => ({ a: () => ${String(i)}, b() { return ${String(i)}; } });\n`,
  )
  .join('')}}\n`;

describe('large class and function-valued fields (decision 422, BMO-236 acceptance 3)', () => {
  it('a field with a function value counts once, through its MEMBER', async () => {
    const p = await indexedTs('k.ts', FIELDS_TS);
    const byId = new Map<string, GraphNode>();
    for (const n of p.nodes) if (!byId.has(n.id)) byId.set(n.id, n);
    const nodes = [...byId.values()];
    const big = nodes.find((n) => n.type === 'TYPE_DECL' && n.name === 'Big');
    const declared = p.edges
      .filter((e) => e.type === 'DECLARES' && e.source === big?.id)
      .map((e) => byId.get(e.target));
    const memberIds = declared
      .filter((n) => n?.type === 'MEMBER')
      .map((n) => n?.id ?? '')
      .toSorted();
    // Anti-vacuity: Big DECLARES 8 MEMBERs and 8 inline METHODs (16 before decision 422), and the
    // 16 object members are inline METHODs of the file.
    expect([
      memberIds.length,
      declared.filter((n) => n?.type === 'METHOD' && n.data?.['inline'] === true).length,
      nodes.filter(
        (n) =>
          n.type === 'METHOD' && n.data?.['inline'] === true && (n.name === 'a' || n.name === 'b'),
      ).length,
    ]).toStrictEqual([8, 8, 16]);
    const largeClass = (max: number): string[] =>
      sizeSmells(
        p,
        withSize({
          severity: 'error',
          maxParams: 3,
          maxClassMembers: max,
          maxModuleDeclarations: 100,
        }),
      )
        .findings.filter((f) => f.message.startsWith('large class'))
        .map(show);
    expect(largeClass(15)).toStrictEqual([]);
    expect(largeClass(7)).toStrictEqual([
      `size/error k.ts 0:13-0:16 large class: Big has 8 members and methods (more than 7) | ${[big?.id ?? '', ...memberIds].join(' ')}`,
    ]);
  });
});
