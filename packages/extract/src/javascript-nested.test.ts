// JavaScript walks nested function bodies and inline functions as TypeScript does (BMO-248 part 2,
// controller decisions 444 and 449a-e, reversing A3 "JavaScript is out of scope" for decisions 399,
// 415, 416 and 417), through the Extractor on real wasm parse trees.
//
// The oracle is the TS/JS twin (decision 449a): each source below is valid TypeScript and
// JavaScript (no types), extracted as twin.ts (twin.tsx for JSX) and as twin.js (twin.jsx). The
// JavaScript graph must equal TypeScript's for the same source: every node with its properties, range
// and name range, body_hash included (decision 398: JavaScript and TypeScript copies share a hash),
// every edge, every SYMBOL and every ref site. The statement tier is compared since loop 13 decision 589
// (JavaScript has TypeScript's reader), with one twin that holds every kind of statement.
// Masked on the TypeScript side only (so a JavaScript row that carries one still differs), because
// JavaScript does not have them for reasons that are not about nested bodies:
// - the TypeScript-only ref-site hints: the receiver keys typescript-receivers.ts writes
//   (receiverType, receiverBuiltin, receiverPath, receiverCall, receiverCallClosed,
//   receiverMemberTested). A JavaScript site has what it says of them in `jsdocReceiver` (issue 125), which is
//   left out of its row. thisMethod and thisMethodOpen are compared
//   since BMO-174 (decision 496a); no twin's class has an `extends`, where class-this.ts writes a
//   receiverType in JavaScript, and no twin calls a method on a `new X()` (BMO-268, decision 520);
// - a SYMBOL's `language`, `typescript` on that side (the JavaScript side must say `javascript`);
// - body_hash, as "present", on a METHOD whose body holds a function with a parameter (each twin's
//   `hashMasked`, by hand): body-hash.ts serialises each node by its type, and the typescript
//   grammar wraps a parameter in required_parameter where the javascript grammar has the bare
//   identifier, so those two hashes differ on master too (not this unit's). Every nested and inline
//   METHOD's own hash is compared.
// `await (expr).m()`, which the javascript grammar misreads as a call of `await` (BMO-255), has a twin of
// its own since sprint 13R, and so have class expressions (loop 13 decision 591).
//
// Each twin also pins its sorted METHOD ids, written by hand from decisions 399 (nested
// declarations at any depth, transparent through blocks and inline functions), 415 (object members
// named by key under the anchor: the declarator, else the call's callee as `name()`, else
// `default`), 416 (`<callee>()`, a named function expression's own name, `$iife`; T' inside a
// function, a scope at module level), 417 (`$return`, a class field `C.<field>`, a JSX attribute,
// an assigned path's last segment) and the I7 ordinal rule (a repeat takes `:1`, and repeats share
// one CALL counter), so a JavaScript graph equally wrong as TypeScript's cannot pass. Ranges are
// 1-based lines and 0-based UTF-16 columns (formatRange).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
import { elementDigest } from './digest';
import { createExtractor } from './extractor';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());

/** Parses `source` at `path` (its extension picks the grammar) and extracts it (throws if not `ok`). */
async function extract(source: string, path: string): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** Strips `file:<path>:` from a file-owned id; leaves SYMBOL fqns and `$root` unchanged. */
const bare = (file: ExtractedFile, id: string): string =>
  id.startsWith(`file:${file.path}:`) ? id.slice(`file:${file.path}:`.length) : id;

const ids = (file: ExtractedFile, label: string): string[] =>
  file.nodes
    .filter((n) => n.label === label)
    .map((n) => bare(file, n.id))
    .toSorted();

/** Every node id, unstripped, sorted. */
const idsOf = (file: ExtractedFile): string[] => file.nodes.map((n) => n.id).toSorted();

/** Sorted `"<CALL id> <callee_name> -> <IN_SCOPE target>"` for every CALL node. */
function callScopes(file: ExtractedFile): string[] {
  return file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const scopes = file.edges.filter((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      if (scopes.length !== 1) throw new Error(`${n.id}: ${String(scopes.length)} IN_SCOPE edges`);
      return `${bare(file, n.id)} ${String(n.properties.callee_name)} -> ${bare(file, scopes[0]?.to.key ?? '')}`;
    })
    .toSorted();
}

/** Each REACHING_DEF as `<source> -> <CALL> variable=<name>`, sorted. */
const reaching = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'REACHING_DEF')
    .map(
      (e) =>
        `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} variable=${String(e.properties['variable'])}`,
    )
    .toSorted();

/** Sorted `"<site id> <name parts> [boundLocally]"` for every call ref site. */
const callSites = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call')
    .map(
      (s) =>
        `${bare(file, s.id)} ${s.nameParts.join('.')}${s.boundLocally === true ? ' boundLocally' : ''}`,
    )
    .toSorted();

const TS_ONLY_SITE_KEYS: ReadonlySet<string> = new Set([
  'receiverType',
  'receiverBuiltin',
  'receiverPath',
  'receiverCall',
  'receiverCallClosed',
  'receiverMemberTested',
]);

/** JSON.stringify replacer: every plain object's keys in sorted order. */
const sortKeys = (_key: string, value: unknown): unknown =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b)))
    : value;

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * The twin comparison's view of a file: one sorted row per node, per edge, per SYMBOL and per ref
 * site, with the file's path written `PATH`. On the TypeScript side
 * only, a ref site loses its TypeScript-only keys and a SYMBOL's `typescript` language reads
 * `javascript`; on both sides a METHOD in `hashMasked` has its body_hash written `present` when it
 * is 64 hex digits.
 */
function twinView(file: ExtractedFile, side: 'ts' | 'js', hashMasked: readonly string[]): string[] {
  const rows: string[] = [];
  for (const n of file.nodes) {
    const hash = n.properties.body_hash;
    const masked =
      n.label === 'METHOD' &&
      hashMasked.includes(bare(file, n.id).slice('METHOD:'.length)) &&
      typeof hash === 'string' &&
      HEX64.test(hash);
    const properties = masked ? { ...n.properties, body_hash: 'present' } : n.properties;
    rows.push(`N ${JSON.stringify({ ...n, properties }, sortKeys)}`);
  }
  for (const e of file.edges) {
    rows.push(`E ${JSON.stringify(e, sortKeys)}`);
  }
  for (const symbol of file.symbols) {
    const language =
      side === 'ts' && symbol.language === 'typescript' ? 'javascript' : symbol.language;
    rows.push(`S ${JSON.stringify({ ...symbol, language }, sortKeys)}`);
  }
  for (const site of file.refSites) {
    const kept = Object.entries(site).filter(([key]) =>
      side === 'js' ? key !== 'jsdocReceiver' : !TS_ONLY_SITE_KEYS.has(key),
    );
    rows.push(`R ${JSON.stringify(Object.fromEntries(kept), sortKeys)}`);
  }
  return rows.map((row) => row.replaceAll(file.path, 'PATH')).toSorted();
}

interface Twin {
  readonly name: string;
  /** The TypeScript twin's path (twin.ts, or twin.tsx for JSX) and the JavaScript twin's. */
  readonly ts: string;
  readonly js: string;
  readonly source: string;
  /** The JavaScript twin's sorted METHOD ids, by hand from the rules. */
  readonly methods: readonly string[];
  /** The METHODs (bare id less `METHOD:`) whose body holds a function with a parameter. */
  readonly hashMasked: readonly string[];
}

const NESTED = `function outer(a) {
  function inner(b) {
    deep(b);
  }
  if (a) {
    function inBlock() {
      blockCall();
    }
  }
  try {
    inner(a);
  } catch (err) {
    function inCatch() {
      caught(err);
    }
    inCatch();
  }
  const arrow = (c) => arrowCall(c);
  return arrow;
}
`;

const DEPTH = `function l1() {
  class Local {
    h = () => a();
    constructor(v) {
      init(v);
    }
    m() {
      localM();
    }
  }
  function l2() {
    function l3() {
      const l4 = () => {
        deepest();
      };
      l4();
    }
    switch (l3) {
      case 1: {
        l3();
      }
    }
  }
  l2();
  return new Local(1);
}
`;

const IIFE = `(function (window, undefined) {
  function helper(x) {
    use(x);
  }
  helper(window);
})(window);
(function () {
  second();
})();
(() => {
  third();
})();
`;

const CALLBACKS = `function setup(app, items) {
  app.get('/', function (req, res) {
    res.send(req.body);
  });
  items.map((x) => transform(x));
  items.map((x) => again(x));
  items.forEach(function each(y) {
    each(y);
  });
  new Promise((resolve) => resolve(load()));
  app.then((r) => r.json()).catch(() => fail());
}
items.map((x) => top(x));
`;

const MEMBERS = `const task = {
  run() {
    go();
  },
  stop: () => halt(),
  get size() {
    return measure();
  },
  nested: {
    deep: function () {
      deeper();
    },
  },
};
function make() {
  return {
    start(a) {
      begin(a);
    },
  };
}
export default {
  setup() {
    boot();
  },
};
`;

const RETURNED_ASSIGNED = `function mk(x) {
  return function (y) {
    combine(x, y);
  };
}
const curry = (a) => (b) => add(a, b);
function wire(el) {
  el.onclick = function (e) {
    handle(e);
  };
  this.cb = () => called();
}
page.onload = function () {
  boot();
};
module.exports.go = function () {
  going();
};
module.exports = {
  start() {
    go();
  },
  stop: () => halt(),
};
`;

const FIELDS = `class Widget {
  handler = () => {
    this.render();
  };
  static make = function (opts) {
    build(opts);
  };
  config = { onLoad() { loaded(); } };
  #priv = (v) => hidden(v);
  wrapped = make(() => inCall());
  scan = () => xs.map((x) => g(x));
  @dec(() => decArg()) decorated = () => decBody();
  ['comp'] = () => computed();
  'str' = () => strField();
  arr = [() => arrEl()];
  plain = 1;
  render() {
    const f = () => this.paint();
    f();
  }
  paint() {}
}
`;

const PARAMS = `function p(a, b = 1, ...rest) {
  const f = (x, y = dflt(), ...zs) => use(x, y, zs);
  const g = function ({ k }, [m], n = k) {
    use(n, m);
  };
  const h = (z) => z();
  rest.map((v = inner()) => v);
  rest.forEach(({ k = pick() }, ...more) => k);
  return [f, g, h];
}
`;

const JSX = `export function Item({ name }) {
  return <li onClick={() => route(name)}>{name}</li>;
}
export default function List(props) {
  return <ul>{props.items.map((item) => <Item name={item} />)}</ul>;
}
const Btn = () => <button onClick={function () { press(); }} onHover={() => hover()} />;
`;

const THIS_GENERATORS = `class C {
  m() {
    function inner() {
      this.n();
    }
    const arrow = () => this.n();
    [1].forEach(function () {
      this.n();
    });
    inner();
    arrow();
  }
  n() {}
}
async function* gen() {
  const a = async () => await fetchIt();
  function* inner() {
    yield produce();
  }
  for await (const x of inner()) consume(x, a);
}
`;

const DEFAULT_FACTORY = `export default function (root, options) {
  function initialize(opts) {
    setup(opts);
    return start();
  }
  function setup(o) {
    configure(o);
  }
  const api = {
    initialize,
    sync: () => sync(),
  };
  doc.addEventListener('keydown', (event) => onKey(event));
  return api;
}
`;

const REPEATS = `function f(list) {
  list.map(() => one());
  list.map(() => two());
  function dup() {
    d1();
  }
  if (list) {
    function dup() {
      d2();
    }
  }
}
`;

const SHADOW = `import { x } from './h.js';
function helper() {}
function outer() {
  function helper() {
    helper();
    other();
  }
  helper();
  [1].map((x) => x());
}
`;

/** Every kind of statement, each branch, jump and loop form, and code no path reaches. */
const STATEMENTS = `function flow(a, xs, o) {
  start: for (let i = init(); i < a; i++) {
    if (a) continue start;
    else if (b()) break start;
    else {
      c();
    }
  }
  for (const k in keys(o)) use(k);
  for (const x of xs) {
    while (x) {
      step(x);
      break;
    }
  }
  do {
    a = next(a);
  } while (a);
  switch (kind(a)) {
    case one():
      first();
      break;
    case 2:
    default:
      other();
  }
  try {
    risky();
  } catch {
    recover();
  } finally {
    done();
  }
  {
    let z = 1;
    z = deep(z);
  }
  class Local extends base() {
    [name()]() {}
    m() {
      inner();
    }
  }
  debugger;
  if (!a) throw new Error('x');
  const f = (v) => v;
  if (true) return f(a) ? yes() : no();
  dead();
}
async function* more(xs) {
  for await (const x of xs) yield await one(x);
  await two();
}
`;

/** Each form after `await` that the javascript grammar misreads, and each place one can stand. */
const AWAITS = `import { g, h, use } from './g';
export async function shapes(x, y) {
  await (x).y();
  await (x).y;
  await (x)[y];
  await (x)();
  await (x)?.z();
  await (x)\`t\`;
  await (x)
    (y);
  await /* why */ (/* a */ x /* b */).k();
  await // why
    (x).k();
  await (x, /* c */ y, g()).k();
  await \`a\${g(x)}\`.y();
  await [x].y();
  await /* d */ [g(x), /* e */ h(y)].z();
  await [x[0]].z();
  await ((x)).k();
  await (await (x).y()).z();
  await (x).y().z[0]\`t\`?.w();
  await (g(await (h()).i())).k(await (y()).m());
  await (x)(y)(g);
  (await (x).y()).z();
  await (x)++;
}
export async function places(x, y) {
  const r = await (g()).b();
  const { a } = await (x).b;
  if (await (x).y()) use(r, a);
  for (const i of await (x).all()) use(i);
  for await (const i of await (x).all()) use(i);
  use(await (x).y(), \`\${await (y).z()}\`);
  const k = { p: await (x).b(), [await (x).c()]: 1 };
  try {
    await (x).y();
  } finally {
    await (y).z();
  }
  return (await (x).y(() => { use(k); })) || !(await (y).z());
}
export async function run(x) {
  await (async () => { await (x).y(); })();
  await (function named() { use(x); })();
  await ({ m() { g(); } }).m();
  await (use(() => { g(); })).k();
  await (() => { g(); }).call(x);
}
export const o = { async m(x) { await (x).y(); }, f: async (x) => await (x).y() };
export class K {
  async m(x) { await (x).y(); }
  static async *n(x) { yield await (x).y(); }
}
await (g()).top();
`;

/** Class expressions in functions, in every place one can stand, with every kind of member. */
const CLASSES = `import { a, b, g, use } from './g';
export const Mix = (S) => class extends S {
  constructor() { super(); g(); }
  m() { a.each(b); a.on(() => { g(); }); }
  get p() { return g(); }
  static s() { return g(); }
  #q() { g(); }
  async *n() { await g(); }
  h = () => { use(() => { g(); }); };
  static f = function () { g(); };
};
export function make(S) {
  if (S) return class Named extends S { m() { new Named(); } };
  const Given = class { m() { g(); } };
  const own = class Own { m() { g(); } };
  use(class { m() { g(); } }, { Pair: class { m() { g(); } } });
  class Local { h = () => { g(); }; static Inner = class { m() { g(); } }; }
  return S ? class { m() { g(); } } : (class { m() { g(); } });
}
export const curried = (x) => (S) => class extends S { m() { x(); } };
`;

const TWINS: readonly Twin[] = [
  {
    name: '`await` of parentheses, an array or a template with something after it (BMO-255)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: AWAITS,
    methods: [
      'K.m',
      'K.n',
      'o.f',
      'o.m',
      'places',
      'places.y()',
      'run',
      'run.$iife',
      'run.m',
      'run.named',
      'run.use()',
      'shapes',
    ],
    hashMasked: [],
  },
  {
    name: 'class expressions in functions, and the functions their fields hold',
    ts: 'twin.ts',
    js: 'twin.js',
    source: CLASSES,
    methods: [
      'Mix',
      'Mix.$class.#q',
      'Mix.$class.constructor',
      'Mix.$class.f',
      'Mix.$class.h',
      'Mix.$class.m',
      'Mix.$class.m.on()',
      'Mix.$class.n',
      'Mix.$class.p',
      'Mix.$class.s',
      'Mix.$class.use()',
      'curried',
      'curried.$class.m',
      'curried.$return',
      'make',
      'make.$class.m',
      'make.$class.m:1',
      'make.$class.m:2',
      'make.Given.m',
      'make.Local.Inner.m',
      'make.Local.h',
      'make.Named.m',
      'make.Own.m',
      'make.Pair.m',
    ],
    hashMasked: ['Mix', 'curried', 'curried.$return', 'make'],
  },
  {
    name: 'nested declarations in a body, a block and a catch, and a function-valued const (399)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: NESTED,
    methods: ['outer', 'outer.arrow', 'outer.inBlock', 'outer.inCatch', 'outer.inner'],
    hashMasked: ['outer'],
  },
  {
    name: 'depth four, a switch, and a local class with a function in a field',
    ts: 'twin.ts',
    js: 'twin.js',
    source: DEPTH,
    methods: [
      'l1',
      'l1.Local.constructor',
      'l1.Local.h',
      'l1.Local.m',
      'l1.l2',
      'l1.l2.l3',
      'l1.l2.l3.l4',
    ],
    hashMasked: ['l1'],
  },
  {
    name: 'module-level IIFEs with a declaration inside, and their ordinals (416, I7)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: IIFE,
    methods: ['$iife', '$iife.helper', '$iife:1', '$iife:2'],
    hashMasked: ['$iife'],
  },
  {
    name: 'callbacks, a named function expression, `new` and a chain (416)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: CALLBACKS,
    methods: [
      'map()',
      'setup',
      'setup.Promise()',
      'setup.catch()',
      'setup.forEach().each',
      'setup.get()',
      'setup.map()',
      'setup.map():1',
      'setup.then()',
    ],
    hashMasked: ['setup'],
  },
  {
    name: 'object members, an accessor, a nested object, a returned object and a default object (415)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: MEMBERS,
    methods: [
      'default.setup',
      'make',
      'make.start',
      'task.nested.deep',
      'task.run',
      'task.size',
      'task.stop',
    ],
    hashMasked: ['make'],
  },
  {
    name: 'returned, curried and assigned functions, and CommonJS object members (415, 417)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: RETURNED_ASSIGNED,
    methods: [
      'curry',
      'curry.$return',
      'mk',
      'mk.$return',
      'module.exports.go',
      'page.onload',
      'start',
      'stop',
      'wire',
      'wire.el.onclick',
      'wire.this.cb',
    ],
    hashMasked: ['curry', 'mk', 'wire'],
  },
  {
    name: 'class fields, one holding a callback: field_definition reads as public_field_definition (417)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: FIELDS,
    methods: [
      'Widget.#priv',
      'Widget.config.onLoad',
      'Widget.decorated',
      'Widget.handler',
      'Widget.make',
      'Widget.paint',
      'Widget.render',
      'Widget.render.f',
      'Widget.scan',
      'Widget.scan.map()',
      'Widget.wrapped.make()',
    ],
    hashMasked: ['Widget.scan'],
  },
  {
    name: 'bare, default, rest and pattern parameters, declared and inline (415)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: PARAMS,
    methods: ['p', 'p.f', 'p.forEach()', 'p.g', 'p.h', 'p.map()'],
    hashMasked: ['p'],
  },
  {
    name: 'JSX attribute functions in .jsx as in .tsx (417)',
    ts: 'twin.tsx',
    js: 'twin.jsx',
    source: JSX,
    methods: ['Btn', 'Btn.onClick', 'Btn.onHover', 'Item', 'Item.onClick', 'List', 'List.map()'],
    hashMasked: ['List'],
  },
  {
    name: 'JSX attribute functions in a plain .js file as in .tsx (417)',
    ts: 'twin.tsx',
    js: 'twin.js',
    source: JSX,
    methods: ['Btn', 'Btn.onClick', 'Btn.onHover', 'Item', 'Item.onClick', 'List', 'List.map()'],
    hashMasked: ['List'],
  },
  {
    name: '`this` forms, async arrows and generators (399, 416)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: THIS_GENERATORS,
    methods: ['C.m', 'C.m.arrow', 'C.m.forEach()', 'C.m.inner', 'C.n', 'gen', 'gen.a', 'gen.inner'],
    hashMasked: [],
  },
  {
    name: 'an anonymous default factory (415, 416, BMO-248 part 1)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: DEFAULT_FACTORY,
    methods: [
      'default',
      'default.addEventListener()',
      'default.api.sync',
      'default.initialize',
      'default.setup',
    ],
    hashMasked: ['default'],
  },
  {
    name: 'a repeated nested name and a repeated callback (I7)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: REPEATS,
    methods: ['f', 'f.dup', 'f.dup:1', 'f.map()', 'f.map():1'],
    hashMasked: [],
  },
  {
    name: 'a nested function shadowing a module-level one, a callback parameter an import (449e)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: SHADOW,
    methods: ['helper', 'outer', 'outer.helper', 'outer.map()'],
    hashMasked: ['outer'],
  },
  {
    name: 'every kind of statement (loop 13 decision 589)',
    ts: 'twin.ts',
    js: 'twin.js',
    source: STATEMENTS,
    methods: ['flow', 'flow.Local.m', 'flow.f', 'more'],
    hashMasked: ['flow'],
  },
];

describe('JavaScript nested bodies: the TS/JS twin oracle (decisions 444 and 449a)', () => {
  it.each(TWINS)('$name', async (twin) => {
    const ts = await extract(twin.source, twin.ts);
    const js = await extract(twin.source, twin.js);
    expect(ids(js, 'METHOD')).toEqual(twin.methods.map((m) => `METHOD:${m}`));
    expect(twinView(js, 'js', twin.hashMasked)).toEqual(twinView(ts, 'ts', twin.hashMasked));
  });
});

describe('JavaScript nested bodies: identity and the rules the twins pin (decisions 444, 449)', () => {
  // C-EXTRACT identity: ids are a function of the source alone (I3, determinism) and node ids are
  // unique within the file (I7), over every JavaScript twin; the METHOD total is the pins' (136), so
  // the run is not vacuous.
  it('each JavaScript twin extracts twice to identical elements and digest, and no node id repeats (I3, I7)', async () => {
    const problems: string[] = [];
    let methods = 0;
    for (const twin of TWINS) {
      const a = await extract(twin.source, twin.js);
      const b = await extract(twin.source, twin.js);
      methods += ids(a, 'METHOD').length;
      const first = JSON.stringify([a.nodes, a.symbols, a.edges, a.refSites, elementDigest(a)]);
      const second = JSON.stringify([b.nodes, b.symbols, b.edges, b.refSites, elementDigest(b)]);
      if (first !== second) problems.push(`${twin.name}: the second extraction differs`);
      const seen = new Set<string>();
      for (const n of a.nodes) {
        if (seen.has(n.id)) problems.push(`${twin.name}: ${n.id} twice`);
        seen.add(n.id);
      }
    }
    expect([problems, methods]).toEqual([[], 136]);
  });

  // I6: every node id is `file:<path>:...`, and an edit to another construct moves no id: a function
  // put before outer adds its own METHOD, PARAM and CALL, and its tier's one statement and METHOD_RETURN
  // (loop 13 decision 589), and keeps every id outer's tree had.
  it('I6: a nested id starts with its path and is stable across an edit to another function', async () => {
    const before = await extract(NESTED, 'twin.js');
    const after = await extract(`function first(q) {\n  pre(q);\n}\n${NESTED}`, 'twin.js');
    expect(idsOf(after).filter((id) => !id.startsWith('file:twin.js:'))).toEqual([]);
    expect([
      idsOf(before).filter((id) => !idsOf(after).includes(id)),
      idsOf(after).filter((id) => !idsOf(before).includes(id)),
    ]).toEqual([
      [],
      [
        'file:twin.js:CALL:first:0',
        'file:twin.js:METHOD:first',
        'file:twin.js:METHOD_RETURN:first',
        'file:twin.js:PARAM:first.q',
        'file:twin.js:STATEMENT:first:0',
      ],
    ]);
    expect(ids(before, 'METHOD')).toContain('METHOD:outer.inCatch');
  });

  // I7: repeats share one CALL counter per label: f.dup's call is f.dup:0 and f.dup:1's is f.dup:1.
  it('I7: a repeated nested function and a repeated callback take ordinals, and their CALLs share a counter', async () => {
    const file = await extract(REPEATS, 'twin.js');
    expect(callScopes(file)).toEqual([
      'CALL:f.dup:0 d1 -> METHOD:f.dup',
      'CALL:f.dup:1 d2 -> METHOD:f.dup:1',
      'CALL:f.map():0 one -> METHOD:f.map()',
      'CALL:f.map():1 two -> METHOD:f.map():1',
      'CALL:f:0 map -> METHOD:f',
      'CALL:f:1 map -> METHOD:f',
    ]);
  });

  // Loop 13 decision 622, amending decision 415: a default is a call of the function whose parameter it is, the
  // const f (`dflt()`) and the callbacks (`inner()`, and `pick()` inside an object pattern) alike. The
  // forEach callback's pattern is no PARAM but counts in params_count (BMO-247); its rest parameter is
  // PARAM `more`, ordinal 1.
  it("a callback's defaults and a const's are its own calls, before its body's", async () => {
    const file = await extract(PARAMS, 'twin.js');
    const forEach = file.nodes.find((n) => bare(file, n.id) === 'METHOD:p.forEach()');
    expect([
      forEach?.properties.params_count,
      ids(file, 'PARAM').filter((id) => id.startsWith('PARAM:p.forEach()')),
    ]).toEqual([2, ['PARAM:p.forEach().more']]);
    expect(callScopes(file)).toEqual([
      'CALL:p.f:0 dflt -> METHOD:p.f',
      'CALL:p.f:1 use -> METHOD:p.f',
      'CALL:p.forEach():0 pick -> METHOD:p.forEach()',
      'CALL:p.g:0 use -> METHOD:p.g',
      'CALL:p.h:0 z -> METHOD:p.h',
      'CALL:p.map():0 inner -> METHOD:p.map()',
      'CALL:p:0 map -> METHOD:p',
      'CALL:p:1 forEach -> METHOD:p',
    ]);
  });

  // Decision 417 through field_definition: a field's decorator and a non-function initializer stay
  // `$root`'s calls, as does a function under a computed or string key or in an array element
  // (TypeScript's answer for the same source); every other field function is its own METHOD.
  it("a class field's decorator, initializer and unnamed functions stay `$root`'s calls", async () => {
    const file = await extract(FIELDS, 'twin.js');
    expect(callScopes(file).filter((row) => row.endsWith('-> MODULE:$root'))).toEqual([
      'CALL:$root:0 make -> MODULE:$root',
      'CALL:$root:1 dec -> MODULE:$root',
      'CALL:$root:2 decArg -> MODULE:$root',
      'CALL:$root:3 computed -> MODULE:$root',
      'CALL:$root:4 strField -> MODULE:$root',
      'CALL:$root:5 arrEl -> MODULE:$root',
    ]);
  });

  // Rule 449e at the extract level: the nested helper binds `helper` in outer's scope, so outer's
  // call and the recursive call inside it are boundLocally (no module-level answer, C-RESOLVE rule
  // 4); `other()` inside it is free; the callback's parameter x shadows the import x.
  it('a shadowing nested function and a shadowing callback parameter make their calls boundLocally', async () => {
    const file = await extract(SHADOW, 'twin.js');
    expect(callSites(file)).toEqual([
      'CALL:outer.helper:0 helper boundLocally',
      'CALL:outer.helper:1 other',
      'CALL:outer.map():0 x boundLocally',
      'CALL:outer:0 helper boundLocally',
      'CALL:outer:1 map',
    ]);
  });

  // Sabotage (post-implementation): REACHING_DEF's shadow set is region-wide and conservative
  // (decision 224(c), `localBindings`): a binding anywhere in a region's subtree, a nested
  // function's or a callback's included, hides a module MEMBER of its name from every call of the
  // region, and a nested region also takes its enclosing region's shadow (339b). Only `plain`,
  // whose subtree binds neither name, is reached; TypeScript answers the same.
  it("a binding anywhere in a region's subtree hides a module MEMBER from its calls (224(c), 339b)", async () => {
    const source = `const limit = 10;
const size = 4;
function outer() {
  function inner() {
    const limit = 2;
    use(limit, size);
  }
  [1].map(() => {
    let size = 3;
    take(limit, size);
  });
  keep(limit);
}
function plain() {
  emit(limit, size);
}
`;
    const expected = [
      'MEMBER:limit -> CALL:plain:0 variable=limit',
      'MEMBER:size -> CALL:plain:0 variable=size',
    ];
    expect(reaching(await extract(source, 'twin.js'))).toEqual(expected);
    expect(reaching(await extract(source, 'twin.ts'))).toEqual(expected);
  });
});

// JavaScript-only forms in a nested body keep their rules (no twin): an F3 `require('m');` is an
// IMPORT at any depth, and so is every other require of a fixed string below module level (issue 126); a
// literal import() is a dynamic IMPORT; each is deferred inside a function (BMO-221).
describe('JavaScript-only forms in a nested body (decision 444)', () => {
  const LOAD = `function load(file) {
  function nested() {
    require('./side.cjs');
    const { readFileSync } = require('node:fs');
    return import('./lazy.mjs');
  }
  return [1].map(() => require('./cb.cjs'));
}
`;

  it('a nested require statement, a destructured require, one an arrow gives and an import() are deferred IMPORTs', async () => {
    const file = await extract(LOAD, 'm.cjs');
    const imports = file.nodes
      .filter((n) => n.label === 'IMPORT')
      .map(
        (n) =>
          `${bare(file, n.id)} ${String(n.properties.source_text)}${n.properties.is_dynamic === true ? ' dynamic' : ''}${n.properties.is_deferred === true ? ' deferred' : ''}`,
      )
      .toSorted();
    const importDeclares = file.edges
      .filter((e) => e.type === 'DECLARES' && e.to.label === 'IMPORT')
      .map((e) => `${bare(file, e.from.key)} -> ${bare(file, e.to.key)}`)
      .toSorted();
    expect([ids(file, 'METHOD'), imports, importDeclares, callScopes(file)]).toEqual([
      ['METHOD:load', 'METHOD:load.map()', 'METHOD:load.nested'],
      [
        'IMPORT:load.map():0 ./cb.cjs deferred',
        'IMPORT:load.nested:0 ./side.cjs deferred',
        'IMPORT:load.nested:1 node:fs deferred',
        'IMPORT:load.nested:2 ./lazy.mjs dynamic deferred',
      ],
      [
        'METHOD:load.map() -> IMPORT:load.map():0',
        'METHOD:load.nested -> IMPORT:load.nested:0',
        'METHOD:load.nested -> IMPORT:load.nested:1',
        'METHOD:load.nested -> IMPORT:load.nested:2',
      ],
      ['CALL:load:0 map -> METHOD:load'],
    ]);
  });
});
