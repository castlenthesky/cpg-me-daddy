// BMO-237 (controller decisions 423 and 427): createDefinitionLookup.augmented. Expected values from
// contract.ts's DefinitionLookup.augmented and LookupAugmentation, by hand: `named` when some file's
// augmentation names the name, `carried` when some file's augmentation carries or some file is a
// JavaScript classic script, `merged` likewise with `merges`; each flag ORed over every file, apart
// from the others. A JavaScript classic script: a `.js` or `.jsx` path (never `.mjs` or `.cjs`), no
// import binding, and `exports` undefined or a complete table with no entries.
import type { ExtractedFile, FileAugmentation, ModuleExports } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { declares, extracted, node, seal } from '../test/files';
import type { DefinitionLookup, LookupAugmentation } from './contract';
import { createDefinitionLookup } from './lookup';

const rows = (raw: string) =>
  raw
    .trim()
    .split('\n')
    .map((l) => l.split(' :: ').map((c) => c.trim()));

interface Extra {
  readonly augmentation?: FileAugmentation;
  readonly exports?: ModuleExports;
}

/** A file with no nodes; JavaScript by grammar unless its path ends `.ts`. */
function file(path: string, extra: Extra = {}): ExtractedFile {
  const grammarId = path.endsWith('.ts') ? 'typescript' : 'javascript';
  return { ...extracted(path, {}), grammarId, ...extra };
}

/** A JavaScript file whose MODULE declares one IMPORT, bound by one import site (`import { x } from './x'`). */
function jsWithImport(path: string): ExtractedFile {
  const p = wsPath(path);
  const mod = `file:${path}:MODULE:$root`;
  const imp = `file:${path}:IMPORT:$root:0`;
  const parts = {
    nodes: [
      node('MODULE', mod, p, [0, 0, 1, 0], { name: 'legacy', status: 'ready' }),
      node('IMPORT', imp, p, [0, 0, 0, 24], { source_text: './x', status: 'ready' }),
    ],
    edges: [declares('MODULE', mod, 'IMPORT', imp)],
    refSites: [
      {
        id: `${imp}#0`,
        nodeId: imp,
        filePath: p,
        kind: 'import' as const,
        scope: '$root',
        position: { row: 0, column: 9 },
        nameParts: ['x'],
        importBinding: { module: './x', relativeDepth: 1, imported: 'x', local: 'x' },
      },
    ],
  };
  return { ...extracted(path, parts), grammarId: 'javascript' };
}

/** `augmented(name)` for each of the space-separated `names`. */
function answers(l: DefinitionLookup, names: string): LookupAugmentation[] {
  return names.split(' ').map((n) => {
    if (l.augmented === undefined) throw new Error('lookup has no augmented member');
    return l.augmented(n);
  });
}

/** Each `|`-separated answer: the flags it names set (`named carried merged`), `none` for none. */
const want = (raw: string): LookupAugmentation[] =>
  raw.split('|').map((on) => ({
    named: on.includes('named'),
    carried: on.includes('carried'),
    merged: on.includes('merged'),
  }));

const aug = (names: string, carries: boolean, merges: boolean): FileAugmentation => ({
  names: names === '' ? [] : names.split(' '),
  carries,
  merges,
});

const EXPORTS: Readonly<Record<string, ModuleExports | undefined>> = {
  '-': undefined,
  empty: { entries: [], complete: true },
  entry: { entries: [{ name: 'helper', local: 'helper' }], complete: true },
  open: { entries: [], complete: false },
};

// candidate :: path :: exports (EXPORTS) :: `import` (one import binding) or `-` :: augmented('helper').
// Each set holds the candidate beside a plain TypeScript file.
const CLASSIC = rows(`
a .js file, no binding, no exports :: src/legacy.js :: - :: - :: carried merged
a .jsx file, no binding, no exports :: src/legacy.jsx :: - :: - :: carried merged
a .js file whose exports is a complete empty table :: src/legacy.js :: empty :: - :: carried merged
a .mjs file :: src/legacy.mjs :: - :: - :: none
a .cjs file :: src/legacy.cjs :: - :: - :: none
a .js file with an import binding :: src/legacy.js :: - :: import :: none
a .js file with an import binding and a complete empty exports table :: src/legacy.js :: empty :: import :: none
a .js file whose exports has an entry :: src/legacy.js :: entry :: - :: none
a .js file whose exports is incomplete :: src/legacy.js :: open :: - :: none
a .ts file with no binding and no exports :: src/globals.ts :: - :: - :: none
`);

function candidateOf(path: string, exportsKey: string, binding: string): ExtractedFile {
  if (!Object.hasOwn(EXPORTS, exportsKey)) throw new Error(`bad exports ${exportsKey}`);
  const exports = EXPORTS[exportsKey];
  const base = binding === 'import' ? jsWithImport(path) : file(path);
  return exports === undefined ? base : { ...base, exports };
}

describe('createDefinitionLookup: augmented (BMO-237)', () => {
  it('is a function on every lookup it builds (decision 427 Q3)', () => {
    expect(typeof createDefinitionLookup(seal()).augmented).toBe('function');
  });

  it('answers all three false when no file holds an augmentation and none is a classic script', () => {
    const python = { ...extracted('pkg/m.py', {}) };
    const lookup = createDefinitionLookup(seal(file('src/a.ts'), python, file('src/m.mjs')));
    expect(answers(lookup, 'log Window')).toStrictEqual(want('none|none'));
  });

  // b.ts names zap and carries; a.ts names Window and log, inert: every answer's named and carried
  // come from different files for some name. c.ts names nothing and merges without carrying (an
  // input the extractor never gives, legal by type: the flags are read apart).
  it('ORs each flag over every file, apart from the others', () => {
    const lookup = createDefinitionLookup(
      seal(
        file('src/b.ts', { augmentation: aug('zap', true, false) }),
        file('src/a.ts', { augmentation: aug('Window log', false, false) }),
        file('src/plain.ts'),
      ),
    );
    expect(answers(lookup, 'log Window zap other lo')).toStrictEqual(
      want('named carried|named carried|named carried|carried|carried'),
    );
    const merging = createDefinitionLookup(
      seal(
        file('src/a.ts', { augmentation: aug('log', false, false) }),
        file('src/c.ts', { augmentation: aug('', false, true) }),
      ),
    );
    expect(answers(merging, 'log other')).toStrictEqual(want('named merged|merged'));
  });

  it('a file whose augmentation carries and merges names only its own names', () => {
    const lookup = createDefinitionLookup(
      seal(file('src/aug.ts', { augmentation: aug('Navigator', true, true) })),
    );
    expect(answers(lookup, 'Navigator zing')).toStrictEqual(
      want('named carried merged|carried merged'),
    );
  });

  it.each(CLASSIC)(
    'a JavaScript classic script sets carried and merged: %s',
    (_label, path = '', exportsKey = '', binding = '', expected = '') => {
      const candidate = candidateOf(path, exportsKey, binding);
      const lookup = createDefinitionLookup(seal(candidate, file('src/use.ts')));
      expect(answers(lookup, 'helper')).toStrictEqual(want(expected));
    },
  );
});

// Decision 428: createDefinitionLookup(set, ambient) folds each AMBIENT declaration file's channel
// (a source .d.ts the walker excludes only by its default .d.ts exclude) into augmented(name): its
// names join `named`, its carries and merges OR into `carried` and `merged`; absent or empty, the
// set alone answers. Expected values from lookup.ts's and contract.ts's doc comments, by hand.
const ambientOf = (
  entries: Readonly<Record<string, FileAugmentation>>,
): ReadonlyMap<WorkspacePath, FileAugmentation> =>
  new Map(Object.entries(entries).map(([path, channel]) => [wsPath(path), channel]));

describe('createDefinitionLookup: ambient declaration files (BMO-237, decision 428)', () => {
  it('an ambient channel naming log answers log named only, and another name all false', () => {
    const lookup = createDefinitionLookup(
      seal(file('src/use.ts')),
      ambientOf({ 'src/g.d.ts': aug('log', false, false) }),
    );
    expect(answers(lookup, 'log x')).toStrictEqual(want('named|none'));
  });

  it('an ambient channel ORs carries into carried and merges into merged', () => {
    const carrying = createDefinitionLookup(
      seal(file('src/use.ts')),
      ambientOf({ 'src/g.d.ts': aug('', true, false) }),
    );
    const both = createDefinitionLookup(
      seal(file('src/use.ts')),
      ambientOf({ 'src/g.d.ts': aug('', true, true) }),
    );
    expect([...answers(carrying, 'x'), ...answers(both, 'x')]).toStrictEqual(
      want('carried|carried merged'),
    );
  });

  it("a set file's names and an ambient channel's names are both named", () => {
    const lookup = createDefinitionLookup(
      seal(file('src/a.ts', { augmentation: aug('a', false, false) })),
      ambientOf({ 'src/g.d.ts': aug('b', false, false) }),
    );
    expect(answers(lookup, 'a b c')).toStrictEqual(want('named|named|none'));
  });

  it('an empty ambient map, or none, answers as the set alone', () => {
    const set = seal(
      file('src/aug.ts', { augmentation: aug('zap', true, false) }),
      file('src/use.ts'),
    );
    expect([
      ...answers(createDefinitionLookup(set), 'zap x'),
      ...answers(createDefinitionLookup(set, new Map()), 'zap x'),
    ]).toStrictEqual(want('named carried|carried|named carried|carried'));
  });
});
