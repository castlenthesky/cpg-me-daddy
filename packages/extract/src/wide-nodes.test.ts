// A node with many children costs what its children cost (loop 15, sprint 15I, decision 758). A 900 KB byte
// string did not end in 100 seconds: the reader asked for the whole list of children once for each child.
// Each shape here is one node of `n` children, in a file of its own. The work is counted (test/reads.ts), so
// twice the children is twice the work, whatever the machine: a square would be four times. The flow of a
// function's statements is off here: it is the business of src/cfg, and counted there.
import { describe, expect, it } from 'vitest';
import { costOf, extracted } from '../test/reads';

const many = (n: number, one: (i: number) => string, between = ''): string =>
  Array.from({ length: n }, (_, i) => one(i)).join(between);
const block = (n: number, one: (i: number) => string): string => many(n, (i) => `${one(i)}\n`);

type Shape = readonly [title: string, source: (n: number) => string];

const PYTHON: readonly Shape[] = [
  ['escapes in a string', (n) => `x = b"${'\\x00a'.repeat(n)}"\n`],
  ['fields of an f-string', (n) => `x = f"${many(n, () => '{y}')}"\n`],
  ['items of a list', (n) => `x = [${many(n, String, ', ')}]\n`],
  ['entries of a dict', (n) => `x = {${many(n, (i) => `${String(i)}: ${String(i)}`, ', ')}}\n`],
  ['arguments of a call', (n) => `f(${many(n, (i) => `a${String(i)}`, ', ')})\n`],
  ['parameters of a def', (n) => `def f(${many(n, (i) => `p${String(i)}`, ', ')}):\n    pass\n`],
  [
    'parameters of a def, each used',
    (n) =>
      `def f(${many(n, (i) => `p${String(i)}`, ', ')}):\n${block(n, (i) => `    p${String(i)}.x()`)}`,
  ],
  ['statements of a file', (n) => block(n, (i) => `x${String(i)} = g()`)],
  ['imports of a file', (n) => block(n, (i) => `import m${String(i)}`)],
  ['names of a from-import', (n) => `from m import (${many(n, (i) => `a${String(i)}`, ', ')})\n`],
  ['bases of a class', (n) => `class C(${many(n, (i) => `B${String(i)}`, ', ')}):\n    pass\n`],
  ['fields of a class', (n) => `class C:\n${block(n, (i) => `    x${String(i)} = 1`)}`],
  [
    'methods of a class',
    (n) => `class C:\n${block(n, (i) => `    def m${String(i)}(self): pass`)}`,
  ],
  [
    'fields of a class in a def',
    (n) => `def f():\n    class C:\n${block(n, (i) => `        x${String(i)} = g()`)}`,
  ],
  ['defs in a def', (n) => `def f():\n${block(n, (i) => `    def g${String(i)}(): pass`)}`],
  // What a name bound twice can reach is worked out for all the names of a body at once (python-order.ts).
  [
    'names bound twice, each read between',
    (n) => block(n, (i) => `def f${String(i)}(): pass\nf${String(i)}()\nf${String(i)} = 1`),
  ],
  [
    'names bound twice, each read in one def',
    (n) =>
      `${block(n, (i) => `def f${String(i)}(): pass\nf${String(i)} = 1`)}def late():\n${block(n, (i) => `    f${String(i)}()`)}`,
  ],
  [
    'names bound in both arms of an if',
    (n) =>
      block(
        n,
        (i) =>
          `if c:\n    def f${String(i)}(): pass\nelse:\n    f${String(i)} = 1\nf${String(i)}()`,
      ),
  ],
];
const SCRIPT: readonly Shape[] = [
  ['items of an array', (n) => `const x = [${many(n, String, ', ')}];\n`],
  ['parts of a template', (n) => `const x = \`${many(n, () => '${y}')}\`;\n`],
  ['arguments of a call', (n) => `f(${many(n, (i) => `a${String(i)}`, ', ')});\n`],
  ['parameters of a function', (n) => `function f(${many(n, (i) => `p${String(i)}`, ', ')}) {}\n`],
  ['declarators of a const', (n) => `const ${many(n, (i) => `x${String(i)} = 1`, ', ')};\n`],
  [
    'functions of an object',
    (n) => `const x = { ${many(n, (i) => `f${String(i)}() {}`, ', ')} };\n`,
  ],
  [
    'functions in a function',
    (n) => `function f() {\n${block(n, (i) => `function g${String(i)}() {}`)}}\n`,
  ],
  ['methods of a class', (n) => `class C {\n${block(n, (i) => `m${String(i)}() {}`)}}\n`],
];
const TYPESCRIPT: readonly Shape[] = [
  ...SCRIPT,
  [
    'typed parameters of a function',
    (n) => `function f(${many(n, (i) => `p${String(i)}: number`, ', ')}) {}\n`,
  ],
  [
    'properties a constructor declares',
    (n) => `class C { constructor(${many(n, (i) => `public p${String(i)}: A`, ', ')}) {} }\n`,
  ],
];
const inMethod = (body: string): string => `class C {\n  void M() {\n${body}  }\n}\n`;
const CSHARP: readonly Shape[] = [
  ['fields of an interpolated string', (n) => inMethod(`var x = $"${many(n, () => '{y}')}";\n`)],
  ['arguments of a call', (n) => inMethod(`F(${many(n, (i) => `a${String(i)}`, ', ')});\n`)],
  ['statements of a method', (n) => inMethod(block(n, (i) => `var x${String(i)} = 1;`))],
  ['calls of a method', (n) => inMethod(block(n, () => 'F();'))],
  ['functions in a method', (n) => inMethod(block(n, (i) => `void G${String(i)}() {}`))],
  ['methods of a class', (n) => `class C {\n${block(n, (i) => `void M${String(i)}() {}`)}}\n`],
];

describe.each([
  ['Python', 'm.py', PYTHON],
  ['JavaScript', 'm.js', SCRIPT],
  ['TypeScript', 'm.ts', TYPESCRIPT],
  ['TSX', 'm.tsx', TYPESCRIPT],
  ['C#', 'M.cs', CSHARP],
] as const)('%s: twice as wide is about twice the work', (_language, path, shapes) => {
  it.each(shapes)('%s', async (_title, sourceOf) => {
    const once = await costOf(sourceOf(400), path, false);
    const twice = await costOf(sourceOf(800), path, false);
    expect(once).toBeGreaterThan(400);
    expect(twice / once).toBeLessThan(2.3);
  });
});

// `push(...list)` gives a call one argument for each child, and V8 has room for about 120,000: past that the
// file is `failed`, with all its functions.
describe('a node of 130,000 children is read like any other', () => {
  const WIDE = 130_000;
  it.each([
    ['m.py', 'statements of a file', (n: number) => block(n, () => 'x = 1')],
    ['m.py', 'a list in an f-string', (n: number) => `x = f"{[${many(n, () => '1', ', ')}]}"\n`],
    ['m.js', 'items of an array', (n: number) => `const x = [${many(n, () => '1', ', ')}];\n`],
    ['m.js', 'arguments of a call', (n: number) => `f(${many(n, () => 'a', ', ')});\n`],
    [
      'm.ts',
      'statements of a function',
      (n: number) => `function f() {\n${block(n, () => 'g();')}}\n`,
    ],
  ])(
    '%s: %s',
    async (path, _title, sourceOf) => {
      await expect(extracted(sourceOf(WIDE), path)).resolves.toBeUndefined();
    },
    60_000,
  );
});

// The flow of a function's statements (src/cfg): its reaching definitions grew with the cube of the function
// until loop 15 (decision 759). Here for the readers around them too: Pass B, the CFG, the edges written.
describe('Python: a function twice as long is about twice the work, its flow too', () => {
  it.each<Shape>([
    ['statements of a def', (n) => `def f():\n${block(n, (i) => `    x${String(i)} = g()`)}`],
    [
      'parameters of a def, each used',
      (n) =>
        `def f(${many(n, (i) => `p${String(i)}`, ', ')}):\n${block(n, (i) => `    g(p${String(i)})`)}`,
    ],
    ['defs in a def', (n) => `def f():\n${block(n, (i) => `    def g${String(i)}(): pass`)}`],
    ['loops of a def', (n) => `def f(c):\n${block(n, (i) => `    for x${String(i)} in c: g()`)}`],
    [
      'handlers of a try',
      (n) => `def f():\n    try: g()\n${block(n, (i) => `    except E${String(i)} as e: g(e)`)}`,
    ],
  ])('%s', async (_title, sourceOf) => {
    const once = await costOf(sourceOf(200), 'm.py', true);
    const twice = await costOf(sourceOf(400), 'm.py', true);
    expect(once).toBeGreaterThan(200);
    expect(twice / once).toBeLessThan(2.3);
  });
});
