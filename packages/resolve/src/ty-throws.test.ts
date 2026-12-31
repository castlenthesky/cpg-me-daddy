// A rule that throws on one file costs that file alone (loop 15, sprint 15C2, C13; decision 346): ty is shown
// it as it is written, the user hears of it once with its name, and no other file loses a link or gains one
// that rests on what could not be read. The throws are planted: a text with a marker in it.
import { isRecord } from '@cpg/model';
import { describe, expect, it, vi } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { fakeLsp, loc } from '../test/fake-lsp';
import { SUITE_DEFINITIONS } from '../test/resolver-contract';
import type { LookupPythonClass, RefSite } from './contract';
import { TyResolver, type TyOptions } from './ty';
import type * as TyBases from './ty-bases';
import type * as TySource from './ty-source';

const plant = vi.hoisted(() => (text: string, marker: string): void => {
  if (text.includes(marker)) throw new RangeError('Maximum call stack size exceeded');
});
vi.mock('./ty-source', async (original) => {
  const real = await original<typeof TySource>();
  return {
    ...real,
    codeOf: (text: string) => {
      plant(text, 'BAD_NAMES');
      return real.codeOf(text);
    },
    sourceOf: (...[text, file]: Parameters<typeof real.sourceOf>) => {
      plant(text, 'BAD_RULE');
      return real.sourceOf(text, file);
    },
  };
});
vi.mock('./ty-bases', async (original) => {
  const real = await original<typeof TyBases>();
  return {
    ...real,
    withSupers: (...[text, file]: Parameters<typeof real.withSupers>) => {
      plant(text, 'BAD_SUPER');
      return real.withSupers(text, file);
    },
  };
});

const BAD = wsPath('bad.py');
const GOOD = wsPath('good.py');
const siteIn = (filePath: typeof BAD, over: Partial<RefSite>): RefSite => ({
  id: `${filePath}:go`,
  nodeId: 'go',
  filePath,
  kind: 'call',
  scope: '$root',
  position: { row: 0, column: 4 },
  nameParts: ['x', 'y', 'go'],
  ...over,
});
const cachedIn = (filePath: typeof BAD): RefSite =>
  siteIn(filePath, {
    id: `${filePath}:cached`,
    kind: 'import',
    position: { row: 0, column: 22 },
    nameParts: ['cached_property'],
    importBinding: {
      module: 'functools',
      relativeDepth: 0,
      imported: 'cached_property',
      local: 'cached_property',
    },
  });
/** `class A` at row 1 with a `cached_property` for each name. */
const classOf = (...names: readonly string[]): LookupPythonClass => ({
  name: 'A',
  position: { row: 1, column: 6 },
  container: 'module',
  decorators: [],
  bases: [],
  members: names.map((name) => ({ name, kind: 'def', conditional: false })),
  writes: [],
});
const cachedClass = (...names: readonly string[]): string =>
  [
    'from functools import cached_property',
    'class A:',
    ...names.flatMap((name) => ['    @cached_property', `    def ${name}(self): return 1`]),
    '',
  ].join('\n');

/** The two files open and asked; what each server was last given for each, and what the user was told. */
async function shownOf(
  bad: string,
  good: string,
  names: readonly string[],
  misread: TyOptions['search']['misread'] = new Map(),
) {
  const texts = new Map([
    [`/ws/${BAD}`, bad],
    [`/ws/${GOOD}`, good],
  ]);
  const fake = fakeLsp((method, params) => {
    if (method === 'initialize')
      return { result: { capabilities: {}, serverInfo: { name: 'ty', version: '1.5.0' } } };
    if (method === 'textDocument/definition') return { result: [loc('file:///ws/m.py', 5, 4)] };
    if (method === 'textDocument/hover')
      return { result: { contents: { value: 'bound method Part.go() -> int' } } };
    return isRecord(params) ? undefined : { result: null };
  });
  const warnings: string[] = [];
  const link = new TyResolver({
    host: fake.host,
    command: ['/opt/ty', 'server'],
    readText: async (path) => texts.get(path) ?? '',
    realpath: async (path) => path,
    search: { extraPaths: [], misread },
    files: new Map(
      [BAD, GOOD].map((filePath) => [
        filePath,
        {
          refSites: [cachedIn(filePath)],
          pythonClasses: { classes: [classOf(...names)], renames: [] },
        },
      ]),
    ),
    onWarning: (message) => warnings.push(message),
  });
  const definitions = { ...SUITE_DEFINITIONS, symbolAt: () => '`m.py`/Part#go().' };
  await link.open({ rootPath: '/ws', definitions });
  const answers = [];
  for (const filePath of [BAD, GOOD])
    answers.push(...(await link.resolve(filePath, [siteIn(filePath, {})])).resolutions);
  await link.close();
  const given = (filePath: typeof BAD): unknown =>
    fake.notifications
      .flatMap(({ params, server }) => {
        if (server !== 0 || !isRecord(params) || !isRecord(params['textDocument'])) return [];
        const { textDocument: document, contentChanges: changes } = params;
        if (document['uri'] !== `file:///ws/${filePath}`) return [];
        const [change] = Array.isArray(changes) ? changes : [document];
        return isRecord(change) && 'text' in change ? [change['text']] : [];
      })
      .at(-1);
  return { answers, bad: given(BAD), good: given(GOOD), warnings };
}

describe('a rule that throws on one file', () => {
  const GOOD_TEXT = cachedClass('p');
  const PROPERTY = GOOD_TEXT.replace('@cached_property', '@property       ');

  it.each(['BAD_RULE', 'BAD_NAMES', 'BAD_SUPER'])(
    '%s: ty has that file as it is written and the other as its rules say, and both are linked',
    async (marker) => {
      const text = `${cachedClass('p')}# ${marker}\nTypeVar("T", bound=A)\n`;
      const { answers, bad, good, warnings } = await shownOf(text, GOOD_TEXT, ['p']);
      expect(bad).toBe(text);
      expect(good).toBe(PROPERTY);
      expect(answers).toMatchObject([{ status: 'resolved' }, { status: 'resolved' }]);
      expect(warnings.filter((warning) => warning.includes('bad.py'))).toEqual([
        expect.stringMatching(/^bad\.py .*as it is written.*Maximum call stack size exceeded/),
      ]);
      expect(warnings.filter((warning) => warning.includes('good.py'))).toEqual([]);
    },
  );

  it('found while another file is read: that file is as it is written too, whatever its own rules said', async () => {
    const text = 'def f(x: int = None): return x is None  # BAD_NAMES\n';
    const { bad, good, warnings } = await shownOf(text, GOOD_TEXT, ['p']);
    expect(bad).toBe(text);
    expect(good).toBe(PROPERTY);
    expect(warnings.filter((warning) => warning.includes('bad.py'))).toHaveLength(1);
  });

  // Decision 694: never the module that ty would misread, whatever else goes wrong.
  it('a module that is hidden from ty stays hidden in it', async () => {
    const text = `from tests.fake import Fake  # BAD_SUPER\n`;
    const hidden = new Map([[BAD, { modules: new Set(['tests.fake']), wildcards: [] }]]);
    const { bad } = await shownOf(text, GOOD_TEXT, ['p'], hidden);
    expect(bad).toMatch(/^from .{10} import Fake {2}# BAD_SUPER\n$/u);
    expect(bad).not.toContain('tests');
  });

  // What it writes on other objects is not known then: each name it reads or writes on one may be given a value.
  it('a name that it has behind a dot stays unknown to ty in every file; another does not', async () => {
    const text = 'def f(a): a.p = 1  # BAD_NAMES\n';
    const good = cachedClass('p', 'q');
    const shown = await shownOf(text, good, ['p', 'q']);
    expect(shown.good).toBe(
      good.replace('@cached_property\n    def q', '@property       \n    def q'),
    );
  });
});
