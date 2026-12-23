// The C# adapter on real trees (loop 13 decision 630, U12.2.1, sprint NET-2a), through the Extractor, so
// each case is the graph a file gives. No expected value came from running the adapter: each was written by
// hand from
// - the C# specification (ECMA-334, dotnet/csharpstandard): namespaces 14, accessibility 7.5, members 15,
//   structs 16, interfaces 19 (its explicit implementations 18.6.2 in older editions), enums 20,
//   delegates 21; Annex D.4.2's ID strings, which tell overloads apart (`<,>` stands for its ``2);
// - the csharplang proposals since: records, primary constructors, checked and compound-assignment
//   operators (their metadata names), `extension` blocks, unions;
// - the NET-2 checkpoint (reports/NET2-checkpoint.md), which the controller accepted: the ids, that a
//   METHOD stands only for an accessor with code, and what a damaged file declares.
// The two C# rungs of the ladder (15, 16) hold whole files, ranges included: ladder.test.ts.
import { createHash } from 'node:crypto';
import { EDGE_TYPES, formatRange, isWorkspacePath, NODE_LABELS } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, ExtractOutcome, NodeElement, SyntaxNode } from './contract';
import { csharpAdapter } from './csharp';
import { createExtractor } from './extractor';
import { ADAPTER_GRAMMARS, adapterFor } from './registry';

const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
afterAll(() => service.dispose());

/** Parses `source` and extracts it, its root as `view` gives it. */
async function outcomeOf(
  source: string,
  view: (root: SyntaxNode) => SyntaxNode,
  budget?: { readonly maxDepth: number },
): Promise<ExtractOutcome> {
  const path = 'main.cs';
  if (!isWorkspacePath(path)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: view(parsed.handle.root),
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
      ...(budget === undefined ? {} : { budget }),
    });
  } finally {
    parsed.handle.release();
  }
}

async function extract(
  source: string,
  view: (root: SyntaxNode) => SyntaxNode = (root) => root,
): Promise<ExtractedFile> {
  const outcome = await outcomeOf(source, view);
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return outcome.file;
}

/** An id without its file: `METHOD:C.M(int)`. */
const short = (id: string): string => id.replace(/^file:main\.cs:/, '');

/** The declarations of a file as short ids, in order: no MODULE, no PARAM. */
const declared = (file: ExtractedFile): string[] =>
  file.nodes.filter((n) => !['MODULE', 'PARAM'].includes(n.label)).map((n) => short(n.id));

function node(file: ExtractedFile, id: string): NodeElement {
  const found = file.nodes.find((n) => short(n.id) === id);
  if (found === undefined) {
    throw new Error(`no ${id} among ${file.nodes.map((n) => short(n.id)).join(', ')}`);
  }
  return found;
}

/** What `source`, the member of a class C, declares: short ids without `C.`. */
async function members(source: string, kind = 'class'): Promise<string[]> {
  const file = await extract(`${kind} C { ${source} }`);
  expect(file.syntaxError).toBeUndefined();
  return declared(file)
    .slice(1)
    .map((id) => id.replace(/^(\w+):C\./, '$1:'));
}

/** Who brings what a coverage row does not emit yet; the row's state when it is another. */
const waiting = (d: { state: string; trackingId?: string } | undefined) =>
  d?.state === 'declared-not-emitted' ? d.trackingId : d?.state;

/** The SYMBOL each declaration DEFINES, by short id, less the file's `main.cs`/. */
const symbols = (file: ExtractedFile): Record<string, string> =>
  Object.fromEntries(
    file.edges
      .filter((e) => e.type === 'DEFINES')
      .map((e) => [short(e.from.key), e.to.key.replace(/^`main\.cs`\//, '')]),
  );

describe('csharpAdapter', () => {
  it('is the registry entry for csharp, rooted at compilation_unit', () => {
    expect(ADAPTER_GRAMMARS).toContain('csharp');
    expect(adapterFor('csharp')).toBe(csharpAdapter);
    const { grammarId, language, moduleRootType } = csharpAdapter;
    expect({ grammarId, language, moduleRootType }).toEqual({
      grammarId: 'csharp',
      language: 'csharp',
      moduleRootType: 'compilation_unit',
    });
  });

  // No name of C# stands for a file, so the MODULE has the path less `.cs`, as a TypeScript one.
  it.each([
    ['Program.cs', 'Program'],
    ['src/App/Startup.cs', 'src/App/Startup'],
    ['View.cshtml.cs', 'View.cshtml'],
    ['Old.CS', 'Old'],
    ['a.csx', 'a.csx'],
  ])('names %s %s', (path, name) => {
    if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
    expect(csharpAdapter.moduleName(path)).toBe(name);
  });
});

describe('namespaces (14): no node, and part of every name they hold', () => {
  it('a file-scoped one, dotted', async () => {
    const file = await extract('namespace Acme.Data;\nclass A { void M() { } }\n');
    expect(symbols(file)).toEqual({
      'MODULE:$root': '',
      'TYPE_DECL:Acme.Data.A': 'Acme/Data/A#',
      'METHOD:Acme.Data.A.M': 'Acme/Data/A#M().',
    });
    expect(
      file.edges
        .filter((e) => e.type === 'DECLARES')
        .map((e) => `${short(e.from.key)} -> ${short(e.to.key)}`),
    ).toEqual([
      'MODULE:$root -> TYPE_DECL:Acme.Data.A',
      'TYPE_DECL:Acme.Data.A -> METHOD:Acme.Data.A.M',
    ]);
  });

  it('blocks, nested, two of one name, and types beside them', async () => {
    const file = await extract(
      'class Top { }\nnamespace A { class X { } namespace B.C { class Y { } } class Z { } }\nnamespace A { class W { } }\n',
    );
    expect(declared(file)).toEqual([
      'TYPE_DECL:Top',
      'TYPE_DECL:A.X',
      'TYPE_DECL:A.B.C.Y',
      'TYPE_DECL:A.Z',
      'TYPE_DECL:A.W',
    ]);
    expect(symbols(file)['TYPE_DECL:A.B.C.Y']).toBe('A/B/C/Y#');
  });

  // 6.4.3: `@` lets a keyword be a name and is no part of it.
  it('a verbatim identifier is its name without the @', async () => {
    const file = await extract(
      'namespace @namespace.B { class @class { void @if(@event @in) { } int @int; } }\n',
    );
    expect(declared(file)).toEqual([
      'TYPE_DECL:namespace.B.class',
      'METHOD:namespace.B.class.if(event)',
      'MEMBER:namespace.B.class.int',
    ]);
    expect(node(file, 'TYPE_DECL:namespace.B.class').properties['name']).toBe('class');
    expect(node(file, 'PARAM:namespace.B.class.if(event).in').properties['name']).toBe('in');
  });
});

describe('types', () => {
  it.each([
    ['class T { }', 'class'],
    ['static class T { }', 'class'],
    ['struct T { }', 'struct'],
    ['readonly ref struct T { }', 'struct'],
    ['interface T { }', 'interface'],
    ['enum T { }', 'enum'],
    ['record T;', 'record'],
    ['record class T { }', 'record'],
    ['readonly record struct T { }', 'record'],
    ['delegate void T();', 'delegate'],
    ['union T(int, string);', 'union'],
  ])('%s is of kind %s', async (source, kind) => {
    const file = await extract(source);
    expect(file.syntaxError).toBeUndefined();
    expect(node(file, 'TYPE_DECL:T').properties).toMatchObject({ name: 'T', kind });
  });

  // 7.5.2: a type of a namespace is `internal` where nothing is written, a nested one `private`, one of an
  // interface `public`. `file` (C# 11) keeps it to its file. What is not private, another file can use.
  it.each([
    ['class T { }', 'T', true],
    ['public class T { }', 'T', true],
    ['internal class T { }', 'T', true],
    ['file class T { }', 'T', false],
    ['class C { class T { } }', 'C.T', false],
    ['struct C { struct T { } }', 'C.T', false],
    ['class C { private class T { } }', 'C.T', false],
    ['class C { protected class T { } }', 'C.T', true],
    ['class C { private protected class T { } }', 'C.T', true],
    ['class C { internal enum T { } }', 'C.T', true],
    ['interface C { class T { } }', 'C.T', true],
    ['interface C { private class T { } }', 'C.T', false],
  ])('%s: %s exported %s', async (source, id, exported) => {
    expect(node(await extract(source), `TYPE_DECL:${id}`).properties['exported']).toBe(exported);
  });

  // Annex D.4.2 counts the type parameters (``2); `typeof(Map<,>)` writes the same with commas.
  it('one name with different type parameter counts is as many types', async () => {
    const file = await extract(
      'class Map { } class Map<T> { } class Map<K, V> where K : struct { class In<T> { } } delegate T Map<A, B, T>(A a);',
    );
    expect(symbols(file)).toMatchObject({
      'TYPE_DECL:Map': 'Map#',
      'TYPE_DECL:Map<>': '`Map<>`#',
      'TYPE_DECL:Map<,>': '`Map<,>`#',
      'TYPE_DECL:Map<,>.In<>': '`Map<,>`#`In<>`#',
      'TYPE_DECL:Map<,,>': '`Map<,,>`#',
    });
    expect(node(file, 'TYPE_DECL:Map<,>').properties['name']).toBe('Map');
  });

  // Bases are U12.2.2's: until then a type with one says that `base_names` is not the whole of them.
  it.each([
    ['class T { }', true],
    ['class T : B { }', false],
    ['struct T : I { }', false],
    ['interface T : I, J { }', false],
    ['record T(int A) : B(A);', false],
    ['class T(int a) : B(a) { }', false],
    ['class T<U> where U : B { }', true],
    // 20.2: `: byte` is what an enum's values are stored as, no base.
    ['enum T : byte { }', true],
  ])('%s: bases_complete %s', async (source, complete) => {
    const type = (await extract(source)).nodes.find((n) => n.label === 'TYPE_DECL');
    expect(type?.properties).toMatchObject({ bases_complete: complete, base_names: [] });
  });

  // 15.2.7: the parts of a partial type are one type, so they DEFINE one SYMBOL from two nodes.
  it('two parts of a partial type in one file are two nodes of one SYMBOL', async () => {
    const file = await extract('partial class P { void A() { } } partial class P { void B() { } }');
    expect(symbols(file)).toEqual({
      'MODULE:$root': '',
      'TYPE_DECL:P': 'P#',
      'METHOD:P.A': 'P#A().',
      'TYPE_DECL:P:1': 'P#',
      'METHOD:P.B': 'P#B().',
    });
  });

  it('a type is no declaration of a value: structural is false', async () => {
    expect(node(await extract('interface I { }'), 'TYPE_DECL:I').properties['structural']).toBe(
      false,
    );
  });
});

describe('methods are told apart by their parameter types (15.6.1, D.4.2)', () => {
  it.each([
    ['void M() { }', 'M'],
    ['void M(int a) { }', 'M(int)'],
    ['void M(int a, string b) { }', 'M(int,string)'],
    ['T M<T>() => default;', 'M<>'],
    ['void M<K, V>(K a, V b) { }', 'M<,>(K,V)'],
    // `ref`, `out` and `in` are one: a class cannot declare two methods that differ only in which.
    ['void M(ref int a) { }', 'M(int@)'],
    ['void M(out int a) { a = 1; }', 'M(int@)'],
    ['void M(in int a) { }', 'M(int@)'],
    ['void M(ref readonly int a) { }', 'M(int@)'],
    ['void M(scoped ref int a) { }', 'M(int@)'],
    // `params`, `this`, `scoped`, attributes, defaults and names are no part of a signature.
    ['void M(params int[] a) { }', 'M(int[])'],
    ['void M(string s, params object[] a) { }', 'M(string,object[])'],
    ['void M(params ReadOnlySpan<int> a) { }', 'M(ReadOnlySpan<int>)'],
    ['void M(int b, params string[]? a) { }', 'M(int,string[]?)'],
    ['void M([X] params int[] a) { }', 'M(int[])'],
    ['void M(scoped Span<int> a) { }', 'M(Span<int>)'],
    ['void M([In] int a, [X, Y(1)] int b) { }', 'M(int,int)'],
    ['void M(int a = 1, string b = "x, y") { }', 'M(int,string)'],
    ['void M(int _, int _) { }', 'M(int,int)'],
    ['void M(__arglist) { }', 'M(__arglist)'],
    ['void M(int a, __arglist) { }', 'M(int,__arglist)'],
    // A type as it is written, without whitespace, comments, `@` and the names of a tuple's elements.
    ['void M(Dictionary<string, List<int>> a) { }', 'M(Dictionary<string,List<int>>)'],
    ['void M(int[ , ] a, int[][] b) { }', 'M(int[,],int[][])'],
    ['void M((int x, string y) a, (int, C) b) { }', 'M((int,string),(int,C))'],
    ['void M(List<(int x, (C a, C b) y)> a) { }', 'M(List<(int,(C,C))>)'],
    ['void M(int /* why */ a, List< /* c */ int> b) { }', 'M(int,List<int>)'],
    ['void M(@class a) { }', 'M(class)'],
    ['void M(string? a, int? b) { }', 'M(string?,int?)'],
    ['unsafe void M(int* a, delegate*<int, void> b) { }', 'M(int*,delegate*<int,void>)'],
  ])('%s is METHOD %s', async (source, segment) => {
    const file = await extract(`class C { ${source} }`);
    expect(file.syntaxError).toBeUndefined();
    expect(declared(file)).toEqual(['TYPE_DECL:C', `METHOD:C.${segment}`]);
    const quoted = /^\w+$/.test(segment) ? segment : `\`${segment}\``;
    expect(symbols(file)[`METHOD:C.${segment}`]).toBe(`C#${quoted}().`);
    expect(node(file, `METHOD:C.${segment}`).properties['name']).toBe('M');
  });

  it('a dot and a colon in a type are escaped in the id and not in the SYMBOL', async () => {
    const file = await extract('class C { void M(System . Text.Rune a, global::B b) { } }');
    expect(symbols(file)).toMatchObject({
      'METHOD:C.M(System%2EText%2ERune,global%3A%3AB)': 'C#`M(System.Text.Rune,global::B)`().',
    });
  });

  // 15.2.5 and 8.3.12: for a `T` of value types `T?` is the type Nullable<T>, else the `?` is an annotation
  // and no part of the type. Both overloads are legal, and both stand in efcore and xunit.
  it('T? is Nullable<T> where T is constrained to value types', async () => {
    expect(
      await members(
        'void M<T>(T? a) where T : struct { } void M<T>(T? a) where T : class { } ' +
          'void N<T>(List<T?> a, T b) where T : unmanaged { } void O<T, U>(U? a) where T : struct { }',
      ),
    ).toEqual([
      'METHOD:M<>(Nullable<T>)',
      'METHOD:M<>(T?)',
      'METHOD:N<>(List<Nullable<T>>,T)',
      'METHOD:O<,>(U?)',
    ]);
  });

  // What the types do not tell apart shares a SYMBOL from two nodes, each with its own id (decision 630 a).

  // C# 9, unconstrained type parameter annotations: an override and an explicit implementation inherit their
  // constraints, and a `T?` whose T they say nothing of is Nullable<T>.
  it.each([
    [
      'override void M<T>(T? a) { } override void M<T>(T? a) where T : class { }',
      ['METHOD:M<>(Nullable<T>)', 'METHOD:M<>(T?)'],
    ],
    [
      'override void M<T>(T? a) where T : default { } override void M<T, U>(T? a, U? b) where U : default { }',
      ['METHOD:M<>(T?)', 'METHOD:M<,>(Nullable<T>,U?)'],
    ],
    [
      'void I.M<T>(T? a) { } void I.M<T>(T? a) where T : default { }',
      ['METHOD:I%2EM<>(Nullable<T>)', 'METHOD:I%2EM<>(T?)'],
    ],
  ])('%s: %j', async (source, ids) => {
    expect(await members(source)).toEqual(ids);
  });

  // No method of a type can have both, so a type parameter of the type is left as written.
  it("T? of the type's own T stands as written", async () => {
    const file = await extract('class C<T> where T : struct { void M(T? a) { } }');
    expect(declared(file)).toEqual(['TYPE_DECL:C<>', 'METHOD:C<>.M(T?)']);
  });
  it('one method under two #if is two nodes of one SYMBOL', async () => {
    const file = await extract(
      'class C {\n#if A\n  void M(int a) { }\n#endif\n#if B\n  void M(int b) { }\n#endif\n}\n',
    );
    expect(symbols(file)).toMatchObject({
      'METHOD:C.M(int)': 'C#`M(int)`().',
      'METHOD:C.M(int):1': 'C#`M(int)`().',
    });
  });
});

describe('a METHOD says', () => {
  it('its signature: one line, no comment, no attribute, no line break', async () => {
    const file = await extract(
      'class C {\n  [Obsolete]\n  public Task<int> Add<T>([In] int a, // first\n    out string? b,\n    this int c = 1,\n    params (int x, T y)[] d)\n    where T : struct { }\n}\n',
    );
    const method = node(file, 'METHOD:C.Add<>(int,string?@,int,(int,T)[])');
    expect(method.properties).toMatchObject({
      name: 'Add',
      kind: 'method',
      signature: 'Add<T>(int a, out string? b, this int c = 1, params (int x, T y)[] d): Task<int>',
      params_count: 4,
      async: false,
      visibility: 'public',
      exported: true,
    });
    expect(method.properties).not.toHaveProperty('bodiless');
    expect(formatRange(method.range)).toBe('2:2-7:24');
    expect(method.nameRange && formatRange(method.nameRange)).toBe('3:19-3:22');
  });

  it('each parameter: its type without modifiers, its default, its place', async () => {
    const file = await extract(
      'class C { void M(ref readonly List<int> a, scoped Span<int> b, [X] int c = 1 + 2, params int[] d) { } }',
    );
    expect(
      file.nodes
        .filter((n) => n.label === 'PARAM')
        .map(({ range, properties: { name, ordinal, type_text, default: value } }) => [
          ordinal,
          name,
          type_text,
          value,
          formatRange(range),
        ]),
    ).toEqual([
      [0, 'a', 'List<int>', undefined, '1:17-1:41'],
      [1, 'b', 'Span<int>', undefined, '1:43-1:61'],
      [2, 'c', 'int', '1 + 2', '1:63-1:80'],
      [3, 'd', 'int[]', undefined, '1:82-1:96'],
    ]);
  });

  // The grammar gives `params int[] d` no node of its own, on whichever line it stands.
  it('a params array on its own line, attribute and all, is the range it is written at', async () => {
    const file = await extract(
      'class C {\n  void M(\n    int a,\n    [X] params int[]\n      b) { }\n}',
    );
    const [, b] = file.nodes.filter((n) => n.label === 'PARAM');
    expect(b?.properties).toMatchObject({ name: 'b', ordinal: 1, type_text: 'int[]' });
    expect(b && formatRange(b.range)).toBe('4:4-5:7');
  });

  it('async when it is', async () => {
    const file = await extract('class C { async Task A() { } Task B() => A(); }');
    expect(node(file, 'METHOD:C.A').properties['async']).toBe(true);
    expect(node(file, 'METHOD:C.B').properties['async']).toBe(false);
  });

  // 15.6.1: a `;` for a body (abstract, extern, partial, an interface's).
  it.each([
    ['abstract class C { public abstract void M(); }', true],
    ['class C { static extern void M(); }', true],
    ['partial class C { partial void M(); }', true],
    ['interface C { void M(); }', true],
    ['interface C { void M() { } }', undefined],
    ['class C { void M() => N(); }', undefined],
    ['class C { void M() { } }', undefined],
  ])('%s: bodiless %s', async (source, bodiless) => {
    expect(node(await extract(source), 'METHOD:C.M').properties['bodiless']).toBe(bodiless);
  });

  it.each([
    ['interface C { static abstract C operator +(C a, C b); }', 'METHOD:C.op_Addition(C,C)'],
    ['interface C { static abstract implicit operator int(C a); }', 'METHOD:C.op_Implicit(C)~int'],
    ['class C { extern C(); }', 'METHOD:C.#ctor'],
    ['class C { extern ~C(); }', 'METHOD:C.Finalize'],
  ])('%s: so is %s', async (source, id) => {
    const file = await extract(source);
    expect(file.syntaxError).toBeUndefined();
    expect(node(file, id).properties['bodiless']).toBe(true);
  });
});

describe('accessibility (7.5.2)', () => {
  // `visibility` holds the words in one order, however they are written; what is not private, another file
  // can use.
  it.each([
    ['class', '', 'private', false],
    ['struct', '', 'private', false],
    ['record', '', 'private', false],
    ['interface', '', 'public', true],
    ['class', 'private', 'private', false],
    ['interface', 'private', 'private', false],
    ['class', 'protected', 'protected', true],
    ['class', 'internal', 'internal', true],
    ['class', 'public static', 'public', true],
    ['class', 'protected internal', 'protected internal', true],
    ['class', 'internal protected', 'protected internal', true],
    ['class', 'private protected', 'private protected', true],
    ['class', 'protected private', 'private protected', true],
  ])('in a %s, `%s` is %s', async (kind, words, visibility, exported) => {
    const file = await extract(`${kind} C { ${words} void M() { } ${words} int P { get; } }`);
    expect(node(file, 'METHOD:C.M').properties).toMatchObject({ visibility, exported });
    expect(node(file, 'MEMBER:C.P').properties).toMatchObject({ visibility, exported });
  });

  it('an explicit implementation has none: its interface decides who calls it', async () => {
    const file = await extract('class C : I { void I.M() { } int I.P => 1; }');
    for (const id of ['METHOD:C.I%2EM', 'MEMBER:C.I%2EP', 'METHOD:C.I%2Eget_P']) {
      expect(node(file, id).properties).not.toHaveProperty('visibility');
      expect([id, node(file, id).properties['exported']]).toEqual([id, true]);
    }
  });

  // Neither takes an access modifier, so 15.3.6's `private` holds, and in an interface too: nothing calls one.
  it('a static constructor and a finalizer are private', async () => {
    const access = { visibility: 'private', exported: false };
    const file = await extract('class C { static C() { } ~C() { } }');
    expect(node(file, 'METHOD:C.#cctor').properties).toMatchObject(access);
    expect(node(file, 'METHOD:C.Finalize').properties).toMatchObject(access);
    const inInterface = await extract('interface I { static I() { } }');
    expect(node(inInterface, 'METHOD:I.#cctor').properties).toMatchObject(access);
  });
});

describe('constructors and finalizers (15.11 to 15.13, D.4.2)', () => {
  it('instance, static and finalizer', async () => {
    const file = await extract(
      'class C { public C() { } internal C(int a) : this() { } static C() { } ~C() { } }',
    );
    expect(symbols(file)).toEqual({
      'MODULE:$root': '',
      'TYPE_DECL:C': 'C#',
      'METHOD:C.#ctor': 'C#`#ctor`().',
      'METHOD:C.#ctor(int)': 'C#`#ctor(int)`().',
      'METHOD:C.#cctor': 'C#`#cctor`().',
      'METHOD:C.Finalize': 'C#Finalize().',
    });
    const said = (id: string) => {
      const { name, kind, signature } = node(file, id).properties;
      return [name, kind, signature];
    };
    expect(said('METHOD:C.#ctor(int)')).toEqual(['C', 'constructor', 'C(int a)']);
    expect(said('METHOD:C.#cctor')).toEqual(['C', 'constructor', 'C()']);
    expect(said('METHOD:C.Finalize')).toEqual(['~C', 'method', '~C()']);
  });

  // The primary-constructors proposal: a public constructor. Its parameters are no members of a class or a
  // struct; a record's are public properties too, but for one its body declares itself.
  it('a primary constructor, of a class and a struct', async () => {
    const file = await extract('class A(int x, string y = "") : B(x) { }\nstruct S() { }\n');
    expect(declared(file)).toEqual([
      'TYPE_DECL:A',
      'METHOD:A.#ctor(int,string)',
      'TYPE_DECL:S',
      'METHOD:S.#ctor',
    ]);
    const method = node(file, 'METHOD:A.#ctor(int,string)');
    expect(method.properties).toMatchObject({
      name: 'A',
      kind: 'constructor',
      signature: 'A(int x, string y = "")',
      params_count: 2,
      visibility: 'public',
      exported: true,
      bodiless: true,
    });
    expect(formatRange(method.range)).toBe('1:7-1:29');
  });

  it("a record's properties, less the ones its body declares", async () => {
    const file = await extract(
      'record R([X] int A, string B, C D) { public int A { get; } = A; string I.B => ""; private readonly C D = D; }',
    );
    expect(declared(file)).toEqual([
      'TYPE_DECL:R',
      'METHOD:R.#ctor(int,string,C)',
      'MEMBER:R.B',
      'MEMBER:R.A',
      'MEMBER:R.I%2EB',
      'METHOD:R.I%2Eget_B',
      'MEMBER:R.D',
    ]);
    expect(node(file, 'MEMBER:R.B').properties).toEqual(
      expect.objectContaining({
        name: 'B',
        type_text: 'string',
        visibility: 'public',
        exported: true,
      }),
    );
    expect(
      file.edges
        .filter((e) => e.type === 'DECLARES' && short(e.to.key) === 'MEMBER:R.B')
        .map((e) => short(e.from.key)),
    ).toEqual(['TYPE_DECL:R']);
  });

  it('a record without a parameter list has no primary constructor', async () => {
    expect(declared(await extract('record R { }\nrecord struct S;\n'))).toEqual([
      'TYPE_DECL:R',
      'TYPE_DECL:S',
    ]);
  });

  // 21.2 and 21.6: what a call of a delegate runs is its Invoke.
  it('a delegate declares Invoke', async () => {
    const file = await extract('public delegate ref T D<T>(T a, out int b);');
    expect(declared(file)).toEqual(['TYPE_DECL:D<>', 'METHOD:D<>.Invoke(T,int@)']);
    expect(node(file, 'METHOD:D<>.Invoke(T,int@)').properties).toMatchObject({
      name: 'Invoke',
      kind: 'method',
      signature: 'Invoke(T a, out int b): ref T',
      visibility: 'public',
      exported: true,
      bodiless: true,
    });
  });
});

/** An operator `op` of a class C: of two operands, of one, and of a compound assignment. */
const two = (op: string) => `public static C operator ${op}(C a, C b) => a;`;
const one = (op: string) => `public static C operator ${op}(C a) => a;`;
const assigning = (op: string) => `public void operator ${op}(C a) { }`;

describe('operators are the methods they compile to', () => {
  it.each([
    [two('+'), 'op_Addition(C,C)'],
    [two('-'), 'op_Subtraction(C,C)'],
    [two('*'), 'op_Multiply(C,C)'],
    [two('/'), 'op_Division(C,C)'],
    [two('%'), 'op_Modulus(C,C)'],
    [two('&'), 'op_BitwiseAnd(C,C)'],
    [two('|'), 'op_BitwiseOr(C,C)'],
    [two('^'), 'op_ExclusiveOr(C,C)'],
    [two('<<'), 'op_LeftShift(C,C)'],
    [two('>>'), 'op_RightShift(C,C)'],
    [two('>>>'), 'op_UnsignedRightShift(C,C)'],
    [two('=='), 'op_Equality(C,C)'],
    [two('!='), 'op_Inequality(C,C)'],
    [two('<'), 'op_LessThan(C,C)'],
    [two('>'), 'op_GreaterThan(C,C)'],
    [two('<='), 'op_LessThanOrEqual(C,C)'],
    [two('>='), 'op_GreaterThanOrEqual(C,C)'],
    [one('+'), 'op_UnaryPlus(C)'],
    [one('-'), 'op_UnaryNegation(C)'],
    [one('!'), 'op_LogicalNot(C)'],
    [one('~'), 'op_OnesComplement(C)'],
    [one('++'), 'op_Increment(C)'],
    [one('--'), 'op_Decrement(C)'],
    ['public static bool operator true(C a) => true;', 'op_True(C)'],
    ['public static bool operator false(C a) => true;', 'op_False(C)'],
    [two('checked +'), 'op_CheckedAddition(C,C)'],
    [one('checked -'), 'op_CheckedUnaryNegation(C)'],
    [assigning('+='), 'op_AdditionAssignment(C)'],
    [assigning('-='), 'op_SubtractionAssignment(C)'],
    [assigning('*='), 'op_MultiplicationAssignment(C)'],
    [assigning('/='), 'op_DivisionAssignment(C)'],
    [assigning('%='), 'op_ModulusAssignment(C)'],
    [assigning('&='), 'op_BitwiseAndAssignment(C)'],
    [assigning('|='), 'op_BitwiseOrAssignment(C)'],
    [assigning('^='), 'op_ExclusiveOrAssignment(C)'],
    [assigning('<<='), 'op_LeftShiftAssignment(C)'],
    [assigning('>>='), 'op_RightShiftAssignment(C)'],
    [assigning('>>>='), 'op_UnsignedRightShiftAssignment(C)'],
    [assigning('checked *='), 'op_CheckedMultiplicationAssignment(C)'],
    ['public void operator ++() { }', 'op_IncrementAssignment'],
    ['public void operator checked --() { }', 'op_CheckedDecrementAssignment'],
    ['public static implicit operator C(int a) => null;', 'op_Implicit(int)~C'],
    ['public static explicit operator List<int>(C a) => null;', 'op_Explicit(C)~List<int>'],
    [
      'public static implicit operator Dictionary<int, C>(C a) => null;',
      'op_Implicit(C)~Dictionary<int,C>',
    ],
    ['public static explicit operator checked int(C a) => 1;', 'op_CheckedExplicit(C)~int'],
    ['static C I<C>.operator +(C a, C b) => a;', 'I<C>%2Eop_Addition(C,C)'],
    ['static implicit I<C>.operator C(int a) => null;', 'I<C>%2Eop_Implicit(int)~C'],
  ])('%s is %s', async (source, segment) => {
    expect(await members(source)).toEqual([`METHOD:${segment}`]);
  });

  // D.4.2: conversions alone are told apart by what they return.
  it('two conversions of one type are two methods, named alike', async () => {
    const file = await extract(
      'class C { public static explicit operator int(C a) => 1; public static explicit operator long(C a) => 1; }',
    );
    expect(declared(file).slice(1)).toEqual([
      'METHOD:C.op_Explicit(C)~int',
      'METHOD:C.op_Explicit(C)~long',
    ]);
    expect(node(file, 'METHOD:C.op_Explicit(C)~int').properties).toMatchObject({
      name: 'op_Explicit',
      kind: 'method',
      signature: 'op_Explicit(C a): int',
    });
  });
});

describe('fields, properties, indexers, events and enum members', () => {
  it('a field per name', async () => {
    const file = await extract(
      'class C { public const int A = 1, B = 2; static List<int> c = new(); }',
    );
    expect(declared(file)).toEqual(['TYPE_DECL:C', 'MEMBER:C.A', 'MEMBER:C.B', 'MEMBER:C.c']);
    // Each name has the one declaration's type and accessibility.
    for (const id of ['MEMBER:C.A', 'MEMBER:C.B']) {
      expect(node(file, id).properties).toMatchObject({
        type_text: 'int',
        visibility: 'public',
        exported: true,
      });
    }
    expect(node(file, 'MEMBER:C.c').properties).toMatchObject({
      type_text: 'List<int>',
      visibility: 'private',
      exported: false,
    });
  });

  it('an event: a field of its delegate, or two accessors', async () => {
    const file = await extract(
      'class C { public event H A, B; event H I.D { add { } remove => X(); } public event H E { add { } remove { } } }',
    );
    expect(declared(file).slice(1)).toEqual([
      'MEMBER:C.A',
      'MEMBER:C.B',
      'MEMBER:C.I%2ED',
      'METHOD:C.I%2Eadd_D',
      'METHOD:C.I%2Eremove_D',
      'MEMBER:C.E',
      'METHOD:C.add_E',
      'METHOD:C.remove_E',
    ]);
    expect(node(file, 'MEMBER:C.I%2ED').properties['name']).toBe('D');
    for (const id of ['MEMBER:C.A', 'MEMBER:C.B', 'MEMBER:C.E']) {
      expect(node(file, id).properties).toMatchObject({
        type_text: 'H',
        visibility: 'public',
        exported: true,
      });
    }
    expect(node(file, 'METHOD:C.add_E').properties).toMatchObject({
      name: 'add_E',
      kind: 'method',
      signature: 'add_E(): void',
      visibility: 'public',
    });
  });

  it.each([
    // `get;`, `set;` and `init;` run no code of the file's: the property stands for them (decision 630).
    ['int P { get; set; }', ['MEMBER:P']],
    ['int P { get; init; } = 1;', ['MEMBER:P']],
    ['int P => 1;', ['MEMBER:P', 'METHOD:get_P']],
    ['int P { get => 1; }', ['MEMBER:P', 'METHOD:get_P']],
    ['int P { get; set { } }', ['MEMBER:P', 'METHOD:set_P']],
    ['int P { get { return 1; } init => X(); }', ['MEMBER:P', 'METHOD:get_P', 'METHOD:set_P']],
    ['int I<int>.P { get => 1; }', ['MEMBER:I<int>%2EP', 'METHOD:I<int>%2Eget_P']],
    [
      'int I<string, @int>.P { get => 1; }',
      ['MEMBER:I<string,int>%2EP', 'METHOD:I<string,int>%2Eget_P'],
    ],
    ['int this[int a] => a;', ['MEMBER:this[int]', 'METHOD:get_Item(int)']],
    ['int this[string a] { set { } }', ['MEMBER:this[string]', 'METHOD:set_Item(string)']],
    [
      'int I.this[int a, params C[] b] { get => a; }',
      ['MEMBER:I%2Ethis[int,C[]]', 'METHOD:I%2Eget_Item(int,C[])'],
    ],
  ])('%s declares %j', async (source, ids) => {
    expect(await members(source)).toEqual(ids);
  });

  it("an accessor: its kind, its type, and its own accessibility or its property's", async () => {
    const file = await extract(
      'class C { public int P { get => 1; private set { } } protected int this[int i] { get => i; } }',
    );
    expect(node(file, 'METHOD:C.get_P').properties).toMatchObject({
      name: 'get_P',
      kind: 'getter',
      signature: 'get_P(): int',
      params_count: 0,
      visibility: 'public',
      exported: true,
    });
    expect(node(file, 'METHOD:C.set_P').properties).toMatchObject({
      kind: 'setter',
      signature: 'set_P(): void',
      visibility: 'private',
      exported: false,
    });
    expect(node(file, 'METHOD:C.get_Item(int)').properties).toMatchObject({
      signature: 'get_Item(int i): int',
      params_count: 1,
      visibility: 'protected',
    });
    // The property holds its accessors' code; its class declares both.
    expect(
      file.edges
        .filter((e) => e.type === 'DECLARES' && short(e.to.key).startsWith('METHOD'))
        .map((e) => short(e.from.key)),
    ).toEqual(['TYPE_DECL:C', 'TYPE_DECL:C', 'TYPE_DECL:C']);
  });

  it('enum members are public, whatever the enum', async () => {
    const file = await extract('class C { private enum E { [X] A = 1, B } }');
    for (const id of ['MEMBER:C.E.A', 'MEMBER:C.E.B']) {
      const { visibility, exported } = node(file, id).properties;
      expect({ visibility, exported }).toEqual({ visibility: 'public', exported: true });
      expect(node(file, id).properties).not.toHaveProperty('type_text');
    }
  });
});

// The extension members of C# 14: two blocks can declare one name for two receivers.
describe('an extension block', () => {
  it('is a name of what it holds, by its receiver type, and no node', async () => {
    const file = await extract(
      'static class E { extension(string s) { public int N => 1; public void M(int a) { } } ' +
        'extension<T>(List<T> l) { public void M(int a) { } } static void Old(this string s) { } }',
    );
    expect(file.syntaxError).toBeUndefined();
    expect(symbols(file)).toEqual({
      'MODULE:$root': '',
      'TYPE_DECL:E': 'E#',
      'MEMBER:E.extension(string).N': 'E#`extension(string)`#N.',
      'METHOD:E.extension(string).get_N': 'E#`extension(string)`#get_N().',
      'METHOD:E.extension(string).M(int)': 'E#`extension(string)`#`M(int)`().',
      'METHOD:E.extension<>(List<T>).M(int)': 'E#`extension<>(List<T>)`#`M(int)`().',
      'METHOD:E.Old(string)': 'E#`Old(string)`().',
    });
    expect(
      file.edges
        .filter((e) => e.type === 'DECLARES' && short(e.from.key) === 'TYPE_DECL:E')
        .map((e) => short(e.to.key)),
    ).toEqual(declared(file).slice(1));
  });

  // csharplang extensions.md: a receiver without a name, for static members alone.
  it.each([
    ['extension(string) { public static int N { get; } }', 'extension(string)'],
    [
      'extension<K, V>(Dictionary<K, V> d) { public int N { get; } }',
      'extension<,>(Dictionary<K,V>)',
    ],
  ])('%s holds %s.N', async (source, name) => {
    const file = await extract(`static class E { ${source} }`);
    expect(file.syntaxError).toBeUndefined();
    expect(declared(file)).toEqual(['TYPE_DECL:E', `MEMBER:E.${name}.N`]);
  });
});

// 7.1.3 (C# 9): the file's statements are the body of a method the compiler names; here, `$root`.
describe('top-level statements', () => {
  it('are the MODULE, beside the types and namespaces that follow them', async () => {
    const file = await extract(
      'using System;\nvar x = 1;\nConsole.WriteLine(x);\nclass P { void M() { } }\nnamespace N { class Q { } }\n',
    );
    expect(file.syntaxError).toBeUndefined();
    expect(declared(file)).toEqual(['TYPE_DECL:P', 'METHOD:P.M', 'TYPE_DECL:N.Q']);
    expect(node(file, 'MODULE:$root').properties['name']).toBe('main');
  });
});

// Decision 346: what is not read is said, on the FILE and in the coverage, and never read as "none".
describe('what a C# file does not say yet', () => {
  it('is listed on every extraction, a damaged one and an empty one included', async () => {
    const all = ['bases', 'calls', 'imports', 'lambdas', 'local-functions'];
    for (const source of ['', 'class C { }', 'class C { void M( }']) {
      expect([source, (await extract(source)).unextracted]).toEqual([source, all]);
    }
  });

  it('and so the graph holds none: no CALL, IMPORT, local function or lambda', async () => {
    const file = await extract(
      'using System;\nint Local(int a) => a;\nLocal(1);\nclass C : B { Func<int> f = () => 1; void M() { N(new C()); void In() { } Run(delegate { }); } }\n',
    );
    expect(declared(file)).toEqual(['TYPE_DECL:C', 'MEMBER:C.f', 'METHOD:C.M']);
    expect(new Set(file.nodes.map((n) => n.label))).toEqual(
      new Set(['MODULE', 'TYPE_DECL', 'MEMBER', 'METHOD']),
    );
  });

  it('the coverage promises what the list says is missing, and nothing of it as emitted', () => {
    const { nodes, edges, gaps = [] } = csharpAdapter.coverage();
    expect({
      calls: [waiting(nodes.CALL), waiting(edges.CALLS), waiting(edges.IN_SCOPE)],
      imports: waiting(nodes.IMPORT),
      bases: gaps.find((g) => g.nodeTypes.includes('base_list'))?.trackingId,
      lambdas: gaps.find((g) => g.nodeTypes.includes('lambda_expression'))?.trackingId,
      'local-functions': gaps.find((g) => g.nodeTypes.includes('local_function_statement'))
        ?.trackingId,
    }).toEqual({
      calls: ['U12.2.2', 'U12.2.2', 'U12.2.2'],
      imports: 'U12.2.2',
      bases: 'U12.2.2',
      lambdas: 'NET-2b',
      'local-functions': 'NET-2b',
    });
    expect(csharpAdapter.unextracted).toEqual([
      'bases',
      'calls',
      'imports',
      'lambdas',
      'local-functions',
    ]);
  });

  it('the coverage has a row for every label and edge type (I13), and a gap for a bodiless accessor', () => {
    const { nodes, edges, gaps = [], grammarId } = csharpAdapter.coverage();
    expect(grammarId).toBe('csharp');
    expect(Object.keys(nodes).toSorted()).toEqual(NODE_LABELS.map((n) => n.label).toSorted());
    expect(Object.keys(edges).toSorted()).toEqual(EDGE_TYPES.map((e) => e.type).toSorted());
    expect(gaps.map((g) => g.nodeTypes)).toContainEqual(['accessor_declaration']);
    // What else the accepted design leaves out (NET2-checkpoint 3).
    for (const type of ['receiver_parameter', 'preproc_else', 'comment', 'block'])
      expect([type, gaps.filter((g) => g.nodeTypes.includes(type)).length]).toEqual([type, 1]);
    const written = gaps.map((g) => g.reason).join('\n');
    for (const property of ['docstring_head', 'body_hash']) expect(written).toContain(property);
    expect([waiting(nodes.STATEMENT), waiting(edges.CFG)]).toEqual(['U12.5', 'U12.5']);
  });
});

// The grammar parses the first branch of an #if and keeps the others as one token without an ERROR, so
// only `misread` can say that what they declare is missing (decision 630, Q2).
describe('a branch of an #if that is not read', () => {
  it.each([
    ['class C {\n#if A\n  void M() { }\n#else\n  void N() { }\n#endif\n}\n', '4:0 misread'],
    ['class C {\n#if A\n  void M() { }\n#elif B\n  void N() { }\n#endif\n}\n', '4:0 misread'],
    ['#if A\nusing X;\n# else\nusing Y;\n#endif\nclass C { }\n', '3:0 misread'],
    ['class C { void M() {\n#if A\n  F();\n  #else\n  G();\n#endif\n} }\n', '4:2 misread'],
    // The first with code, not the first.
    [
      'class C {\n#if A\n#else\n#endif\n#if B\n  int a;\n#else\n  int b;\n#endif\n}\n',
      '7:0 misread',
    ],
    // Nothing is missing from a branch of blank lines, comments and directives.
    [
      'class C {\n#if A\n  int a;\n#else\n\n  // none\n#pragma warning disable X\n#endif\n}\n',
      undefined,
    ],
    ['class C {\n#if A\n  int a;\n#endif\n}\n', undefined],
    ['class C { string s = "#else x"; }\n', undefined],
    ['class C { string s = @"\n#else\n x"; }\n', undefined],
    ['class C { string s = """\n#else\n x\n"""; }\n', undefined],
    ['class C {\n/*\n#else\nint a;\n*/\n}\n', undefined],
    // The grammar keeps every branch after the first as one token: the first of them that holds code.
    ['class C {\n#if A\n  int a;\n#elif B\n\n#else\n  int c;\n#endif\n}\n', '6:0 misread'],
    ['class C {\n#if A\n  int a;\n#elif B\n// b\n  # else\n  int c;\n#endif\n}\n', '6:2 misread'],
    ['class C {\n#if A\n  int a;\n#elif B\n#endif\n}\n', undefined],
    ['class C {\n#if A\n  int a;\n#else // note\n  // none\n#endif\n}\n', undefined],
    // An #else of an #if inside the branch is not one of its own.
    [
      'class C {\n#if A\n  int a;\n#else\n#if B\n#else\n  int c;\n#endif\n#endif\n}\n',
      '4:0 misread',
    ],
    // Damage before it is said first.
    ['class C { int = ; }\nclass D {\n#if A\n#else\n  int b;\n#endif\n}\n', '1:10 error'],
  ])('%j has syntax_error %s', async (source, syntaxError) => {
    expect((await extract(source)).syntaxError).toBe(syntaxError);
  });

  it('what the first branch declares is there', async () => {
    const file = await extract(
      'class C {\n#if A\n  void M() { }\n#else\n  void N() { }\n#endif\n}\n',
    );
    expect(declared(file)).toEqual(['TYPE_DECL:C', 'METHOD:C.M']);
  });
});

// LanguageAdapter.nameFrame: what a frame holds is one level deeper, as a class's members are.
it('a namespace counts as a level of the depth budget', async () => {
  const source = 'namespace N { namespace M { class C { } } }';
  const at = (maxDepth: number) => outcomeOf(source, (root) => root, { maxDepth });
  expect((await at(3)).kind).toBe('ok');
  expect(await at(2)).toMatchObject({
    kind: 'truncated',
    truncation: { limit: 'maxDepth', limitValue: 2 },
  });
});

// Decision 630 b: FILE.syntax_error names the damaged file, and nothing is declared where it does not stand.
describe('a damaged file declares nothing at the wrong level', () => {
  // Valid C#: the grammar reads `async` as a modifier here and ends Outer at the `)`. Inner then stands
  // beside it, a type of the file. All that is true of this text is Outer, Contains, Inner and Data. Every
  // brace before the first damage is read, so Outer, which starts there, stands where it should.
  const SPILLED =
    'public class Outer\n{\n    public Task Contains(bool async)\n        => Query(\n            async,\n' +
    '            ss => ss.Set<C>().Select(c => new { c, d }).Where(r => r.c != null),\n' +
    '            check: (e, a) =>\n            {\n                Same(e.c, a.c);\n            });\n\n' +
    '    public class Inner : Base\n    {\n        public override int Data()\n            => 1;\n    }\n}\n';
  const TRUE_IDS = new Set([
    'TYPE_DECL:Outer',
    'METHOD:Outer.Contains(bool)',
    'TYPE_DECL:Outer.Inner',
    'METHOD:Outer.Inner.Data',
  ]);
  /** What `file` declares that is true, and what is not, each less `prefix`, which every one must have. */
  const judge = (file: ExtractedFile, prefix = '') => {
    const ids = declared(file).filter((id) => !id.startsWith('UNKNOWN'));
    const bare = ids.map((id) => {
      const [label = '', name = ''] = id.split(':');
      return name.startsWith(prefix)
        ? `${label}:${name.slice(prefix.length)}`
        : `not in ${prefix}: ${id}`;
    });
    return {
      right: bare.filter((id) => TRUE_IDS.has(id)),
      wrong: bare.filter((id) => !TRUE_IDS.has(id)),
    };
  };
  const BEFORE_THE_DAMAGE = {
    right: ['TYPE_DECL:Outer', 'METHOD:Outer.Contains(bool)'],
    wrong: [],
  };

  it('a nested type left outside its class is no type of the file', async () => {
    const file = await extract(SPILLED);
    expect(file.syntaxError).toBe('4:16 missing-token');
    expect(judge(file)).toEqual(BEFORE_THE_DAMAGE);
  });

  it('nor of a namespace, a block or a file-scoped one', async () => {
    const inFile = await extract(`namespace N;\n${SPILLED}`);
    expect(judge(inFile, 'N.')).toEqual(BEFORE_THE_DAMAGE);
    const inBlock = await extract(`namespace N.M\n{\n${SPILLED}}\n`);
    expect(judge(inBlock, 'N.M.')).toEqual(BEFORE_THE_DAMAGE);
  });

  // The ERROR with the brace stands in the namespace alone, none in the unit (3 efcore files are so).
  it('a brace lost inside a block namespace leaves out the types after it', async () => {
    const file = await extract('namespace N { class A { } { class B { } }\n');
    expect(file.syntaxError).toBe('1:26 error');
    expect(declared(file).filter((id) => !id.startsWith('UNKNOWN'))).toEqual(['TYPE_DECL:N.A']);
  });

  // The `}` closes a class whose head is lost, so C may have been a type of that class.
  it("after a brace that closes nothing, neither a method nor a type is the file's", async () => {
    const file = await extract('}\npublic void M() { }\nint F(int a) { return a; }\nclass C { }\n');
    expect(file.syntaxError).toBe('1:0 error');
    expect(declared(file)).toEqual(['UNKNOWN:$root:0']);
  });

  // The grammar takes these with no ERROR, and C# has no such declaration: left out, and said (decision 346).
  it('members of a namespace are types alone (14.6), and FILE.syntax_error says what is left out', async () => {
    const file = await extract('namespace N { void M() { } int P { get; } class C { } }');
    expect(declared(file)).toEqual(['TYPE_DECL:N.C']);
    expect(file.syntaxError).toBe('1:14 misread');
    const property = await extract('namespace N {\nclass C { }\nint P { get; }\n}\n');
    expect(declared(property)).toEqual(['TYPE_DECL:N.C']);
    expect(property.syntaxError).toBe('3:0 misread');
  });

  it('a half-typed word at that level leaves every type of the file', async () => {
    const file = await extract('namespace N;\nclass A { void M() { } }\npubl\nclass B { }\n');
    expect(file.syntaxError).toBe('3:0 error');
    expect(declared(file)).toEqual([
      'TYPE_DECL:N.A',
      'METHOD:N.A.M',
      'UNKNOWN:N:0',
      'TYPE_DECL:N.B',
    ]);
  });

  // Decision 116: under an ERROR root no level can be told.
  it('a file whose root is an ERROR is its MODULE and one UNKNOWN', async () => {
    const file = await extract('class C { void M() { } }\n', (root) => ({
      type: 'ERROR',
      hasError: true,
      text: root.text,
      startIndex: root.startIndex,
      endIndex: root.endIndex,
      startPosition: root.startPosition,
      endPosition: root.endPosition,
      namedChildren: root.namedChildren,
      childForFieldName: () => null,
    }));
    expect(file.nodes.map((n) => short(n.id))).toEqual(['MODULE:$root', 'UNKNOWN:$root:0']);
    expect(file.syntaxError).toBe('1:0 error');
  });

  // C# has no parameter without a type outside a lambda: `return (a, b);` read as a constructor has two.
  it('a statement read as a constructor or a method is none', async () => {
    const untyped = await extract(
      'class C { return (a, b); void N(a, int b) { } void M(int a) { } }',
    );
    expect(declared(untyped)).toEqual(['TYPE_DECL:C', 'METHOD:C.M(int)']);
    expect(untyped.syntaxError).toBe('1:10 misread');
    const nested = await extract('class C {\n  class D {\n    return (a, b);\n  }\n}\n');
    expect(nested.syntaxError).toBe('3:4 misread');
    // The one that comes first is said, the #else or the statement.
    const both = await extract(
      '#if A\nusing X;\n#else\nusing Y;\n#endif\nclass C { return (a, b); }\n',
    );
    expect(both.syntaxError).toBe('3:0 misread');
    const after = await extract(
      'class C { return (a, b); }\n#if A\nclass D { }\n#else\nclass E { }\n#endif\n',
    );
    expect(after.syntaxError).toBe('1:10 misread');
  });

  it('a class with damage in it keeps what stands in it, and says where the damage is', async () => {
    const file = await extract('class C { void A() { } int = ; void B() { } }');
    expect(file.syntaxError).toBe('1:23 error');
    const ids = declared(file);
    expect(ids).toContain('METHOD:C.A');
    expect(ids).toContain('METHOD:C.B');
    expect(ids.some((id) => id.startsWith('UNKNOWN:C'))).toBe(true);
  });

  it('a class whose header is damaged says that its bases are not known', async () => {
    const file = await extract('class C ? { void A() { } }');
    expect(node(file, 'TYPE_DECL:C').properties['bases_complete']).toBe(false);
    expect(node(file, 'UNKNOWN:C:0').properties['reason']).toBe('syntax-error');
  });

  it('a declaration without a name is none', async () => {
    const file = await extract('class { void M() { } }\nclass C { void (int a) { } }\n');
    expect(declared(file).filter((id) => !id.startsWith('UNKNOWN'))).toEqual(['TYPE_DECL:C']);
  });
});
