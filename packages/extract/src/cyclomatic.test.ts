// METHOD.cyclomatic_complexity (owner request 2026-12-23). Expected values come by hand from the rules at
// the head of cfg/complexity.ts: 1, plus one per IF, WHILE, DO, FOR, CATCH and CASE that may not match, plus
// one per short-circuit operator, conditional expression and comprehension clause. Since sprint 14A (loop 14
// decision 647) a nested function that is no METHOD of its own is counted where it stands, and a TypeScript or
// JavaScript parameter default in its METHOD.
import { describe, expect, it } from 'vitest';
import { methodNumbers } from '../test/method-numbers';

const complexities = (source: string, path?: string, cfg?: boolean): Promise<string[]> =>
  methodNumbers(['cyclomatic_complexity'], source, path, cfg);

describe('cyclomatic_complexity: TypeScript and JavaScript', () => {
  it('is 1 for straight-line code', async () => {
    expect(await complexities('function f() { a(); b() }')).toEqual(['f=1']);
  });

  it('counts an if and each else if, never the else', async () => {
    expect(
      await complexities('function f(x) { if (x) a(); else if (x > 1) b(); else c() }'),
    ).toEqual(['f=3']);
  });

  it('counts every loop: for-of, for-in, classic, endless, while and do', async () => {
    const source =
      'function f(xs, o) { for (const x of xs) a(); for (const k in o) a(); for (let i = 0; i < 3; i++) a(); for (;;) break; while (g()) a(); do a(); while (g()) }';
    expect(await complexities(source)).toEqual(['f=7']);
  });

  it('counts each case of a switch but not its default', async () => {
    expect(
      await complexities(
        'function f(x) { switch (x) { case 1: case 2: a(); break; case 3: return; default: b() } }',
      ),
    ).toEqual(['f=4']);
  });

  it('counts a catch, not the try or the finally', async () => {
    expect(
      await complexities('function f() { try { a() } catch (e) { b() } finally { c() } }'),
    ).toEqual(['f=2']);
  });

  it('counts each short-circuit operator and each conditional expression', async () => {
    expect(await complexities('function f(a, b, c) { return (a && b) || c ? 1 : 2 }')).toEqual([
      'f=4',
    ]);
    expect(await complexities('function f(a, b) { return a ?? b }')).toEqual(['f=2']);
  });

  it('counts the logical assignments, not the other compound ones', async () => {
    expect(
      await complexities('function f(x, y) { x ??= y; x ||= y; x &&= y; x += y; x **= y }'),
    ).toEqual(['f=4']);
  });

  it('does not count a comparison, an arithmetic operator or a bitwise one', async () => {
    expect(await complexities('function f(a, b) { return (a < b) + (a & b) + (a | b) }')).toEqual([
      'f=1',
    ]);
  });

  it('counts a condition inside an if header and inside a loop header', async () => {
    expect(await complexities('function f(a, b) { if (a && b) x(); while (a || b) y() }')).toEqual([
      'f=5',
    ]);
  });

  it('leaves a nested function, arrow or class to its own count', async () => {
    const source = [
      'function f(xs) {',
      '  const g = () => a && b;',
      '  function h() { if (x) y() }',
      '  class K { m(v) { return v ? 1 : 2 } }',
      '  return xs.filter((x) => x || y);',
      '}',
    ].join('\n');
    expect(await complexities(source)).toEqual(['f=1', 'g=2', 'h=2', 'm=2', 'filter()=2']);
  });

  // Round two (test review): each nested kind holds an operator of its own, so a walk that went into
  // one would count it in f.
  it('leaves an operator in a nested declaration, function expression, generator or class out', async () => {
    const source = [
      'function f() {',
      '  function h() { return a && b }',
      '  const k = function () { return a || b };',
      '  function* gen() { yield a ?? b }',
      '  class K { x = a || b; static { c && d } }',
      '  return [h, k, gen, K];',
      '}',
    ].join('\n');
    expect(await complexities(source)).toEqual(['f=1', 'h=2', 'k=2', 'gen=2']);
  });

  // Mutation round: a class expression's and an abstract class's field values are the class's too.
  it('leaves the field values of a class expression and an abstract class out', async () => {
    const source = [
      'function f() {',
      '  const C = class { x = a || b };',
      '  abstract class A { y = c && d }',
      '  return [C, A];',
      '}',
    ].join('\n');
    expect(await complexities(source)).toEqual(['f=1']);
  });

  it('does not count what only looks like a decision: ?., !, a union or a conditional type', async () => {
    const source =
      'function f<T>(o?: { a: { b: T } }, x?: string | number): T extends string ? 1 : 2 { return o?.a!.b as never }';
    expect(await complexities(source)).toEqual(['f=1']);
  });

  it('gives an arrow with an expression body its count', async () => {
    expect(await complexities('const h = (x) => (x ? 1 : 2);')).toEqual(['h=2']);
  });

  it('counts a class method and code after a return', async () => {
    expect(await complexities('class C { m(x) { if (x) return; return; if (x) a() } }')).toEqual([
      'm=3',
    ]);
  });

  it('counts in a JavaScript file', async () => {
    expect(await complexities('function f(x) { return x && x.y }', 'a.js')).toEqual(['f=2']);
  });

  // An array's element is no METHOD (nested-calls.test.ts), so g's statements have no CFG: each is counted as
  // the CFG counts it. if, for, while, do, catch, two cases of three; for-in; the && is an operator.
  it('counts the statements of a nested function that is no METHOD', async () => {
    const source = [
      'function f(x) {',
      '  return [function () {',
      '    if (x) a(); else if (x > 1) b(); else c();',
      '    for (;;) break;',
      '    for (const k in x) a();',
      '    while (x) a();',
      '    do a(); while (x);',
      '    try { a() } catch { b() }',
      '    switch (x) { case 1: a(); case 2: b(); default: c() }',
      '    return x && 1;',
      '  }];',
      '}',
    ].join('\n');
    // 1 + if, else if, for, for-in, while, do, catch, case 1, case 2, &&
    expect(await complexities(source)).toEqual(['f=11']);
  });

  it.each([
    ['a method with a computed key', 'function f(a, b) { return { [a]() { if (b) g(); } }; }'],
    ['a generator in an array', 'function f(a, b) { return [function* () { if (a) b(); }]; }'],
  ])('counts %s, which is no METHOD either', async (_name, source) => {
    expect(await complexities(source)).toEqual(['f=2']);
  });

  it('counts each operator of a comparison with a `!`, however the grammar groups them', async () => {
    // 1 + && + && + ??
    const source = 'function f(a, b, c, d) { return a > b! && c! < (d ?? a) && c! > b }';
    expect(await complexities(source)).toEqual(['f=4']);
  });

  it('leaves a METHOD in a nested function that is no METHOD to its own count', async () => {
    const source = 'function f(x) { return [() => { const g = () => x || 1; return x ? g : 0 }] }';
    expect(await complexities(source)).toEqual(['f=2', 'g=2']);
  });

  // Loop 13 decision 622: a call evaluates its defaults, so they are its METHOD's code.
  it("counts the parameters' defaults in their own METHOD", async () => {
    const source = [
      'function f(a = b ? 1 : 2, { c = d && e } = {}) { }',
      'class C { constructor(x = y ?? z) { if (x) q() } }',
    ].join('\n');
    expect(await complexities(source)).toEqual(['f=3', 'constructor=3']);
  });

  it('counts a function in a default there too, unless it is a METHOD', async () => {
    const source = 'function f(k = () => p || q) { }\nfunction g(k = h(() => p || q)) { }';
    expect(await complexities(source)).toEqual(['f=2', 'g=1', 'h()=2']);
  });

  it('is absent from a METHOD with no statement tier', async () => {
    expect(await complexities('interface I { n(): void }')).toEqual(['n']);
    expect(await complexities('function f(x) { if (x) a() }', 'a.ts', false)).toEqual(['f']);
  });
});

describe('cyclomatic_complexity: Python', () => {
  it('is 1 for straight-line code', async () => {
    expect(await complexities('def f():\n    a()\n    b()\n', 'a.py')).toEqual(['f=1']);
  });

  it('counts an if and each elif, never the else', async () => {
    const source =
      'def f(x):\n    if x:\n        a()\n    elif y:\n        b()\n    else:\n        c()\n';
    expect(await complexities(source, 'a.py')).toEqual(['f=3']);
  });

  it('counts for and while loops, while True too, and not a loop else', async () => {
    const source =
      'def f(xs):\n    for x in xs:\n        a()\n    else:\n        b()\n    while True:\n        break\n';
    expect(await complexities(source, 'a.py')).toEqual(['f=3']);
  });

  it('counts each except, a bare one too, but not try, finally or with', async () => {
    const source = [
      'def f():',
      '    with open("p") as h:',
      '        try:',
      '            a()',
      '        except ValueError:',
      '            b()',
      '        except:',
      '            c()',
      '        finally:',
      '            d()',
      '',
    ].join('\n');
    expect(await complexities(source, 'a.py')).toEqual(['f=3']);
  });

  it('counts a case that may not match, not an irrefutable one', async () => {
    const source = [
      'def f(x):',
      '    match x:',
      '        case 1:',
      '            a()',
      '        case [y] if y:',
      '            b()',
      '        case _:',
      '            c()',
      '',
    ].join('\n');
    expect(await complexities(source, 'a.py')).toEqual(['f=3']);
  });

  it('counts each and, or and conditional expression', async () => {
    expect(await complexities('def f(a, b, c):\n    return a and b and c\n', 'a.py')).toEqual([
      'f=3',
    ]);
    expect(await complexities('def f(a, b, c):\n    return a if b or c else 0\n', 'a.py')).toEqual([
      'f=3',
    ]);
  });

  it('counts each for and if clause of a comprehension', async () => {
    const source = 'def f(xs, ys):\n    return [x for x in xs if x for y in ys]\n';
    expect(await complexities(source, 'a.py')).toEqual(['f=4']);
  });

  // Round two (test review): every kind of comprehension, and one inside another.
  it('counts the clauses of set, dict and generator comprehensions, nested ones too', async () => {
    expect(await complexities('def f(xs):\n    return {x for x in xs if x}\n', 'a.py')).toEqual([
      'f=3',
    ]);
    expect(
      await complexities('def f(d):\n    return {k: v for k, v in d.items()}\n', 'a.py'),
    ).toEqual(['f=2']);
    expect(await complexities('def f(xs):\n    return sum(x for x in xs)\n', 'a.py')).toEqual([
      'f=2',
    ]);
    expect(
      await complexities(
        'def f(xs):\n    return [y for x in xs for y in [z for z in x if z]]\n',
        'a.py',
      ),
    ).toEqual(['f=5']);
  });

  it('does not count not, a try else or a with', async () => {
    const source = [
      'def f(x):',
      '    try:',
      '        a()',
      '    except E:',
      '        b()',
      '    else:',
      '        c()',
      '    return not x',
      '',
    ].join('\n');
    expect(await complexities(source, 'a.py')).toEqual(['f=2']);
  });

  it('leaves an operator in a nested def or class body out', async () => {
    const source = [
      'def f():',
      '    def h():',
      '        return a or b',
      '    class K:',
      '        y = a and b',
      '    return h, K',
      '',
    ].join('\n');
    expect(await complexities(source, 'a.py')).toEqual(['f=1', 'h=2']);
  });

  // Loop 14 decision 647 changed f from 1: a lambda is no METHOD, so its `or` was in no number. 1 + the or.
  it('leaves a nested def out of the enclosing count, and counts a lambda in it', async () => {
    const source = [
      'def f():',
      '    g = lambda: a or b',
      '    def h():',
      '        if x:',
      '            pass',
      '    return g',
      '',
    ].join('\n');
    expect(await complexities(source, 'a.py')).toEqual(['f=2', 'h=2']);
  });

  it('counts a lambda in a lambda, and one in a nested def there', async () => {
    const source = [
      'def f(xs):',
      '    k = lambda x: (lambda y: y if y else x)(x and 1)', // conditional, and
      '    def h():',
      '        return sorted(xs, key=lambda x: x or 0)', // or
      '    return [k(x) for x in xs]', // for clause
      '',
    ].join('\n');
    expect(await complexities(source, 'a.py')).toEqual(['f=4', 'h=2']);
  });

  // CPython evaluates a default where the def stands: f's decision, not h's. A module's def has no METHOD
  // around it.
  it("counts a nested def's parameter defaults in the function around it", async () => {
    const source = [
      'def f(a, b=c or d):',
      '    def h(x=a and 1, *, y=[i for i in a]):',
      '        return x',
      '    return h',
      '',
    ].join('\n');
    expect(await complexities(source, 'a.py')).toEqual(['f=3', 'h=1']);
  });

  it('counts a guard once, and what its condition decides', async () => {
    const source = [
      'def f(x):',
      '    match x:',
      '        case [y] if y and z:', // the case, the and
      '            a()',
      '        case _ if (lambda q: q or 1)(x):', // the case, which the guard may refuse, and the or
      '            b()',
      '',
    ].join('\n');
    expect(await complexities(source, 'a.py')).toEqual(['f=5']);
  });

  it('counts a method of a class', async () => {
    const source = 'class C:\n    def m(self, x):\n        return x and self\n';
    expect(await complexities(source, 'a.py')).toEqual(['m=2']);
  });
});
