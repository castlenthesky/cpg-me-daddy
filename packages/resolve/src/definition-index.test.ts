// DefinitionIndex (loop 13 decision 606): what a watch keeps of its files' definitions from save to save.
// The specification is createDefinitionLookup's doc comment: after any files came and went, every answer is
// the one createDefinitionLookup gives over the files that are left, sealed. The random files share a few
// names, so that most keys are held by several files, and their order, a file's place in it and its leaving
// all show. `definerOf` and `isHeldOutside`, which createDefinitionLookup's callers do not have, are worked
// out by hand.

import type {
  ExtractedFile,
  FileAugmentation,
  ModuleExports,
  PythonClassBase,
  PythonClasses,
  RefSite,
  TypeMember,
} from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { declares, defines, extracted, node, seal } from '../test/files';
import { DefinitionIndex } from './definition-index';
import { createDefinitionLookup } from './lookup';

/** A test-local LCG: each draw is from the high bits. */
type Draw = (n: number) => number;
function lcg(seed: number): Draw {
  let state = seed >>> 0;
  return (n) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % n;
  };
}

// By code unit `B.js` is before `a.py`; by locale it is after.
const PATHS = ['B.js', 'a.py', 'b/c.ts', 'd.jsx', 'e.py'].map(wsPath);
const NAMES = ['f', 'g', '__all__'];
const FQNS = ['`x`/f().', '`x`/g().', '`x`/T#'];
const TYPES = ['`x`/T#', '`y`/U#'];

const some = <T>(draw: Draw, from: readonly T[], oneIn = 2): T[] =>
  from.filter(() => draw(oneIn) === 0);
/** `part`, or nothing. */
const maybe = <T extends object>(draw: Draw, part: T): Partial<T> => (draw(2) === 0 ? part : {});

const base = (name: string, at: number): PythonClassBase => ({
  parts: ['m', name],
  subscript: false,
  site: `site:${String(at)}`,
});

function drawClasses(draw: Draw): PythonClasses {
  return {
    classes: Array.from({ length: draw(3) }, (_, at) => ({
      name: `C${String(draw(100))}`,
      position: { row: at, column: 0 },
      container: 'module' as const,
      ...(draw(6) === 0 ? { damaged: true as const } : {}),
      decorators: [],
      bases: some(draw, NAMES).map(base),
      ...maybe(draw, { metaclass: base(NAMES[draw(2)] ?? 'f', 9) }),
      members: [],
      writes: [],
    })),
    renames: Array.from({ length: draw(3) }, () => ({
      imported: NAMES[draw(2)] ?? 'f',
      local: `r${String(draw(3))}`,
    })),
  };
}

const drawAugmentation = (draw: Draw): FileAugmentation => ({
  names: some(draw, NAMES),
  carries: draw(4) === 0,
  merges: draw(4) === 0,
});

const drawMember = (draw: Draw): TypeMember => ({
  typeFqn: TYPES[draw(2)] ?? '',
  name: NAMES[draw(2)] ?? '',
  kind: draw(2) === 0 ? 'method' : 'property',
  static: draw(2) === 0,
  ...maybe(draw, { fqn: FQNS[draw(3)] ?? '' }),
});

const drawExports = (draw: Draw): ModuleExports => ({
  entries: some(draw, NAMES, 4).map((name) => ({ name, local: name })),
  complete: draw(3) > 0,
});

/** A file at `path` with a part of every channel a lookup answers from. */
function drawFile(draw: Draw, path: WorkspacePath): ExtractedFile {
  const id = (rest: string): string => `file:${path}:${rest}`;
  const root = id('MODULE:$root');
  const nodes = [node('MODULE', root, path, [0, 0, 9, 0], { name: 'm' })];
  const edges = [defines('MODULE', root, `\`${path}\`/`)];
  for (const [row, name] of some(draw, NAMES).entries()) {
    const label = draw(2) === 0 ? 'METHOD' : 'MEMBER';
    const key = id(`${label}:${name}`);
    const flags = {
      ...maybe(draw, { exported: draw(2) === 0 }),
      ...(draw(4) === 0 ? { import_fallback: true } : {}),
      ...(draw(6) === 0 ? { annotation_only: true } : {}),
      ...(name === '__all__' ? { all_names: some(draw, NAMES), all_exact: draw(2) === 0 } : {}),
    };
    // Two in three of the points are shared with another definer, or with the module.
    const at = [draw(3) === 0 ? row : 0, 0, row, 4] as const;
    nodes.push(node(label, key, path, [row, 0, row, 9], { name, ...flags }, at));
    edges.push(declares('MODULE', root, label, key), defines(label, key, FQNS[draw(3)] ?? ''));
    if (label === 'MEMBER' && draw(2) === 0) {
      nodes.push(node('METHOD', `${key}:fn`, path, [row, 0, row, 9], { inline: true }, at));
    }
  }
  const refSites: RefSite[] = [];
  for (const [i, name] of some(draw, NAMES).entries()) {
    const key = id(`IMPORT:$root:${String(i)}`);
    nodes.push(node('IMPORT', key, path, [i, 0, i, 9], { source_text: './x' }));
    edges.push(declares('MODULE', root, 'IMPORT', key));
    refSites.push({
      id: `${key}#0`,
      nodeId: key,
      filePath: path,
      kind: 'import',
      scope: '$root',
      position: { row: i, column: 0 },
      nameParts: [name],
      importBinding: { module: './x', relativeDepth: 1, imported: name, local: name },
      ...(draw(3) === 0 ? { importFallback: true } : {}),
    });
  }
  return {
    ...extracted(path, { nodes, edges, refSites }),
    symbols: some(draw, FQNS).map((fqn) => ({
      fqn,
      origin: 'local' as const,
      language: 'python',
      properties: { kind: `of ${path} ${String(draw(100))}` },
    })),
    ...maybe(draw, { exports: drawExports(draw) }),
    ...maybe(draw, { typeMembers: [drawMember(draw), drawMember(draw)] }),
    ...maybe(draw, {
      // Twice: overloads and merged interfaces have one row each, of one key.
      returnTypes: [...some(draw, FQNS), ...some(draw, FQNS)].map((fqn) => ({
        fqn,
        ...maybe(draw, { returnType: TYPES[draw(2)] ?? '' }),
      })),
    }),
    ...maybe(draw, {
      typeBases: [...some(draw, TYPES), ...some(draw, TYPES)].map((typeFqn) => ({
        typeFqn,
        bases: some(draw, TYPES),
        complete: draw(2) === 0,
      })),
    }),
    ...maybe(draw, { augmentation: drawAugmentation(draw) }),
    ...maybe(draw, { pythonClasses: drawClasses(draw) }),
  };
}

type Lookup = ReturnType<typeof createDefinitionLookup>;

/** Every answer `lookup` gives about the paths, names, fqns and points the files are drawn from. */
function answersOf(lookup: Lookup): Record<string, readonly unknown[]> {
  const byPath = <T>(ask: (path: WorkspacePath) => T): T[] => PATHS.map((path) => ask(path));
  const byName = <T>(ask: (path: WorkspacePath, name: string) => T): T[] =>
    PATHS.flatMap((path) => NAMES.map((name) => ask(path, name)));
  return {
    symbolAt: PATHS.flatMap((path) => [0, 1, 2].map((row) => lookup.symbolAt(path, row, 0))),
    symbolNamed: byName((path, name) => lookup.symbolNamed(path, name)),
    hasSymbol: FQNS.map((fqn) => lookup.hasSymbol(fqn)),
    isIndexed: byPath((path) => lookup.isIndexed(path)),
    importBindings: byPath((path) => lookup.importBindings(path)),
    dunderAll: byPath((path) => lookup.dunderAll(path)),
    exactDunderAll: byPath((path) => lookup.exactDunderAll?.(path)),
    moduleExports: byPath((path) => lookup.moduleExports?.(path)),
    pythonClasses: byPath((path) => lookup.pythonClasses?.(path)),
    definerExported: byName((path, name) => lookup.definerExported?.(path, name)),
    holdsFunction: PATHS.flatMap((path) => FQNS.map((fqn) => lookup.holdsFunction?.(path, fqn))),
    symbolsNamed: byName((path, name) => lookup.symbolsNamed?.(path, name)),
    fallbackNamed: byName((path, name) => lookup.fallbackNamed?.(path, name)),
    importFallbacks: byPath((path) => lookup.importFallbacks?.(path)),
    importFallbacksFrom: byPath((path) => lookup.importFallbacks?.(path, { row: 1, column: 0 })),
    typeMembers: TYPES.flatMap((type) => NAMES.map((name) => lookup.typeMembers?.(type, name))),
    declaredReturns: FQNS.map((fqn) => lookup.declaredReturns?.(fqn)),
    typeBases: TYPES.map((type) => lookup.typeBases?.(type)),
    augmented: NAMES.map((name) => lookup.augmented?.(name)),
    pythonSubclassCandidates: NAMES.map((name) => lookup.pythonSubclassCandidates?.(name)),
    pythonAliases: NAMES.map((name) => lookup.pythonAliases?.(name)),
  };
}

/** The random saves: each puts a new file at one path or removes it, now and then with new ambient channels. */
function* saves(seed: number, count: number) {
  const draw = lcg(seed);
  const index = new DefinitionIndex();
  const files = new Map<WorkspacePath, ExtractedFile>();
  let ambient: ReadonlyMap<WorkspacePath, FileAugmentation> | undefined;
  for (let at = 0; at < count; at += 1) {
    const path = PATHS[draw(PATHS.length)] ?? wsPath('a.py');
    if (draw(3) === 0) {
      files.delete(path);
      index.remove(path);
    } else {
      const file = drawFile(draw, path);
      files.set(path, file);
      index.put(file, () => file);
    }
    if (draw(4) === 0) {
      ambient =
        draw(3) === 0 ? undefined : new Map([[wsPath('types/g.d.ts'), drawAugmentation(draw)]]);
      index.setAmbient(ambient);
    }
    if (draw(3) === 0) index.forgetRead();
    yield { index, files: [...files.values()], ambient };
  }
}

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

describe('DefinitionIndex answers as a lookup over the files it holds, sealed', () => {
  it('after every step of random puts and removes, whatever it was asked before', () => {
    /** Each member's answers seen so far: one that never changes proves nothing. */
    const seen = new Map<string, Set<string>>();
    for (const seed of SEEDS) {
      for (const { index, files, ambient } of saves(seed, 60)) {
        const answers = answersOf(index.lookup);
        expect(answers).toEqual(answersOf(createDefinitionLookup(seal(...files), ambient)));
        for (const [member, given] of Object.entries(answers)) {
          const texts = seen.get(member) ?? new Set();
          seen.set(member, texts.add(JSON.stringify(given)));
        }
      }
    }
    expect([...seen].filter(([, texts]) => texts.size < 5).map(([member]) => member)).toEqual([]);
  });

  it('a lookup taken before a put answers for the files after it', () => {
    const index = new DefinitionIndex();
    const { lookup } = index;
    const a = extracted('a.py', { symbols: ['`a.py`/f().'] });
    expect(lookup.hasSymbol('`a.py`/f().')).toBe(false);
    index.put(a, () => a);
    expect([lookup.hasSymbol('`a.py`/f().'), lookup.isIndexed(a.path)]).toEqual([true, true]);
  });
});

/** A file whose `symbols` hold each of `fqns`, with a mark of its own on each. */
const holding = (path: string, ...fqns: readonly string[]): ExtractedFile => ({
  ...extracted(path, {}),
  symbols: fqns.map((fqn) => ({
    fqn,
    origin: 'local' as const,
    language: 'python',
    properties: { kind: path },
  })),
});
const indexOf = (...files: readonly ExtractedFile[]): DefinitionIndex => {
  const index = new DefinitionIndex();
  for (const file of files) index.put(file, () => file);
  return index;
};
const [F = '', G = ''] = FQNS;

describe('what the resolve pass alone asks', () => {
  it('definerOf: the row of the first file in path order by code unit, whatever order they came in', () => {
    const index = indexOf(holding('b.py', F), holding('a.py', F), holding('B.py', F, G));
    const kindOf = (fqn: string) => index.lookup.definerOf(fqn)?.properties['kind'];
    expect([kindOf(F), kindOf(G)]).toEqual(['B.py', 'B.py']);
    index.remove(wsPath('B.py'));
    expect([kindOf(F), kindOf(G)]).toEqual(['a.py', undefined]);
    const again = holding('a.py', G);
    index.put(again, () => again);
    expect([kindOf(F), kindOf(G)]).toEqual(['b.py', 'a.py']);
  });

  it('definerOf: the first of two rows one file has for an fqn', () => {
    const twice = holding('a.py', F, F);
    const [first] = twice.symbols;
    expect(indexOf(twice).lookup.definerOf(F)).toBe(first);
  });

  it('isHeldOutside: whether a file the paths do not name holds it', () => {
    const { lookup } = indexOf(holding('a.py', F, G), holding('b.py', F));
    const outside = (fqn: string, ...paths: readonly string[]) =>
      lookup.isHeldOutside(fqn, new Set(paths.map(wsPath)));
    expect([outside(F), outside(F, 'a.py'), outside(F, 'b.py')]).toEqual([true, true, true]);
    expect([outside(F, 'a.py', 'b.py'), outside(G, 'a.py'), outside(G, 'b.py')]).toEqual([
      false,
      false,
      true,
    ]);
    expect(outside('`x`/gone().')).toBe(false);
  });

  it('createDefinitionLookup answers both', () => {
    const lookup = createDefinitionLookup(seal(holding('b.py', F), holding('a.py', F)));
    expect(lookup.definerOf(F)?.properties['kind']).toBe('a.py');
    expect(lookup.isHeldOutside(F, new Set([wsPath('a.py')]))).toBe(true);
  });
});

/** An index of `file`, with how often it asked for the file's extraction. */
const counted = (file: ExtractedFile) => {
  const asked = { count: 0 };
  const index = new DefinitionIndex();
  index.put(file, () => {
    asked.count += 1;
    return file;
  });
  return { index, asked };
};

describe('what putting a file costs', () => {
  const a = extracted('a.py', {
    nodes: [
      node('MODULE', 'file:a.py:MODULE:$root', wsPath('a.py'), [0, 0, 1, 0], { name: 'a' }),
      node('METHOD', 'f', wsPath('a.py'), [0, 0, 1, 0], { name: 'f' }, [0, 4, 0, 5]),
    ],
    symbols: [F],
    edges: [declares('MODULE', 'file:a.py:MODULE:$root', 'METHOD', 'f'), defines('METHOD', 'f', F)],
  });

  it('its nodes are read when an answer needs them, once until forgetRead', () => {
    const { index, asked } = counted(a);
    const { lookup } = index;
    expect([lookup.hasSymbol(F), lookup.isIndexed(a.path)]).toEqual([true, true]);
    expect(asked.count).toBe(0);
    expect([lookup.symbolAt(a.path, 0, 4), lookup.symbolNamed(a.path, 'f')]).toEqual([F, F]);
    expect(asked.count).toBe(1);
    index.forgetRead();
    expect(lookup.symbolNamed(a.path, 'f')).toBe(F);
    expect(asked.count).toBe(2);
  });

  it('a file that throws as it is put is not held, and what was held of its path is gone', () => {
    const js = { ...holding('d.js', F), typeMembers: [drawMember(lcg(1))] };
    const index = indexOf(js, holding('a.py', G));
    // A .js file with no exports is read at once: whether it is a classic script counts for every file.
    const broken = holding('d.js', F);
    const put = () =>
      index.put(broken, () => {
        throw new Error('no nodes');
      });
    expect(put).toThrow('no nodes');
    const rest = createDefinitionLookup(seal(holding('a.py', G)));
    expect(answersOf(index.lookup)).toEqual(answersOf(rest));
    expect(index.lookup.isHeldOutside(F, new Set())).toBe(false);
  });
});
