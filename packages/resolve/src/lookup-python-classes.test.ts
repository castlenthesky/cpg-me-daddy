// BMO-244 part 1 (controller decisions 432 and 437): createDefinitionLookup.pythonClasses. Expected
// values from lookup.ts's doc (the `pythonClasses(path)` bullet) and contract.ts's
// DefinitionLookup.pythonClasses, by hand: the file's own `pythonClasses` channel, the same object;
// undefined when the extraction has none or the set does not hold the path.
import type { ExtractedFile, PythonClass, PythonClassBase, PythonClasses } from '@cpg/extract';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { extracted, seal } from '../test/files';
import type { DefinitionLookup, LookupPythonClasses, LookupPythonClassEntry } from './contract';
import { createDefinitionLookup } from './lookup';

// Two channels that differ in every field, so an answer from the wrong file cannot pass.
const SHAPES: PythonClasses = {
  classes: [
    {
      name: 'Shape',
      position: { row: 2, column: 6 },
      typeFqn: '`pkg/a.py`/Shape#',
      container: 'module',
      decorators: [],
      bases: [{ parts: ['Base'], subscript: false, site: 'file:pkg/a.py:TYPE_DECL:Shape#base0' }],
      members: [
        { name: 'area', kind: 'def', conditional: false, decorators: [], receiver: 'self' },
      ],
      writes: ['size'],
    },
  ],
  renames: [],
};
const RENAMED: PythonClasses = { classes: [], renames: [{ imported: 'Base', local: 'Renamed' }] };

const withChannel = (path: string, channel: PythonClasses): ExtractedFile => ({
  ...extracted(path, { symbols: [`\`${path}\`/`] }),
  pythonClasses: channel,
});

// Reverse path order (c before a) so an answer by position in the set cannot pass.
const SET = seal(
  withChannel('pkg/c.py', RENAMED),
  extracted('pkg/b.py', { symbols: ['`pkg/b.py`/'] }),
  withChannel('pkg/a.py', SHAPES),
);

function classesOf(l: DefinitionLookup, path: string): LookupPythonClasses | undefined {
  if (l.pythonClasses === undefined) throw new Error('lookup has no pythonClasses member');
  return l.pythonClasses(wsPath(path));
}

describe('createDefinitionLookup: pythonClasses (BMO-244 part 1)', () => {
  const lookup = createDefinitionLookup(SET);

  it("returns each file's own channel, the very object", () => {
    expect(classesOf(lookup, 'pkg/a.py')).toBe(SHAPES);
    expect(classesOf(lookup, 'pkg/c.py')).toBe(RENAMED);
  });

  it('returns undefined for a file without a channel, a path the set does not hold, and a prefix of a held path', () => {
    const misses = ['pkg/b.py', 'pkg/missing.py', 'pkg/a'];
    expect(misses.map((path) => classesOf(lookup, path))).toStrictEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});

// BMO-244 part 2a (controller decisions 437 and 457): pythonSubclassCandidates and pythonAliases.
// Expected values from contract.ts's two members, by hand: candidates are the entries (any container,
// the same objects) with a base or a metaclass whose parts END with the name, plus every damaged entry,
// each once, in (file path, channel) order; aliases are the distinct `local`s of the renames whose
// `imported` is the name, in order of first appearance.
type ClassOpts = Partial<Pick<PythonClass, 'bases' | 'metaclass' | 'container' | 'damaged'>>;
const at = (row: number): PythonClass['position'] => ({ row, column: 6 });
const cls = (name: string, row: number, opts: ClassOpts): PythonClass => ({
  name,
  position: at(row),
  container: 'module',
  decorators: [],
  bases: [],
  members: [],
  writes: [],
  ...opts,
});
const base = (...parts: string[]): PythonClassBase => ({ parts, subscript: false });

const SUB = cls('Sub', 0, { bases: [base('Base')] });
const DEEP = cls('Deep', 1, { bases: [base('m', 'Base')], container: 'function' });
const GEN = cls('Gen', 2, { bases: [{ parts: ['Base'], subscript: true }], container: 'class' });
const TWICE = cls('Twice', 3, { bases: [base('Base'), base('x', 'Base')] });
const META = cls('Meta', 4, { metaclass: base('Base') });
const FIRST = cls('First', 5, { bases: [base('Base', 'Inner')] });
const NEAR = cls('Near', 6, { bases: [base('Bas'), base('BaseX'), base('aBase')] });
const NO_PARTS = cls('NoParts', 7, {
  bases: [{ subscript: false }],
  metaclass: { subscript: false },
});
const BROKEN = cls('Broken', 8, { damaged: true });
// Round two (review): a match through a later base only; a base and a dotted metaclass both matching;
// a dotted metaclass whose last part is not the name; a damaged entry that also matches.
const MIXED = cls('Mixed', 9, { bases: [base('Mixin'), base('Base')] });
const BOTH = cls('Both', 10, { bases: [base('Base')], metaclass: base('abc', 'Base') });
const META_DOT = cls('MetaDot', 11, { metaclass: base('Base', 'X') });
const BROKEN_MATCH = cls('BrokenMatch', 12, { damaged: true, bases: [base('Base')] });
const LATE = cls('Late', 0, { bases: [base('B2')], container: 'class' });
const AGAIN = cls('Again', 1, { bases: [base('Base')] });

const A_CHANNEL: PythonClasses = {
  // BROKEN sits between matching entries, so channel order across a damaged entry shows.
  classes: [
    SUB,
    DEEP,
    BROKEN,
    GEN,
    TWICE,
    META,
    MIXED,
    BOTH,
    META_DOT,
    FIRST,
    NEAR,
    NO_PARTS,
    BROKEN_MATCH,
  ],
  // Zed first: first-appearance order is not sorted order.
  renames: [
    { imported: 'Base', local: 'Zed' },
    { imported: 'Other', local: 'O2' },
    { imported: 'Base', local: 'B3' },
  ],
};
const C_CHANNEL: PythonClasses = {
  classes: [LATE, AGAIN],
  renames: [
    { imported: 'Base', local: 'Zed' },
    { imported: 'Base', local: 'A4' },
  ],
};
// Sealed c before a, so an answer in set order rather than path order cannot pass.
const REVERSE_SET = seal(
  withChannel('pkg/c.py', C_CHANNEL),
  extracted('pkg/b.py', { symbols: ['`pkg/b.py`/'] }),
  withChannel('pkg/a.py', A_CHANNEL),
);
// The same classes with the damaged ones left out, so a name nothing names answers [].
const CLEAN_SET = seal(
  withChannel('pkg/a.py', {
    ...A_CHANNEL,
    classes: A_CHANNEL.classes.filter((c) => c.damaged !== true),
  }),
);

function candidatesOf(l: DefinitionLookup, name: string): readonly LookupPythonClassEntry[] {
  if (l.pythonSubclassCandidates === undefined) throw new Error('lookup has no candidates member');
  return l.pythonSubclassCandidates(name);
}
function aliasesOf(l: DefinitionLookup, name: string): readonly string[] {
  if (l.pythonAliases === undefined) throw new Error('lookup has no pythonAliases member');
  return l.pythonAliases(name);
}
const entry = (path: string, pythonClass: PythonClass): LookupPythonClassEntry => ({
  filePath: wsPath(path),
  pythonClass,
});

describe('createDefinitionLookup: pythonSubclassCandidates (BMO-244 part 2a)', () => {
  const lookup = createDefinitionLookup(REVERSE_SET);

  it('a base or a metaclass whose LAST part is the name, any container, subscripted or dotted; each entry once; the damaged entry too; in (file path, channel) order', () => {
    expect(candidatesOf(lookup, 'Base')).toStrictEqual([
      entry('pkg/a.py', SUB),
      entry('pkg/a.py', DEEP),
      entry('pkg/a.py', BROKEN),
      entry('pkg/a.py', GEN),
      entry('pkg/a.py', TWICE),
      entry('pkg/a.py', META),
      entry('pkg/a.py', MIXED),
      entry('pkg/a.py', BOTH),
      entry('pkg/a.py', BROKEN_MATCH),
      entry('pkg/c.py', AGAIN),
    ]);
  });

  it('answers the very entry objects of the channels', () => {
    const answer = candidatesOf(lookup, 'Base');
    expect(answer[0]?.pythonClass).toBe(SUB);
    expect(answer[9]?.pythonClass).toBe(AGAIN);
  });

  it("a dotted base's or a dotted metaclass's last part, or another written name, answers the classes that write it and the damaged ones", () => {
    expect(candidatesOf(lookup, 'Inner')).toStrictEqual([
      entry('pkg/a.py', BROKEN),
      entry('pkg/a.py', FIRST),
      entry('pkg/a.py', BROKEN_MATCH),
    ]);
    expect(candidatesOf(lookup, 'X')).toStrictEqual([
      entry('pkg/a.py', BROKEN),
      entry('pkg/a.py', META_DOT),
      entry('pkg/a.py', BROKEN_MATCH),
    ]);
    expect(candidatesOf(lookup, 'B2')).toStrictEqual([
      entry('pkg/a.py', BROKEN),
      entry('pkg/a.py', BROKEN_MATCH),
      entry('pkg/c.py', LATE),
    ]);
  });

  it('a prefix, an extension or a first part of a written name is not the name; only the damaged entries answer', () => {
    // Bas, BaseX and aBase are written (NEAR's bases), so they would answer NEAR; these are not.
    const near = ['Ba', 'Bases', 'ase', 'm', 'x', 'abc'];
    expect(near.map((name) => candidatesOf(lookup, name))).toStrictEqual(
      near.map(() => [entry('pkg/a.py', BROKEN), entry('pkg/a.py', BROKEN_MATCH)]),
    );
  });

  it('with no damaged entry, a name nothing names answers []', () => {
    const clean = createDefinitionLookup(CLEAN_SET);
    expect(['Nobody', 'ase'].map((name) => candidatesOf(clean, name))).toStrictEqual([[], []]);
    expect(candidatesOf(clean, 'Bas')).toStrictEqual([entry('pkg/a.py', NEAR)]);
    expect(candidatesOf(clean, 'Base').map((e) => e.pythonClass.name)).toEqual([
      'Sub',
      'Deep',
      'Gen',
      'Twice',
      'Meta',
      'Mixed',
      'Both',
    ]);
  });
});

describe('createDefinitionLookup: pythonAliases (BMO-244 part 2a)', () => {
  const lookup = createDefinitionLookup(REVERSE_SET);

  it('the distinct locals of the renames of the name, in order of first appearance by file path', () => {
    expect(aliasesOf(lookup, 'Base')).toEqual(['Zed', 'B3', 'A4']);
    expect(aliasesOf(lookup, 'Other')).toEqual(['O2']);
  });

  it('a local is not an imported name, and a name no rename imports answers []', () => {
    expect(['Zed', 'Nobody', 'Sub'].map((name) => aliasesOf(lookup, name))).toStrictEqual([
      [],
      [],
      [],
    ]);
  });
});
