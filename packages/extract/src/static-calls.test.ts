// BMO-269 (controller decision 522b): `C.m()` on a class the file declares, through createExtractor on real
// trees in TypeScript and JavaScript: RefSite.receiverObject with receiverStatic on the site, and the
// typeMembers entry `*` of a class whose name the file gives another value. Every expected value is worked out
// by hand from decision 522b, C-EXTRACT's docs (contract.ts: receiverObject, TypeMember.name) and ECMA-262,
// never from running code:
// - 15.7.14: a class declaration's name is bound to the class where it stands, and once more in the class's
//   own body, where no code can write it. 16.1.7, 14.2: the outer name is a `let`, which code can write.
// - 9.1, 10.2.11: a name means what its nearest scope binds, so a parameter or a local of that name is another.
// Which member the call runs, the class's own static or a base's, is the resolver's answer: the site names the
// class whatever the member is.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
import { createExtractor } from './extractor';

const WASM = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const reg = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) reg.register(lang);
reg.freeze();
const load = async (r: { readonly wasmFile: string }) => ({
  ok: true as const,
  bytes: new Uint8Array(await readFile(join(WASM, r.wasmFile))),
  origin: r.wasmFile,
});
const service = createParseService({ registry: reg, source: { describe: () => WASM, load } });
afterAll(() => service.dispose());

async function extract(path: string, source: string): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const out = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (out.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(out)}`);
    if (out.file.syntaxError !== undefined) throw new Error(`${source}: ${out.file.syntaxError}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

const short = (file: ExtractedFile, fqn = '-'): string => fqn.replaceAll(`\`${file.path}\`/`, '');

/** `<names> <receiverObject>[ own]` of every call of a name that starts `m`, in order of place. */
const on = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call' && /^#?m/.test(s.nameParts.at(-1) ?? ''))
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map((s) => {
      const own = s.receiverStatic === true ? ' own' : '';
      return `${s.nameParts.join('.')} ${short(file, s.receiverObject)}${own}`;
    });

/** `<class> <name> <SYMBOL or ?>` of every static member of a class code stores: `h`, and `*`. */
const written = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.static && m.typeFqn.endsWith('#') && /^(?:h|\*)$/.test(m.name))
    .map((m) => `${short(file, m.typeFqn)} ${m.name} ${short(file, m.fqn ?? '?')}`);

/** What `written` says of a file of these lines. */
const writtenBy = async (path: string, lines: readonly string[]): Promise<string[]> =>
  written(await extract(path, `${lines.join('\n')}\n`));

const PATHS = ['src/a.ts', 'src/a.js'] as const;
const C = 'class C { static m() {} n() {} }\n';
type Row = readonly [what: string, source: string, want: string];

describe.each(PATHS)('the class a `C.m()` is called on (522b, %s)', (path) => {
  it.each<Row>([
    ['at the top level', `${C}C.m();`, 'C.m C# own'],
    ['an exported class', 'export class C { static m() {} }\nC.m();', 'C.m C# own'],
    ['a default export', 'export default class C { static m() {} }\nC.m();', 'C.m C# own'],
    ['one that extends another', 'class C extends B {}\nC.m();', 'C.m C# own'],
    ['a name no class declares there', `${C}C.missing();`, 'C.missing C# own'],
    ['in a function', `${C}function f() { return () => C.m(); }`, 'C.m C# own'],
    ['before the class, in the text', `function f() { C.m(); }\n${C}`, 'C.m C# own'],
    ['in a method of another class', `${C}class D { go() { C.m(); } }`, 'C.m C# own'],
    ['in its own static method', 'class C { static m() {} static go() { C.m(); } }', 'C.m C# own'],
    ['in its own method', 'class C { static m() {} go() { C.m(); } }', 'C.m C# own'],
    [
      'in its own body, with a write no code can make',
      'class C { static m() {} static go() { C = 1; C.m(); } }',
      'C.m C# own',
    ],
    ['in its own field', 'class C { static m() {} f = C.m(); }', 'C.m C# own'],
    ['in its own static block', 'class C { static m() {} static { C.m(); } }', 'C.m C# own'],
    ['in parentheses', `${C}(C).m();`, 'm C# own'],
    ['an optional call', `${C}C.m?.();`, 'C.m C# own'],
    ['an optional receiver', `${C}C?.m();`, 'C.m C# own'],
    ['a private static', 'class C { static #m() {} go() { C.#m(); } }', 'C.#m C# own'],
    ['another name for it', `${C}const A = C;\nA.m();`, 'A.m C# own'],
    ['a class in a function', `function f() { ${C} C.m(); }`, 'C.m f().C# own'],
    ['it, in a function inside', `function f() { ${C} g(() => C.m()); }`, 'C.m f().C# own'],
    ['a class in a method', `class K { go() { ${C} C.m(); } }`, 'C.m K#go().C# own'],
    [
      'a local class that hides another',
      `${C}function f() { class C { static m() {} } C.m(); }`,
      'C.m f().C# own',
    ],
    ['a local of that name elsewhere', `${C}function f(C) { C = 1; }\nC.m();`, 'C.m C# own'],
  ])('%s', async (_what, source, want) => {
    expect(on(await extract(path, source))).toEqual([want]);
  });

  it.each<Row>([
    ['given another value', `${C}C = wrap(C);\nC.m();`, 'C.m -'],
    ['given one in a function', `${C}function f() { C = g(); }\nC.m();`, 'C.m -'],
    ['given one by a pattern', `${C}[C] = g();\nC.m();`, 'C.m -'],
    ['given one by a loop', `${C}for (C of g()) h();\nC.m();`, 'C.m -'],
    ['given one by ||=', `${C}C ||= g();\nC.m();`, 'C.m -'],
    ['a local class given another value', `function f() { ${C} C = g(); C.m(); }`, 'C.m -'],
    ['a parameter', `${C}function f(C) { C.m(); }`, 'C.m -'],
    ['a local', `${C}function f() { const C = g(); C.m(); }`, 'C.m -'],
    ['a parameter in its own body', 'class C { static m() {} go(C) { C.m(); } }', 'C.m -'],
    [
      'a local in its own body',
      'class C { static m() {} go() { const C = g(); C.m(); } }',
      'C.m -',
    ],
    [
      'a local class given another value in a function inside',
      `function f() { ${C} g(() => { C = h(); }); C.m(); }`,
      'C.m -',
    ],
    ['a class of a block, outside it', `function f() { { ${C} } C.m(); }`, 'C.m -'],
    [
      'another name for a class given another value',
      `${C}const A = C;\nC = wrap(C);\nA.m();`,
      'A.m -',
    ],
    ['a member of a member', `${C}C.x.m();`, 'C.x.m -'],
    ['a catch variable', `${C}try { g(); } catch (C) { C.m(); }`, 'C.m -'],
    ['a class of another function', `function f() { ${C} }\nC.m();`, 'C.m -'],
    ['another name given another value', `${C}let A = C;\nA = g();\nA.m();`, 'A.m -'],
  ])('none: %s', async (_what, source, want) => {
    expect(on(await extract(path, source))).toEqual([want]);
  });

  it('in its own body the name is the class, whatever the file gives the outer one', async () => {
    const source = 'class C { static m() {} go() { C.m(); } }\nC = wrap(C);\nC.m();\n';
    expect(on(await extract(path, source))).toEqual(['C.m C# own', 'C.m -']);
    const local =
      'function f() { class C { static m() {} static go() { C.m(); } } C = g(); C.m(); }\n';
    expect(on(await extract(path, local))).toEqual(['C.m f().C# own', 'C.m -']);
  });

  it('a class whose name the file gives another value says so to its importers', async () => {
    expect([
      await writtenBy(path, ['export class C { static m() {} }']),
      await writtenBy(path, ['export class C { static m() {} }', 'C = wrap(C);']),
      await writtenBy(path, ['export class C { static m() {} }', 'function f() { C = wrap(C); }']),
      await writtenBy(path, ['export class C { static m() {} }', 'function f(C) { C = wrap(C); }']),
      await writtenBy(path, [
        'export class C { static m() {} }',
        'export class D {}',
        'D = wrap(D);',
      ]),
      await writtenBy(path, ['export class C { static go() { C = 1; } }']),
    ]).toEqual([[], ['C# * ?'], ['C# * ?'], [], ['D# * ?'], []]);
  });

  it('a function stored on it, in a function or its own body, is a static member', async () => {
    expect([
      await writtenBy(path, ['class C {}', 'C.h = () => {};']),
      await writtenBy(path, ['class C {}', 'function f() { C.h = () => {}; }']),
      await writtenBy(path, ['class C { static go() { C.h = () => {}; } }']),
      await writtenBy(path, ['class C {}', 'function f(C) { C.h = () => {}; }']),
    ]).toEqual([['C# h C#h().'], ['C# h C#h().'], ['C# h C#h().'], []]);
  });

  it('an object given another value is no class: nothing is listed for it', async () => {
    const file = await extract(path, 'class C {}\nlet app = {};\napp = g();\n');
    const all = (file.typeMembers ?? []).filter((m) => !m.typeFqn.endsWith('='));
    expect(all.filter((m) => m.name === '*')).toEqual([]);
  });

  it('one stored over a method the class declares, and on a class in a function', async () => {
    expect([
      await writtenBy(path, ['function f() { class C {} C.h = () => {}; }']),
      await writtenBy(path, ['function f(a) { class C { static h() {} } C.h = a; }']),
      await writtenBy(path, ['class C { static h() {} static go(a) { C.h = a; } }']),
    ]).toEqual([
      ['f().C# h f().C#h().'],
      ['f().C# h f().C#h().', 'f().C# h ?'],
      ['C# h C#h().', 'C# h ?'],
    ]);
  });

  it('a constructor call is no call on the class', async () => {
    const [site] = (await extract(path, `${C}new C().m();`)).refSites.filter(
      (s) => s.kind === 'call' && s.nameParts.at(-1) === 'm',
    );
    expect(site?.receiverStatic).toBeUndefined();
  });
});

describe('TypeScript classes (522b)', () => {
  it.each<Row>([
    ['abstract', 'export abstract class C { static m() {} }\nC.m();', 'C.m C# own'],
    ['cast', `${C}(C as any).m();`, 'm C# own'],
    ['generic', 'class C<T> { static m() {} }\nC.m();', 'C.m C# own'],
    ['type arguments on the call', `${C}C.m<string>();`, 'C.m C# own'],
    ['merged with an interface', `interface C { x: 1 }\n${C}C.m();`, 'C.m C# own'],
  ])('%s', async (_what, source, want) => {
    expect(on(await extract('src/a.ts', source))).toEqual([want]);
  });
});
