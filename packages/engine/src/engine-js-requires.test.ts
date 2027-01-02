// Issues 125 and 126: a `require` with a fixed string inside a function or block of a JavaScript file, end to
// end through createEngine, the memory store and ts-path. Every answer is worked out by hand from:
// - Node's CommonJS: `require('./x')` gives x.js's `module.exports`, wherever the call stands;
// - ECMA-262 14.3 and 8.2: a `const`, `let` or `class` name belongs to its block and a `var` to its function;
//   the nearest scope that binds a name decides it, for the whole of that scope;
// - decision 502: a name that some code may give another value links to nothing.
// A row is `<line> <callee> -> <what it is linked to>`, or `? <reason>`.
import { afterAll, describe, expect, it } from 'vitest';
import { analyze } from './analyze/analyze';
import { ANALYZE_DEFAULTS } from './analyze/types';
import { type Files, jsWorkspaces, removeRoots } from '../test/support/js';
import { createEngine } from './engine';

afterAll(removeRoots);
const { graphOf, callsIn, importsIn, watching } = jsWorkspaces(createEngine);

const LIB: Files = {
  'tool.js': `class Tool { static make() {} run() {} }
module.exports = Tool;`,
  'other.js': `class Other { static make() {} run() {} }
module.exports = Other;`,
  'many.js': `class Tool { static make() {} run() {} }
function help() {}
exports.Tool = Tool;
exports.help = help;`,
};

const calls = (main: string, more: Files = {}): Promise<readonly string[]> =>
  callsIn({ ...LIB, ...more, 'main.js': main }, 'main.js');

describe('a require in a function or block binds its name as one at the top of the file does (125)', () => {
  it.each<readonly [string, string, readonly string[]]>([
    [
      'a static call and a method of a new instance',
      `function f() {
  const Tool = require('./tool');
  Tool.make();
  const t = new Tool();
  t.run();
  new Tool().run();
}`,
      [
        '3 make -> tool.js/Tool#make',
        '4 Tool -> tool.js/Tool',
        '5 run -> tool.js/Tool#run',
        '6 run -> tool.js/Tool#run',
        '6 Tool -> tool.js/Tool',
      ],
    ],
    [
      'let and var, never written again',
      `function f() {
  let A = require('./tool');
  var B = require('./other');
  A.make();
  B.make();
}`,
      ['4 make -> tool.js/Tool#make', '5 make -> other.js/Other#make'],
    ],
    [
      'a pattern, a renamed name and a member of the module',
      `function f() {
  const { Tool, help: h } = require('./many');
  const T = require('./many').Tool;
  Tool.make();
  h();
  T.make();
  new T().run();
}`,
      [
        '4 make -> many.js/Tool#make',
        '5 h -> many.js/help',
        '6 make -> many.js/Tool#make',
        '7 run -> many.js/Tool#run',
        '7 T -> many.js/Tool',
      ],
    ],
    [
      'the whole module, its members read by name',
      `function f() {
  const many = require('./many');
  many.help();
  many.Tool.make();
  new many.Tool().run();
}`,
      [
        '3 help -> many.js/help',
        '4 make -> many.js/Tool#make',
        '5 run -> many.js/Tool#run',
        '5 Tool -> many.js/Tool',
      ],
    ],
    [
      'an arrow, a method, a block and a callback; a function inside sees the name around it',
      `const f = () => {
  const Tool = require('./tool');
  return () => Tool.make();
};
class K {
  go() {
    if (this.on) {
      const Tool = require('./other');
      Tool.make();
    }
  }
}
f(() => {
  const Tool = require('./tool');
  Tool.make();
});`,
      [
        '3 make -> tool.js/Tool#make',
        '9 make -> other.js/Other#make',
        '13 f -> main.js/f',
        '15 make -> tool.js/Tool#make',
      ],
    ],
    [
      'two branches, each with its own name',
      `function f(x) {
  if (x) {
    const T = require('./tool');
    T.make();
  } else {
    const T = require('./other');
    T.make();
  }
}`,
      ['4 make -> tool.js/Tool#make', '7 make -> other.js/Other#make'],
    ],
    [
      'a block at the top of the file',
      `{
  const T = require('./tool');
  T.make();
}
try {
  const T = require('./other');
  T.make();
} catch {}`,
      ['3 make -> tool.js/Tool#make', '7 make -> other.js/Other#make'],
    ],
    [
      'a name of the file and the same name in a function are two names',
      `const T = require('./tool');
function f() {
  const T = require('./other');
  T.make();
}
T.make();`,
      ['4 make -> other.js/Other#make', '6 make -> tool.js/Tool#make'],
    ],
    [
      'the require itself is the receiver',
      `function f() {
  require('./tool').make();
  require('./many').Tool.make();
  new (require('./tool'))().run();
}`,
      [
        '2 make -> tool.js/Tool#make',
        '3 make -> many.js/Tool#make',
        '4 run -> tool.js/Tool#run',
        "4 require('./tool') -> tool.js/Tool",
      ],
    ],
  ])('%s', async (_what, main, want) => {
    expect(await calls(main)).toEqual(want);
  });
});

describe('a name that is not surely the module links to nothing (125)', () => {
  const UNKNOWN = '? receiver-unknown';
  it.each<readonly [string, string, readonly string[]]>([
    [
      'given another value later, or in a closure',
      `function f(x) {
  let T = require('./tool');
  if (x) T = x;
  T.make();
  let U = require('./tool');
  const set = () => { U = x; };
  U.make();
}`,
      [`4 make -> ${UNKNOWN}`, `7 make -> ${UNKNOWN}`],
    ],
    [
      'one name given two modules in two branches',
      `function f(x) {
  let T;
  if (x) T = require('./tool');
  else T = require('./other');
  T.make();
}`,
      [`5 make -> ${UNKNOWN}`],
    ],
    [
      'a var declared twice',
      `function f(x) {
  var T = require('./tool');
  if (x) { var T = require('./other'); }
  T.make();
}`,
      [`4 make -> ${UNKNOWN}`],
    ],
    [
      'a name at the top of the file given another value',
      `let T = require('./tool');
if (process.env.X) T = require('./other');
T.make();
let { Tool, help } = require('./many');
Tool = null;
Tool.make();
help();
var K = require('./tool');
function f(K) { K = 1; K.make(); }
K.make();
var L = require('./tool');
const set = (x) => { L = x; };
L.make();
let Promise = require('./tool');
Promise = null;
Promise.make();
new Promise().run();`,
      [
        `3 make -> ${UNKNOWN}`,
        `6 make -> ${UNKNOWN}`,
        '7 help -> many.js/help',
        `9 make -> ${UNKNOWN}`,
        '10 make -> tool.js/Tool#make',
        `13 make -> ${UNKNOWN}`,
        `16 make -> ${UNKNOWN}`,
        `17 run -> ${UNKNOWN}`,
        // A call of a variable of the file is linked to the variable.
        '17 Promise -> main.js/Promise',
      ],
    ],
    [
      'a nearer name of the same spelling: a parameter, a block, a catch, a loop, a function',
      `function f(list) {
  const T = require('./tool');
  const a = (T) => T.make();
  { const T = list[0]; T.make(); }
  try {} catch (T) { T.make(); }
  for (const T of list) T.make();
  function g() { var T = list[1]; T.make(); }
}`,
      [
        `3 make -> ${UNKNOWN}`,
        `4 make -> ${UNKNOWN}`,
        `5 make -> ${UNKNOWN}`,
        `6 make -> ${UNKNOWN}`,
        `7 make -> ${UNKNOWN}`,
      ],
    ],
    [
      'outside the block that binds it',
      `function f() {
  { const T = require('./tool'); }
  T.make();
}`,
      [`3 make -> ${UNKNOWN}`],
    ],
    [
      'a `require` that is the function’s own',
      `function f(require) {
  const T = require('./tool');
  T.make();
}`,
      ['2 require -> ? no-definition', `3 make -> ${UNKNOWN}`],
    ],
    [
      'a module string that is not fixed',
      `function f(x) {
  const T = require('./' + x);
  T.make();
}`,
      ['2 require -> ? no-definition', `3 make -> ${UNKNOWN}`],
    ],
    [
      'inside `with`, and beside a direct eval',
      `function f(o) {
  const T = require('./tool');
  with (o) { T.make(); }
}
function g(s) {
  var T = require('./tool');
  eval(s);
  T.make();
}`,
      [`3 make -> ${UNKNOWN}`, '7 eval -> ? receiver-unknown', `8 make -> ${UNKNOWN}`],
    ],
    [
      'a pattern with a default: the module may not have the name',
      `function f(x) {
  const { Nope = x } = require('./many');
  Nope.make();
}`,
      [`3 make -> ${UNKNOWN}`],
    ],
  ])('%s', async (_what, main, want) => {
    expect(await calls(main)).toEqual(want);
  });
});

describe('a require in a function or block is an import of the file (126)', () => {
  it('each kind of require is one import, marked late where a function holds it', async () => {
    const main = `require('./tool');
if (process.env.X) {
  const T = require('./tool');
}
function f(x) {
  const { Tool } = require('./many');
  require('./other');
  if (x) return require('./tool');
  return [() => require('./many'), require('./nowhere'), require(x)];
}`;
    expect(await importsIn({ ...LIB, 'main.js': main }, 'main.js')).toEqual([
      '1 ./tool -> tool.js',
      '3 ./tool -> tool.js',
      '6 ./many late -> many.js',
      '7 ./other late -> other.js',
      '8 ./tool late -> tool.js',
      '9 ./many late -> many.js',
      '9 ./nowhere late -> ? module-not-found',
    ]);
  });

  it('a name at the top that is written again keeps its import, its names and no mark', async () => {
    const main = `let { Tool, help } = require('./many');\nTool = null;\nlet T = require('./tool');\nT = 1;`;
    const { nodes } = await graphOf({ ...LIB, 'main.js': main });
    const made = nodes.filter((n) => n.type === 'IMPORT' && n.id.startsWith('file:main.js:'));
    expect(
      made.map(({ data }) => [data?.['source_text'], data?.['bound_names'], data?.['is_deferred']]),
    ).toEqual([
      ['./many', ['Tool', 'help'], undefined],
      ['./tool', ['T'], undefined],
    ]);
  });

  it('a file that exports a name a block or function requires gives its class to the importer', async () => {
    const files: Files = {
      ...LIB,
      'gives.js': `if (process.env.X) { const T = require('./tool'); exports.T = T; }
function g() { const T = require('./other'); exports.U = T; }
exports.help = () => require('./many');`,
    };
    const main = `const g = require('./gives');\ng.T.make();\ng.U.make();`;
    expect(await calls(main, files)).toEqual([
      '2 make -> tool.js/Tool#make',
      '3 make -> other.js/Other#make',
    ]);
  });

  it('the import is the only record of the require: no call is left, and the statements stand', async () => {
    const main = `function f() {
  const T = require('./tool');
  return T;
}`;
    const graph = await graphOf({ ...LIB, 'main.js': main });
    expect(await calls(main)).toEqual([]);
    const statements = graph.nodes
      .filter(({ type, id }) => /^file:main\.js:(?:STATEMENT|RETURN):/.test(id) && type !== 'CALL')
      .map(({ type, data }) => `${type} ${String(data?.['range'])}`);
    expect(statements.toSorted()).toEqual(['RETURN 3:2-3:11', 'STATEMENT 2:2-2:30']);
  });

  it('no name the code does not have is stored', async () => {
    const main = `function f() {
  const { Tool: T } = require('./many');
  const o = { T };
  T.make(T, o);
  return new T(T.name);
}`;
    const { nodes, edges } = await graphOf({ ...LIB, 'main.js': main });
    expect(JSON.stringify([nodes, edges])).not.toMatch(ENCODED);
    const call = nodes.find((n) => n.type === 'CALL' && n.data?.['callee_name'] === 'make');
    expect(call?.data?.['receiver_text']).toBe('T');
    const made = nodes.find((n) => n.type === 'IMPORT' && n.id.startsWith('file:main.js:'));
    expect([made?.data?.['bound_names'], made?.data?.['bound_imports']]).toEqual([['T'], ['Tool']]);
  });
});

/** A name of `requiredName`, as text or in an id. */
const ENCODED = /require(?::|%3a)(?:[\w-]|%)/i;

// `load` stands for any function: nothing is known of what it gives, so its names are the file's own.
const DECLARING = (load: string): string => `function f(a) {
  const T = ${load}('./tool');
  const many = ${load}('./many');
  const { Tool: U, help } = ${load}('./many');
  new T(() => a.b(1));
  T(function () { a.b(2); });
  help(() => { a.b(3); });
  many.help(() => { a.b(4); });
  T.onload = function () { a.b(5); };
  T.prototype.late = function () { a.b(6); return this.run(); };
  many.extra = () => a.b(7);
  many['key'] = function () { a.b(9); };
  const o = { T, help, run() { a.b(10); }, k: new T(() => a.b(11)) };
  T.x = class { m() { a.b(12); } };
  many.K = class Named { m() { a.b(13); } };
  class Sub extends many.Tool { m() { a.b(U, T, o); } }
  return () => T;
}
const top = {};
top.a.b = class { m() { const T = ${load}('./tool'); return () => T.make(); } };
exports.K = class Named { m() { const { help } = ${load}('./many'); help(() => 1); } };
const L = class extends f { static m() { return ${load}('./tool').make({ m() {} }); } };
(class { m() { const T = ${load}('./tool'); return new T(); } });
module.exports = class Main { m() { const T = ${load}('./tool'); return new T(function () {}); } };`;

const findingsOf = async (rule: string, files: Files): Promise<readonly string[]> =>
  analyze(await graphOf(files), ANALYZE_DEFAULTS)
    .findings.filter(({ ruleId }) => ruleId === rule)
    .map(({ severity, message }) => `${severity} ${message}`);
const cycleOf = (body: string): Files => ({
  'a.js': `class A {}\nmodule.exports = A;\n${body}`,
  'b.js': `const A = require('./a');\nmodule.exports = class B extends A {};`,
});
const withPackage = (main: string): Files => ({
  'package.json': '{"name":"w","private":true,"main":"main.js","dependencies":{"left-pad":"1"}}',
  'main.js': main,
});

describe('a require that stands in an expression at the top of the file is an import too (126)', () => {
  const TOOL = '1 ./tool -> tool.js';
  it.each([
    ['what the file exports', `module.exports = require('./tool');`, [TOOL]],
    ['one of its exports', `exports.T = require('./tool');`, [TOOL]],
    ['a property of them', `module.exports = { T: require('./tool') };`, [TOOL]],
    ['an argument', `use(require('./tool'));`, [TOOL]],
    ['a later assignment', `let T; T = require('./tool');`, [TOOL]],
    ['parentheses', `const T = (require('./tool'));`, [TOOL]],
    ['what new makes', `const t = new (require('./tool'))();`, [TOOL]],
    ['an array pattern', `const [a] = require('./tool');`, [TOOL]],
    ['a pattern that names nothing', `const { a: { b } } = require('./tool');`, [TOOL]],
    ['a default of a pattern', `const { a = require('./tool') } = {};`, [TOOL]],
    [
      'either of two',
      `const T = process.env.X ? require('./tool') : require('./other');`,
      [TOOL, '1 ./other -> other.js'],
    ],
    ['a module that is not there', `use(require('./gone'));`, ['1 ./gone -> ? module-not-found']],
    ['not one whose module no one can tell', `use(require(name));`, []],
    ['not one of another require', `use(loader.require('./tool'));`, []],
  ])('%s', async (_what, main, want) => {
    expect(await importsIn({ ...LIB, 'main.js': main }, 'main.js')).toEqual(want);
  });

  it.each([
    ['blank lines', '\n\n  \n'],
    ['a byte order mark', '\uFEFF\n'],
    ['a shebang and an emoji', '#!/usr/bin/env node\n\n/* \u{1F600} */ '],
  ])('a file that starts with %s', async (_what, start) => {
    const main = `${start}use(require('./tool'));\nfunction f() { const O = require('./other'); O.make(); }`;
    const files = { ...LIB, 'main.js': main };
    const rows = [...(await importsIn(files, 'main.js')), ...(await callsIn(files, 'main.js'))];
    expect(rows.map((row) => row.replace(/^\d+ /, ''))).toEqual([
      './tool -> tool.js',
      './other late -> other.js',
      'use -> ? no-definition',
      'make -> other.js/Other#make',
    ]);
  });

  it('a call on it is linked', async () => {
    const main = `require('./tool').make();
require('./many').help();
require('./many').Tool.make();
new (require('./tool'))().run();`;
    expect(await calls(main)).toEqual([
      '1 make -> tool.js/Tool#make',
      '2 help -> many.js/help',
      '3 make -> many.js/Tool#make',
      '4 run -> tool.js/Tool#run',
      "4 require('./tool') -> tool.js/Tool",
    ]);
  });

  it('a variable that it may be one value of links to nothing', async () => {
    const main = `let T; T = require('./tool'); T.make();
const U = process.env.X ? require('./tool') : require('./other'); U.make();
function f(T) { T.make(); }`;
    expect(await calls(main)).toEqual([
      '1 make -> ? receiver-unknown',
      '2 make -> ? receiver-unknown',
      '3 make -> ? receiver-unknown',
    ]);
  });

  it('a package that only such a require loads is used', async () => {
    for (const main of [`module.exports = require('left-pad');`, `require('left-pad')('w');`]) {
      expect(await findingsOf('unused-dependency', withPackage(main))).toEqual([]);
    }
  });

  it('a file that exports another is read again when either changes', async () => {
    const shim = `module.exports = require('./tool');`;
    const main = `const T = require('./shim');\nT.make();`;
    const w = await watching({ ...LIB, 'shim.js': shim, 'main.js': main });
    expect([await w.calls('main.js'), await w.imports('shim.js')]).toEqual([
      ['2 make -> tool.js/Tool#make'],
      [TOOL],
    ]);
    await w.write('shim.js', shim.replace('tool', 'other'));
    expect([await w.calls('main.js'), await w.imports('shim.js')]).toEqual([
      ['2 make -> other.js/Other#make'],
      ['1 ./other -> other.js'],
    ]);
    await w.remove('other.js');
    expect(await w.imports('shim.js')).toEqual(['1 ./other -> ? module-not-found']);
  });
});

describe('what the file declares is the same whatever its functions require (125)', () => {
  const DECLARED = /^(?:METHOD|PARAM|TYPE_DECL|MEMBER|STATEMENT|CONTROL_STRUCTURE|RETURN|SYMBOL)$/;
  const declared = async (load: string) => {
    const { nodes, edges } = await graphOf({ ...LIB, 'main.js': DECLARING(load) });
    expect(JSON.stringify([nodes, edges])).not.toMatch(ENCODED);
    return nodes
      .filter(({ type }) => DECLARED.test(type))
      .map(({ id, data }) => `${id} ${String(data?.['name'])}`)
      .toSorted();
  };

  it('its functions, classes, statements and symbols, by id and name', async () => {
    const [required, unknown] = await Promise.all([declared('require'), declared('load')]);
    expect(required).toEqual(unknown);
    expect(required.filter((text) => text.includes(':METHOD:'))).toContain(
      'file:main.js:METHOD:f.T.prototype.late late',
    );
  });

  it('a class that the file exports as an expression is linked from another file', async () => {
    const main = `const Main = require('./lib');
new Main().run();`;
    for (const body of [
      `const T = require('./tool'); return new T();`,
      `return require('./tool').make();`,
      `let t; t = require('./tool').make({}); return t;`,
    ]) {
      const lib = `module.exports = class Main { run() { ${body} } };`;
      expect(await callsIn({ ...LIB, 'lib.js': lib, 'main.js': main }, 'main.js')).toEqual([
        '2 run -> lib.js/module.exports#run',
        '2 Main -> lib.js/module.exports',
      ]);
    }
  });
});

const withOne = (body: string): Files => ({
  ...LIB,
  'one.js': `function only() {}\nmodule.exports = only;`,
  'main.js': `function f() { ${body} }\nf();`,
});

const unused = async (body: string): Promise<boolean> =>
  (await findingsOf('unused-function', withOne(body))).some((text) => text.includes('only'));

describe('the findings that read imports take a late require for what it is (126)', () => {
  it('a cycle that only a late require closes is an info finding, and one of early ones a cycle', async () => {
    expect(
      await findingsOf(
        'import-cycle',
        cycleOf(`A.b = () => { const B = require('./b'); return B; };`),
      ),
    ).toEqual(['info deferred import cycle: a.js ~> b.js -> a.js']);
    // A block at the top of the file runs while the file loads, so this is a cycle as the program starts.
    const atLoad = await findingsOf(
      'import-cycle',
      cycleOf(`{ const B = require('./b'); A.b = B; }`),
    );
    expect(atLoad).toEqual([
      expect.stringMatching(/^(?!info).*import cycle: a\.js -> b\.js -> a\.js$/),
    ]);
  });

  it('a package that only a late require loads is used', async () => {
    expect(
      await findingsOf('unused-dependency', withPackage('function f() {}\nf();')),
    ).toHaveLength(1);
    expect(
      await findingsOf(
        'unused-dependency',
        withPackage(`function f() { require('left-pad')(1); }\nf();`),
      ),
    ).toEqual([]);
  });

  it('a function that only a late require reaches is used', async () => {
    expect(await unused(`const only = require('./one'); only();`)).toBe(false);
    expect(await unused(`return require('./one');`)).toBe(false);
  });
});

describe('after an edit the links and imports are those of a fresh index (125, 126)', () => {
  const MAIN = `function f() {
  const Tool = require('./tool');
  Tool.make();
}`;
  const LINKED = ['3 make -> tool.js/Tool#make'];
  const TO_TOOL = ['2 ./tool late -> tool.js'];

  it('the required file goes, comes back, and loses the method', async () => {
    const w = await watching({ ...LIB, 'main.js': MAIN });
    expect([await w.calls('main.js'), await w.imports('main.js')]).toEqual([LINKED, TO_TOOL]);
    await w.remove('tool.js');
    expect([await w.calls('main.js'), await w.imports('main.js')]).toEqual([
      ['3 make -> ? no-definition'],
      ['2 ./tool late -> ? module-not-found'],
    ]);
    await w.write('tool.js', LIB['tool.js'] ?? '');
    expect([await w.calls('main.js'), await w.imports('main.js')]).toEqual([LINKED, TO_TOOL]);
    await w.write('tool.js', 'class Tool {}\nmodule.exports = Tool;');
    expect(await w.calls('main.js')).toEqual(['3 make -> ? no-definition']);
  });

  it('the requiring file changes', async () => {
    const w = await watching({ ...LIB, 'main.js': MAIN });
    await w.write('main.js', MAIN.replace('./tool', './other'));
    expect([await w.calls('main.js'), await w.imports('main.js')]).toEqual([
      ['3 make -> other.js/Other#make'],
      ['2 ./other late -> other.js'],
    ]);
    await w.write('main.js', `${MAIN.slice(0, -1)}  Tool = null;\n}`);
    expect(await w.calls('main.js')).toEqual(['3 make -> ? receiver-unknown']);
  });
});
