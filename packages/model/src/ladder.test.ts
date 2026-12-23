// The ladder's hand-written expectations (fixtures/ladder) must speak this package's vocabulary.
// This checks form, not truth: a person reading ws/ checks that each line is true.
// Each check collects every problem it finds and asserts the list is empty, so one run names them all.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PropertySpec, SymbolDescriptor, SymbolDescriptorKind } from './schema';
import { edgeSpec, makeNodeId, makeSymbolFqn, MODULE_SCOPE, nodeSpec, parseNodeId } from './schema';

const LADDER = join(__dirname, '../../../fixtures/ladder');
const SECTIONS = ['parse', 'filesystem', 'structural', 'symbols', 'resolution', 'cfg'] as const;
type Section = (typeof SECTIONS)[number];
const isSection = (name: string): name is Section => (SECTIONS as readonly string[]).includes(name);

/** The SCIP descriptor each declaring label's SYMBOL ends with (04-schema.yaml SYMBOL.fqn). */
const DESCRIPTOR_END: Readonly<Record<string, string>> = {
  MODULE: '/',
  TYPE_DECL: '#',
  METHOD: ').',
  MEMBER: '.',
};

/** The descriptor each enclosing declaration contributes; MODULE is the fqn's owner, not a descriptor. */
const DESCRIPTOR_KIND: Readonly<Record<string, SymbolDescriptorKind>> = {
  TYPE_DECL: 'type',
  METHOD: 'method',
  MEMBER: 'term',
};

/** The section that owns each label or edge type; anything not listed is `structural`. */
const OWNER: Readonly<Record<string, Section>> = {
  DIRECTORY: 'filesystem',
  FILE: 'filesystem',
  HAS_ENTRY: 'filesystem',
  DEFINES: 'symbols',
  CALLS: 'resolution',
  IMPORTS: 'resolution',
  // BMO-204: the resolve pass writes LOADS beside IMPORTS.
  LOADS: 'resolution',
  INHERITS_FROM: 'resolution',
  // L2c (ND-14): the statement tier has its own section.
  STATEMENT: 'cfg',
  CONTROL_STRUCTURE: 'cfg',
  RETURN: 'cfg',
  METHOD_RETURN: 'cfg',
  CFG: 'cfg',
  CONTAINS: 'cfg',
  HAS_CALL: 'cfg',
  // L3 (CPG layers phase 3): CDG is the statement tier's too.
  CDG: 'cfg',
};

/**
 * Decision 288 (L4b.2; ND-14 as amended by decision 281): a REACHING_DEF is the statement tier's, so
 * `cfg`'s, when one of its endpoints is a node a METHOD CONTAINS (a STATEMENT, CONTROL_STRUCTURE or
 * RETURN, or the IMPORT of an import statement in the body); any other REACHING_DEF (a sparse PARAM or
 * MEMBER edge to a CALL) is `structural`. The engine-tiers and emit tests mark the tier's REACHING_DEF
 * by the same rule. Every other fact is owned by its first word (OWNER).
 */
function ownerOf(fact: Fact, contained: ReadonlySet<string>): Section {
  const [type, from, , to] = fact.words;
  if (type === 'REACHING_DEF') {
    return contained.has(from ?? '') || contained.has(to ?? '') ? 'cfg' : 'structural';
  }
  return OWNER[type ?? ''] ?? 'structural';
}

interface Fact {
  readonly section: Section;
  readonly at: string;
  readonly words: readonly string[];
}

function readFacts(rung: string, problems: string[]): Fact[] {
  const facts: Fact[] = [];
  let section: Section | undefined;
  const lines = readFileSync(join(LADDER, rung, 'expected.cpg'), 'utf8').split('\n');
  lines.forEach((raw, index) => {
    const at = `${rung}/expected.cpg:${String(index + 1)}`;
    // A comment starts at a `#` that begins the line or follows whitespace; SCIP fqns hold `#` too.
    const text = raw.replace(/(^|\s)#.*$/, '').trim();
    if (text === '') return;
    const header = /^\[(\w+)\]$/.exec(text)?.[1];
    if (header !== undefined) {
      if (isSection(header)) section = header;
      else problems.push(`${at} unknown section [${header}]`);
    } else if (section === undefined) problems.push(`${at} fact before any section`);
    else facts.push({ section, at, words: text.split(/\s+/) });
  });
  return facts;
}

function walk(root: string, dir: string, files: string[], dirs: string[]): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const list = statSync(path).isDirectory() ? dirs : files;
    list.push(relative(root, path));
    if (list === dirs) walk(root, path, files, dirs);
  }
}

/** The label a node id names, or undefined when the id is not canonical. */
function labelOf(id: string): string | undefined {
  const parts = parseNodeId(id);
  if (parts?.form === 'file') return 'FILE';
  if (parts?.form === 'directory') return 'DIRECTORY';
  return parts?.kind;
}

/**
 * The fqn a DEFINES from `id` must target: the path, then one descriptor per declaration on the rung whose
 * scope is a prefix of `id`'s scope (controller decisions 89 and 90). A message when the chain breaks. A C#
 * namespace is no declaration (loop 13 decision 630): in a .cs file, names no node declares before the first
 * declared one are namespaces, and nowhere else. The last name is `id`'s own: a C# field and the function it
 * starts with are a MEMBER and a METHOD of one name.
 */
function expectedSymbol(
  id: string,
  declared: ReadonlyMap<string | undefined, string | undefined>,
): string {
  const parts = parseNodeId(id);
  if (parts?.form !== 'scoped') return `(not a scoped id: ${id})`;
  const scope = parts.scope[0] === MODULE_SCOPE ? [] : parts.scope;
  const descriptors: SymbolDescriptor[] = [];
  for (const [i, name] of scope.entries()) {
    const frames: [string, ...string[]] = [scope[0] ?? name, ...scope.slice(1, i + 1)];
    const label = Object.keys(DESCRIPTOR_KIND).find(
      (kind) =>
        (i < scope.length - 1 || kind === parts.kind) &&
        declared.has(makeNodeId({ form: 'scoped', path: parts.path, kind, scope: frames })),
    );
    const isNamespace =
      parts.path.endsWith('.cs') &&
      i < scope.length - 1 &&
      descriptors.every((d) => d.kind === 'namespace');
    const kind = DESCRIPTOR_KIND[label ?? ''] ?? (isNamespace ? 'namespace' : undefined);
    if (kind === undefined) return `(no declaration on the rung for ${frames.join('.')})`;
    descriptors.push({ kind, name });
  }
  return makeSymbolFqn({ form: 'local', path: parts.path, descriptors });
}

/** The labels that DEFINE a SYMBOL in v1: MODULE (decision 90) and each declaration; never PARAM (91). */
const DEFINERS = new Set(['MODULE', ...Object.keys(DESCRIPTOR_KIND)]);

/** `[line, column]` of a fact's `range=` start, or undefined. */
function rangeStart(fact: Fact): readonly [number, number] | undefined {
  const m = /^range=(\d+):(\d+)-/.exec(fact.words.find((w) => w.startsWith('range=')) ?? '');
  return m === null ? undefined : [Number(m[1]), Number(m[2])];
}

/** L2c (L1 design note section 3): these labels count per label in their METHOD's scope, as CALL does. */
const COUNTED = new Set(['CALL', 'IMPORT', 'STATEMENT', 'CONTROL_STRUCTURE', 'RETURN']);

/**
 * Decision 92: CALL and IMPORT ordinals count every one in its region from 0, in pre-order source order,
 * and a CALL is IN_SCOPE of its region's METHOD, or of the MODULE at `$root`. L2c: a STATEMENT's,
 * CONTROL_STRUCTURE's and RETURN's count the same way, per label, in their METHOD's scope.
 */
function ordinalProblems(nodeFacts: readonly Fact[], edgeFacts: readonly Fact[]): string[] {
  const problems: string[] = [];
  const groups = new Map<
    string,
    { ordinal: number; start: readonly [number, number]; at: string }[]
  >();
  for (const f of nodeFacts.filter((x) => COUNTED.has(x.words[0] ?? ''))) {
    const id = f.words[1] ?? '';
    const parts = parseNodeId(id);
    const start = rangeStart(f);
    if (parts?.form !== 'scoped' || parts.ordinal === undefined || start === undefined) {
      problems.push(`${f.at} ${id} needs a scoped id with an ordinal and a range`);
      continue;
    }
    const key = `${parts.kind} ${parts.path} ${parts.scope.join('.')}`;
    groups.set(key, [...(groups.get(key) ?? []), { ordinal: parts.ordinal, start, at: f.at }]);
    if (parts.kind !== 'CALL') continue;
    const region = parts.scope[0] === MODULE_SCOPE ? 'MODULE' : 'METHOD';
    const want = makeNodeId({ form: 'scoped', path: parts.path, kind: region, scope: parts.scope });
    const scopes = edgeFacts.filter((e) => e.words[0] === 'IN_SCOPE' && e.words[1] === id);
    if (scopes.length !== 1 || scopes[0]?.words[3] !== want)
      problems.push(`${f.at} ${id} must be IN_SCOPE of ${want} exactly once`);
  }
  for (const [key, calls] of groups) {
    const sorted = calls.toSorted((a, b) => a.ordinal - b.ordinal);
    sorted.forEach((c, i) => {
      const prev = sorted[i - 1]?.start;
      if (c.ordinal !== i)
        problems.push(`${c.at} ${key}: ordinal ${String(c.ordinal)}, want ${String(i)}`);
      if (
        prev !== undefined &&
        (c.start[0] < prev[0] || (c.start[0] === prev[0] && c.start[1] < prev[1]))
      )
        problems.push(
          `${c.at} ${key}: ordinal ${String(c.ordinal)} starts before ordinal ${String(i - 1)}`,
        );
    });
  }
  return problems;
}

/**
 * L2c (ND-14): each statement-tier node (and METHOD_RETURN) has exactly one CONTAINS, from the METHOD
 * whose scope its id carries (METHOD_RETURN: the METHOD with the same scope and ordinal), and each
 * METHOD that CONTAINS anything has exactly one METHOD_RETURN.
 */
const rangeOf = (f: Fact) => f.words.find((w) => w.startsWith('range='))?.slice('range='.length);

/** A position as one comparable number: its line, then its column. */
const position = (line: string | undefined, col: string | undefined) =>
  Number(line) * 1_000_000 + Number(col);

/** A `line:col-line:col` range as two comparable positions, or undefined. */
function span(range: string | undefined): readonly [number, number] | undefined {
  const m = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(range ?? '');
  if (m === null) return undefined;
  return [position(m[1], m[2]), position(m[3], m[4])];
}

function containsProblems(nodeFacts: readonly Fact[], edgeFacts: readonly Fact[]): string[] {
  const problems: string[] = [];
  const contains = edgeFacts.filter((e) => e.words[0] === 'CONTAINS');
  for (const f of nodeFacts.filter(
    (x) => COUNTED.has(x.words[0] ?? '') || x.words[0] === 'METHOD_RETURN',
  )) {
    if (f.words[0] === 'CALL' || f.words[0] === 'IMPORT') continue;
    const id = f.words[1] ?? '';
    const parts = parseNodeId(id);
    if (parts?.form !== 'scoped') continue;
    const repeat =
      f.words[0] === 'METHOD_RETURN' && parts.ordinal !== undefined
        ? { ordinal: parts.ordinal }
        : {};
    const method = makeNodeId({
      form: 'scoped',
      path: parts.path,
      kind: 'METHOD',
      scope: parts.scope,
      ...repeat,
    });
    const from = contains.filter((e) => e.words[3] === id).map((e) => e.words[1]);
    if (f.words[0] === 'METHOD_RETURN' ? from.join() !== method : from.length !== 1) {
      problems.push(`${f.at} ${id} must be CONTAINed once, by ${method}: got ${from.join(', ')}`);
      continue;
    }
    // Round two (L2c review): the container is a METHOD of the node's own scope whose range holds the
    // node (a repeated METHOD shares the scope, so the range tells them apart); an exit's range is its
    // METHOD's.
    const container = from[0] ?? '';
    const owner = parseNodeId(container);
    const methodFact = nodeFacts.find((x) => x.words[0] === 'METHOD' && x.words[1] === container);
    const inner = span(rangeOf(f));
    const outer = methodFact === undefined ? undefined : span(rangeOf(methodFact));
    const holds =
      f.words[0] === 'METHOD_RETURN'
        ? rangeOf(f) === (methodFact && rangeOf(methodFact))
        : inner !== undefined &&
          outer !== undefined &&
          inner[0] >= outer[0] &&
          inner[1] <= outer[1];
    if (
      owner?.form !== 'scoped' ||
      owner.kind !== 'METHOD' ||
      owner.path !== parts.path ||
      owner.scope.join('.') !== parts.scope.join('.') ||
      !holds
    )
      problems.push(
        `${f.at} ${id} is CONTAINed by ${container}, not a METHOD of its scope that holds it`,
      );
  }
  const methods = new Set(contains.map((e) => e.words[1]));
  for (const method of methods) {
    const exits = contains.filter(
      (e) => e.words[1] === method && labelOf(e.words[3] ?? '') === 'METHOD_RETURN',
    );
    if (exits.length !== 1)
      problems.push(`${method ?? ''} CONTAINS ${String(exits.length)} METHOD_RETURNs`);
  }
  return problems;
}

function checkProperties(
  fact: Fact,
  owner: string,
  specs: readonly PropertySpec[],
  pairs: readonly string[],
  problems: string[],
): void {
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    const spec = specs.find((p) => p.name === pair.slice(0, eq));
    if (eq <= 0) problems.push(`${fact.at} expected key=value, got "${pair}"`);
    else if (spec === undefined) problems.push(`${fact.at} ${owner} has no property ${pair}`);
    else if (spec.enumValues?.includes(pair.slice(eq + 1)) === false)
      problems.push(`${fact.at} ${pair} is not one of ${spec.enumValues.join('|')}`);
  }
}

const rungs = readdirSync(LADDER).filter((name) => statSync(join(LADDER, name)).isDirectory());

describe('fixtures/ladder', () => {
  it('numbers its rungs from 00 without gaps', () => {
    expect(new Set(rungs.map((r) => r.slice(0, 2)))).toEqual(
      new Set(rungs.map((_, i) => String(i).padStart(2, '0'))),
    );
  });

  describe.each(rungs)('%s', (rung) => {
    const parseProblems: string[] = [];
    const facts = readFacts(rung, parseProblems);
    const files: string[] = [];
    const dirs: string[] = [];
    walk(join(LADDER, rung, 'ws'), join(LADDER, rung, 'ws'), files, dirs);
    const parseFacts = facts.filter((f) => f.section === 'parse');
    const nodeFacts = facts.filter((f) => f.section !== 'parse' && !f.words.includes('->'));
    const edgeFacts = facts.filter((f) => f.words.includes('->'));
    const declared = new Map(nodeFacts.map((f) => [f.words[1], f.words[0]]));

    it('reads as sections of facts', () => {
      expect(parseProblems).toEqual([]);
    });

    it('[parse] names every file in ws/ exactly once', () => {
      const problems: string[] = [];
      for (const f of parseFacts) {
        const keys = f.words.slice(2).map((w) => w.split('=')[0]);
        if (f.words[0] === 'SKIP' && keys.length === 0) continue;
        if (f.words[0] !== 'PARSE' || keys.join() !== 'language,root,hasError')
          problems.push(`${f.at} expected PARSE <path> language= root= hasError=, or SKIP <path>`);
      }
      expect(problems).toEqual([]);
      const named = parseFacts.map((f) => f.words[1]);
      expect(named).toHaveLength(files.length);
      expect(new Set(named)).toEqual(new Set(files));
    });

    it('[filesystem] has a FILE per file and a DIRECTORY per directory, root included', () => {
      const ids = new Map<string, string[]>();
      for (const [label = '', id = ''] of nodeFacts.map((f) => f.words))
        ids.set(label, [...(ids.get(label) ?? []), id]);
      expect(new Set(ids.get('FILE'))).toEqual(new Set(files.map((p) => `file:${p}`)));
      expect(new Set(ids.get('DIRECTORY'))).toEqual(
        new Set(['dir:.', ...dirs.map((d) => `dir:${d}`)]),
      );
    });

    it('every node line is a known label with a canonical id, a real file and known properties', () => {
      const problems: string[] = [];
      for (const f of nodeFacts) {
        const [label = '', id = '', ...pairs] = f.words;
        const spec = nodeSpec(label);
        const path = parseNodeId(id)?.path ?? '';
        if (spec === undefined) problems.push(`${f.at} unknown label ${label}`);
        if (labelOf(id) !== label) problems.push(`${f.at} id ${id} does not name a ${label}`);
        if (label !== 'DIRECTORY' && !files.includes(path))
          problems.push(`${f.at} ${path} is not in ws/`);
        checkProperties(f, label, spec?.properties ?? [], pairs, problems);
      }
      expect(problems).toEqual([]);
    });

    it('every edge line is a known type between allowed, declared endpoints', () => {
      const problems: string[] = [];
      for (const f of edgeFacts) {
        const [type = '', from = '', arrow = '', to = '', ...pairs] = f.words;
        const spec = edgeSpec(type);
        const labels = [from, to].map((end) =>
          end.startsWith('`') ? 'SYMBOL' : declared.get(end),
        );
        if (arrow !== '->') problems.push(`${f.at} expected TYPE <from> -> <to>`);
        if (spec === undefined) problems.push(`${f.at} unknown edge ${type}`);
        if (labels[0] === undefined) problems.push(`${f.at} undeclared ${from}`);
        if (labels[1] === undefined) problems.push(`${f.at} undeclared ${to}`);
        if (spec !== undefined && !spec.from.includes(labels[0] ?? ''))
          problems.push(`${f.at} ${type} may not start at ${String(labels[0])}`);
        if (spec !== undefined && !spec.to.includes(labels[1] ?? ''))
          problems.push(`${f.at} ${type} may not end at ${String(labels[1])}`);
        checkProperties(f, type, spec?.properties ?? [], pairs, problems);
      }
      expect(problems).toEqual([]);
    });

    it("every DEFINES target is a SCIP fqn in its source's file, ending as its label requires", () => {
      const problems: string[] = [];
      for (const f of edgeFacts.filter((x) => x.words[0] === 'DEFINES')) {
        const [, from = '', , to = ''] = f.words;
        const label = declared.get(from) ?? '';
        const prefix = `\`${parseNodeId(from)?.path ?? ''}\`/`;
        const end = DESCRIPTOR_END[label] ?? '';
        if (!to.startsWith(prefix)) problems.push(`${f.at} ${to} is not under ${prefix}`);
        if (!to.endsWith(end)) problems.push(`${f.at} a ${label} symbol ends with "${end}": ${to}`);
      }
      expect(problems).toEqual([]);
    });

    it('every DEFINES target is the fqn of its source and the declarations around it', () => {
      const problems: string[] = [];
      for (const f of edgeFacts.filter((x) => x.words[0] === 'DEFINES')) {
        const [, from = '', , to = ''] = f.words;
        const want = expectedSymbol(from, declared);
        if (to !== want) problems.push(`${f.at} ${to} is not ${want}`);
      }
      expect(problems).toEqual([]);
    });

    // An inline METHOD binds no name (decision 415), so it defines none.
    it('every MODULE, TYPE_DECL, METHOD and MEMBER defines exactly one SYMBOL, an inline METHOD none', () => {
      const defines = edgeFacts.filter((f) => f.words[0] === 'DEFINES').map((f) => f.words[1]);
      const problems = nodeFacts
        .filter((f) => DEFINERS.has(f.words[0] ?? ''))
        .map((f) => ({ f, n: defines.filter((from) => from === f.words[1]).length }))
        .filter(({ f, n }) => n !== (f.words.includes('inline=true') ? 0 : 1))
        .map(({ f, n }) => `${f.at} ${f.words[1] ?? ''} defines ${String(n)} symbols`);
      expect(problems).toEqual([]);
    });

    it('CALL and IMPORT ordinals count every one in its region, in source order', () => {
      expect(ordinalProblems(nodeFacts, edgeFacts)).toEqual([]);
    });

    it('each statement-tier node is CONTAINed once by its METHOD, one METHOD_RETURN each (L2c)', () => {
      expect(containsProblems(nodeFacts, edgeFacts)).toEqual([]);
    });

    it('no PARAM defines a SYMBOL in v1 (controller decision 91)', () => {
      const params = edgeFacts
        .filter((f) => f.words[0] === 'DEFINES' && declared.get(f.words[1]) === 'PARAM')
        .map((f) => f.at);
      expect(params).toEqual([]);
    });

    it('puts each fact in the section that owns it', () => {
      const contained = new Set(
        edgeFacts.filter((e) => e.words[0] === 'CONTAINS').map((e) => e.words[3] ?? ''),
      );
      const misplaced = [...nodeFacts, ...edgeFacts]
        .filter((f) => f.section !== ownerOf(f, contained))
        .map((f) => `${f.at} ${f.words[0] ?? ''} belongs in another section`);
      expect(misplaced).toEqual([]);
    });
  });
});
