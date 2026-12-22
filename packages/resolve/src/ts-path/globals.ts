// The names the language and its hosts give a file without an import (rules 5, 6 and 7): the ECMAScript
// globals, their static members, and the host globals an external-root chain may start at.
//
// The ECMAScript globals (BMO-168, controller decision 334), ECMA-262 16th edition (ES2025) section
// 19, "The Global Object", and ECMA-402 12th edition section 8, "The Intl Object"; `boundLocally`,
// `symbolNamed` and the PLAIN import bindings (bindings.ts) are the only test of "bound in scope":

/** The words of a space-separated list. */
function words(text: string): ReadonlySet<string> {
  return new Set(text.trim().split(/\s+/));
}

/**
 * The global object's function properties: ECMA-262 16th edition (ES2025) section 19.2, "The Global
 * Object".
 *
 * - ES_GLOBAL_FUNCTIONS: 19.2's function properties (eval, isFinite, isNaN, parseFloat, parseInt,
 *   decodeURI, decodeURIComponent, encodeURI, encodeURIComponent).
 */
export const ES_GLOBAL_FUNCTIONS: ReadonlySet<string> = words(
  `eval isFinite isNaN parseFloat parseInt decodeURI decodeURIComponent encodeURI
  encodeURIComponent`,
);

/**
 * The global object's constructor properties: ECMA-262 16th edition (ES2025) section 19.3.
 *
 * - ES_GLOBAL_CONSTRUCTORS: 19.3's constructor properties (AggregateError, Array, ..., WeakSet).
 */
export const ES_GLOBAL_CONSTRUCTORS: ReadonlySet<string> = words(
  `AggregateError Array ArrayBuffer BigInt BigInt64Array BigUint64Array Boolean DataView Date Error
  EvalError FinalizationRegistry Float16Array Float32Array Float64Array Function Int8Array Int16Array
  Int32Array Iterator Map Number Object Promise Proxy RangeError ReferenceError RegExp Set
  SharedArrayBuffer String Symbol SyntaxError TypeError Uint8Array Uint8ClampedArray Uint16Array
  Uint32Array URIError WeakMap WeakRef WeakSet`,
);

const TYPED_ARRAYS = words(
  `BigInt64Array BigUint64Array Float16Array Float32Array Float64Array Int8Array Int16Array
  Int32Array Uint8Array Uint8ClampedArray Uint16Array Uint32Array`,
);

/** The constructors among Intl's members: ECMA-402 12th edition section 8, "The Intl Object". */
export const INTL_CONSTRUCTORS: ReadonlySet<string> = words(
  `Collator DateTimeFormat DisplayNames DurationFormat ListFormat Locale NumberFormat PluralRules
  RelativeTimeFormat Segmenter`,
);

/**
 * Each object's own function-valued properties: ECMA-262 16th edition (ES2025) section 19 (the 19.3
 * constructors that have any, and 19.4's objects), and ECMA-402 12th edition section 8 for Intl.
 *
 * - ES_STATIC_MEMBERS: for each 19.3 constructor and each 19.4 object (Atomics, JSON, Math,
 *   Reflect), and for Intl, the function-valued properties the edition gives that object itself (its
 *   "Properties of the X Constructor" or the object's own section), each typed-array constructor
 *   with %TypedArray%'s `from` and `of`; a constructor with none has an empty list.
 *   INTL_CONSTRUCTORS: the constructors among Intl's members (Collator, DateTimeFormat,
 *   DisplayNames, DurationFormat, ListFormat, Locale, NumberFormat, PluralRules,
 *   RelativeTimeFormat, Segmenter). 19.1's values
 *   (globalThis, Infinity, NaN, undefined) and every host global are in no table.
 */
export const ES_STATIC_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Array', words(`from isArray of`)],
  ['ArrayBuffer', words(`isView`)],
  ['BigInt', words(`asIntN asUintN`)],
  ['Date', words(`UTC now parse`)],
  ['Iterator', words(`from`)],
  ['Map', words(`groupBy`)],
  ['Number', words(`isFinite isInteger isNaN isSafeInteger parseFloat parseInt`)],
  [
    'Object',
    words(`assign create defineProperties defineProperty entries freeze fromEntries
    getOwnPropertyDescriptor getOwnPropertyDescriptors getOwnPropertyNames getOwnPropertySymbols
    getPrototypeOf groupBy hasOwn is isExtensible isFrozen isSealed keys preventExtensions seal
    setPrototypeOf values`),
  ],
  ['Promise', words(`all allSettled any race reject resolve try withResolvers`)],
  ['Proxy', words(`revocable`)],
  ['RegExp', words(`escape`)],
  ['String', words(`fromCharCode fromCodePoint raw`)],
  ['Symbol', words(`for keyFor`)],
  ...[...TYPED_ARRAYS].map((name) => [name, words(`from of`)] as const),
  [
    'Atomics',
    words(
      `add and compareExchange exchange isLockFree load notify or store sub wait waitAsync xor`,
    ),
  ],
  ['JSON', words(`parse stringify`)],
  [
    'Math',
    words(`abs acos acosh asin asinh atan atanh atan2 cbrt ceil clz32 cos cosh exp expm1 floor fround
    f16round hypot imul log log1p log10 log2 max min pow random round sign sin sinh sqrt tan tanh
    trunc`),
  ],
  [
    'Reflect',
    words(`apply construct defineProperty deleteProperty get getOwnPropertyDescriptor getPrototypeOf
    has isExtensible ownKeys preventExtensions set setPrototypeOf`),
  ],
  ['Intl', new Set([...INTL_CONSTRUCTORS, 'getCanonicalLocales', 'supportedValuesOf'])],
]);

/**
 * REAL (BMO-229 R1g, controller decision 418): the host globals an external-root receiver chain may
 * be rooted at when nothing in the file binds the name. Not the global object itself (`globalThis`,
 * `window`, `self`, `global`): a workspace adds its own members there (`declare global`, a classic
 * script's top-level function), so a member of one is no host's.
 */
export const HOST_GLOBAL_ROOTS: ReadonlySet<string> = words(
  `console process Bun Deno document navigator`,
);
