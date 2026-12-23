// The functions in a C# body or initial value (loop 13 decisions 630 and 636, U12.2.1, sprint NET-2b): local
// functions (ECMA-334 13.6.4), lambdas and anonymous methods (12.19), each a METHOD. No expected value came
// from running the adapter: each was written by hand from
// - the C# specification, and the csharplang proposals since (static local functions and lambdas, C# 8 and 9;
//   a lambda's return type and default parameter values, C# 10 and 12; collection expressions, C# 12);
// - controller decisions 399 and 415 to 417, which name TypeScript's inline functions: C# follows them, with
//   the differences the controller accepted at S1 (reports/NET2B-outbox.md): a cast, `?:`, `??` and a switch
//   arm pass a name on, every assignment names its function, and what nothing names is `$lambda`;
// - ECMA-334 Annex D.4.2, for the parameter types in a local function's id.
// Rung 17 of the ladder holds a whole file, ranges included.
import { formatRange } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { declared, extract, node, outcomeOf, short, symbols } from '../test/csharp-file';
import type { ExtractedFile, SyntaxNode } from './contract';

/** The METHODs of `file` that `holder` or what is in it holds, less the holder's name. */
const under = (file: ExtractedFile, holder: string): string[] =>
  declared(file)
    .filter((id) => id.startsWith(`METHOD:${holder}.`))
    .map((id) => id.slice(`METHOD:${holder}.`.length));

/** The functions in the method body `body`, less `C.M.`; the text has no damage. */
async function inBody(body: string): Promise<string[]> {
  const file = await extract(`class C { void M() { ${body} } }`);
  expect(file.syntaxError).toBeUndefined();
  return under(file, 'C.M');
}

/** The METHODs of a class C with the members `text`, less `C.`; the text has no damage. */
async function inClass(text: string): Promise<string[]> {
  const file = await extract(`class C { ${text} }`);
  expect(file.syntaxError).toBeUndefined();
  return under(file, 'C');
}

/** Who DECLARES the METHOD `id`. */
const holderOf = (file: ExtractedFile, id: string): string[] =>
  file.edges
    .filter((e) => e.type === 'DECLARES' && short(e.to.key) === id)
    .map((e) => short(e.from.key));

/** What the first function in the method body `body` says of itself. */
const said = async (body: string) => {
  const file = await extract(`class C { void M() { ${body} } }`);
  const [id] = under(file, 'C.M');
  const method = node(file, `METHOD:C.M.${id ?? ''}`);
  const { kind, signature, async, inline, bodiless, params_count, exported } = method.properties;
  return { kind, signature, async, inline, bodiless, params_count, exported };
};

const plain = { async: false, inline: undefined, bodiless: undefined, exported: false };

/** `root` as if the grammar had lost the statement written `text`: an ERROR stands in its place. */
const losing =
  (text: string) =>
  (root: SyntaxNode): SyntaxNode => {
    const at = root.text.indexOf(text);
    if (at === -1) throw new Error(`no ${text}`);
    const wrap = (from: SyntaxNode): SyntaxNode => {
      const isIt = from.startIndex === at && from.endIndex === at + text.length;
      const holds = from.startIndex <= at && at + text.length <= from.endIndex;
      return {
        type: isIt ? 'ERROR' : from.type,
        hasError: holds,
        text: from.text,
        startIndex: from.startIndex,
        endIndex: from.endIndex,
        startPosition: from.startPosition,
        endPosition: from.endPosition,
        get namedChildren() {
          return from.namedChildren.map(wrap);
        },
        childForFieldName: (field) => {
          const child = from.childForFieldName(field);
          return child === null ? null : wrap(child);
        },
      };
    };
    return wrap(root);
  };

/** The functions in the members of the class C. */
const functionsOf = (file: ExtractedFile): string[] =>
  declared(file).filter((id) => /^METHOD:C\.\w+(?:\(\w*\))?\./.test(id));

describe('a local function (13.6.4) is named as a method is', () => {
  it.each([
    ['int L(int a) => a;', ['L(int)']],
    ['static async Task K<T, U>(T t, ref U u) { }', ['K<,>(T,U@)']],
    ['[A] extern static void Z();', ['Z']],
    ['unsafe void P(int* p) { }', ['P(int*)']],
    ['void @class() { }', ['class']],
    ['T? N<T>(T? a) where T : struct { return a; }', ['N<>(Nullable<T>)']],
    ['(int, int) T((int a, int b) t) => t;', ['T((int,int))']],
    // One name in two blocks is two functions.
    ['{ void L() { } } { void L() { } }', ['L', 'L:1']],
    // In every kind of statement that holds a block.
    [
      'if (a) { void A() { } } else { void B() { } } for (;;) { void D() { } } switch (a) { case 1: void E() { } break; } try { void F() { } } catch { void G() { } } finally { void H() { } }',
      ['A', 'B', 'D', 'E', 'F', 'G', 'H'],
    ],
  ])('%s', async (body, ids) => {
    expect(await inBody(body)).toEqual(ids);
  });
});

describe('an argument is named after what is called (decision 416)', () => {
  it.each([
    ['F(x => x);', ['F()']],
    ['F(delegate { });', ['F()']],
    ['xs.Where(x => x).Select(y => y);', ['Where()', 'Select()']],
    ['a?.B(x => x);', ['B()']],
    ['a!.B(x => x);', ['B()']],
    ['this.On(x => x); base.Off(x => x);', ['On()', 'Off()']],
    ['G<int>(x => x); a.H<int>(x => x);', ['G()', 'H()']],
    ['N.D<int>.S(x => x); global::N.T(x => x);', ['S()', 'T()']],
    ['new Lazy<int>(() => 1); new N.Foo(x => x);', ['Lazy()', 'Foo()']],
    ['F(cb: x => x, 1, y => y);', ['F()', 'F():1']],
    // The anchor: the variable around, else the nearest call around.
    ['f(g(x => x));', ['f().g()']],
    ['var r = xs.Where(x => x);', ['r.Where()']],
    ['Foo z = new(x => x);', ['z.new()']],
    // Decision 415: the variable wins over the calls between, and an object's member stands under it.
    ['var v = f(g(x => x));', ['v.g()']],
    ['var v = new O { M = f(g(x => x)) };', ['v.M.g()']],
    ['F(new(x => x));', ['F().new()']],
    // A cast and an arm hand the name on.
    ['F((D)(x => x)); F(a ? x => x : null); F(a ?? (x => x));', ['F()', 'F():1', 'F():2']],
    // Decision 415: the anchor ends at a function, not at a block.
    ['var r = xs.Select(x => x.Ys.Where(y => y));', ['r.Select()', 'Where()']],
    // The callee ends in no name.
    ['fs[0](x => x);', ['$lambda']],
    ['F()(x => x);', ['$lambda']],
  ])('%s', async (body, ids) => {
    expect(await inBody(body)).toEqual(ids);
  });
});

describe('what a function gives back is its $return (decision 417)', () => {
  it.each([
    ['object M() { return x => x; }', ['M', 'M.$return']],
    ['object M() => () => 1;', ['M', 'M.$return']],
    ['object M() { return (delegate { }); }', ['M', 'M.$return']],
    ['object M() { if (a) { return () => 1; } return () => 2; }', 2],
    ['object M() => a ? (Func<int>)(() => 1) : (() => 2);', 2],
    ['object M() => a switch { 1 => () => 1, _ => () => 2 };', 2],
    ['object M() { return a ?? (() => 1); }', ['M', 'M.$return']],
    ['object M() => x => y => x;', ['M', 'M.$return', 'M.$return.$return']],
    // It gives the call's answer back, not the function; and an iterator gives one of many.
    ['object M() { return F(() => 1); }', ['M', 'M.F()']],
    ['object M() { yield return () => 1; }', ['M', 'M.$lambda']],
    ['object M() { return (() => 1, 2); }', ['M', 'M.$lambda']],
  ])('%s', async (member, ids) => {
    const two = ['M', 'M.$return', 'M.$return:1'];
    expect(await inClass(member)).toEqual(ids === 2 ? two : ids);
  });
});

describe('a variable, a member or an assignment names the function it is given', () => {
  it.each([
    ['Func<int> f = () => 1, g = delegate { return 2; };', ['f', 'g']],
    ['var f = (Func<int, int>)(x => x);', ['f']],
    ['Func<int> f = a ? () => 1 : () => 2;', ['f', 'f:1']],
    ['Func<int> f = a ?? (() => 1);', ['f']],
    // An element is not the variable's value.
    ['Func<int>[] a = [() => 1]; Func<int>[] b = { () => 1 };', ['a.$lambda', 'b.$lambda']],
    ['var t = (() => 1, 2);', ['t.$lambda']],
    // Any assignment: C# adds a handler to an event with `+=`.
    ['b.Click += (s, e) => { };', ['b.Click']],
    ['this._f = x => x; base.P = () => 1;', ['this._f', 'base.P']],
    ['f = x => x; g ??= () => 1;', ['f', 'g']],
    ['x.y.z = () => 1;', ['x.y.z']],
    ['f = a ?? (x => x);', ['f']],
    // The path is the names, however it is laid out; `?.` reaches the same member as `.` (C# 14).
    ['b\n  .Click += x => x; b.@event += x => x;', ['b.Click', 'b.event']],
    ['a?.B += x => x; a?.b.C = () => 1;', ['a.B', 'a.b.C']],
    ['F(j = () => 3); var h = c.d ??= () => 2;', ['F().j', 'h.c.d']],
    // Of a target that is no path of names, the last name; with none, no name.
    ['a[0].b = () => 1; G().c = () => 1;', ['b', 'c']],
    ['a[0] = () => 1; (a, b) = (() => 1, () => 2);', ['$lambda', '$lambda:1', '$lambda:2']],
    // The members of an object initializer, `with` and nested ones included.
    ['F(new O { On = () => 1, In = { Off = y => y } });', ['F().On', 'F().In.Off']],
    ['var o = new O { On = () => 1 };', ['o.On']],
    ['r = r with { F = () => 1 };', ['F']],
    ['r = r with { In = new O { F = () => 1 } };', ['In.F']],
    [
      'G(new Dictionary<string, D> { ["a"] = () => 1, { "b", () => 2 } });',
      ['G().$lambda', 'G().$lambda:1'],
    ],
    // Called where it stands.
    ['((Func<int>)(() => 1))(); int a = ((Func<int>)(() => 1))();', ['$iife', 'a.$iife']],
  ])('%s', async (body, ids) => {
    expect(await inBody(body)).toEqual(ids);
  });
});

describe('a function stands in whatever holds code', () => {
  it.each([
    ['Func<int> f = () => 1, g = () => 2;', ['f', 'g']],
    ['event Action E = delegate { };', ['E']],
    ['Func<int> P { get; } = () => 1;', ['P']],
    ['D d = new(x => x) { On = y => y };', ['d.new()', 'd.On']],
    // An explicit implementation's own id, as its MEMBER's.
    ['Func<int> P = () => 0; Func<int> I.P { get; } = () => 1;', ['P', 'I%2EP']],
    ['Func<int> Q => () => 1;', ['get_Q', 'get_Q.$return']],
    [
      'Func<int> R { get => () => 1; set { F(() => 2); } }',
      ['get_R', 'set_R', 'get_R.$return', 'set_R.F()'],
    ],
    ['event Action E { add { F(() => 1); } remove { } }', ['add_E', 'remove_E', 'add_E.F()']],
    ['object this[int i] => () => i;', ['get_Item(int)', 'get_Item(int).$return']],
    // 15.11.2: what a constructor hands to another runs in it, before its body.
    ['C() : base(x => x) { F(y => y); }', ['#ctor', '#ctor.base()', '#ctor.F()']],
    [
      'C(int a) : this(() => a) => F(x => x);',
      ['#ctor(int)', '#ctor(int).this()', '#ctor(int).F()'],
    ],
    ['static C() { F(x => x); }', ['#cctor', '#cctor.F()']],
    ['~C() { F(x => x); }', ['Finalize', 'Finalize.F()']],
    [
      'public static C operator +(C a, C b) => F(x => x);',
      ['op_Addition(C,C)', 'op_Addition(C,C).F()'],
    ],
    ['void I.M() { F(x => x); }', ['I%2EM', 'I%2EM.F()']],
  ])('%s', async (text, ids) => {
    expect(await inClass(text)).toEqual(ids);
  });

  it.each([
    ['record C(int X) : B(() => X);', ['#ctor(int)', '#ctor(int).B()']],
    ['class C(int x) : N.B<int>(() => x) { }', ['#ctor(int)', '#ctor(int).B()']],
    ['struct C { Func<int> f = () => 1; public C() { } }', ['#ctor', 'f']],
    ['record C { Func<int> f = () => 1; }', ['f']],
    ['interface C { static Func<int> f = () => 1; void M() { F(x => x); } }', ['M', 'f', 'M.F()']],
  ])('%s', async (source, ids) => {
    const file = await extract(source);
    expect(file.syntaxError).toBeUndefined();
    expect(under(file, 'C').toSorted()).toEqual(ids.toSorted());
  });

  it('a method of an extension block', async () => {
    const file = await extract('static class E { extension(int i) { void M() { F(x => x); } } }');
    expect(declared(file)).toEqual([
      'TYPE_DECL:E',
      'METHOD:E.extension(int).M',
      'METHOD:E.extension(int).M.F()',
    ]);
  });

  // C# 9: the statements of the file. What they declare is the MODULE's, and no other file sees it.
  it('the top-level statements', async () => {
    const file = await extract(
      'int Top(int a) => a;\nvar f = (int x) => x;\nif (true) { void In() { } }\napp.MapGet("/", () => "hi");\n',
    );
    expect(file.syntaxError).toBeUndefined();
    expect(symbols(file)).toEqual({
      'MODULE:$root': '',
      'METHOD:Top(int)': '`Top(int)`().',
      'METHOD:f': 'f().',
      'METHOD:In': 'In().',
    });
    expect(declared(file)).toEqual(['METHOD:Top(int)', 'METHOD:f', 'METHOD:In', 'METHOD:MapGet()']);
    for (const id of declared(file)) {
      expect([id, holderOf(file, id), node(file, id).properties['exported']]).toEqual([
        id,
        ['MODULE:$root'],
        false,
      ]);
    }
  });
});

describe('what each METHOD says', () => {
  it.each([
    [
      'static async Task<int> L<T>(T a, ref int b) { return 1; }',
      {
        kind: 'function',
        signature: 'L<T>(T a, ref int b): Task<int>',
        async: true,
        params_count: 2,
      },
    ],
    [
      'extern static void L();',
      { kind: 'function', signature: 'L(): void', bodiless: true, params_count: 0 },
    ],
    [
      'var f = (int x = 1) => x;',
      { kind: 'lambda_named', signature: 'f(int x = 1)', params_count: 1 },
    ],
    [
      'var f = int (int x) => x;',
      { kind: 'lambda_named', signature: 'f(int x): int', params_count: 1 },
    ],
    // `delegate { }` takes whatever parameters its type has (12.19.1), `()` none.
    ['D d = delegate { };', { kind: 'lambda_named', signature: 'd', params_count: 0 }],
    ['D d = delegate () { };', { kind: 'lambda_named', signature: 'd()', params_count: 0 }],
    [
      'F(async static (x, y) => { });',
      { kind: 'lambda', signature: 'F()(x, y)', async: true, inline: true, params_count: 2 },
    ],
    ['F(x => x);', { kind: 'lambda', signature: 'F()(x)', inline: true, params_count: 1 }],
    [
      'F(static (ref p, out q) => 1);',
      { kind: 'lambda', signature: 'F()(ref p, out q)', inline: true, params_count: 2 },
    ],
    // `async` is no modifier of the parameter it stands before.
    [
      'F(async x => await x);',
      { kind: 'lambda', signature: 'F()(x)', async: true, inline: true, params_count: 1 },
    ],
    [
      'F(async delegate { });',
      { kind: 'lambda', signature: 'F()', async: true, inline: true, params_count: 0 },
    ],
    ['return x => x;', { kind: 'lambda', signature: '$return(x)', inline: true, params_count: 1 }],
    [
      '((Func<int>)(() => 1))();',
      { kind: 'lambda', signature: '$iife()', inline: true, params_count: 0 },
    ],
    ['a[0] = x => x;', { kind: 'lambda', signature: '$lambda(x)', inline: true, params_count: 1 }],
    [
      'Func<int> f = a ? () => 1 : null;',
      { kind: 'lambda_named', signature: 'f()', inline: true, params_count: 0 },
    ],
    [
      'F(new O { On = () => 1 });',
      { kind: 'lambda_named', signature: 'On()', inline: true, params_count: 0 },
    ],
    [
      'b.Click += delegate (object s, E e) { };',
      { kind: 'lambda_named', signature: 'Click(object s, E e)', inline: true, params_count: 2 },
    ],
  ])('%s', async (body, expected) => {
    expect(await said(body)).toEqual({ ...plain, ...expected });
  });

  it('no accessibility: none can be written (13.6.4)', async () => {
    const file = await extract('class C { void M() { void L() { } F(x => x); } }');
    for (const id of ['METHOD:C.M.L', 'METHOD:C.M.F()'])
      expect(node(file, id).properties).not.toHaveProperty('visibility');
  });

  it('its own range, and the name it has in the code', async () => {
    const file = await extract(
      'class C\n{\n    void M()\n    {\n        void L() { }\n        Func<int> f = () => 1;\n        b.Click += x => x;\n        F(y => y);\n        F(new O { On = () => 1 });\n    }\n}\n',
    );
    const at = (id: string) => {
      const { range, nameRange } = node(file, `METHOD:C.M.${id}`);
      return [formatRange(range), nameRange === undefined ? undefined : formatRange(nameRange)];
    };
    expect(at('L')).toEqual(['5:8-5:20', '5:13-5:14']);
    expect(at('f')).toEqual(['6:22-6:29', '6:18-6:19']);
    expect(at('b.Click')).toEqual(['7:19-7:25', '7:10-7:15']);
    expect(at('F()')).toEqual(['8:10-8:16', undefined]);
    expect(at('F().On')).toEqual(['9:23-9:30', '9:18-9:20']);
  });

  it('its parameters, a lone one, one with no type and a discard included', async () => {
    const file = await extract(
      'class C { void M() { F(x => x); G((a, _, _) => a); H((ref int r, params int[] s) => { }); static void L([A] int @in = 2) { } I(static (ref p, out q) => 1); } }',
    );
    const params = file.nodes
      .filter((n) => n.label === 'PARAM')
      .map((n) => {
        const { name, ordinal, type_text, default: value } = n.properties;
        return [short(n.id), name, ordinal, type_text, value];
      });
    expect(params).toEqual([
      ['PARAM:C.M.F().x', 'x', 0, undefined, undefined],
      ['PARAM:C.M.G().a', 'a', 0, undefined, undefined],
      ['PARAM:C.M.G()._', '_', 1, undefined, undefined],
      ['PARAM:C.M.G()._:1', '_', 2, undefined, undefined],
      ['PARAM:C.M.H().r', 'r', 0, 'int', undefined],
      ['PARAM:C.M.H().s', 's', 1, 'int[]', undefined],
      ['PARAM:C.M.L(int).in', 'in', 0, 'int', '2'],
      // C# 14: a parameter with a modifier needs no type.
      ['PARAM:C.M.I().p', 'p', 0, undefined, undefined],
      ['PARAM:C.M.I().q', 'q', 1, undefined, undefined],
    ]);
  });
});

// Decisions 399, 415 and 630: a SYMBOL is a name a call can use.
describe('a SYMBOL is for a name that binds', () => {
  it('a local function and a variable that starts as a function have one, and no other', async () => {
    const file = await extract(
      'class C { Func<int> h = () => 0; void M() { void L(int a) { } Func<int> f = () => 1; var e = (Func<int>)(() => 1); F(x => x); g = () => 1; b.Click += y => y; } }',
    );
    expect(symbols(file)).toEqual({
      'MODULE:$root': '',
      'TYPE_DECL:C': 'C#',
      'MEMBER:C.h': 'C#h.',
      'METHOD:C.M': 'C#M().',
      'METHOD:C.M.L(int)': 'C#M().`L(int)`().',
      'METHOD:C.M.f': 'C#M().f().',
      'METHOD:C.M.e': 'C#M().e().',
    });
    expect(node(file, 'METHOD:C.M.e').properties['inline']).toBeUndefined();
  });

  // `f` may hold another value than the one function written, so no call of `f` can be linked to it.
  it.each(['a ? () => 1 : () => 2', 'a ?? (() => 1)', 'a switch { _ => () => 1 }'])(
    'a variable that may hold something else has none: %s',
    async (value) => {
      const file = await extract(`class C { void M() { Func<int> f = ${value}; } }`);
      expect(under(file, 'C.M')).toContain('f');
      expect(node(file, 'METHOD:C.M.f').properties['inline']).toBe(true);
      expect(Object.keys(symbols(file))).toEqual(['MODULE:$root', 'TYPE_DECL:C', 'METHOD:C.M']);
    },
  );

  it('functions of one name in two overloads are two SYMBOLs', async () => {
    const file = await extract(
      'class C { void M(int a) { void L() { } } void M(string a) { void L() { } } }',
    );
    expect(symbols(file)).toMatchObject({
      'METHOD:C.M(int).L': 'C#`M(int)`().L().',
      'METHOD:C.M(string).L': 'C#`M(string)`().L().',
    });
  });
});

describe('a function in a function', () => {
  // Decision 399: a local function and a variable's are scopes; an inline one in a body is none (416, 417).
  it('is named after the function that holds it, an inline one passed over', async () => {
    expect(await inBody('void L() { void K() { } F(x => x); }')).toEqual(['L', 'L.K', 'L.F()']);
    expect(await inBody('Func<int> f = () => { void K() { } return 1; };')).toEqual(['f', 'f.K']);
    expect(await inBody('F(x => { void K() { } G(y => y); });')).toEqual(['F()', 'K', 'G()']);
  });

  // Decision 417: `<returner>.$return`, whatever the returner is.
  it.each(['F(x => y => x);', 'F(x => { return y => x; });'])(
    'gives back a function under its own name: %s',
    async (body) => {
      expect(await inBody(body)).toEqual(['F()', 'F().$return']);
    },
  );

  it('is DECLARED by the function it stands in, an inline one too', async () => {
    const file = await extract('class C { void M() { F(x => { void K() { } G(y => y); }); } }');
    expect(holderOf(file, 'METHOD:C.M.F()')).toEqual(['METHOD:C.M']);
    expect(holderOf(file, 'METHOD:C.M.K')).toEqual(['METHOD:C.M.F()']);
    expect(holderOf(file, 'METHOD:C.M.G()')).toEqual(['METHOD:C.M.F()']);
    expect(symbols(file)).toMatchObject({ 'METHOD:C.M.K': 'C#M().K().' });
  });

  it("a field's function is a scope, DECLARED by the type", async () => {
    const file = await extract('class C { Func<int> f = () => { void K() { } return 1; }; }');
    expect(declared(file)).toEqual(['TYPE_DECL:C', 'MEMBER:C.f', 'METHOD:C.f', 'METHOD:C.f.K']);
    expect(holderOf(file, 'METHOD:C.f')).toEqual(['TYPE_DECL:C']);
    expect(holderOf(file, 'METHOD:C.f.K')).toEqual(['METHOD:C.f']);
    expect(symbols(file)).toMatchObject({ 'METHOD:C.f.K': 'C#f().K().' });
  });

  it('is DECLARED by the function whose expression it stands in', async () => {
    const file = await extract(
      'class C { void M() { var r = xs.Select(x => x.Ys.Where(y => y)); } }',
    );
    expect(holderOf(file, 'METHOD:C.M.Where()')).toEqual(['METHOD:C.M.r.Select()']);
  });

  // Decision 416: outside a body no METHOD is around, so an inline function is a scope.
  it("a field's argument and a top-level statement's are scopes too", async () => {
    const field = await extract('class C { Lazy<int> z = new(() => { void K() { } return 1; }); }');
    expect(under(field, 'C')).toEqual(['z.new()', 'z.new().K']);
    expect(holderOf(field, 'METHOD:C.z.new().K')).toEqual(['METHOD:C.z.new()']);
    const top = await extract('app.MapGet("/", () => { void K() { } });\n');
    expect(declared(top)).toEqual(['METHOD:MapGet()', 'METHOD:MapGet().K']);
    expect(holderOf(top, 'METHOD:MapGet().K')).toEqual(['METHOD:MapGet()']);
  });

  it("a constructor's `: base(..)` and a primary constructor's base list are the constructor's", async () => {
    const file = await extract('class C(int x) : B(() => x) { C() : this(F(y => y)) { } }');
    expect(holderOf(file, 'METHOD:C.#ctor(int).B()')).toEqual(['METHOD:C.#ctor(int)']);
    expect(holderOf(file, 'METHOD:C.#ctor.this().F()')).toEqual(['METHOD:C.#ctor']);
  });

  it('counts against the depth limit', async () => {
    const source = 'class C { int P { get { void K() { void L() { } } return 1; } } }';
    const at = async (maxDepth: number) =>
      (await outcomeOf(source, (root) => root, { maxDepth })).kind;
    expect([await at(3), await at(20)]).toEqual(['truncated', 'ok']);
  });
});

// 12.20.3 turns each clause of a query into a call with a lambda; the source writes none, and no METHOD
// stands for one: the coverage has a gap row for it.
it('a query expression is no function; a function in one is', async () => {
  expect(await inBody('var q = from x in xs where x.A select x.B;')).toEqual([]);
  expect(await inBody('var q = from x in xs where F(y => y) select x;')).toEqual(['q.F()']);
});

describe('damage', () => {
  // Decision 215, as in TypeScript: in a damaged statement no lambda's place is sure.
  it('a lambda in a damaged statement is left out, the ones beside it are not', async () => {
    const file = await extract(
      'class C {\n  void M() {\n    F(x => x);\n    G(y => y, = 1);\n    H(z => z);\n    void L() { }\n  }\n}\n',
    );
    expect(file.syntaxError).toBe('4:14 error');
    expect(functionsOf(file)).toEqual(['METHOD:C.M.F()', 'METHOD:C.M.H()', 'METHOD:C.M.L']);
  });

  it.each([
    // The statement is the nearest one of a statement list (13.3.2), a switch section's too (13.8.3).
    ['if (a) { F(x => x); G(y => y, = 1); }', ['METHOD:C.M.F()']],
    ['switch (a) { case 1: F(x => x); G(y => y, = 1); break; }', ['METHOD:C.M.F()']],
    // A local function has a name of its own, whatever its body holds.
    ['void L() { F(x => x); G(y => y, = 1); }', ['METHOD:C.M.L', 'METHOD:C.M.L.F()']],
    // What a lambda without a METHOD holds would get the wrong holder.
    ['F(x => { G(y => y, = 1); H(z => z); void L() { } }); K(k => k);', ['METHOD:C.M.K()']],
    // An ERROR says of nothing in it where it stands.
    ['switch (a) { case 1: static void L() { } break; [ : return; }', []],
  ])('the nearest statement decides: %s', async (body, ids) => {
    const file = await extract(`class C { void M() { ${body} } }`);
    expect(file.syntaxError).toMatch(/ error$/);
    expect(functionsOf(file)).toEqual(ids);
  });

  // `=> e` is the statement `{ return e; }` (15.6.11).
  it('an expression body is one statement', async () => {
    const file = await extract('class C { int M() => ) F(x => x); int N() => F(x => x); }');
    expect(file.syntaxError).toBe('1:21 error');
    expect(functionsOf(file)).toEqual(['METHOD:C.N.F()']);
  });

  // 14.2 and 15.3: a member stands in a type; the class with no name is no type to hold these.
  it('what the members of a type with no name hold is not the functions of the file', async () => {
    const file = await extract(
      'class { public C(int a) { F(x => x); } D P { get { return F(y => y); } } }',
    );
    expect(file.syntaxError).toBeDefined();
    expect(declared(file).filter((id) => id.startsWith('METHOD'))).toEqual([]);
  });

  it('so it is among the top-level statements, where no type is broken', async () => {
    const file = await extract('F(x => x);\nG(y => y, = 1);\nH(z => z);\n');
    expect(file.syntaxError).toBe('2:10 error');
    expect(declared(file)).toEqual(['METHOD:F()', 'METHOD:H()']);
  });

  // `async` is a parameter here; the grammar reads a local function CanConnect of type Assert.True in this call.
  it('a statement read as a local function is none', async () => {
    const file = await extract(
      'class C {\n  void M(bool async) {\n    int L(int a) => a;\n    Assert.True(async ? await b.CanConnectAsync() : b.CanConnect());\n    F(x => x);\n  }\n}\n',
    );
    expect(file.syntaxError).toBe('4:15 error');
    expect(functionsOf(file)).toEqual(['METHOD:C.M(bool).L(int)', 'METHOD:C.M(bool).F()']);
  });

  // The class ends at the first `}` after the damage, so N, P and f parse as statements of the file.
  it('a method left outside its class is no function of the file', async () => {
    const file = await extract(
      'class C\n{\n    void M(bool async)\n    {\n        F(v => v);\n        if (async)\n        {\n            G(w => w);\n        }\n    }\n\n    [Fact]\n    public void N(int a)\n    {\n        F(y => y);\n    }\n\n    [Fact]\n    void P(int b)\n    {\n        F(z => z);\n    }\n\n    Func<int> f = () => 1;\n}\n',
    );
    expect(file.syntaxError).toBe('6:8 error');
    expect(declared(file).filter((id) => !id.startsWith('UNKNOWN'))).toEqual([
      'TYPE_DECL:C',
      'METHOD:C.M(bool)',
      'METHOD:C.M(bool).F()',
    ]);
  });

  // 13.6.4: a local function is async, extern, static or unsafe. A `public` one is a method, and the grammar
  // reads it with no ERROR, so FILE.syntax_error has to say what is left out (decision 346).
  it.each([
    'public',
    'private',
    'protected',
    'internal',
    'override',
    'virtual',
    'abstract',
    'sealed',
    'partial',
  ])('a %s function in a body is none, and said', async (word) => {
    const file = await extract(
      `class C {\n  void M() {\n    ${word} void N() { F(x => x); }\n  }\n}\n`,
    );
    expect(declared(file)).toEqual(['TYPE_DECL:C', 'METHOD:C.M']);
    expect(file.syntaxError).toBe('3:4 misread');
  });

  // 15.6.2: a parameter has a type, outside a lambda.
  it('a function in a body with a parameter that has no type is none, and said', async () => {
    const file = await extract('class C {\n  void M() {\n    int L(a, b) { F(x => x); }\n  }\n}\n');
    expect(declared(file)).toEqual(['TYPE_DECL:C', 'METHOD:C.M']);
    expect(file.syntaxError).toBe('3:4 misread');
  });

  it('so it is at any depth of a body', async () => {
    const file = await extract(
      'class C {\n  void M() {\n    if (a) { public void N() { } }\n    F(x => x);\n  }\n}\n',
    );
    expect(functionsOf(file)).toEqual(['METHOD:C.M.F()']);
    expect(file.syntaxError).toBe('3:13 misread');
  });

  it('so it is at the top level; the first thing left out is said', async () => {
    const file = await extract(
      'void A() { }\nprivate static void B() { }\n#if X\n#else\nint c;\n#endif\n',
    );
    expect(declared(file)).toEqual(['METHOD:A']);
    expect(file.syntaxError).toBe('2:0 misread');
  });

  // The parser reads on past a lost brace in a large file, so M holds the members after it (27 in efcore).
  const HOLDING =
    'class C { void M() { F(v => v); Lost(); public void N() { G(w => w); } void O() { F(x => x); } H(y => y); } void P() { F(z => z); } }';
  it('a member that holds another member keeps only what stands before the damage', async () => {
    const file = await extract(HOLDING, losing('Lost();'));
    expect(file.syntaxError).toBe('1:32 error');
    expect(functionsOf(file)).toEqual(['METHOD:C.M.F()', 'METHOD:C.P.F()']);
  });

  it('the other member may be in the ERROR itself', async () => {
    const file = await extract(HOLDING, losing('public void N() { G(w => w); }'));
    expect(functionsOf(file)).toEqual(['METHOD:C.M.F()', 'METHOD:C.P.F()']);
  });

  it('damage alone takes nothing beside it away', async () => {
    const file = await extract(HOLDING.replace('public ', ''), losing('Lost();'));
    expect(new Set(functionsOf(file))).toEqual(
      new Set([
        'METHOD:C.M.F()',
        'METHOD:C.M.N',
        'METHOD:C.M.O',
        'METHOD:C.M.H()',
        'METHOD:C.M.N.G()',
        'METHOD:C.M.O.F()',
        'METHOD:C.P.F()',
      ]),
    );
  });
});
