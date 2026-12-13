// BMO-244 part 1 (controller decisions 432 and 437): createDefinitionLookup.pythonClasses. Expected
// values from lookup.ts's doc (the `pythonClasses(path)` bullet) and contract.ts's
// DefinitionLookup.pythonClasses, by hand: the file's own `pythonClasses` channel, the same object;
// undefined when the extraction has none or the set does not hold the path.
import type { ExtractedFile, PythonClasses } from '@cpg/extract';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { extracted, seal } from '../test/files';
import type { DefinitionLookup, LookupPythonClasses } from './contract';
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
