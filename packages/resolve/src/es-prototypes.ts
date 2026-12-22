/** The words of a space-separated list. */
function words(text: string): ReadonlySet<string> {
  return new Set(text.trim().split(/\s+/));
}

function union(left: ReadonlySet<string>, right: ReadonlySet<string>): ReadonlySet<string> {
  return new Set([...left, ...right]);
}

function without(source: ReadonlySet<string>, drop: ReadonlySet<string>): ReadonlySet<string> {
  const out = new Set<string>();
  for (const name of source) {
    if (!drop.has(name)) out.add(name);
  }
  return out;
}

/** Object.prototype (20.1.3). Every key unions this list. */
const OBJECT = words(
  'hasOwnProperty isPrototypeOf propertyIsEnumerable toLocaleString toString valueOf',
);

/** Own list union Object.prototype. */
const chain = (own: ReadonlySet<string>): ReadonlySet<string> => union(own, OBJECT);

const ARRAY = words(
  `at concat copyWithin entries every fill filter find findIndex findLast findLastIndex flat
  flatMap forEach includes indexOf join keys lastIndexOf map pop push reduce reduceRight reverse
  shift slice some sort splice toLocaleString toReversed toSorted toSpliced toString unshift values
  with`,
);
const ARRAY_WRITES = words('copyWithin fill pop push reverse shift sort splice unshift');
const MAP = words('clear delete entries forEach get has keys set values');
const MAP_WRITES = words('clear delete set');
const SET = words(
  `add clear delete difference entries forEach has intersection isDisjointFrom isSubsetOf
  isSupersetOf keys symmetricDifference union values`,
);
const SET_WRITES = words('add clear delete');

/** %TypedArray%.prototype (23.2.3) union Object. The twelve typed-array keys share it. */
const TYPED_ARRAY = chain(
  words(
    `at copyWithin entries every fill filter find findIndex findLast findLastIndex forEach includes
    indexOf join keys lastIndexOf map reduce reduceRight reverse set slice some sort subarray
    toLocaleString toReversed toSorted toString values with`,
  ),
);

/**
 * Decision 529: the lib iterator interfaces a built-in member returns (ArrayIterator, MapIterator,
 * SetIterator). Each prototype's own `next` (23.1.5.2, 24.1.5.2, 24.2.6.2) union %Iterator.prototype%'s
 * methods (27.1.4) union Object.
 */
const ITERATOR = chain(
  words('next drop every filter find flatMap forEach map reduce some take toArray'),
);

/** Error.prototype union Object. Native errors and AggregateError add none of their own. */
const ERROR = chain(words('toString'));

const TYPED_ARRAYS = [
  'BigInt64Array',
  'BigUint64Array',
  'Float16Array',
  'Float32Array',
  'Float64Array',
  'Int8Array',
  'Int16Array',
  'Int32Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Uint16Array',
  'Uint32Array',
] as const;

const ITERATORS = ['ArrayIterator', 'MapIterator', 'SetIterator'] as const;

const ERRORS = [
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
] as const;

/**
 * ECMAScript prototype methods a typed receiver may call (BMO-229 R1-lib, decisions 378, 379 and
 * 406). ECMA-262 16th edition (ES2025), sections 20-27. Each key is a built-in whose
 * `X.prototype` contributes methods; the value is that prototype's own function-valued string-keyed
 * properties unioned along the prototype chain.
 *
 * Counted: own function-valued string-keyed properties of the prototype. Not counted: `constructor`,
 * accessors (`size`, `length`, `flags`, `source`, `byteLength`, `description`), symbol keys, Annex B
 * (`substr`, `trimLeft`, `trimRight`, `anchor`, `compile`, `getYear`, `setYear`, `toGMTString`,
 * `__defineGetter__`), and anything after ES2025 (`getOrInsert`).
 *
 * Chain: every key's set is its own list union Object.prototype's (20.1.3: `hasOwnProperty`,
 * `isPrototypeOf`, `propertyIsEnumerable`, `toLocaleString`, `toString`, `valueOf`). The seven error
 * keys also union Error.prototype's `toString` (20.5.3). A typed-array key is %TypedArray%'s list
 * (23.2.3) union Object's; those prototypes add none of their own. Native errors (20.5.6) and
 * AggregateError (20.5.7) add none of their own.
 *
 * Own lists, in section order:
 * - Function (20.2.3): apply bind call toString
 * - Boolean (20.3.3): toString valueOf
 * - Symbol (20.4.3): toString valueOf
 * - Number (21.1.3): toExponential toFixed toLocaleString toPrecision toString valueOf
 * - BigInt (21.2.3): toLocaleString toString valueOf
 * - Date (21.4.4): getDate getDay getFullYear getHours getMilliseconds getMinutes getMonth getSeconds
 *   getTime getTimezoneOffset getUTCDate getUTCDay getUTCFullYear getUTCHours getUTCMilliseconds
 *   getUTCMinutes getUTCMonth getUTCSeconds setDate setFullYear setHours setMilliseconds setMinutes
 *   setMonth setSeconds setTime setUTCDate setUTCFullYear setUTCHours setUTCMilliseconds setUTCMinutes
 *   setUTCMonth setUTCSeconds toDateString toISOString toJSON toLocaleDateString toLocaleString
 *   toLocaleTimeString toString toTimeString toUTCString valueOf
 * - String (22.1.3): at charAt charCodeAt codePointAt concat endsWith includes indexOf isWellFormed
 *   lastIndexOf localeCompare match matchAll normalize padEnd padStart repeat replace replaceAll
 *   search slice split startsWith substring toLocaleLowerCase toLocaleUpperCase toLowerCase toString
 *   toUpperCase toWellFormed trim trimEnd trimStart valueOf
 * - RegExp (22.2.6): exec test toString
 * - Array (23.1.3): at concat copyWithin entries every fill filter find findIndex findLast
 *   findLastIndex flat flatMap forEach includes indexOf join keys lastIndexOf map pop push reduce
 *   reduceRight reverse shift slice some sort splice toLocaleString toReversed toSorted toSpliced
 *   toString unshift values with
 * - %TypedArray% (23.2.3): at copyWithin entries every fill filter find findIndex findLast
 *   findLastIndex forEach includes indexOf join keys lastIndexOf map reduce reduceRight reverse set
 *   slice some sort subarray toLocaleString toReversed toSorted toString values with
 * - Map (24.1.3): clear delete entries forEach get has keys set values
 * - Set (24.2.4): add clear delete difference entries forEach has intersection isDisjointFrom
 *   isSubsetOf isSupersetOf keys symmetricDifference union values
 * - WeakMap (24.3.3): delete get has set
 * - WeakSet (24.4.3): add delete has
 * - ArrayBuffer (25.1.6): resize slice transfer transferToFixedLength
 * - SharedArrayBuffer (25.2.5): grow slice
 * - DataView (25.3.4): getBigInt64 getBigUint64 getFloat16 getFloat32 getFloat64 getInt8 getInt16
 *   getInt32 getUint8 getUint16 getUint32 setBigInt64 setBigUint64 setFloat16 setFloat32 setFloat64
 *   setInt8 setInt16 setInt32 setUint8 setUint16 setUint32
 * - WeakRef (26.1.3): deref
 * - FinalizationRegistry (26.2.3): register unregister
 * - Promise (27.2.5): catch finally then
 *
 * TypeScript names for the same prototypes, restricted to methods whose algorithm never writes
 * `this`: ReadonlyArray is Array minus copyWithin fill pop push reverse shift sort splice unshift;
 * ReadonlyMap is Map minus clear delete set; ReadonlySet is Set minus add clear delete. Each is then
 * unioned with Object's list, as every other key is.
 *
 * Decision 529 adds the lib iterator interfaces a member returns: ArrayIterator, MapIterator and
 * SetIterator, each its prototype's own `next` (23.1.5.2, 24.1.5.2, 24.2.6.2) union %Iterator.prototype%
 * (27.1.4): drop every filter find flatMap forEach map reduce some take toArray; then Object's list.
 *
 * Keys, exactly 46: Object, Function, Boolean, Symbol, Error, AggregateError, EvalError, RangeError,
 * ReferenceError, SyntaxError, TypeError, URIError, Number, BigInt, Date, String, RegExp, Array,
 * ReadonlyArray, Map, ReadonlyMap, Set, ReadonlySet, WeakMap, WeakSet, ArrayBuffer, SharedArrayBuffer,
 * DataView, WeakRef, FinalizationRegistry, Promise, and the 12 typed arrays BigInt64Array,
 * BigUint64Array, Float16Array, Float32Array, Float64Array, Int8Array, Int16Array, Int32Array,
 * Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array, and the 3 iterators ArrayIterator,
 * MapIterator, SetIterator.
 *
 * REAL (BMO-229 R1-lib): each key's set is its own list union Object.prototype's; the seven error
 * keys also union Error.prototype's `toString`; a typed-array key is %TypedArray%'s list union
 * Object's. ReadonlyArray, ReadonlyMap and ReadonlySet drop the methods whose algorithm writes
 * `this`, then union Object's list.
 *
 * - ES_PROTOTYPE_MEMBERS (BMO-229 R1-lib, rules 5b and 5c): ECMA-262 16th edition (ES2025) sections
 *   20-27. Each built-in prototype's own function-valued string-keyed properties, unioned along the
 *   prototype chain (no `constructor`, no accessors, no Symbol keys, no Annex B, nothing after
 *   ES2025). The lists are in this file. ReadonlyArray, ReadonlyMap and ReadonlySet keep only
 *   the methods whose algorithm never writes `this`.
 */

export const ES_PROTOTYPE_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Object', OBJECT],
  ['Function', chain(words('apply bind call toString'))],
  ['Boolean', chain(words('toString valueOf'))],
  ['Symbol', chain(words('toString valueOf'))],
  ['Error', ERROR],
  ['Number', chain(words('toExponential toFixed toLocaleString toPrecision toString valueOf'))],
  ['BigInt', chain(words('toLocaleString toString valueOf'))],
  [
    'Date',
    chain(
      words(
        `getDate getDay getFullYear getHours getMilliseconds getMinutes getMonth getSeconds getTime
        getTimezoneOffset getUTCDate getUTCDay getUTCFullYear getUTCHours getUTCMilliseconds
        getUTCMinutes getUTCMonth getUTCSeconds setDate setFullYear setHours setMilliseconds
        setMinutes setMonth setSeconds setTime setUTCDate setUTCFullYear setUTCHours
        setUTCMilliseconds setUTCMinutes setUTCMonth setUTCSeconds toDateString toISOString toJSON
        toLocaleDateString toLocaleString toLocaleTimeString toString toTimeString toUTCString
        valueOf`,
      ),
    ),
  ],
  [
    'String',
    chain(
      words(
        `at charAt charCodeAt codePointAt concat endsWith includes indexOf isWellFormed lastIndexOf
        localeCompare match matchAll normalize padEnd padStart repeat replace replaceAll search
        slice split startsWith substring toLocaleLowerCase toLocaleUpperCase toLowerCase toString
        toUpperCase toWellFormed trim trimEnd trimStart valueOf`,
      ),
    ),
  ],
  ['RegExp', chain(words('exec test toString'))],
  ['Array', chain(ARRAY)],
  ['ReadonlyArray', chain(without(ARRAY, ARRAY_WRITES))],
  ['Map', chain(MAP)],
  ['ReadonlyMap', chain(without(MAP, MAP_WRITES))],
  ['Set', chain(SET)],
  ['ReadonlySet', chain(without(SET, SET_WRITES))],
  ['WeakMap', chain(words('delete get has set'))],
  ['WeakSet', chain(words('add delete has'))],
  ['ArrayBuffer', chain(words('resize slice transfer transferToFixedLength'))],
  ['SharedArrayBuffer', chain(words('grow slice'))],
  [
    'DataView',
    chain(
      words(
        `getBigInt64 getBigUint64 getFloat16 getFloat32 getFloat64 getInt8 getInt16 getInt32
        getUint8 getUint16 getUint32 setBigInt64 setBigUint64 setFloat16 setFloat32 setFloat64
        setInt8 setInt16 setInt32 setUint8 setUint16 setUint32`,
      ),
    ),
  ],
  ['WeakRef', chain(words('deref'))],
  ['FinalizationRegistry', chain(words('register unregister'))],
  ['Promise', chain(words('catch finally then'))],
  ...ERRORS.map((name) => [name, ERROR] as const),
  ...TYPED_ARRAYS.map((name) => [name, TYPED_ARRAY] as const),
  ...ITERATORS.map((name) => [name, ITERATOR] as const),
]);

/** Object.prototype's members in the lib (interface Object): every row starts from these. */
const OBJECT_RETURNS: Readonly<Record<string, string>> = {
  Boolean: 'hasOwnProperty isPrototypeOf propertyIsEnumerable',
  String: 'toLocaleString toString',
  Object: 'valueOf',
};

/** A row: Object's returns, then `own` (result key, or `self` for `key`, to the members). */
function row(key: string, own: Readonly<Record<string, string>> = {}): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const [result, names] of [...Object.entries(OBJECT_RETURNS), ...Object.entries(own)]) {
    for (const name of words(names)) out.set(name, result === 'self' ? key : result);
  }
  return out;
}

const ARRAY_READS = {
  ArrayIterator: 'entries keys values',
  Boolean: 'every includes some',
  Number: 'findIndex findLastIndex indexOf lastIndexOf',
  String: 'join',
};

/** %TypedArray%'s returns for a key whose elements are `number` (Number) or `bigint` (BigInt). */
const typedReturns = (key: string, element: 'Number' | 'BigInt'): ReadonlyMap<string, string> =>
  row(key, {
    ...ARRAY_READS,
    self: 'copyWithin fill filter map reverse slice sort subarray toReversed toSorted with valueOf',
    // `at` and `find` return the element type: number, or bigint for the two Big keys.
    ...(element === 'Number' ? { Number: `at find ${ARRAY_READS.Number}` } : { BigInt: 'at find' }),
  });

/**
 * REAL (controller decision 529, amending 418): per key K of ES_PROTOTYPE_MEMBERS and member N, the
 * key K' a call of N on K returns, read from the ES lib declarations (typescript/lib, lib.esnext
 * and what it references; the ES2025 members) over EVERY overload of N on K, the nearest interface
 * that declares N (K's merged declarations, else its `extends` bases, else Object's), once the
 * `undefined` and `null` members of a union are removed: `self` (K itself, `this` included; Array
 * for ReadonlyArray), a built-in B, or an iterator interface I. A member absent here is `open` (a
 * type parameter, `any`, `unknown`, `void`, `this` of another type, a union of two types, or a type
 * with no key, such as RegExpMatchArray or IteratorObject): rule 5d refuses a chain through it. A
 * type predicate (`x is S`) returns Boolean. es-prototypes-returns.test.ts re-derives every row from
 * the lib.
 */
export const ES_PROTOTYPE_RETURNS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ['Object', row('Object')],
  ['Function', row('Function')],
  ['Boolean', row('Boolean', { self: 'valueOf' })],
  ['Symbol', row('Symbol', { self: 'valueOf' })],
  ['Error', row('Error')],
  ['Number', row('Number', { String: 'toExponential toFixed toPrecision', self: 'valueOf' })],
  ['BigInt', row('BigInt', { self: 'valueOf' })],
  [
    'Date',
    row('Date', {
      Number: `getDate getDay getFullYear getHours getMilliseconds getMinutes getMonth getSeconds
        getTime getTimezoneOffset getUTCDate getUTCDay getUTCFullYear getUTCHours
        getUTCMilliseconds getUTCMinutes getUTCMonth getUTCSeconds setDate setFullYear setHours
        setMilliseconds setMinutes setMonth setSeconds setTime setUTCDate setUTCFullYear setUTCHours
        setUTCMilliseconds setUTCMinutes setUTCMonth setUTCSeconds valueOf`,
      String: `toDateString toISOString toJSON toLocaleDateString toLocaleTimeString toTimeString
        toUTCString`,
    }),
  ],
  [
    'String',
    row('String', {
      self: `at charAt concat normalize padEnd padStart repeat replace replaceAll slice substring
        toLocaleLowerCase toLocaleUpperCase toLowerCase toUpperCase toWellFormed trim trimEnd
        trimStart valueOf`,
      Number: 'charCodeAt codePointAt indexOf lastIndexOf localeCompare search',
      Boolean: 'endsWith includes isWellFormed startsWith',
      Array: 'split',
    }),
  ],
  ['RegExp', row('RegExp', { Boolean: 'test' })],
  [
    'Array',
    row('Array', {
      ...ARRAY_READS,
      Number: 'findIndex findLastIndex indexOf lastIndexOf push unshift',
      self: `concat copyWithin fill filter flat flatMap map reverse slice sort splice toReversed
        toSorted toSpliced with`,
    }),
  ],
  [
    'ReadonlyArray',
    row('ReadonlyArray', {
      ...ARRAY_READS,
      Array: 'concat filter flat flatMap map slice toReversed toSorted toSpliced with',
    }),
  ],
  ['Map', row('Map', { Boolean: 'delete has', MapIterator: 'entries keys values', self: 'set' })],
  ['ReadonlyMap', row('ReadonlyMap', { Boolean: 'has', MapIterator: 'entries keys values' })],
  [
    'Set',
    row('Set', {
      Boolean: 'delete has isDisjointFrom isSubsetOf isSupersetOf',
      SetIterator: 'entries keys values',
      self: 'add difference intersection symmetricDifference union',
    }),
  ],
  [
    'ReadonlySet',
    row('ReadonlySet', {
      Boolean: 'has isDisjointFrom isSubsetOf isSupersetOf',
      SetIterator: 'entries keys values',
      Set: 'difference intersection symmetricDifference union',
    }),
  ],
  ['WeakMap', row('WeakMap', { Boolean: 'delete has', self: 'set' })],
  ['WeakSet', row('WeakSet', { Boolean: 'delete has', self: 'add' })],
  ['ArrayBuffer', row('ArrayBuffer', { self: 'slice transfer transferToFixedLength' })],
  ['SharedArrayBuffer', row('SharedArrayBuffer', { self: 'slice' })],
  [
    'DataView',
    row('DataView', {
      BigInt: 'getBigInt64 getBigUint64',
      Number: `getFloat16 getFloat32 getFloat64 getInt8 getInt16 getInt32 getUint8 getUint16
        getUint32`,
    }),
  ],
  ['WeakRef', row('WeakRef')],
  ['FinalizationRegistry', row('FinalizationRegistry', { Boolean: 'unregister' })],
  ['Promise', row('Promise', { self: 'catch finally then' })],
  ...ERRORS.map((name) => [name, row(name)] as const),
  ...TYPED_ARRAYS.map(
    (name) => [name, typedReturns(name, name.startsWith('Big') ? 'BigInt' : 'Number')] as const,
  ),
  ...ITERATORS.map(
    (name) => [name, row(name, { Boolean: 'every some', Array: 'toArray' })] as const,
  ),
]);

/** A static row: result key to the members. */
function staticRow(own: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const [result, names] of Object.entries(own)) {
    for (const name of words(names)) out.set(name, result);
  }
  return out;
}

/**
 * REAL (controller decision 529): per ES global object NS of ts-path's ES_STATIC_MEMBERS and its
 * own member N, the key a call of `NS.N` returns, read from the lib as ES_PROTOTYPE_RETURNS is
 * (`NSConstructor`'s declarations, else interface NS, else `declare namespace NS`'s functions). A
 * member absent here is `open` (JSON.parse, Object.assign, Promise.withResolvers, ...).
 */
export const ES_STATIC_RETURNS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ['Array', staticRow({ Array: 'from of', Boolean: 'isArray' })],
  ['ArrayBuffer', staticRow({ Boolean: 'isView' })],
  ['BigInt', staticRow({ BigInt: 'asIntN asUintN' })],
  ['Date', staticRow({ Number: 'UTC now parse' })],
  ['Map', staticRow({ Map: 'groupBy' })],
  [
    'Number',
    staticRow({
      Boolean: 'isFinite isInteger isNaN isSafeInteger',
      Number: 'parseFloat parseInt',
    }),
  ],
  [
    'Object',
    staticRow({
      Array: 'entries getOwnPropertyNames getOwnPropertySymbols keys values',
      Boolean: 'hasOwn is isExtensible isFrozen isSealed',
    }),
  ],
  ['Promise', staticRow({ Promise: 'all allSettled any race reject resolve try' })],
  ['String', staticRow({ String: 'fromCharCode fromCodePoint raw' })],
  ['Symbol', staticRow({ Symbol: 'for', String: 'keyFor' })],
  ['JSON', staticRow({ String: 'stringify' })],
  [
    'Math',
    staticRow({
      Number: `abs acos acosh asin asinh atan atan2 atanh cbrt ceil clz32 cos cosh exp expm1 floor
        fround f16round hypot imul log log10 log1p log2 max min pow random round sign sin sinh
        sqrt tan tanh trunc`,
    }),
  ],
  [
    'Reflect',
    staticRow({
      Array: 'ownKeys',
      Boolean: `defineProperty deleteProperty has isExtensible preventExtensions set
        setPrototypeOf`,
    }),
  ],
]);

/** What a member returns when its lib return names one of its key's own type parameters (decision 533). */
export interface ElementReturn {
  /** The index of the type parameter in K's declaration (`Map<K, V>`: K 0, V 1). */
  readonly param: number;
  /** Every overload adds `| undefined`: rule 5d needs a null-safe use at the site. */
  readonly nullable: boolean;
}

/** The element return of a member whose lib return is `P | undefined`, P K's type parameter at `param`. */
const nullableParam = (param: number): ElementReturn => ({ param, nullable: true });

/**
 * REAL (controller decision 533): per key K and member N whose every overload's lib return names
 * the same type parameter of K (never one of the method's own, such as Array#find's S), which one
 * and whether `| undefined` comes with it. Read from the lib as ES_PROTOTYPE_RETURNS is;
 * es-prototypes-elements.test.ts re-derives every row. Array#find, findLast, reduce and reduceRight
 * have an overload that returns another type, so they are absent (`open`).
 */
export const ES_ELEMENT_RETURNS: ReadonlyMap<string, ReadonlyMap<string, ElementReturn>> = new Map([
  ['Array', new Map([...words('at pop shift')].map((name) => [name, nullableParam(0)]))],
  ['ReadonlyArray', new Map([['at', nullableParam(0)]])],
  ['Map', new Map([['get', nullableParam(1)]])],
  ['ReadonlyMap', new Map([['get', nullableParam(1)]])],
  ['WeakMap', new Map([['get', nullableParam(1)]])],
  ['WeakRef', new Map([['deref', nullableParam(0)]])],
]);
