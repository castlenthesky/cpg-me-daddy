// METHOD.cognitive_complexity and METHOD.max_nesting_depth (sprint 14A, loop 14 decision 647). Expected values
// come from G. Ann Campbell, "Cognitive Complexity", version 1.7 (SonarSource, 29 August 2023), and from the
// rules at the head of cfg/complexity.ts, by hand; none from running the code.
//
// `f=9/3` is the METHOD f with cognitive complexity 9 and nesting depth 3. In the paper's examples each
// line that adds something says how much; `(+n)` marks the lines the paper marks otherwise, and why.
import { describe, expect, it } from 'vitest';
import { methodNumbers } from '../test/method-numbers';

const numbers = (source: string, path?: string, cfg?: boolean): Promise<string[]> =>
  methodNumbers(['cognitive_complexity', 'max_nesting_depth'], source, path, cfg);

describe("the paper's examples, in TypeScript", () => {
  it('sumOfPrimes is 7 (page 10)', async () => {
    const source = `
      function sumOfPrimes(max: number): number {
        let total = 0;
        OUT: for (let i = 1; i <= max; ++i) {  // +1
          for (let j = 2; j < i; ++j) {        // +2
            if (i % j == 0) {                  // +3
              continue OUT;                    // +1
            }
          }
          total += i;
        }
        return total;
      }`;
    expect(await numbers(source)).toEqual(['sumOfPrimes=7/3']);
  });

  it('getWords is 1 (page 10)', async () => {
    const source = `
      function getWords(n: number): string {
        switch (n) {                           // +1
          case 1: return 'one';
          case 2: return 'a couple';
          case 3: return 'a few';
          default: return 'lots';
        }
      }`;
    expect(await numbers(source)).toEqual(['getWords=1/1']);
  });

  it('a run of like operators is 1, and one inside a negation is its own (page 8)', async () => {
    const source = `
      function mixed(a, b, c, d, e, f) {
        if (a                                  // +1 for the if
            && b && c                          // +1
            || d || e                          // +1
            && f) g();                         // +1
      }
      function negated(a, b, c) {
        if (a                                  // +1 for the if
            &&                                 // +1
            !(b && c)) g();                    // +1
      }`;
    expect(await numbers(source)).toEqual(['mixed=4/1', 'negated=3/1']);
  });

  it('myMethod is 9 (page 9)', async () => {
    const source = `
      function myMethod() {
        try {
          if (condition1) {                    // +1
            for (let i = 0; i < 10; i++) {     // +2
              while (condition2) { g(); }      // +3
            }
          }
        } catch (e) {                          // +1
          if (condition2) { g(); }             // +2
        }
      }`;
    expect(await numbers(source)).toEqual(['myMethod=9/3']);
  });

  // The paper gives myMethod2 a total of 2: its lambda's if, 1, and 1 for the lambda's level. The lambda is a
  // METHOD of its own here, so the if is r's, at level 0, and myMethod2 has nothing.
  it('myMethod2 is 0, and its function 1 (page 9: 2 together, 1 of it for the level)', async () => {
    const source = `
      function myMethod2() {
        const r = () => {
          if (condition1) { g(); }             // (+1) the paper: +2, nesting 1
        };
      }`;
    expect(await numbers(source)).toEqual(['myMethod2=0/0', 'r=1/1']);
  });

  it('overriddenSymbolFrom is 19 (page 17)', async () => {
    const source = `
      function overriddenSymbolFrom(classType) {
        if (classType.isUnknown()) {                                       // +1
          return Symbols.unknownMethodSymbol;
        }
        let unknownFound = false;
        const symbols = classType.getSymbol().members().lookup(name);
        for (const overrideSymbol of symbols) {                            // +1
          if (overrideSymbol.isKind(MTH)                                   // +2
              && !overrideSymbol.isStatic()) {                             // +1
            const m = overrideSymbol;
            if (canOverride(m)) {                                          // +3
              const overriding = checkOverridingParameters(m, classType);
              if (overriding == null) {                                    // +4
                if (!unknownFound) {                                       // +5
                  unknownFound = true;
                }
              } else if (overriding) {                                     // +1
                return m;
              }
            }
          }
        }
        if (unknownFound) {                                                // +1
          return Symbols.unknownMethodSymbol;
        }
        return null;
      }`;
    expect(await numbers(source)).toEqual(['overriddenSymbolFrom=19/5']);
  });

  it('toRegexp is 20 (page 19)', async () => {
    const source = `
      function toRegexp(antPattern: string, sep: string): string {
        const sb = [];
        let i = antPattern.startsWith('/') ||                              // +1
            antPattern.startsWith('\\\\') ? 1 : 0;                           // +1
        while (i < antPattern.length) {                                    // +1
          const ch = antPattern.charAt(i);
          if (SPECIAL_CHARS.indexOf(ch) != -1) {                           // +2
            sb.push(ch);
          } else if (ch == '*') {                                          // +1
            if (i + 1 < antPattern.length                                  // +3
                && antPattern.charAt(i + 1) == '*') {                      // +1
              if (i + 2 < antPattern.length                                // +4
                  && isSlash(antPattern.charAt(i + 2))) {                  // +1
                i += 2;
              } else {                                                     // +1
                i += 1;
              }
            } else {                                                       // +1
              sb.push('[^');
            }
          } else if (ch == '?') {                                          // +1
            sb.push('[^');
          } else if (isSlash(ch)) {                                        // +1
            sb.push(sep);
          } else {                                                         // +1
            sb.push(ch);
          }
          i++;
        }
        return sb.join('');
      }`;
    expect(await numbers(source)).toEqual(['toRegexp=20/4']);
  });

  // The paper's total is 20, all of it save's. Each function here is a METHOD of its own from level 0:
  // 2 + 3 + 7 = 12, and the 8 more are the levels: two structures one function deep (2), three two deep (6).
  it('save of YUI is 2, its callbacks 3 and 7 (page 20: 20 together, 8 of it for the levels)', async () => {
    const source = `
      const model = {
        save: function (options, callback) {
          var self = this;
          if (typeof options === 'function') {                             // +1
            callback = options;
            options = {};
          }
          options || (options = {});                                       // +1
          self._validate(self.toJSON(), function (err) {
            if (err) {                                                     // (+1) the paper: +2, nesting 1
              callback && callback.call(null, err);                        // +1
              return;
            }
            self.sync(self.isNew() ? 'create' : 'update',                  // (+1) the paper: +2, nesting 1
              options, function (err, response) {
              var facade = { options: options, response: response }, parsed;
              if (err) {                                                   // (+1) the paper: +3, nesting 2
                facade.error = err;
                self.fire(EVT_ERROR, facade);
              } else {                                                     // +1
                if (!self._saveEvent) {                                    // (+2) the paper: +4, nesting 3
                  self._saveEvent = self.publish(EVT_SAVE, { preventable: false });
                }
                if (response) {                                            // (+2) the paper: +4, nesting 3
                  parsed = facade.parsed = self._parse(response);
                  self.setAttrs(parsed, options);
                }
                self.changed = {};
                self.fire(EVT_SAVE, facade);
              }
              callback && callback.apply(null, arguments);                 // +1
            });
          });
          return self;
        }
      };`;
    const found = await numbers(source, 'a.js');
    expect(found.map((line) => line.replace(/.*=/, ''))).toEqual(['2/1', '3/1', '7/2']);
    expect(found[0]).toBe('save=2/1');
  });
});

describe("the paper's examples, in Python", () => {
  // Python has what TypeScript lacks for it: a second catch clause.
  it('addVersion is 35 (page 18)', async () => {
    const source = `
def add_version(entry, txn):
    ti = index()
    while True:                                                   # +1
        try:
            with lock:
                if first is not None:                             # +2
                    if first.version > entry.version:             # +3
                        raise Rollback()
                    if txn.is_active():                           # +3
                        for e in chain(first):                    # +4
                            depends = ti.ww_dependency(e)
                            if depends == TIMED_OUT:              # +5
                                raise Retry(e)
                            if (depends != 0                      # +5
                                    and depends != ABORTED):      # +1
                                raise Rollback()
                entry.previous = first
                break
        except Retry as re:                                       # +2
            try:
                depends = ti.ww_dependency(re)
                if (depends != 0                                  # +3
                        and depends != ABORTED):                  # +1
                    raise Rollback()
            except Interrupted as ie:                             # +3
                raise Persistit(ie)
        except Interrupted as ie:                                 # +2
            raise Persistit(ie)
`;
    expect(await numbers(source, 'a.py')).toEqual(['add_version=35/5']);
  });

  // Page 15. The totals are 1, 2 and 1: the paper exempts a decorator's outer functions from the level they
  // add, and not_a_decorator, which holds one more statement, is not exempt. A nested def is a METHOD of its
  // own here, from level 0, so no exemption is needed and the inner function is 1 in all three.
  it("a decorator's inner function is 1, and so is the one the paper gives 2 (page 15)", async () => {
    const source = `
def a_decorator(a, b):
    def inner(func):
        if condition:              # +1
            print(b)
        func()
    return inner

def not_a_decorator(a, b):
    my_var = a * b
    def inner(func):
        if condition:              # (+1) the paper: +1 structure, +1 nesting
            print(b)
        func()
    return inner

def decorator_generator(a):
    def generator(func):
        def decorator(func):
            if condition:          # +1
                print(b)
            return func()
        return decorator
    return generator
`;
    expect(await numbers(source, 'a.py')).toEqual([
      'a_decorator=0/0',
      'inner=1/1',
      'not_a_decorator=0/0',
      'inner=1/1',
      'decorator_generator=0/0',
      'generator=0/0',
      'decorator=1/1',
    ]);
  });
});

/** The numbers of a function `f` with `body` in it, `f=<cognitive>/<nesting>`. */
const inF = async (body: string): Promise<string | undefined> =>
  (await numbers(`async function f(a, b, c, d, xs) { ${body} }`))[0];

describe('the increments, in TypeScript and JavaScript', () => {
  it.each<[string, string, string]>([
    ['straight-line code and early exits: nothing', 'g(a); g(b); return a; throw b;', '0/0'],
    ['an if', 'if (a) b();', '1/1'],
    ['an else', 'if (a) b(); else c();', '2/1'],
    [
      'an else if and an else: 1 each, at any level',
      'if (a) b(); else if (c) d(); else b();',
      '3/1',
    ],
    ['an else if after a comment', 'if (a) b(); else /* or */ if (c) d();', '2/1'],
    // for 1, if 2, else if 1, if 3, else 1, if 3
    [
      'in an if, an else if and an else, one level deeper',
      'for (const x of xs) { if (x) a(); else if (b) { if (c) d(); } else { if (d) c(); } }',
      '11/3',
    ],
    // if 1, else 1, if 2, else 1: `else { if }` is no else if
    [
      'an if in the block of an else is no else if',
      'if (a) b(); else { if (c) d(); else b(); }',
      '5/2',
    ],
    // The paper: an increment for each for, foreach, while and do while.
    [
      'each kind of loop',
      'for (;;) break; for (const x of xs) a(); for (const x in a) b(); for await (const x of xs) a(); while (a) b(); do a(); while (b);',
      '6/1',
    ],
    // for 1, its header's conditional 1, the body's 2
    ["a loop's header is not deeper", 'for (let i = a ? 1 : 2; i < 3; i++) b(c ? 1 : 2);', '4/2'],
    ['nor what a loop goes over', 'for (const x of a ? b : c) d(x);', '2/1'],
    ["nor a while's condition", 'while (a ? b : c) { if (d) b(); }', '4/2'],
    ["nor a do's", 'do { if (d) b(); } while (a ? b : c);', '4/2'],
    ["an if's condition is not deeper, its branch is", 'if (a ? b : c) { d(a ? 1 : 2); }', '4/2'],
    ["an else if's condition is not deeper", 'if (a) b(); else if (c ? a : b) d();', '3/1'],
    // for 1, switch 2
    ['a switch in a loop', 'for (const x of xs) { switch (x) { case 1: a(); } }', '3/2'],
    // if 1, do 2, while 2
    ['a do and a while in an if', 'if (a) { do b(); while (c); while (c) b(); }', '5/2'],
    ['a conditional expression', 'return a ? b : c;', '1/1'],
    ['one in its else part', 'return a ? b : c ? d : a;', '3/2'],
    ['one in its then part', 'return a ? (b ? c : d) : a;', '3/2'],
    ['one in its condition is not deeper', 'return (a ? b : c) ? d : a;', '2/1'],
    // switch 1, subject 1; a case's value 2, its body 2, the default's 2
    [
      'a switch once, its cases and default nothing, all in it deeper but its subject',
      'switch (a ? 1 : 2) { case b ? 1 : 2: if (c) d(); break; case 3: a(); default: if (d) b(); }',
      '8/2',
    ],
    [
      'try and finally: nothing, and no level',
      'try { if (a) b(); } finally { if (c) d(); }',
      '2/1',
    ],
    ['a catch, and one level in it', 'try { a(); } catch (e) { if (e) b(); }', '3/2'],
    [
      "a catch's parameter is not deeper",
      'try { a(); } catch ({ m = b ? 1 : 2 }) { c(m); }',
      '2/1',
    ],
    // for 1, for 2, break 1, continue 1
    [
      'a jump to a label, no other',
      'out: for (;;) { for (;;) { g(a); break out; continue out; break; continue; } }',
      '5/2',
    ],
    ['a block and a label: nothing', 'here: { a(); }', '0/0'],
    [
      'a type that is conditional, a union, `?.` and `!`',
      'return (a?.b!.c as T extends string ? 1 : 2) | d;',
      '0/0',
    ],
  ])('%s', async (_name, body, expected) => {
    expect(await inF(body)).toBe(`f=${expected}`);
  });

  it.each<[string, string]>([
    ['a && b', '1/0'],
    ['a && b && c && d', '1/0'],
    ['a || b || c', '1/0'],
    ['a && b || c', '2/0'],
    ['a && b || c && d', '3/0'],
    // Left to right as written: ||, &&, ||
    ['a || b && c || d', '3/0'],
    ['a && (b && c)', '1/0'],
    ['(a && b) && ((c) && d)', '1/0'],
    ['a || (b && c) || d', '3/0'],
    ['a && (b || c) && d', '3/0'],
    ['a && !b && c', '1/0'],
    ['!(a && b) && c', '2/0'],
    ['!(a && b)', '1/0'],
    ['(a && b)! && c', '1/0'],
    ['((a && b) as boolean) && c', '1/0'],
    ['((a && b) satisfies boolean) && c', '1/0'],
    ['<boolean>(a && b) && c', '1/0'],
    ['a && (/* why */ b && c)', '1/0'],
    // The outer run goes on after the negated one (page 8 has the first two).
    ['a && !(b && c) && d', '2/0'],
    ['g(a && b) && c', '2/0'],
    // The grammar reads `a > b!` as `(a > b)!`, so a run's operators stand in several parts of its tree.
    // Counted from the text. Found on mastra by the TypeScript compiler's tree (sprint 14A).
    ['a! >= b && c! < d && e! > b', '1/0'],
    ['a > b! && c > d! || e! > a', '2/0'],
    ['a !== b! || c !== d! - 1 || e !== a!', '1/0'],
    ['a && b!.c && d![0] && e', '1/0'],
    // an operand's own run, in brackets or in an argument
    ['a! >= b && c! < (d && e)', '2/0'],
    ['a && b!.c(d && e) && d', '2/0'],
    // && 1, the conditional 1
    ['a > b! && (c ? d : e)', '2/1'],
    // && 1, and the conditional 1
    ['a && (b ? c : d)', '2/1'],
    ['a ?? b', '0/0'],
    ['(a && b) ?? (c && d)', '2/0'],
    ['a === b && c !== d', '1/0'],
    ['(a &&= b, a ||= c, a ??= d, a += b)', '0/0'],
    ['(a &&= b && c)', '1/0'],
    ['(a & b) | c', '0/0'],
  ])('the runs of logical operators in %s', async (expression, expected) => {
    expect(await inF(`return ${expression};`)).toBe(`f=${expected}`);
  });

  it('a run of logical operators costs the same at any level', async () => {
    // for 1, if 2, && 1
    expect(await inF('for (const x of xs) { if (x && a) b(); }')).toBe('f=4/2');
  });

  it('leaves recursion out: one file cannot show it (the complexity rule adds it)', async () => {
    expect(await numbers('function f(n) { return n ? f(n - 1) : 0 }')).toEqual(['f=1/1']);
  });

  it('counts in JavaScript, in TSX and in an arrow with an expression body', async () => {
    expect(await numbers('function f(x) { if (x && x.y) g() }', 'a.js')).toEqual(['f=2/1']);
    // the conditional 1, the && 1
    expect(await numbers('const C = (x) => <a>{x ? <b /> : x.y && <i />}</a>;', 'a.tsx')).toEqual([
      'C=2/1',
    ]);
  });
});

describe('nested functions and classes, in TypeScript', () => {
  it('leaves each nested function that is a METHOD to its own numbers, from nesting 0', async () => {
    const source = `
      function f(xs) {
        for (const x of xs) {
          const g = () => { if (x) a(); };
          function h() { return x ? 1 : 2 }
          xs.filter((y) => y || x);
        }
      }`;
    expect(await numbers(source)).toEqual(['f=1/1', 'g=1/1', 'h=1/1', 'filter()=1/0']);
  });

  it('a function whose whole body is a function has nothing of its own', async () => {
    const found = await numbers('const h = (a) => (b) => (a ? b : 0);');
    expect(found.map((line) => line.replace(/.*=/, ''))).toEqual(['0/0', '1/1']);
  });

  // An array's element is no METHOD (nested-calls.test.ts). The paper's B2: one level deeper.
  it.each<[string, string, string]>([
    ['one level deeper', 'return [() => { if (a) b(); }];', '2/2'],
    ['a function expression too', 'return [function () { return a ? b : c; }];', '2/2'],
    ['a level for each function', 'return [() => [() => { if (a) b(); }]];', '3/3'],
    // if 1, if 3
    ['on top of the level it stands at', 'if (a) { g([() => { if (b) c(); }]); }', '4/3'],
    ['a run of operators costs no more in it', 'return [() => a && b];', '1/0'],
    ['nor does an else', 'return [() => { if (a) b(); else c(); }];', '3/2'],
    ["its parameters' defaults are in it", 'return [(x = a ? 1 : 2) => x];', '2/2'],
    // Nor is a member with a computed key (inline-members.test.ts), or a generator in an array.
    ['a method with a computed key', 'return { [a]() { if (b) c(); } };', '2/2'],
    ['a generator', 'return [function* () { if (a) b(); }];', '2/2'],
  ])(
    'counts a nested function that is no METHOD in the one around it: %s',
    async (_name, body, expected) => {
      expect(await numbers(`function f(a, b, c) { ${body} }`)).toEqual([`f=${expected}`]);
    },
  );

  it('a METHOD in a function that is no METHOD starts from nesting 0', async () => {
    const source = 'function f(x) { return [() => { const g = () => { if (x) a() }; return g }] }';
    expect(await numbers(source)).toEqual(['f=0/0', 'g=1/1']);
  });

  it('leaves out all of a nested class, and gives its methods their own', async () => {
    const source = `
      function f(a) {
        class K { x = a ? 1 : 2; static { if (a) b(); } m() { if (a) b(); } }
        abstract class A { y = a && b }
        class H extends (a ? K : A) { }
        return [K, A, H, class { z = a ? 1 : 2 }];
      }`;
    expect(await numbers(source)).toEqual(['f=0/0', 'm=1/1']);
  });

  // Loop 13 decision 622: a call evaluates its defaults, so they are its METHOD's code, not deeper.
  it("counts the parameters' defaults in their own METHOD", async () => {
    const source = `
      function f(a = b ? 1 : 2, { c = d && e } = {}) { if (a) g(); }
      class C { constructor(x = y ? 1 : z ? 2 : 3) { } }`;
    // f: conditional 1, && 1, if 1. constructor: 1 and 2.
    expect(await numbers(source)).toEqual(['f=3/1', 'constructor=3/2']);
  });

  it("a nested METHOD's defaults are its own, not the outer function's", async () => {
    const source = 'function f(a) { function h(x = a ? 1 : 2) { return x } return h }';
    expect(await numbers(source)).toEqual(['f=0/0', 'h=1/1']);
  });
});

/** The numbers of a Python file's METHODs. */
const py = (...lines: string[]): Promise<string[]> => numbers(`${lines.join('\n')}\n`, 'a.py');

describe('the increments, in Python', () => {
  it.each<[string, string[], string]>([
    ['straight-line code', ['a()', 'return b'], '0/0'],
    ['if, elif, else', ['if a:', '    b()', 'elif c:', '    d()', 'else:', '    e()'], '3/1'],
    // if 1, elif 1, if 2, else 1, if 2
    [
      'one level deeper in an elif and an else',
      [
        'if a:',
        '    b()',
        'elif c:',
        '    if d:',
        '        e()',
        'else:',
        '    if e:',
        '        d()',
      ],
      '7/2',
    ],
    // `else: if` is no elif: if 1, else 1, if 2
    [
      'an if in an else is no elif',
      ['if a:', '    b()', 'else:', '    if c:', '        d()'],
      '4/2',
    ],
    ['a for and a while', ['for x in xs:', '    a()', 'while a:', '    b()'], '2/1'],
    // for 1, else 1, if 2; while 1, else 1
    [
      "a loop's else",
      [
        'for x in xs:',
        '    a()',
        'else:',
        '    if b:',
        '        c()',
        'while a:',
        '    b()',
        'else:',
        '    c()',
      ],
      '6/2',
    ],
    // for 1 and its header's conditional 1; if 2
    [
      "a loop's header is not deeper",
      ['for x in xs if a else b:', '    if x:', '        c()'],
      '4/2',
    ],
    // except 1, if 2, else 1, if 2; finally nothing, if 1
    [
      "a try's except and else, not its finally",
      [
        'try:',
        '    a()',
        'except E:',
        '    if b:',
        '        c()',
        'else:',
        '    if c:',
        '        d()',
        'finally:',
        '    if d:',
        '        e()',
      ],
      '7/2',
    ],
    [
      'each except',
      [
        'try:',
        '    a()',
        'except E:',
        '    b()',
        'except (F, G):',
        '    c()',
        'except:',
        '    d()',
      ],
      '3/1',
    ],
    [
      'each except*',
      ['try:', '    a()', 'except* E:', '    if b:', '        c()', 'except* F:', '    d()'],
      '4/2',
    ],
    ['a with: nothing, and no level', ['with a as b:', '    if c:', '        d()'], '1/1'],
    // match 1; the case's if 2; the guard's and 1; `case _` nothing
    [
      "a match once, its cases and a guard's if nothing",
      [
        'match a:',
        '    case 1:',
        '        if b:',
        '            c()',
        '    case [x] if x and b:',
        '        d()',
        '    case _:',
        '        e()',
      ],
      '4/2',
    ],
    // for 1, match 2, while 2
    [
      'a match and a while in a for',
      [
        'for x in xs:',
        '    match x:',
        '        case 1:',
        '            a()',
        '    while b:',
        '        c()',
      ],
      '5/2',
    ],
    // match 1, the guard's conditional 2
    [
      "a case's guard is as deep as the case",
      ['match a:', '    case [x] if (b if c else d):', '        e()'],
      '3/2',
    ],
    [
      "a match's subject is not deeper",
      ['match a if b else c:', '    case 1:', '        d()'],
      '2/1',
    ],
    ['a conditional expression', ['return a if b else c'], '1/1'],
    ['one in its else part', ['return a if b else (c if d else e)'], '3/2'],
    ['one in its then part', ['return (a if d else e) if b else c'], '3/2'],
    ['one in its condition is not deeper', ['return a if (b if d else e) else c'], '2/1'],
    ['one with a comment in it', ['return (a  # why', '    if (b if d else e) else c)'], '2/1'],
    ['a run of and', ['return a and b and c'], '1/0'],
    ['and, or', ['return a and b or c'], '2/0'],
    ['through parentheses', ['return a or (b or c)'], '1/0'],
    ['through a comment in them', ['return (a and (  # why', '    b and c))'], '1/0'],
    ['a not starts a run', ['return a and not (b and c)'], '2/0'],
    ['the clauses of a comprehension: nothing', ['return [x for x in xs if x for y in x]'], '0/0'],
    [
      'what a comprehension decides within',
      ['return {x if a else b for x in xs if x and a}'],
      '2/1',
    ],
    [
      'a break, a continue and a raise',
      ['while a:', '    break', '    continue', '    raise b'],
      '1/1',
    ],
  ])('%s', async (_name, body, expected) => {
    expect(await py('def f(a, b, c, d, e, xs):', ...body.map((line) => `    ${line}`))).toEqual([
      `f=${expected}`,
    ]);
  });
});

describe('nested functions and classes, in Python', () => {
  it('leaves each nested def to its own numbers, from nesting 0', async () => {
    expect(
      await py(
        'def f(xs):',
        '    for x in xs:',
        '        def h():',
        '            if x:',
        '                a()',
      ),
    ).toEqual(['f=1/1', 'h=1/1']);
  });

  // A lambda is no METHOD: the paper's rule for it, one level deeper.
  it.each<[string, string, string]>([
    ['a conditional in it', 'return sorted(xs, key=lambda x: 1 if x else 2)', '2/2'],
    ['a run of operators in it', 'return lambda x: x or a', '1/0'],
    ['one in another', 'return lambda x: lambda y: 1 if x else y', '3/3'],
    ['its defaults', 'return lambda x=1 if a else 2: x', '2/2'],
  ])('counts a lambda in the function around it: %s', async (_name, statement, expected) => {
    expect(await py('def f(a, xs):', `    ${statement}`)).toEqual([`f=${expected}`]);
  });

  // CPython evaluates a default and a decorator where the def stands, once.
  it("counts a nested def's defaults and decorators in the function around it, at the def's level", async () => {
    expect(
      await py(
        'def f(a):',
        '    if a:', // 1
        '        @deco(1 if a else 2)', // 2
        '        def h(x=1 if a else 2, *, y=a or 1):', // 2, 1
        '            if x:',
        '                b()',
      ),
    ).toEqual(['f=6/2', 'h=1/1']);
  });

  it("leaves a top-level def's defaults out: they run in no function", async () => {
    expect(await py('def f(a=1 if b else 2, c=b or 1):', '    return a')).toEqual(['f=0/0']);
  });

  it('leaves out all of a nested class, and gives its methods their own', async () => {
    expect(
      await py(
        'def f(a):',
        '    class K:',
        '        y = 1 if a else 2',
        '        def m(self):',
        '            if a:',
        '                b()',
        '    return K',
      ),
    ).toEqual(['f=0/0', 'm=1/1']);
  });
});

describe('a METHOD with no statement tier', () => {
  it('has neither property: absent, never 0', async () => {
    expect(await numbers('interface I { n(): void }')).toEqual(['n']);
    expect(await numbers('function f(x) { if (x) a() }', 'a.ts', false)).toEqual(['f']);
    expect(await numbers('def f(x):\n    if x:\n        a()\n', 'a.py', false)).toEqual(['f']);
  });
});
