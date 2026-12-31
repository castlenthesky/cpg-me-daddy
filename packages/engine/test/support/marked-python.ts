// A Python project whose lines say what they link to, held against the graph cpg makes of it.
// A mark stands at the end of a line and is written by hand, from what Python runs there:
//   self.p.go()  #= go: Value#go              the call of `go` on this line reaches Value.go
//   self.p.go()  #= go: !Value#go             it reaches something else: Value.go is not among its links
//   self.p.go()  #= go: open                  the source does not decide it, or cpg names a limit
//   a = super().p  #= reads: A#p              every REFERENCES of the line, `none` for none
//   def f(x: m.V): ...  #= types: V           every USES_TYPE of the line
// Several stand on one line with `;` between them; several targets with ` | `, in the order of their names.
import { readNodeLocation, type GraphEdge, type GraphNode } from '@cpg/model';

const MARK = /#= (.*?)\r?$/;

/** The files of a project: a file's lines, or its whole text. */
export type Project = Readonly<Record<string, readonly string[] | string>>;

/** `` `a/b.py`/C#m(). `` as `C#m`, `` `a/b.py`/C# `` as `C`. */
const short = (fqn: string): string => fqn.replace(/^`[^`]*`\//, '').replace(/(?:\(\))?\.$|#$/, '');

/** `project` as the text of each file. */
export const textsOf = (project: Project): ReadonlyMap<string, string> =>
  new Map(
    Object.entries(project).map(([path, text]) => [
      path,
      typeof text === 'string' ? text : [...text, ''].join('\n'),
    ]),
  );

/**
 * Each mark of `texts` that the graph does not meet, `<file>:<row> <line> <mark>, got <targets>`: none when
 * the graph says what the source does.
 */
export function unmetIn(
  texts: ReadonlyMap<string, string>,
  { nodes, edges }: { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] },
): readonly string[] {
  const targetsOf = (type: string, of: (edge: (typeof edges)[number]) => boolean): string =>
    [
      ...new Set(
        edges.flatMap((edge) => (edge.type === type && of(edge) ? [short(edge.target)] : [])),
      ),
    ]
      .toSorted()
      .join(' | ');
  const called = (path: string, row: number, name: string): string => {
    const calls = nodes.filter((node) => {
      const at = readNodeLocation(node);
      return (
        node.type === 'CALL' &&
        node.id.startsWith(`file:${path}:`) &&
        node.data?.['callee_name'] === name &&
        at.state === 'present' &&
        at.value.range.startRow === row
      );
    });
    if (calls.length !== 1) return `${String(calls.length)} calls of ${name}`;
    const [call] = calls;
    const to = targetsOf('CALLS', ({ source }) => source === call?.id);
    if (to !== '') return to;
    return call?.data?.['resolution_status'] === 'external' ? 'external' : 'open';
  };
  const usedOn = (path: string, row: number, type: string): string =>
    targetsOf(
      type,
      ({ data, source }) => source.startsWith(`file:${path}:`) && data?.['line'] === row + 1,
    ) || 'none';
  const unmet: string[] = [];
  let marks = 0;
  for (const [path, text] of texts) {
    for (const [row, line] of text.split('\n').entries()) {
      for (const mark of MARK.exec(line)?.[1]?.split('; ') ?? []) {
        const [name = '', wanted = ''] = mark.split(': ');
        const uses = { reads: 'REFERENCES', types: 'USES_TYPE' }[name];
        const found = uses === undefined ? called(path, row, name) : usedOn(path, row, uses);
        marks += 1;
        // A line with no such call, or with two, meets nothing.
        const isMet = wanted.startsWith('!')
          ? !/^\d+ calls of /.test(found) && !found.split(' | ').includes(wanted.slice(1))
          : found === wanted;
        if (isMet) continue;
        const code = line.replace(MARK, '').trim();
        unmet.push(`${path}:${String(row + 1)} ${code} #= ${mark}, got ${found}`);
      }
    }
  }
  if (marks === 0) throw new Error('no line of the project is marked');
  return unmet;
}
