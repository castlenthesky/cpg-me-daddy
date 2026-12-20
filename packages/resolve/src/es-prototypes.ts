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
 * Keys, exactly 43: Object, Function, Boolean, Symbol, Error, AggregateError, EvalError, RangeError,
 * ReferenceError, SyntaxError, TypeError, URIError, Number, BigInt, Date, String, RegExp, Array,
 * ReadonlyArray, Map, ReadonlyMap, Set, ReadonlySet, WeakMap, WeakSet, ArrayBuffer, SharedArrayBuffer,
 * DataView, WeakRef, FinalizationRegistry, Promise, and the 12 typed arrays BigInt64Array,
 * BigUint64Array, Float16Array, Float32Array, Float64Array, Int8Array, Int16Array, Int32Array,
 * Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array.
 *
 * REAL (BMO-229 R1-lib): each key's set is its own list union Object.prototype's; the seven error
 * keys also union Error.prototype's `toString`; a typed-array key is %TypedArray%'s list union
 * Object's. ReadonlyArray, ReadonlyMap and ReadonlySet drop the methods whose algorithm writes
 * `this`, then union Object's list.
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
]);

/**
 * SEAT (controller decision 529): per built-in key K and member N, the built-in key K' a call of N
 * on K returns, read from the ES lib declarations over every overload. A member absent here is
 * `open`: rule 5d refuses a chain through it.
 */
export const ES_PROTOTYPE_RETURNS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map();

/**
 * SEAT (controller decision 529): per ES global object NS (a constructor or a namespace object) and
 * its own member N, the built-in key K' a call of `NS.N` returns. A member absent here is `open`.
 */
export const ES_STATIC_RETURNS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map();
