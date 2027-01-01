// What reachOf tells of a file, against the code it was before it remembered its work, kept in
// test/reach-reference.ts (loop 15, sprint 15L): every set it gives, in the same order, and every answer, for
// every object and every name. Two kinds of input: a random JavaScript program through the real extractor, and a
// random Reading, most of which no program gives. The cost is a count of how often a value is worked out, never
// seconds.
import * as fc from 'fast-check';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { referenceReach } from '../../test/reach-reference';
import type { SyntaxNode } from '../contract';
import { createExtractor } from '../extractor';
import { type Reach, reachOf } from './reach';
import {
  ANY,
  type Held,
  type Id,
  type Origin,
  prototypeKey,
  type Reading,
  readingOf,
  staticKey,
  UNKNOWN,
} from './reading';

/** The Reading of each file extracted: what the extractor gives reachOf. */
const readings = vi.hoisted((): Reading[] => []);
vi.mock('./reach', async (importOriginal) => {
  const real = await importOriginal<typeof import('./reach')>();
  return {
    ...real,
    reachOf: (ctx: Reading) => {
      readings.push(ctx);
      return real.reachOf(ctx);
    },
  };
});

const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
const PATH = 'src/main.js';
beforeAll(async () => {
  const javascript = isWorkspacePath(PATH) ? registry.languageForPath(PATH) : undefined;
  if (javascript !== undefined) await service.ensureReady([javascript]);
});
afterAll(() => service.dispose());

/** What the walk reads of the program `source`. */
async function readingIn(source: string): Promise<Reading> {
  if (!isWorkspacePath(PATH)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const { root, language } = parsed.handle;
    if (root.hasError === true) throw new Error(`no program:\n${source}`);
    readings.length = 0;
    const out = createExtractor().extract({
      path: PATH,
      grammarId: language,
      root,
      revision_id: 'a'.repeat(64),
      lineCount: source.split('\n').length,
    });
    const [reading] = readings;
    if (out.kind !== 'ok' || reading === undefined) throw new Error(`not extracted:\n${source}`);
    return reading;
  } finally {
    parsed.handle.release();
  }
}

/** Every Held the walk noted. */
const heldIn = (ctx: Reading): readonly Held[] => [
  ...ctx.writes.values(),
  ...ctx.stores.flatMap(({ object, held }) => [object, held]),
  ...ctx.given.map(({ held }) => held),
  ...ctx.iterated.map(({ held }) => held),
  ...ctx.runs.flatMap(({ held, on }) => [held, on]),
  ...ctx.receivers.map(({ held }) => held),
  ...ctx.outside.map(({ object }) => object),
];

/** The object `id` by itself, as an expression may be it. */
const originOf = (id: Id): Origin => {
  if (typeof id === 'number') return { made: id, path: [] };
  if (id === 'this') return { isUnknown: true, isThis: true, path: [] };
  if (id === 'bound') return { isBound: true, path: [] };
  return id === '' ? { isUnknown: true, path: [] } : { is: id, path: [] };
};

/** What there is to ask of a file. */
interface Questions {
  readonly held: readonly Held[];
  readonly ids: readonly Id[];
  readonly names: readonly string[];
  readonly functions: readonly Id[];
}

function questionsOf(ctx: Reading, reach: Reach): Questions {
  const own = heldIn(ctx);
  // Each origin alone too: reachOf reads what a store's object may be one origin at a time.
  const alone = own.flatMap((held) => (held.length > 1 ? held.map((origin) => [origin]) : []));
  // And each variable: what is written to it, asked above, is worked out again and not what it was found to hold.
  const variables = [...ctx.writes.keys()].map((name): Held => [{ key: name, path: [] }]);
  const classes = [...ctx.bases.keys()];
  const functions = [...ctx.functions.keys(), ...ctx.nameOf.values()];
  const ids = new Set<Id>([
    '',
    'this',
    'bound',
    'function',
    '\nmodule',
    '\nzz',
    ...classes.flatMap((cls) => [cls, staticKey(cls), prototypeKey(cls)]),
    ...functions,
    ...ctx.news.keys(),
    ...ctx.madeIn.keys(),
    ...ctx.symbols.keys(),
    ...reach.open,
    ...own.flatMap((held) => [...reach.objectsOf(held), ...reach.reachedBy(held)]),
  ]);
  const names = new Set([
    ANY,
    'exports',
    'prototype',
    '(0)',
    '#h',
    'none',
    ...ctx.stores.map(({ name }) => name),
    ...own.flatMap((held) => held.flatMap(({ path }) => path)),
  ]);
  const read = [...ids].flatMap((id) =>
    [...names].map((name): Held => [{ ...originOf(id), path: [name] }]),
  );
  return {
    held: [...own, ...alone, ...variables, ...read],
    ids: [...ids],
    names: [...names],
    functions: [...functions, ...classes],
  };
}

/** All that `reach` answers, by the question. A set is its ids in order: what a file lists follows the order. */
function answersOf(reach: Reach, { held, ids, names, functions }: Questions): string[] {
  const all: string[] = [];
  const note = (what: string, answer: ReadonlySet<Id> | boolean): void => {
    all.push(`${what} = ${JSON.stringify(typeof answer === 'boolean' ? answer : [...answer])}`);
  };
  for (const one of held) {
    const what = JSON.stringify(one);
    note(`objectsOf ${what}`, reach.objectsOf(one));
    note(`reachedBy ${what}`, reach.reachedBy(one));
  }
  note('given', reach.given);
  note('outright', reach.outright);
  note('open', reach.open);
  for (const id of ids) {
    const what = JSON.stringify(id);
    note(`isAlone ${what}`, reach.isAlone(id));
    note(`thisOf ${what}`, reach.thisOf(id));
    note(`thisToo ${what}`, reach.thisToo(id));
    note(`isLent ${what}`, reach.isLent(id));
    note(`isLoose ${what}`, reach.isLoose(id));
    note(`inherited ${what}`, reach.inherited(id));
    note(`isThisOpen ${what}`, reach.isThisOpen(id));
    for (const name of names) {
      note(`isOwn ${what} ${name}`, reach.isOwn(id, name));
      note(`isPatched ${what} ${name}`, reach.isPatched(id, name));
      note(`storedOn ${what} ${name}`, reach.storedOn(id, name));
      for (const of of functions) {
        note(`isBlurred ${what} ${name} ${JSON.stringify(of)}`, reach.isBlurred(id, name, of));
      }
    }
  }
  return all;
}

/** How many of the inputs had each shape: a property nothing exercised would hold of nothing. */
class Shapes {
  readonly #counts = new Map<string, number>();
  add(ctx: Reading, answers: readonly string[], passes: number): void {
    const isTrue = (what: string): boolean =>
      answers.some((answer) => answer.startsWith(`${what} `) && answer.endsWith('= true'));
    const isSome = (what: string): boolean =>
      answers.some((answer) => answer.startsWith(`${what} `) && !answer.endsWith('= []'));
    const reach = referenceReach(ctx);
    const names = [...new Set(ctx.stores.map(({ name }) => name))];
    const keeps = (id: Id): Id[] => names.flatMap((name) => [...reach.storedOn(id, name)]);
    const isCycle = [...ctx.news.keys(), ...ctx.madeIn.keys()].some((id) => {
      const seen = new Set<Id>(keeps(id));
      for (const one of seen) if (one !== '') for (const more of keeps(one)) seen.add(more);
      return seen.has(id);
    });
    const shapes: Record<string, boolean> = {
      'a class with a base': [...ctx.bases.values()].some(({ base }) => base !== undefined),
      'a base of another file': [...ctx.bases.values()].some(({ base }) => base === 'U'),
      new: [...ctx.news.values()].some((of) => of !== ''),
      'a prototype': ctx.stores.some(({ isPrototype }) => isPrototype === true),
      'a store on this': ctx.stores.some(({ object }) =>
        object.some(({ isThis, open }) => isThis === true || open === true),
      ),
      'a computed name': ctx.stores.some(({ name, isCopy }) => name === ANY && isCopy !== true),
      'a copy': ctx.stores.some(({ isCopy, isPrototype }) => isCopy === true && !isPrototype),
      'another module.exports': ctx.isReplaced,
      'nothing as module.exports': reach.objectsOf([{ isModule: true, path: [] }]).size === 0,
      'a function given away': ctx.given.some(({ held }) =>
        held.some(({ made }) => made !== undefined && ctx.functions.has(made)),
      ),
      'an object returned': ctx.given.some(({ by }) => by !== undefined),
      'a private name': ctx.stores.some(({ name }) => name.startsWith('#')),
      'another this': ctx.runs.some(({ on }) => on.length > 0),
      'a cycle of objects': isCycle,
      'six passes or more': passes >= 6,
      isLoose: isTrue('isLoose'),
      isLent: isTrue('isLent'),
      isBlurred: isTrue('isBlurred'),
      isPatched: isTrue('isPatched'),
      isThisOpen: isTrue('isThisOpen'),
      isAlone: isTrue('isAlone'),
      thisToo: isSome('thisToo'),
      inherited: isSome('inherited'),
    };
    for (const [shape, is] of Object.entries(shapes)) {
      this.#counts.set(shape, (this.#counts.get(shape) ?? 0) + (is ? 1 : 0));
    }
  }
  /** Each shape fewer than `least` of the inputs had. */
  rare(least: number): readonly (readonly [string, number])[] {
    return [...this.#counts].filter(([, count]) => count < least);
  }
}

/** What the code before and `reachOf` answer to all there is to ask of `ctx`. */
function answersTo(ctx: Reading): {
  readonly before: readonly string[];
  readonly now: readonly string[];
  /** `reachOf` asked a second time: no question may change an answer. */
  readonly again: readonly string[];
  readonly passes: number;
} {
  const old = referenceReach(ctx);
  const questions = questionsOf(ctx, old);
  const before = answersOf(old, questions);
  const reach = reachOf(ctx);
  const now = answersOf(reach, questions);
  return { before, now, again: answersOf(reach, questions), passes: old.passes };
}

/** Holds `reachOf` to the code before on `ctx`, and counts the shapes `ctx` has. */
function agree(ctx: Reading, shapes: Shapes): void {
  const { before, now, again, passes } = answersTo(ctx);
  expect(now).toEqual(before);
  expect(again).toEqual(before);
  shapes.add(ctx, before, passes);
}

// A random program. `k` and `q` stand for what the file does not tell, `zz` for a name it does not declare.
const variable = fc.constantFrom('a', 'b', 'c', 'd');
const field = fc.constantFrom('p', 'r', 'go', 'run');

const { value } = fc.letrec<{ value: string }>((tie) => ({
  value: fc.oneof(
    { maxDepth: 2 },
    { arbitrary: variable, weight: 6 },
    {
      arbitrary: fc.constantFrom(
        '{}',
        'zz',
        'zz.p',
        'q()',
        'f',
        'g',
        'A',
        'B',
        'module.exports',
        'module.exports.p',
        'A.prototype',
        'B.prototype.r',
        'f.prototype',
        'null',
        'B.s',
        'function () { this.run(); }',
      ),
      weight: 3,
    },
    {
      arbitrary: fc
        .tuple(
          fc.constantFrom(
            (x: string, n: string) => `(${x}).${n}`,
            (x: string, n: string) => `(${x}).${n}.p`,
            (x: string) => `(${x})[k]`,
            (x: string, n: string) => `{ ${n}: ${x} }`,
            (x: string, n: string) => `{ ${n}() { return this.p; }, p: ${x} }`,
            (x: string, n: string) => `{ ${n}: function () { this.go(); this.p = ${x}; } }`,
            (x: string, n: string) => `{ ${n}: function () { this.go(); return this; }, r: ${x} }`,
            (x: string, n: string) => `{ __proto__: ${x}, ${n}: 1 }`,
            (x: string, n: string) => `{ [k]: ${x}, ${n}: {} }`,
            (x: string) => `Object.create(${x})`,
            (x: string) => `new A(${x})`,
            (x: string) => `new B(${x})`,
            (x: string) => `new C(${x})`,
            (x: string, n: string) => `(${x}).${n}.bind(zz)`,
            (x: string) => `[${x}, {}]`,
            (x: string) => `Object.assign({}, ${x})`,
          ),
          tie('value'),
          field,
        )
        .map(([make, x, n]) => make(x, n)),
      weight: 7,
    },
    {
      arbitrary: fc
        .tuple(
          fc.constantFrom(
            (x: string, y: string) => `(k ? ${x} : ${y})`,
            (x: string, y: string) => `(${x} || ${y})`,
            (x: string, y: string, n: string) => `{ ...${x}, ${n}: ${y} }`,
            (x: string, y: string, n: string) => `{ ${n}: ${x}, ...${y} }`,
          ),
          tie('value'),
          tie('value'),
          field,
        )
        .map(([make, x, y, n]) => make(x, y, n)),
      weight: 2,
    },
  ),
}));

const statement = fc
  .tuple(
    fc.constantFrom(
      (x: string, y: string) => `${x} = ${y};`,
      (x: string, y: string) => `${x} = ${y};`,
      (x: string, y: string) => `if (k) ${x} = ${y};`,
      (x: string, y: string, n: string) => `${x} = ${x}.${n}; ${x} = ${y};`,
      (x: string, y: string, n: string) => `${x}.${n} = ${y};`,
      (x: string, y: string, n: string) => `${x}.${n} = ${y};`,
      (x: string, y: string, n: string) => `${x}.p.${n} = ${y};`,
      (x: string, _: string, n: string) => `${x}.${n} = ${x};`,
      (x: string, y: string) => `${x}[k] = ${y};`,
      (x: string, y: string) => `Object.assign(${x}, ${y});`,
      (x: string, y: string) => `Object.setPrototypeOf(${x}, ${y});`,
      (x: string) => `module.exports = ${x};`,
      (_: string, y: string) => `module.exports = ${y};`,
      (_: string, y: string, n: string) => `module.exports.${n} = ${y};`,
      (_: string, y: string, n: string) => `f.prototype.${n} = ${y};`,
      (_: string, y: string, n: string) => `B.prototype.${n} = ${y};`,
      (_: string, y: string, n: string) => `A.${n} = ${y};`,
      (_: string, y: string, n: string) => `zz.${n} = ${y};`,
      (_: string, y: string, n: string) => `q().${n} = ${y};`,
      (x: string, y: string) => `q(${x}, ${y});`,
      (x: string, y: string) => `function make() { const o = ${y}; o.r = ${x}; return o; }`,
      (x: string, y: string, n: string) => `(${y}).${n}.call(${x});`,
      (x: string, y: string, n: string) => `(${y}).forEach(${x}.${n}, ${x});`,
      (x: string, y: string) => `for (const e of ${y}) ${x} = e;`,
      (x: string, y: string) => `q(Object.values(${y}), ${x}.p);`,
      (x: string, y: string) => `function give(o) { o.run = ${x}; o.p = ${y}; }`,
      (x: string, _: string, n: string) => `delete ${x}.${n};`,
      (x: string) => `${x}.run();`,
    ),
    variable,
    value,
    field,
  )
  .map(([make, x, y, n]) => make(x, y, n));

const member = fc
  .tuple(
    fc.constantFrom(
      (y: string) => `constructor(x) { this.p = x; this.r = ${y}; }`,
      (y: string, n: string) => `${n}(v) { this.p = v; this.go(); return ${y}; }`,
      (y: string, n: string) => `${n} = ${y};`,
      (y: string, n: string) => `set${n}(v) { this[v] = ${y}; }`,
      (y: string) => `seth(v) { this.#h = ${y}; v.#h = this; }`,
      () => 'geth(v) { return v.#h.p; }',
      (y: string) => `static s = ${y};`,
      (y: string, n: string) => `static ${n}t() { this.${n} = ${y}; this.run(); }`,
      (_: string, n: string) => `tell${n}() { q(this); }`,
    ),
    value,
    field,
  )
  .map(([make, y, n]) => make(y, n));

const isCtor = (one: string): boolean => one.startsWith('constructor');
/** A class body: one constructor at most, and a private name only where it is declared. */
const bodyOf = (members: readonly string[]): string =>
  [
    '#h = null;',
    ...members.filter(isCtor).slice(0, 1),
    ...members.filter((one) => !isCtor(one)),
  ].join('\n  ');
const program = fc
  .record({
    bodies: fc.tuple(
      ...[0, 1, 2].map(() => fc.array(member, { maxLength: 3 }).map((one) => bodyOf(one))),
    ),
    statements: fc.array(statement, { minLength: 4, maxLength: 14 }),
  })
  .map(({ bodies: [a = '', b = '', c = ''], statements }) =>
    [
      "import { U } from './u.js';",
      'let a, b, c, d;',
      'function f(x) { this.p = x; this.run(); }',
      'function g() { return { p: a }; }',
      `class A {\n  ${a}\n}`,
      `class B extends A {\n  ${b.replace('(x) {', '(x) { super(x);')}\n}`,
      `class C extends U {\n  ${c.replace('(x) {', '(x) { super(x);')}\n}`,
      ...statements,
    ].join('\n'),
  );

// A random Reading: any origin under any name on any object, in any order.
const LITERALS = [10, 11, 12, 13];
const NEWS = [
  [20, 'A'],
  [21, 'B'],
  [22, 'C'],
  [23, ''],
] as const;
const FUNCTIONS = [30, 31, 32];
const names = ['p', 'run', ANY, '#h', '#h A', '(0)', 'exports', 'prototype'];
const anyName = fc.constantFrom(...names, 'p', 'p', 'run');
const key = fc.constantFrom('v0', 'v1', 'v2', 'v3', '\nzz', 'f0');
const origin: fc.Arbitrary<Origin> = fc
  .tuple(
    fc.oneof(
      { arbitrary: key.map((one) => ({ key: one })), weight: 6 },
      {
        arbitrary: fc
          .constantFrom(...LITERALS, ...NEWS.map(([start]) => start), ...FUNCTIONS)
          .map((made) => ({ made })),
        weight: 6,
      },
      {
        arbitrary: fc.constantFrom<Omit<Origin, 'path'>>(
          { isUnknown: true },
          { isUnknown: true, isThis: true },
          { isUnknown: true, isThis: true, home: 30 },
          { isUnknown: true, isThis: true, home: 31 },
          { isModule: true },
          { isBound: true, key: 'v0' },
          { type: 'o.' },
          { is: '\nmodule' },
          { is: '\nzz' },
          { is: 'f0' },
          { is: 'A', type: 'A', open: true },
          { is: 'B', type: 'B', open: true },
          { is: 'A', type: 'A' },
          { is: staticKey('A') },
          { is: staticKey('B'), open: true },
          {},
        ),
        weight: 5,
      },
    ),
    fc.array(anyName, { maxLength: 2 }),
  )
  .map(([base, path]) => ({ ...base, path }));
const held = fc.array(origin, { maxLength: 3 });
const isSet = fc.option(fc.constant(true as const), { nil: undefined });
const raw = fc.record({
  writes: fc.uniqueArray(fc.tuple(key, held), { maxLength: 6, selector: ([one]) => one }),
  stores: fc.array(
    fc.oneof(
      {
        arbitrary: fc.record({
          object: held,
          name: anyName,
          held,
          kind: fc.constantFrom('plain', 'plain', 'plain', 'copy', 'prototype', 'sure'),
          after: fc.option(fc.constantFrom('p', 'run'), { nil: undefined }),
        }),
        weight: 12,
      },
      {
        // `module.exports = v3`, which may hold nothing.
        arbitrary: fc.constant({
          object: [{ is: '\nmodule', path: [] }],
          name: 'exports',
          held: [{ key: 'v3', path: [] }],
          kind: 'plain',
          after: undefined,
        }),
        weight: 1,
      },
    ),
    { minLength: 2, maxLength: 9 },
  ),
  given: fc.array(
    fc.record({ held, by: fc.option(fc.constantFrom(...FUNCTIONS), { nil: undefined }) }),
    { maxLength: 3 },
  ),
  iterated: fc.array(fc.record({ held, isAll: fc.boolean() }), { maxLength: 2 }),
  runs: fc.array(fc.record({ held, on: held }), { maxLength: 3 }),
  thisCalls: fc.array(
    fc.record({
      name: fc.constantFrom('p', 'run'),
      of: fc.constantFrom<Id>(...FUNCTIONS, 'A', staticKey('B')),
      index: fc.constant(0),
    }),
    { maxLength: 3 },
  ),
  members: fc.subarray(['p', 'run', '#h', ANY], { maxLength: 3 }),
  named: isSet,
  described: isSet,
  deleted: isSet,
  isReplaced: fc.boolean(),
});

const NODE: SyntaxNode = {
  type: 'program',
  text: '',
  startIndex: 0,
  endIndex: 0,
  startPosition: { row: 0, column: 0 },
  endPosition: { row: 0, column: 0 },
  namedChildren: [],
  childForFieldName: () => null,
};

/** A Reading of an empty file, with nothing in it. */
const empty = (): Reading =>
  readingOf(NODE, [], new Map(), new Map(), {
    objectAt: new Map(),
    nestedAt: new Map(),
    early: new Set(),
    wanted: [],
    unnamed: new Map(),
    storedAt: new Map(),
    placed: new Map(),
    named: new Map(),
    isMixed: false,
    imports: new Map(),
    spell: () => '',
    symbolOf: () => undefined,
  });

function rawReading(made: typeof raw extends fc.Arbitrary<infer T> ? T : never): Reading {
  const ctx = empty();
  for (const [one, some] of made.writes) ctx.writes.set(one, some);
  for (const { object, name, held: some, kind, after } of made.stores) {
    ctx.stores.push({
      object,
      name,
      held: some,
      isSure: kind === 'sure',
      ...(kind === 'copy' && { isCopy: true as const }),
      ...(kind === 'prototype' && { isCopy: true as const, isPrototype: true as const }),
      ...(after !== undefined && { after: new Set([after]) }),
    });
  }
  ctx.given.push(...made.given);
  ctx.iterated.push(...made.iterated);
  ctx.runs.push(...made.runs);
  ctx.thisCalls.push(...made.thisCalls);
  for (const [start, of] of NEWS) ctx.news.set(start, of);
  const members = new Set(made.members);
  const none = new Set<string>();
  for (const [name, base] of [['A'], ['B', 'A'], ['C', 'U']] as const) {
    ctx.bases.set(name, { name, base, members, statics: none, instance: members });
    ctx.symbols.set(staticKey(name), name);
  }
  for (const start of FUNCTIONS) ctx.functions.set(start, NODE);
  for (const start of [...LITERALS, 20, 21]) ctx.madeIn.set(start, 30);
  if (made.named === true) ctx.nameOf.set(30, 'f0');
  if (made.described === true) ctx.descriptors.add(13);
  if (made.deleted === true) ctx.deleted.add('p');
  ctx.isReplaced = made.isReplaced;
  return ctx;
}

describe('reachOf: the code before is the oracle', () => {
  it('tells the same of random JavaScript programs', async () => {
    const shapes = new Shapes();
    await fc.assert(
      fc.asyncProperty(program, async (source) => agree(await readingIn(source), shapes)),
      { numRuns: 600, seed: 151_204 },
    );
    expect(shapes.rare(10)).toEqual([]);
  }, 240_000);

  it('tells the same of random Readings that no program gives', () => {
    const shapes = new Shapes();
    fc.assert(
      fc.property(raw, (made) => agree(rawReading(made), shapes)),
      { numRuns: 1000, seed: 151_204 },
    );
    expect(shapes.rare(20)).toEqual([]);
  }, 240_000);
});

// A value worked out early, and a change that comes after it: each program makes what is named change when nothing
// else that the value was read from does, so a change that is missed shows at the end. The random inputs above
// seldom do: most of what goes stale in the first passes is worked out anew once every store is read.
// `l1 = .., l2 = l1` with the last first takes a pass for each, and `none` and `zz.p` are told after that.
describe('reachOf: a change that comes late', () => {
  it.each<readonly [what: string, source: readonly string[]]>([
    [
      'what the prototype of a class keeps under a name',
      [
        'class A {}',
        'class B extends A {}',
        'const x = new B();',
        'let a = x.p;',
        'B.prototype.p = { r: { r: {} } };',
        'B.prototype.p = a.r;',
      ],
    ],
    [
      'what it keeps under a computed name',
      [
        'class A {}',
        'class B extends A {}',
        'const x = new B();',
        'let a = x.p;',
        'B.prototype[k] = { r: { r: {} } };',
        'B.prototype[k] = a.r;',
      ],
    ],
    [
      'what it keeps, read by a computed name',
      [
        'class A {}',
        'class B extends A {}',
        'const x = new B();',
        'let a = x[k];',
        'B.prototype.p = { r: { r: {} } };',
        'B.prototype.p = a.r;',
      ],
    ],
    [
      'what is made with a prototype',
      [
        'const h = { go: function () { this.go(); c = this; } };',
        'const t = {}, y = {}, z = {};',
        'let c, d, l3, l2, l1, m8, m7, m6, m5, m4, m3, m2, m1;',
        'h.go.call(t);',
        'l3 = l2; l2 = l1; l1 = t;',
        'm8 = m7; m7 = m6; m6 = m5; m5 = m4; m4 = m3; m3 = m2; m2 = m1; m1 = z;',
        'd = c; d = m8;',
        'Object.setPrototypeOf(y, l3);',
        'let e = d;',
      ],
    ],
    [
      'a class that some object keeps',
      ['class A { m() {} }', 'const x = new A();', 'let a = x.foo;', 'const o = zz.p;', 'o.r = A;'],
    ],
    [
      'what a `this` not told keeps under a name',
      [
        'const o = {}, x = { p: {} };',
        'let a = x.p, l2, l1;',
        'l2 = l1; l1 = o.none;',
        'function f() { this.p = l2; }',
      ],
    ],
    [
      'what it keeps under a computed name',
      [
        'const o = {}, x = { p: {} };',
        'let a = x.p, l2, l1;',
        'l2 = l1; l1 = o.none;',
        'function f() { this[k] = l2; }',
      ],
    ],
    [
      'what it keeps, read by a computed name',
      [
        'const o = {}, x = { p: {} };',
        'let a = x[k], b = x.p, l2, l1;',
        'l2 = l1; l1 = o.none;',
        'function f() { this.p = l2; }',
      ],
    ],
    [
      'what an object not told keeps under a name',
      [
        'class A {}',
        'const o = {}, x = new A();',
        'let a = x.foo, l2, l1;',
        'l2 = l1; l1 = o.none;',
        'q().foo = l2;',
      ],
    ],
    [
      'what a function ran with, by the name it is declared with',
      [
        'const h = { go: function () { this.go(); } };',
        'function f() { this.p = 1; c = this; }',
        'let c, l3, l2, l1;',
        'l3 = l2; l2 = l1; l1 = zz.p;',
        'l3.go = f;',
        'let e = c;',
      ],
    ],
    [
      'what an object gone through keeps under a computed name',
      [
        'const x = {};',
        'let l3, l2, l1;',
        'l3 = l2; l2 = l1; l1 = zz.p;',
        'x[k] = l3;',
        'for (const e of x) ;',
      ],
    ],
    [
      'an object with no name of its own, returned by the function that makes it, then given away',
      ['function make() { let o; o = {}; if (k) return o; q(o); }'],
    ],
  ])('tells the same after it: %s', async (_, source) => {
    const { before, now } = answersTo(await readingIn(source.join('\n')));
    expect(now).toEqual(before);
  });
});

describe('reachOf: module.exports given nothing', () => {
  // The header of javascript-receivers.ts: `module.exports` is an object of its own until the file gives it
  // another. `x` holds nothing, so after `module.exports = x` a call on `module.exports` throws (ECMA-262
  // 7.3.2): it is no object, and what is written on it is on none.
  const source = [
    'let x, late;',
    'const c = { f: function () {} };',
    'module.exports.run = late;',
    'module.exports = x;',
    'late = c.f;',
  ].join('\n');

  it('is no object, though it was one before', async () => {
    const reach = reachOf(await readingIn(source));
    expect([...reach.objectsOf([{ isModule: true, path: [] }])]).toEqual([]);
  });

  it('takes nothing that the file tells in a later pass', async () => {
    const ctx = await readingIn(source);
    const reach = reachOf(ctx);
    const late = [...ctx.writes].find(([name]) => name.endsWith('\nlate'))?.[1] ?? UNKNOWN;
    const [fn = '', ...more] = reach.objectsOf(late);
    expect({ isFunction: fn === 'function', more }).toEqual({ isFunction: true, more: [] });
    // `late` held nothing yet when `module.exports` was last an object the file does not tell.
    expect([...reach.storedOn('', 'run')]).toEqual([]);
    expect(reach.isLoose(fn)).toBe(false);
  });
});

/**
 * How often `work` works out what an origin of `ctx` is: who does goes down the path of the origin, so each path
 * counts how often someone goes through it. To look at it, or to copy it with its origin, is not to go through it.
 */
function pathWalks(ctx: Reading, work: (ctx: Reading) => unknown): number {
  let walks = 0;
  const counted = new Map<Origin, Origin>();
  const count = (some: Held): Held =>
    some.map((one) => {
      const path = new Proxy(one.path, {
        get: (target, name): unknown => {
          if (name === 'entries' || name === Symbol.iterator) walks += 1;
          return Reflect.get(target, name);
        },
      });
      const known = counted.get(one) ?? { ...one, path };
      counted.set(one, known);
      return known;
    });
  work({
    ...ctx,
    writes: new Map([...ctx.writes].map(([name, some]) => [name, count(some)])),
    stores: ctx.stores.map((one) => ({
      ...one,
      object: count(one.object),
      held: count(one.held),
    })),
    given: ctx.given.map((one) => ({ ...one, held: count(one.held) })),
    iterated: ctx.iterated.map((one) => ({ ...one, held: count(one.held) })),
    runs: ctx.runs.map((one) => ({ held: count(one.held), on: count(one.on) })),
  });
  return walks;
}

const lines = (count: number, line: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => line(i)).join('\n');

// `o0.n = o1`, `o1.n = o2` ..; then `v1 = o0.n`, `v2 = v1.n` .., the last first, so that each pass tells one
// name more: as many passes as there are objects.
const chain = (n: number): string =>
  [
    lines(n, (i) => `const o${String(i)} = {};`),
    lines(n - 1, (i) => `o${String(i)}.n = o${String(i + 1)};`),
    `let ${Array.from({ length: n }, (_, i) => `v${String(n - 1 - i)}`).join(', ')};`,
    lines(n - 1, (i) => `v${String(n - 1 - i)} = v${String(n - 2 - i)}.n;`),
    'v0 = o0;',
  ].join('\n');

describe('reachOf: what a file of chained objects costs, in values worked out', () => {
  // The same, each object given to other code through its variable.
  const given = (n: number): string => `${chain(n)}\n${lines(n, (i) => `q(v${String(i)});`)}`;
  // The same, each object reached through its variable given another field.
  const kept = (n: number): string =>
    `${chain(n)}\n${lines(n, (i) => `v${String(i)}.m = { f: v${String(i)} };`)}`;

  // Once for each value and each change of what it is read from, a number that doubles with the chain. Doing all
  // the work in every pass is four times as much.
  it.each([
    ['chained', chain],
    ['given away', given],
    ['written through', kept],
  ])('costs 2.3 times as much at most for twice the objects, %s', async (_, sourceOf) => {
    const small = await readingIn(sourceOf(40));
    const large = await readingIn(sourceOf(80));
    expect(pathWalks(large, referenceReach) / pathWalks(small, referenceReach)).toBeGreaterThan(
      3.5,
    );
    expect(referenceReach(large).passes).toBeGreaterThan(80);
    expect(pathWalks(large, reachOf) / pathWalks(small, reachOf)).toBeLessThanOrEqual(2.3);
  });
});
