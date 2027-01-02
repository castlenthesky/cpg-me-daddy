// Issue 125, its second half: a JSDoc type in a JavaScript file says what class a receiver is of, as the same
// annotation does in TypeScript; end to end through createEngine, the memory store and ts-path. What each comment
// says is TypeScript's reading of a JavaScript file (allowJs): a comment belongs to the code right after it, the
// last `/** */` counts, `@param` is read by the parameter's name, and `/** @type {T} */ (e)` is a cast.
// A row is `<line> <callee> -> <what it is linked to>`, or `? <reason>`.
import { afterAll, describe, expect, it } from 'vitest';
import { type Files, jsWorkspaces, removeRoots } from '../test/support/js';
import { createEngine } from './engine';

afterAll(removeRoots);
const { callsIn, watching } = jsWorkspaces(createEngine);

const LIB: Files = {
  'tool.js': `class Tool { static make() {} run() {} }
module.exports = Tool;`,
  'other.js': `class Other { run() {} }
module.exports = Other;`,
  'sub.js': `const Tool = require('./tool');
class Sub extends Tool { own() {} }
module.exports = Sub;`,
  'many.js': `class Tool { run() {} }
class Box { constructor() { /** @type {Tool} */ this.tool = make(); } }
function make() {}
module.exports = { Tool, Box };`,
  'esm.mjs': `export class Tool { run() {} }
export default class Main { run() {} }`,
  'types.js': `/** @typedef {{ run: () => void }} Shape */
/** @typedef {string} Id */
module.exports = {};`,
};

const UNKNOWN = '? receiver-unknown';
const RUN = 'run -> tool.js/Tool#run';
const MANY = 'run -> many.js/Tool#run';
const head = `/** @typedef {import('./tool')} Tool */\n`;

const calls = (main: string, more: Files = {}): Promise<readonly string[]> =>
  callsIn({ ...LIB, ...more, 'main.js': main }, 'main.js');

describe("the issue's own example", () => {
  it('links all seven calls', async () => {
    const files: Files = {
      'lib/Tool.js': `class Tool {
  static make(x) { return new Tool(x); }
  constructor(x) { this.x = x; }
  run(y) { return this.x + y; }
}
module.exports = Tool;`,
      'lib/use.js': `const Top = require("./Tool");
/** @typedef {import("./Tool")} Tool */
function topStatic() { return Top.make(1); }
function topNew() { const t = new Top(1); return t.run(2); }
function lazyStatic() { const T = require("./Tool"); return T.make(3); }
function lazyNew() { const T = require("./Tool"); const t = new T(1); return t.run(4); }
/** @param {Tool} t a tool */
function jsdocParam(t) { return t.run(5); }
function jsdocCast(o) { const t = /** @type {Tool} */ (o.tool); return t.run(6); }
class Holder {
  /** @param {Tool} tool a tool */
  constructor(tool) {
    /** @type {Tool} */
    this.tool = tool;
  }
  go() { return this.tool.run(7); }
}
module.exports = { topStatic, topNew, lazyStatic, lazyNew, jsdocParam, jsdocCast, Holder };`,
    };
    const rows = await callsIn(files, 'lib/use.js');
    expect(rows.filter((row) => !row.includes(' T'))).toEqual([
      '3 make -> lib/Tool.js/Tool#make',
      '4 run -> lib/Tool.js/Tool#run',
      '5 make -> lib/Tool.js/Tool#make',
      '6 run -> lib/Tool.js/Tool#run',
      '8 run -> lib/Tool.js/Tool#run',
      '9 run -> lib/Tool.js/Tool#run',
      '16 run -> lib/Tool.js/Tool#run',
    ]);
  });
});

describe('@param gives a parameter its type', () => {
  it.each<readonly [string, string, readonly string[]]>([
    [
      'of every kind of function, by the comment before what holds it',
      `/** @param {Tool} t */
function a(t) { t.run(); }
/** @param {Tool} t */
const b = (t) => t.run();
/** @param {Tool} t */
const c = t => t.run();
/** @param {Tool} t */
exports.d = function (t) { t.run(); };
const o = {
  /** @param {Tool} t */
  e(t) { t.run(); },
  /** @param {Tool} t */
  f: (t) => t.run(),
};
class K {
  /** @param {Tool} t */
  g(t) { t.run(); }
  /** @param {Tool} t */
  static h(t) { t.run(); }
  /** @param {Tool} t */
  i = (t) => t.run();
}
/** @param {Tool} t */
async function* j(t) { t.run(); }
function k() {
  /** @param {Tool} t */
  return (t) => t.run();
}
k(/** @param {Tool} t */ (t) => t.run());
k(/** @type {Tool} */ (t), (/** @type {Tool} */ t) => t.run());
/** @param {Tool} t */
K.prototype.l = function (t) { t.run(); };
/** @param {Tool} t */
const m = exports.m = (t) => t.run();`,
      [
        `3 ${RUN}`,
        `5 ${RUN}`,
        `7 ${RUN}`,
        `9 ${RUN}`,
        `12 ${RUN}`,
        `14 ${RUN}`,
        `18 ${RUN}`,
        `20 ${RUN}`,
        `22 ${RUN}`,
        `25 ${RUN}`,
        `28 ${RUN}`,
        '30 k -> main.js/k',
        `30 ${RUN}`,
        '31 k -> main.js/k',
        `31 ${RUN}`,
        `33 ${RUN}`,
        `35 ${RUN}`,
      ],
    ],
    [
      'optional, with a default, or null too',
      `/**
 * What it does.
 *
 * @param {Tool} a first
 * @param {Tool=} b second
 * @param {Tool} [c] third
 * @param {Tool} [d=null] fourth
 * @param {?Tool} e fifth
 * @param {!Tool} f sixth
 * @param {Tool | undefined} g seventh
 * @param {(Tool|null)} h eighth
 * @arg {Tool} i ninth
 * @param j {Tool} tenth
 */
function f(a, b, c, d = null, e, f, g, h, i, j) {
  a.run(); b.run(); c.run(); d.run(); e.run();
  f.run(); g.run(); h.run(); i.run(); j.run();
}`,
      [...Array<string>(5).fill(`17 ${RUN}`), ...Array<string>(5).fill(`18 ${RUN}`)],
    ],
    [
      'a function inside sees it; so does code after the parameter is written again',
      `/** @param {Tool} t */
function f(t) {
  t = t || null;
  t.run();
  return () => t.run();
}`,
      [`5 ${RUN}`, `6 ${RUN}`],
    ],
    [
      'an object whose properties the comment names, in either way',
      `/** @param {{ tool: Tool, n?: number }} o */
function a(o) { o.tool.run(); }
/** @param {{ tool: Tool }} o */
function b({ tool }) { tool.run(); }
/**
 * @param {object} o
 * @param {Tool} o.tool
 */
function c(o) { o.tool.run(); }
/**
 * @param {Object} o
 * @param {Tool} o.tool
 */
function d({ tool: t }) { t.run(); }`,
      [`3 ${RUN}`, `5 ${RUN}`, `10 ${RUN}`, `15 ${RUN}`],
    ],
    [
      'the elements of a list',
      `/**
 * @param {Tool[]} a
 * @param {Array<Tool>} b
 * @param {Array.<Tool>} c
 * @param {Set<Tool>} d
 * @param {readonly Tool[]} e
 */
function f(a, b, c, d, e) {
  for (const t of a) t.run();
  for (const t of b) t.run();
  for (const t of c) t.run();
  for (const t of d) t.run();
  for (const t of e) t.run();
  a.push(1);
}
module.exports = f;`,
      [`10 ${RUN}`, `11 ${RUN}`, `12 ${RUN}`, `13 ${RUN}`, `14 ${RUN}`, '15 push -> ? builtin'],
    ],
  ])('%s', async (_what, main, want) => {
    expect(await calls(head + main)).toEqual(want);
  });
});

describe('@type gives a variable, a field or an expression its type', () => {
  it.each<readonly [string, string, readonly string[]]>([
    [
      'a variable',
      `/** @type {Tool} */
const a = f();
/** @type {Tool} */
let b;
/** @type {Tool | undefined} */
var c;
function f(o) {
  /** @type {Tool} */
  const { d } = o, e = o.e;
  a.run(); b.run(); c.run(); e.run();
}`,
      ['3 f -> main.js/f', `11 ${RUN}`, `11 ${RUN}`, `11 ${RUN}`, `11 run -> ${UNKNOWN}`],
    ],
    [
      'a cast, kept in a name or called on',
      `function f(o) {
  const a = /** @type {Tool} */ (o.a);
  let b = /** @type {Tool} */ (/** @type {unknown} */ (o.b));
  a.run(); b.run();
  /** @type {Tool} */ (o.c).run();
  return (/** @type {Tool} */ (o.d)).run();
}`,
      [`5 ${RUN}`, `5 ${RUN}`, `6 ${RUN}`, `7 ${RUN}`],
    ],
    [
      'a field: in the class body, in the constructor, and in a method',
      `class K {
  /** @type {Tool} */
  a = f();
  /** @type {Tool} */
  #b;
  /** @type {Tool} */
  static c;
  constructor(x) {
    /** @type {Tool} */
    this.d = x;
    /** @type {Tool | undefined} */
    this.e = undefined;
    /** @type {Tool} */
    this.f;
  }
  go() {
    this.a.run(); this.#b.run(); this.d.run(); this.e.run(); this.f.run();
    return () => this.d.run();
  }
  static go() { this.c.run(); this.d.run(); }
}
function f() {}`,
      [
        '4 f -> main.js/f',
        ...Array<string>(5).fill(`18 ${RUN}`),
        `19 ${RUN}`,
        `21 ${RUN}`,
        `21 run -> ${UNKNOWN}`,
      ],
    ],
  ])('%s', async (_what, main, want) => {
    expect(await calls(head + main)).toEqual(want);
  });
});

describe('the name of a type', () => {
  it.each<readonly [string, string, readonly string[]]>([
    [
      '@typedef of a module, of its member, and an import written in place',
      `/** @typedef {import("./many").Tool} M */
/**
 * @typedef {import("./tool")} T
 * @typedef {import('./many.js').Box} Box
 */
/** @param {M} a @param {T} b */
/**
 * @param {M} a
 * @param {T} b
 * @param {import("./tool")} c
 * @param {import('./many').Tool} d
 * @param {Box} e
 */
function f(a, b, c, d, e) {
  a.run(); b.run(); c.run(); d.run(); e.tool.run();
}`,
      [`15 ${MANY}`, `15 ${RUN}`, `15 ${RUN}`, `15 ${MANY}`, `15 ${MANY}`],
    ],
    [
      '@import: the module, a name, a renamed one, several lines, and all of it',
      `/** @import Whole from "./tool" */
/** @import { Tool as M } from "./many" */
/** @import Main, { Tool as E } from "./esm.mjs" */
/** @import * as ns from "./many" */
/**
 * @import {
 *   Box,
 *   Tool
 * } from "./many"
 */
/**
 * @param {Whole} a
 * @param {M} b
 * @param {E} c
 * @param {ns.Tool} d
 * @param {Box} e
 * @param {Tool} f
 * @param {Main} g
 */
function f(a, b, c, d, e, f, g) {
  a.run(); b.run(); c.run(); d.run();
  e.tool.run(); f.run(); g.run();
}`,
      [
        `21 ${RUN}`,
        `21 ${MANY}`,
        '21 run -> esm.mjs/Tool#run',
        `21 ${MANY}`,
        `22 ${MANY}`,
        `22 ${MANY}`,
        '22 run -> esm.mjs/Main#run',
      ],
    ],
    [
      'a class of the file, one it requires, and one a function requires',
      `const Tool = require('./tool');
class Own { run() {} }
/** @param {Own} a @returns {void} */
/**
 * @param {Own} a
 * @param {Tool} b
 */
function f(a, b) { a.run(); b.run(); }
function g() {
  const T = require('./other');
  /** @param {T} x */
  const h = (x) => x.run();
  return h;
}`,
      ['8 run -> main.js/Own#run', `8 ${RUN}`, '12 run -> other.js/Other#run'],
    ],
    [
      'a subclass: its own method and the one it inherits',
      `/** @typedef {import("./sub")} Sub */
/** @param {Sub} s */
function f(s) { s.own(); s.run(); }`,
      ['3 own -> sub.js/Sub#own', `3 ${RUN}`],
    ],
    [
      'a type of the language',
      `/**
 * @param {string} s
 * @param {Map<string, number>} m
 */
function f(s, m) { s.trim(); m.get(s); }
module.exports = f;`,
      ['5 trim -> ? builtin', '5 get -> ? builtin'],
    ],
  ])('%s', async (_what, main, want) => {
    expect(await calls(main)).toEqual(want);
  });

  it('an import of an ES module, by the name the file gives it', async () => {
    const main = `import { Tool as T } from './esm.mjs';
/** @param {T} t */
export function f(t) { t.run(); }`;
    expect(await calls(main)).toEqual(['3 run -> esm.mjs/Tool#run']);
  });
});

/** The `@typedef`s that other files read; the compiler's answers for `main.js` are in the comments there. */
const CTX = `/** @import Tool from './tool' */
/**
 * @typedef {object} Ctx
 * @property {Tool} tool the tool
 * @property {Tool=} maybe
 * @property {Tool[]} list
 * @property {{ tool: Tool }} deep
 * @property {object} far
 * @property {Tool} far.tool
 * @property {Lit} lit
 * @property {Ctx} up
 * @property {any} free
 * @property {() => Tool} make
 * @property {string} id
 */
/** @typedef {{ tool: Tool, opt?: Tool }} Lit */
/** @typedef {Tool} Alias */
/** @typedef {Alias} Twice */
/** @typedef {Ctx} CtxAlias */
/** @typedef {Tool | import('./other')} Either */
/** @template T @typedef {{ tool: T }} Gen */
function inner() {
  /** @typedef {{ tool: Tool }} Hidden */
}
class Kept { /** @typedef {{ tool: Tool }} InClass */ m() {} }
module.exports = { inner };`;

const given = (type: string, body: string): Promise<readonly string[]> =>
  calls(
    `/** @import { Ctx, Lit, Alias, Twice, CtxAlias, Either, Gen, Hidden, InClass } from './ctx' */
/** @param {${type}} c */
function f(c) {
${body}
}
module.exports = f;`,
    { 'ctx.js': CTX },
  );

describe('a @typedef of another file', () => {
  it('is an object whose properties have the types it lists', async () => {
    const body = `c.tool.run();
c.maybe?.run();
for (const t of c.list) t.run();
c.deep.tool.run();
c.far.tool.run();
c.lit.tool.run();
c.up.up.tool.run();
c.id.trim();`;
    const linked = [4, 5, 6, 7, 8, 9, 10].map((line) => `${String(line)} ${RUN}`);
    expect(await given('Ctx', body)).toEqual([...linked, '11 trim -> ? builtin']);
    expect(await given("import('./ctx').Ctx", body)).toEqual([...linked, '11 trim -> ? builtin']);
    expect(await given('CtxAlias', body)).toEqual([...linked, '11 trim -> ? builtin']);
  });

  it('read by a pattern', async () => {
    const main = `/** @param {import('./ctx').Ctx} c */
function f({ tool, far: { tool: far } }) { tool.run(); far.run(); }
/** @param {import('./ctx').Ctx} c */
function g(c) { const { tool } = c; tool.run(); }
module.exports = f;`;
    expect(await calls(main, { 'ctx.js': CTX })).toEqual([`2 ${RUN}`, `2 ${RUN}`, `4 ${RUN}`]);
  });

  it('is another name of a class', async () => {
    expect(await given('Alias', 'c.run();')).toEqual([`4 ${RUN}`]);
    expect(await given('Twice', 'c.run();')).toEqual([`4 ${RUN}`]);
    expect(await given('Lit', 'c.tool.run(); c.opt?.run();')).toEqual([`4 ${RUN}`, `4 ${RUN}`]);
  });

  it.each([
    ['a property that may be undefined', 'Ctx', 'c.maybe.run();'],
    ['a property of any type', 'Ctx', 'c.free.run();'],
    ['a property it does not list', 'Ctx', 'c.nope.run();'],
    ['what a property gives when called', 'Ctx', 'c.make.run();'],
    ['the object itself', 'Ctx', 'c.run();'],
    ['a list', 'Ctx', 'c.list.run();'],
    ['a class or another', 'Either', 'c.run();'],
    ['a type parameter', 'Gen<Tool>', 'c.tool.run();'],
    ['a name that a function holds', 'Hidden', 'c.tool.run();'],
    ['a name that a class holds', 'InClass', 'c.tool.run();'],
    ['a name that the file does not give', "import('./ctx').Missing", 'c.tool.run();'],
    ['a name of a file that is not there', "import('./gone').Ctx", 'c.tool.run();'],
    ['the whole module', "import('./ctx')", 'c.tool.run();'],
  ])('links nothing for %s', async (_, type, body) => {
    expect(await given(type, body)).toEqual([expect.stringMatching(/^4 run -> \? /)]);
  });

  it('that names itself, or two that name each other, end', async () => {
    const files = {
      'ctx.js': `/** @typedef {import('./back').A} A */
/** @typedef {Self} Self */
module.exports = {};`,
      'back.js': `/** @typedef {import('./ctx').A} A */
module.exports = {};`,
    };
    const main = `/** @param {import('./ctx').A} a @param {import('./ctx').Self} b */
function f(a, b) { a.run(); b.run(); a.x.run(); }
module.exports = f;`;
    expect(await calls(main, files)).toEqual(Array(3).fill(`2 run -> ${UNKNOWN}`));
  });

  it('a field of a class has it', async () => {
    const files = {
      'ctx.js': CTX,
      'box.js': `class Box { constructor(c) { /** @type {import('./ctx').Ctx} */ this.ctx = c; }
  go() { this.ctx.tool.run(); } }
module.exports = Box;`,
    };
    const main = `/** @param {import('./box')} b */
function f(b) { b.ctx.tool.run(); }
module.exports = f;`;
    expect(await calls(main, files)).toEqual([`2 ${RUN}`]);
    expect(await callsIn({ ...LIB, ...files }, 'box.js')).toEqual([`2 ${RUN}`]);
  });
});

describe('where a file starts', () => {
  it.each([
    ['blank lines', '\n\n  \n'],
    ['a byte order mark', '\uFEFF\n'],
    ['a shebang and an emoji', '#!/usr/bin/env node\n\n/* \u{1F600} */ '],
  ])('%s', async (_what, start) => {
    const main = `${start}/** @param {import('./tool')} t */\nfunction f(t) { t.run(); }\nmodule.exports = f;`;
    expect((await calls(main)).map((row) => row.replace(/^\d+ /, ''))).toEqual([RUN]);
  });
});

describe('a field that another file reads', () => {
  it('has no type where a test narrows it, in a file with no comment too', async () => {
    const holder = `class Holder { constructor(x) { /** @type {import('./tool')} */ this.tool = x; } }
module.exports = Holder;`;
    const main = `const Holder = require('./holder');
const Sub = require('./sub');
function f() { const h = new Holder(any); h.tool.run(); }
function g() { const h = new Holder(any); if (h.tool instanceof Sub) h.tool.run(); }
module.exports = { f, g };`;
    const rows = await calls(main, { 'holder.js': holder });
    expect(rows.filter((row) => row.includes(' run '))).toEqual([
      `3 ${RUN}`,
      `4 run -> ${UNKNOWN}`,
    ]);
  });

  const HOLDER = `/** @import Tool from "./tool" */
class Base {
  constructor(x) {
    /** @type {Tool} */
    this.tool = x;
    /** @type {Tool | undefined} */
    this.maybe = undefined;
    /** @type {Tool[]} */
    this.list = [];
  }
  load(x) { this.tool = x; this.maybe = x; }
}
class Holder extends Base {}
module.exports = Holder;`;
  it('is of the type its class declares, in the class or one it extends', async () => {
    const main = `/** @import Holder from "./holder" */
/** @param {Holder} h */
function f(h) {
  h.tool.run();
  h.maybe.run();
  h.maybe?.run();
  for (const t of h.list) t.run();
  const { tool } = h;
  tool.run();
}
class K {
  /** @param {Holder} h */
  constructor(h) {
    /** @type {Holder} */
    this.h = h;
  }
  go() { this.h.tool.run(); }
}`;
    expect(await calls(main, { 'holder.js': HOLDER })).toEqual([
      `4 ${RUN}`,
      // As in TypeScript: the code says that it may be undefined, and tests nothing.
      `5 run -> ${UNKNOWN}`,
      `6 ${RUN}`,
      `7 ${RUN}`,
      `9 ${RUN}`,
      `17 ${RUN}`,
    ]);
  });

  it('what the code is known to store comes first', async () => {
    const main = `const Sub = require('./sub');
/** @typedef {import('./tool')} Tool */
class K {
  constructor() {
    /** @type {Tool} */
    this.t = new Sub();
  }
  go() { this.t.own(); this.t.run(); }
}`;
    expect(await calls(main)).toEqual([
      '6 Sub -> sub.js/Sub',
      '8 own -> sub.js/Sub#own',
      `8 ${RUN}`,
    ]);
  });
});

/** The class whose field `tool` only its code writes, as `body` has it; line 4 reads it. */
const stored = (body: string): Promise<readonly string[]> =>
  calls(
    `/** @import Tool from './tool' */ /** @import Other from './other' */
class Box {
${body.replaceAll('\n', ' ')}
go() { this.tool.run(); } }
module.exports = Box;`,
  ).then((rows) => rows.filter((row) => row.startsWith('4 ')));

describe('a field that holds a parameter has the type of the parameter', () => {
  it.each([
    ['stored when it is made', '/** @param {Tool} tool */ constructor(tool) { this.tool = tool; }'],
    ['of another name', '/** @param {Tool} t */ constructor(t) { this.tool = t; }'],
    ['its own comment', 'constructor(/** @type {Tool} */ t) { this.tool = t; }'],
    ['with a default', '/** @param {Tool=} t */ constructor(t = new Tool()) { this.tool = t; }'],
    [
      'in an arrow function',
      '/** @param {Tool} t */ constructor(t) { (() => { this.tool = t; })(); }',
    ],
    [
      'of an arrow function in it',
      'constructor() { /** @param {Tool} t */ const set = (t) => { this.tool = t; }; }',
    ],
    [
      'nothing at first, and a parameter later',
      'constructor() { this.tool = null; }\n/** @param {Tool} t */ set(t) { this.tool = t; }',
    ],
    [
      'the same type twice',
      '/** @param {Tool} t */ constructor(t) { this.tool = t; }\n/** @param {Tool} u */ set(u) { this.tool = u; }',
    ],
    [
      'given another value first',
      '/** @param {Tool} t */ constructor(t) { t = make(); this.tool = t; }',
    ],
  ])('%s', async (_, body) => {
    expect(await stored(body)).toEqual([`4 ${RUN}`]);
  });

  it.each([
    [
      'a name of a block that hides it',
      '/** @param {Tool} t */ constructor(t) { { const t = make(); this.tool = t; } }',
    ],
    [
      'a name of a loop that hides it',
      '/** @param {Tool} t */ constructor(t) { for (const t of make()) this.tool = t; }',
    ],
    [
      'a name of a catch that hides it',
      '/** @param {Tool} t */ constructor(t) { try { make(); } catch (t) { this.tool = t; } }',
    ],
    [
      'a parameter of an arrow function that hides it',
      '/** @param {Tool} t */ constructor(t) { make((t) => { this.tool = t; }); }',
    ],
    [
      'two types',
      '/** @param {Tool} t @param {Other} o */ constructor(t, o) { this.tool = t; if (o) this.tool = o; }',
    ],
    [
      'a value of no known type beside it',
      '/** @param {Tool} t */ constructor(t) { this.tool = t; }\nset(o) { this.tool = o; }',
    ],
    ['a part of a parameter', '/** @param {Tool} t */ constructor({ t }) { this.tool = t; }'],
    ['a type parameter', '/** @template T @param {T} t */ constructor(t) { this.tool = t; }'],
    [
      'a function of its own this',
      '/** @param {Tool} t */ constructor(t) { make(function () { this.tool = t; }); }',
    ],
  ])('links nothing for %s', async (_, body) => {
    expect(await stored(body)).toEqual([`4 run -> ${UNKNOWN}`]);
  });
});

/** make.js, which gives what `code` says, and a main.js that runs what it gives. */
const made = (code: string, main: string): Files => ({
  'make.js': `${head}const Tool2 = require('./tool');\n${code}`,
  'main.js': main,
});
const returned = (code: string, main: string): Promise<readonly string[]> =>
  callsIn({ ...LIB, ...made(code, main) }, 'main.js');
const RUNS = (rows: readonly string[]): readonly string[] =>
  rows.filter((row) => / run /.test(row));

describe('@returns gives the result of a call its type, as a return annotation does', () => {
  it.each([
    ['a function', `/** @returns {Tool} */\nfunction f() { return any(); }\nmodule.exports = f;`],
    [
      '@return',
      `/** @return {Tool} a tool */\nfunction f() { return any(); }\nmodule.exports = f;`,
    ],
    ['an arrow', `/** @returns {Tool} */\nconst f = () => any();\nmodule.exports = f;`],
    ['what the file exports', `/** @returns {Tool} */\nmodule.exports = () => any();`],
    [
      'a function it exports',
      `/** @returns {Tool} */\nmodule.exports = function () { return any(); };`,
    ],
    [
      'a type that may be absent',
      `/** @returns {Tool | undefined} */\nmodule.exports = () => any();`,
    ],
    [
      'after its parameters',
      `/**\n * Makes one.\n * @param {string} name its name\n * @returns {Tool} the tool\n */\nmodule.exports = (name) => any(name);`,
    ],
  ])('%s, called from a file with no comment', async (_what, code) => {
    const main = `const f = require('./make');
function a() { f().run(); }
function b() { const t = f(); t.run(); }
function c() { const g = require('./make'); const t = g(); t.run(); }
module.exports = { a, b, c };`;
    const more = _what === 'a type that may be absent' ? main.replaceAll('.run', '?.run') : main;
    expect(RUNS(await returned(code, more))).toEqual([`2 ${RUN}`, `3 ${RUN}`, `4 ${RUN}`]);
  });

  it('a member of what the file exports', async () => {
    const code = `/** @returns {Tool} */\nexports.f = () => any();\n/** @returns {Tool} */\nexports.g = function () { return any(); };`;
    const main = `const { f } = require('./make');\nconst make = require('./make');
function a() { f().run(); make.g().run(); }\nmodule.exports = a;`;
    expect(RUNS(await returned(code, main))).toEqual([`3 ${RUN}`, `3 ${RUN}`]);
  });

  it('a method, of an object or of the class, and one it inherits', async () => {
    const code = `class Box {
  /** @returns {Tool} */
  tool() { return this.t; }
  /** @returns {Tool} */
  static of() { return any(); }
  go() { this.tool().run(); const t = this.tool(); t.run(); }
}
class Big extends Box {}
module.exports = { Box, Big };`;
    const main = `const { Box, Big } = require('./make');
/** @param {import('./make').Big} b */
function a(b) { b.tool().run(); }
function c() { new Box().tool().run(); const t = Box.of(); t.run(); }
module.exports = { a, c };`;
    const files = { ...LIB, ...made(code, main) };
    expect(RUNS(await callsIn(files, 'main.js'))).toEqual([`3 ${RUN}`, `4 ${RUN}`, `4 ${RUN}`]);
    expect(RUNS(await callsIn(files, 'make.js'))).toEqual([`8 ${RUN}`, `8 ${RUN}`]);
  });

  it('the name is read in the file that writes it', async () => {
    const main = `const Tool = require('./other');\nconst f = require('./make');
function a() { f().run(); }\nmodule.exports = [a, Tool];`;
    const code = `/** @returns {Tool} */\nmodule.exports = () => any();`;
    expect(RUNS(await returned(code, main))).toEqual([`3 ${RUN}`]);
  });

  it('what the code tells comes before the comment', async () => {
    const code = `/** @returns {Tool} */\nmodule.exports = () => any();`;
    const main = `const f = require('./make');\nconst Other = require('./other');
function a() { let t = f(); t = new Other(); t.run(); }
function b() { const t = new Other(); t.run(); }\nmodule.exports = { a, b };`;
    expect(RUNS(await returned(code, main))).toEqual([
      `3 run -> ${UNKNOWN}`,
      '4 run -> other.js/Other#run',
    ]);
  });

  it.each([
    ['no @returns', `module.exports = () => any();`],
    ['an object type', `/** @returns {{ run: () => void }} */\nmodule.exports = () => any();`],
    ['any', `/** @returns {any} */\nmodule.exports = () => any();`],
    ['*', `/** @returns {*} */\nmodule.exports = () => any();`],
    [
      'one of two classes',
      `/** @returns {Tool | import('./other')} */\nmodule.exports = () => any();`,
    ],
    ['a name of no type', `/** @returns {Nothing} */\nmodule.exports = () => any();`],
    [
      'a typedef of an object',
      `/** @returns {import('./types').Shape} */\nmodule.exports = () => any();`,
    ],
    [
      'a promise, not awaited',
      `/** @returns {Promise<Tool>} */\nmodule.exports = async () => any();`,
    ],
    ['a list', `/** @returns {Tool[]} */\nmodule.exports = () => any();`],
    ['the class itself', `/** @returns {typeof Tool2} */\nmodule.exports = () => any();`],
    ['a type parameter', `/** @template Tool @returns {Tool} */\nmodule.exports = () => any();`],
    [
      'a test of its argument',
      `/** @param {any} x @returns {x is Tool} */\nmodule.exports = (x) => any();`,
    ],
    ['words with no type', `/** @returns Tool */\nmodule.exports = () => any();`],
    [
      'a comment of other code',
      `/** @returns {Tool} */\nlet x = 1;\nmodule.exports = () => any();`,
    ],
    [
      'a name that a block of the file hides',
      `{ class Tool {} /** @returns {Tool} */ module.exports = () => any(); }`,
    ],
  ])('%s: nothing is linked', async (_what, code) => {
    const main = `const f = require('./make');\nfunction a() { f().run(); }\nmodule.exports = a;`;
    const [row, ...rest] = RUNS(await returned(code, main));
    expect([row?.includes('tool.js'), row?.includes('?'), rest]).toEqual([false, true, []]);
  });

  it('a function that a parameter or a local hides is not the one of the file', async () => {
    const code = `/** @returns {Tool} */\nfunction f() { return any(); }
function a(f) { f().run(); }
function b() { const f = any; f().run(); }
module.exports = { a, b };`;
    const files = { ...LIB, ...made(code, '') };
    expect(RUNS(await callsIn(files, 'make.js'))).toEqual([
      `5 run -> ${UNKNOWN}`,
      `6 run -> ${UNKNOWN}`,
    ]);
  });
});

describe('a type that names no one class links nothing', () => {
  it.each<readonly [string, string]>([
    ['any', 'any'],
    ['any, as `*`', '*'],
    ['unknown', 'unknown'],
    ['object', 'object'],
    ['Object', 'Object'],
    ['an object type', '{ run: () => void }'],
    ['a function type', '(x: Tool) => Tool'],
    ["a function type of JSDoc's", 'function(Tool): Tool'],
    ['a class itself', 'typeof Tool'],
    ['two classes', 'Tool | Other'],
    ['a class and a string', 'Tool | string'],
    ['both of two classes', 'Tool & Other'],
    ['a name nothing binds', 'Nope'],
    ['a typedef of an object type', 'Shape'],
    ['a typedef of a string', 'Id'],
    ['a typedef of two classes', 'Either'],
    ['a callback', 'Callback'],
    ['a module that is not there', "import('./nowhere')"],
    ['a member that is not there', "import('./many').Nope"],
    ['the object a module exports', "import('./many')"],
    ['a typedef of another file', "import('./types').Shape"],
    ['a type the file does not finish', 'Tool['],
    ['a member of a class', "Tool['run']"],
    ['a condition', 'Tool extends Other ? Tool : Other'],
  ])('%s', async (_what, type) => {
    const main = `/** @typedef {import('./tool')} Tool */
/** @typedef {import('./other')} Other */
/**
 * @typedef {object} Shape
 * @property {() => void} run
 */
/** @typedef {string} Id */
/** @typedef {Tool | Other} Either */
/** @callback Callback @param {Tool} x */
/**
 * @param {${type}} x
 */
function f(x) { x.run(); }`;
    expect(await calls(main)).toEqual([`13 run -> ${UNKNOWN}`]);
  });

  it.each<readonly [string, string, readonly string[]]>([
    [
      'a type parameter with the name of a class',
      `/**
 * @template Tool
 * @param {Tool} t
 */
function f(t) { t.run(); }
/** @template {object} Tool */
class K {
  /** @param {Tool} t */
  go(t) { t.run(); }
}`,
      [`6 run -> ${UNKNOWN}`, `10 run -> ${UNKNOWN}`],
    ],
    [
      'a name that a nearer one hides',
      `/** @param {Tool} t */
function f(t) {
  const g = (t) => t.run();
  { const t = g(); t.run(); }
  for (const t of g()) t.run();
  try {} catch (t) { t.run(); }
  return function (t = 1) { t.run(); };
}`,
      [
        `4 run -> ${UNKNOWN}`,
        '5 g -> main.js/g',
        `5 run -> ${UNKNOWN}`,
        '6 g -> main.js/g',
        `6 run -> ${UNKNOWN}`,
        `7 run -> ${UNKNOWN}`,
        `8 run -> ${UNKNOWN}`,
      ].map((row) => row.replace('main.js/g', 'main.js/f().g')),
    ],
    [
      'a class of the same name nearer to the comment',
      `function f() {
  class Tool { walk() {} }
  /** @param {Tool} t */
  return (t) => t.run();
}`,
      [`5 run -> ${UNKNOWN}`],
    ],
    [
      'a comment of other code, or that is no JSDoc comment',
      `/** @param {Tool} t */
const unrelated = 1;
function a(t) { t.run(); }
/* @param {Tool} t */
function b(t) { t.run(); }
// @param {Tool} t
function c(t) { t.run(); }
/** @param {Tool} t */
/** Says no more. */
function d(t) { t.run(); }
/** @param {Tool} other */
function e(t) { t.run(); }
/** See {@param {Tool} t}. */
function g(t) { t.run(); }
const text = '/** @param {Tool} t */';
function h(t) { t.run(); }
/** @type {Tool} */
function i(t) { t.run(); }`,
      [4, 6, 8, 11, 13, 15, 17, 19].map((line) => `${line} run -> ${UNKNOWN}`),
    ],
    [
      'a name tested for another class, or declared twice',
      `const Other = require('./other');
/** @param {Tool} t */
function f(t) { if (t instanceof Other) t.run(); }
/** @type {Tool} */
var v;
var v = f();
v.run();`,
      [`4 run -> ${UNKNOWN}`, '7 f -> main.js/f', `8 run -> ${UNKNOWN}`],
    ],
    [
      'a method the class does not have',
      `/** @param {Tool} t */
function f(t) { t.nope(); t.make(); }`,
      [`3 nope -> ${UNKNOWN}`, `3 make -> ${UNKNOWN}`],
    ],
    [
      'two typedefs of one name',
      `/** @typedef {import('./other')} Tool */
/** @param {Tool} t */
function f(t) { t.run(); }`,
      [`4 run -> ${UNKNOWN}`],
    ],
  ])('%s', async (_what, main, want) => {
    expect(await calls(head + main)).toEqual(want);
  });
});

// The same code with its types in comments, and as TypeScript writes them.
describe('a JSDoc type is read as the same TypeScript annotation', () => {
  const CLASSES = `export class Tool { a: Tool; list: Tool[]; run() {} }
export class Sub extends Tool { own() {} }
export class Gen<T> { item: T; run() {} }
export interface Shape { run(): void }
export type Alias = Tool;`;
  const IMPORTS = `import { Tool, Sub, Gen } from './classes';`;
  const BODY = `{
  x.run(); x.own(); x.a.run(); x?.a.run(); x.item.run(); x.trim(); x.push(1);
  for (const y of x) y.run();
  const z = x; z.run();
  const { a, list } = x; a.run();
  for (const y of list) y.run();
  x = null; x.run();
  if (x.ok()) x.run();
  if (x instanceof Sub) x.own();
  return () => x.run();
}`;
  const TYPES = [
    'Tool',
    'Sub',
    'Gen<Tool>',
    'Gen<string>',
    'Tool | undefined',
    'Tool | null | undefined',
    '(Tool)',
    'Tool[]',
    'readonly Tool[]',
    'Array<Tool>',
    'Set<Tool>',
    'Map<string, Tool>',
    'Promise<Tool>',
    '[Tool, Sub]',
    'Tool | Sub',
    'Tool & Sub',
    '{ a: Tool, run: () => void }',
    '{ a?: Tool }',
    '{ readonly a: Tool; list: Tool[] }',
    'string',
    'number',
    "'a' | 'b'",
    'any',
    'unknown',
    'never',
    'typeof Tool',
    'keyof Tool',
    "Tool['a']",
    '() => Tool',
    '(x: Tool, ...y: Sub[]) => void',
    'new (x: Tool) => Tool',
    'Partial<Tool>',
    'Nope',
  ];
  const inBoth = (js: string, ts: string): Promise<(readonly string[])[]> =>
    Promise.all(
      Object.entries({ 'main.js': js, 'main.ts': ts }).map(async ([name, text]) => {
        const rows = await callsIn({ 'classes.ts': CLASSES, [name]: text }, name);
        return rows.map((row) => row.replace(name, 'main'));
      }),
    );
  it.each(TYPES)('of a parameter: %s', async (type) => {
    const [inJs, inTs] = await inBoth(
      `${IMPORTS}\n/** @param {${type}} x */\nexport function f(x) ${BODY}`,
      `${IMPORTS}\n\nexport function f(x: ${type}) ${BODY}`,
    );
    expect(inJs).toEqual(inTs);
    expect(inJs).toHaveLength(16);
  });

  const USES = `
class Box extends Maker {
  go() { this.make().run(); const x = this.make(); x.a.run(); super.make().run(); }
}
export async function g(h = make) {
  make().run(); make().own(); make().a.run(); make()?.run(); make().item.run(); make().trim(); make().push(1);
  const x = make(); x.run(); x.a.run(); x.run().run();
  let y = make(); y.run();
  let z = make(); z = null; z.run();
  const { a } = make(); a.run();
  for (const e of make()) e.run();
  const w = await make(); w.run(); (await make()).run();
  if (x instanceof Sub) x.own();
  new Maker().make().run(); arrow().run(); h().run();
}`;
  it.each(TYPES)('of what a function returns: %s', async (type) => {
    const js = `${IMPORTS}
/** @returns {${type}} */
function make() { return any(); }
/** @returns {${type}} */
const arrow = () => any();
class Maker {
  /** @returns {${type}} */
  make() { return any(); }
}`;
    const ts = `${IMPORTS}

function make(): ${type} { return any(); }

const arrow = (): ${type} => any();
class Maker {

  make(): ${type} { return any(); }
}`;
    const [inJs, inTs] = await inBoth(js + USES, ts + USES);
    expect(inJs).toEqual(inTs);
    expect(inJs?.length).toBeGreaterThan(40);
  });
});

describe('after an edit the links are those of a fresh index', () => {
  const MAIN = `/** @typedef {import('./tool')} Tool */
/** @import Holder from './holder' */
/**
 * @param {Tool} t
 * @param {Holder} h
 */
function f(t, h) {
  t.run();
  h.tool.run();
}`;
  const HOLDER = `/** @import Tool from './tool' */
class Holder {
  constructor(x) {
    /** @type {Tool} */
    this.tool = x;
  }
}
module.exports = Holder;`;
  const LINKED = [`8 ${RUN}`, `9 ${RUN}`];
  const NEITHER = [`8 run -> ${UNKNOWN}`, `9 run -> ${UNKNOWN}`];

  it('the file of the class goes, comes back, and loses the method', async () => {
    const w = await watching({ ...LIB, 'holder.js': HOLDER, 'main.js': MAIN });
    expect(await w.calls('main.js')).toEqual(LINKED);
    await w.remove('tool.js');
    expect(await w.calls('main.js')).toEqual(NEITHER);
    await w.write('tool.js', LIB['tool.js'] ?? '');
    expect(await w.calls('main.js')).toEqual(LINKED);
    await w.write('tool.js', 'class Tool {}\nmodule.exports = Tool;');
    expect(await w.calls('main.js')).toEqual(NEITHER);
  });

  it('the type of the field, or of the parameter, changes', async () => {
    const w = await watching({ ...LIB, 'holder.js': HOLDER, 'main.js': MAIN });
    await w.write('holder.js', HOLDER.replace("from './tool'", "from './other'"));
    expect(await w.calls('main.js')).toEqual([`8 ${RUN}`, '9 run -> other.js/Other#run']);
    await w.write('holder.js', HOLDER.replace('/** @type {Tool} */', ''));
    expect(await w.calls('main.js')).toEqual([`8 ${RUN}`, `9 run -> ${UNKNOWN}`]);
    await w.write('main.js', MAIN.replace("import('./tool')", "import('./many').Tool"));
    expect(await w.calls('main.js')).toEqual([`8 ${MANY}`, `9 run -> ${UNKNOWN}`]);
  });

  it('what a function of another file returns changes, goes, and comes back', async () => {
    const code = `/** @returns {Tool} */\nmodule.exports = () => any();`;
    const main = `const f = require('./make');\nfunction a() { f().run(); }\nmodule.exports = a;`;
    const files = made(code, main);
    const make = files['make.js'] ?? '';
    const w = await watching({ ...LIB, ...files });
    const runs = async (): Promise<readonly string[]> => RUNS(await w.calls('main.js'));
    expect(await runs()).toEqual([`2 ${RUN}`]);
    await w.write('make.js', make.replace("import('./tool')", "import('./other')"));
    expect(await runs()).toEqual(['2 run -> other.js/Other#run']);
    await w.write('make.js', make.replace('@returns', '@nothing'));
    expect(await runs()).toEqual([`2 run -> ${UNKNOWN}`]);
    await w.write('make.js', make);
    expect(await runs()).toEqual([`2 ${RUN}`]);
    await w.remove('make.js');
    expect(await runs()).toEqual([`2 run -> ${UNKNOWN}`]);
  });

  it('a @typedef of another file changes, goes, and comes back', async () => {
    const main = `/** @param {import('./ctx').Ctx} c @param {import('./ctx').Alias} a */
function f(c, a) { c.tool.run(); a.run(); }
module.exports = f;`;
    const w = await watching({ ...LIB, 'ctx.js': CTX, 'main.js': main });
    const linked = [`2 ${RUN}`, `2 ${RUN}`];
    const neither = Array(2).fill(`2 run -> ${UNKNOWN}`);
    expect(await w.calls('main.js')).toEqual(linked);
    await w.write('ctx.js', CTX.replace("from './tool'", "from './other'"));
    expect(await w.calls('main.js')).toEqual(Array(2).fill('2 run -> other.js/Other#run'));
    await w.write('ctx.js', CTX.replaceAll('@typedef', '@nothing'));
    expect(await w.calls('main.js')).toEqual(neither);
    await w.write('ctx.js', CTX);
    expect(await w.calls('main.js')).toEqual(linked);
    await w.remove('ctx.js');
    expect(await w.calls('main.js')).toEqual(neither);
    await w.write('ctx.js', CTX);
    expect(await w.calls('main.js')).toEqual(linked);
  });
});
