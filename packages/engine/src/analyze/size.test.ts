// U6d.1c (BMO-144 acceptance 5 and 7): the size rule. Expected values: the doc comment of
// analyze/size.ts (R7: above the threshold, never at it), worked by hand from the table below (the
// counts are in its comments). Nothing is captured from running sizeSmells.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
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
   * two DECLARES edges). def: a METHOD named at line:4, with `params_count` n and n PARAM nodes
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

// big.py 13 declarations (above 6); Big 5 members and methods (above 4), Edge 4 (at), Inner 1.
// few.py 7 (above; Z is DECLARED by nothing, its file still holds it); mid.py 6 (at); small.py 1.
// Parameters: wide 4 (above 3), edge 3 (at), k 2, odd the string '9', bare none, lost 9 unlocated.
const TABLE = `
  class big.py#Big 1
  def big.py#Big.m 5 n=1
  member big.py#Big.c 4
  member big.py#Big.b 3
  def big.py#Big.n 6 n=1
  member big.py#Big.a 2         # declared out of id order
  class big.py#Big.Inner 7      # a nested class is not one of Big's members
  member big.py#Big.Inner.x 8   # nor is its member
  class big.py#Edge 10
  member big.py#Edge.a 11 twice # two DECLARES edges, one member
  member big.py#Edge.b 12
  def big.py#Edge.m 13 n=1
  def big.py#Edge.n 14 n=1
  import big.py#Edge 15         # an import in a class body is not a member
  def few.py#wide 3 n=4
  def few.py#edge 6 n=3
  def few.py#k 9 n=2
  def few.py#odd 12 n=?9
  def few.py#bare 15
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

// big.py's 13 declarations in code-unit order (`I` before `a`, `Big` before `Edge`).
const BIG_DECLS =
  `big.py#Big big.py#Big.Inner big.py#Big.Inner.x big.py#Big.a big.py#Big.b big.py#Big.c
  big.py#Big.m big.py#Big.n big.py#Edge big.py#Edge.a big.py#Edge.b big.py#Edge.m big.py#Edge.n`
    .split(/\s+/)
    .join(' ');

const FEW_DECLS = 'few.py#Z few.py#bare few.py#edge few.py#k few.py#lost few.py#odd few.py#wide';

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
        size/error big.py 0:0-3:0 large class: Big has 5 members and methods (more than 4) | big.py#Big big.py#Big.a big.py#Big.b big.py#Big.c big.py#Big.m big.py#Big.n
        size/error big.py 0:0-299:0 large module: big.py has 13 declarations (more than 6) | M:big.py ${BIG_DECLS}
        size/error few.py 0:0-299:0 large module: few.py has 7 declarations (more than 6) | M:few.py ${FEW_DECLS}
        size/error few.py 2:4-2:8 long parameter list: wide has 4 parameters (more than 3) | few.py#wide
      `),
    );
    expect(got.skipped).toStrictEqual({});
  });

  it('a node with no name is named by its id; ANALYZE_DEFAULTS flag none of the table', () => {
    const anon = sizes('def anon.py#q 2 n=5 noname');
    expect(sizeSmells(anon, SMALL).findings.map(show)).toStrictEqual([
      'size/error anon.py 1:4-1:5 long parameter list: anon.py#q has 5 parameters (more than 3) | anon.py#q',
    ]);
    expect(sizeSmells(PAYLOAD, ANALYZE_DEFAULTS)).toStrictEqual({ findings: [], skipped: {} });
  });

  it('each distinct id once, its first node', () => {
    const p = sizes('def a.py#w 3 n=4\nclass a.py#K 5\nmember a.py#K.a 6\nmember a.py#K.b 7');
    const twice = { ...p, nodes: [...p.nodes, ...p.nodes] };
    const config = withSize({ maxParams: 3, maxClassMembers: 1, maxModuleDeclarations: 3 });
    expect(sizeSmells(twice, config).findings.map(show)).toStrictEqual(
      lines(`
        size/warning a.py 0:0-299:0 large module: a.py has 4 declarations (more than 3) | M:a.py a.py#K a.py#K.a a.py#K.b a.py#w
        size/warning a.py 2:4-2:5 long parameter list: w has 4 parameters (more than 3) | a.py#w
        size/warning a.py 4:0-7:0 large class: K has 2 members and methods (more than 1) | a.py#K a.py#K.a a.py#K.b
      `),
    );
  });
});
