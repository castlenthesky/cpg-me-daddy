// BMO-229 R1-lib (decisions 378, 379, 406): ES_PROTOTYPE_MEMBERS. Expected members are the ECMA-262
// 16th edition (ES2025) sections 20-27 word lists in es-prototypes.ts, composed here per S5 (own
// list UNION the prototype chain). Nothing is read from the map to decide what it should hold.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ES_PROTOTYPE_MEMBERS } from './es-prototypes';

const words = (line: string): readonly string[] => line.split(' ').filter((word) => word !== '');

// Object.prototype (20.1.3). Every key unions this list.
const OBJECT = words(
  'hasOwnProperty isPrototypeOf propertyIsEnumerable toLocaleString toString valueOf',
);
const FUNCTION = words('apply bind call toString');
const BOOLEAN = words('toString valueOf');
const SYMBOL = words('toString valueOf');
const ERROR = words('toString');
const NUMBER = words('toExponential toFixed toLocaleString toPrecision toString valueOf');
const BIGINT = words('toLocaleString toString valueOf');
const DATE = words(
  'getDate getDay getFullYear getHours getMilliseconds getMinutes getMonth getSeconds getTime getTimezoneOffset getUTCDate getUTCDay getUTCFullYear getUTCHours getUTCMilliseconds getUTCMinutes getUTCMonth getUTCSeconds setDate setFullYear setHours setMilliseconds setMinutes setMonth setSeconds setTime setUTCDate setUTCFullYear setUTCHours setUTCMilliseconds setUTCMinutes setUTCMonth setUTCSeconds toDateString toISOString toJSON toLocaleDateString toLocaleString toLocaleTimeString toString toTimeString toUTCString valueOf',
);
const STRING = words(
  'at charAt charCodeAt codePointAt concat endsWith includes indexOf isWellFormed lastIndexOf localeCompare match matchAll normalize padEnd padStart repeat replace replaceAll search slice split startsWith substring toLocaleLowerCase toLocaleUpperCase toLowerCase toString toUpperCase toWellFormed trim trimEnd trimStart valueOf',
);
const REGEXP = words('exec test toString');
const ARRAY = words(
  'at concat copyWithin entries every fill filter find findIndex findLast findLastIndex flat flatMap forEach includes indexOf join keys lastIndexOf map pop push reduce reduceRight reverse shift slice some sort splice toLocaleString toReversed toSorted toSpliced toString unshift values with',
);
const TYPED = words(
  'at copyWithin entries every fill filter find findIndex findLast findLastIndex forEach includes indexOf join keys lastIndexOf map reduce reduceRight reverse set slice some sort subarray toLocaleString toReversed toSorted toString values with',
);
const MAP = words('clear delete entries forEach get has keys set values');
const SET = words(
  'add clear delete difference entries forEach has intersection isDisjointFrom isSubsetOf isSupersetOf keys symmetricDifference union values',
);
const WEAKMAP = words('delete get has set');
const WEAKSET = words('add delete has');
const ARRAY_BUFFER = words('resize slice transfer transferToFixedLength');
const SHARED_ARRAY_BUFFER = words('grow slice');
const DATA_VIEW = words(
  'getBigInt64 getBigUint64 getFloat16 getFloat32 getFloat64 getInt8 getInt16 getInt32 getUint8 getUint16 getUint32 setBigInt64 setBigUint64 setFloat16 setFloat32 setFloat64 setInt8 setInt16 setInt32 setUint8 setUint16 setUint32',
);
const WEAK_REF = words('deref');
const FINALIZATION_REGISTRY = words('register unregister');
const PROMISE = words('catch finally then');

const ARRAY_WRITES = words('copyWithin fill pop push reverse shift sort splice unshift');
const MAP_WRITES = words('clear delete set');
const SET_WRITES = words('add clear delete');

const TYPED_ARRAYS = words(
  'BigInt64Array BigUint64Array Float16Array Float32Array Float64Array Int8Array Int16Array Int32Array Uint8Array Uint8ClampedArray Uint16Array Uint32Array',
);
// Decision 529: the lib iterator interfaces a built-in member returns. Each is its own key: `next`
// (%ArrayIteratorPrototype% 23.1.5.2, %MapIteratorPrototype% 24.1.5.2, %SetIteratorPrototype%
// 24.2.6.2) union %Iterator.prototype%'s methods (27.1.4) union Object.
const ITERATOR = words('next drop every filter find flatMap forEach map reduce some take toArray');
const ITERATORS = words('ArrayIterator MapIterator SetIterator');
// Native errors (20.5.6) and AggregateError (20.5.7): no methods of their own.
const ERRORS = words(
  'AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError',
);

const OWN: Readonly<Record<string, readonly string[]>> = {
  Object: OBJECT,
  Function: FUNCTION,
  Boolean: BOOLEAN,
  Symbol: SYMBOL,
  Error: ERROR,
  Number: NUMBER,
  BigInt: BIGINT,
  Date: DATE,
  String: STRING,
  RegExp: REGEXP,
  Array: ARRAY,
  Map: MAP,
  Set: SET,
  WeakMap: WEAKMAP,
  WeakSet: WEAKSET,
  ArrayBuffer: ARRAY_BUFFER,
  SharedArrayBuffer: SHARED_ARRAY_BUFFER,
  DataView: DATA_VIEW,
  WeakRef: WEAK_REF,
  FinalizationRegistry: FINALIZATION_REGISTRY,
  Promise: PROMISE,
};

const union = (...lists: readonly (readonly string[])[]): readonly string[] =>
  [...new Set(lists.flat())].toSorted();

const minus = (list: readonly string[], drop: readonly string[]): readonly string[] => {
  const gone = new Set(drop);
  return list.filter((name) => !gone.has(name));
};

/** S5: own list UNION Object; the seven errors also UNION Error; typed arrays use %TypedArray%. */
function expectedMembers(key: string): readonly string[] {
  if (TYPED_ARRAYS.includes(key)) return union(TYPED, OBJECT);
  if (ERRORS.includes(key)) return union(ERROR, OBJECT);
  if (ITERATORS.includes(key)) return union(ITERATOR, OBJECT);
  if (key === 'ReadonlyArray') return union(minus(ARRAY, ARRAY_WRITES), OBJECT);
  if (key === 'ReadonlyMap') return union(minus(MAP, MAP_WRITES), OBJECT);
  if (key === 'ReadonlySet') return union(minus(SET, SET_WRITES), OBJECT);
  const own = OWN[key];
  if (own === undefined) throw new Error(`no own list for ${key}`);
  return union(own, OBJECT);
}

const KEYS = [
  ...Object.keys(OWN),
  ...ERRORS,
  'ReadonlyArray',
  'ReadonlyMap',
  'ReadonlySet',
  ...TYPED_ARRAYS,
  ...ITERATORS,
].toSorted();

const METHOD_LINE = /^ {4}([A-Za-z_$][\w$]*)(?:<|\()/;

/** Methods declared in every `interface Name` block of the lib text. A typo guard, not the oracle. */
function methodsIn(source: string, name: string): ReadonlySet<string> {
  const found = new Set<string>();
  const lines = source.split('\n');
  const header = new RegExp(`^interface ${name}\\b`);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || !header.test(line)) continue;
    let openAt = index;
    while (openAt < lines.length && !(lines[openAt] ?? '').includes('{')) openAt += 1;
    const open = lines[openAt];
    if (open === undefined) break;
    if (open.includes('}')) continue;
    for (let bodyAt = openAt + 1; bodyAt < lines.length; bodyAt += 1) {
      const body = lines[bodyAt];
      if (body === undefined || body === '}') break;
      const method = METHOD_LINE.exec(body)?.[1];
      if (method !== undefined) found.add(method);
    }
  }
  return found;
}

function libMethods(): ReadonlyMap<string, ReadonlySet<string>> {
  const dir = join(dirname(require.resolve('typescript/package.json')), 'lib');
  const source = readdirSync(dir)
    .filter((file) => file.startsWith('lib.es') && file.endsWith('.d.ts'))
    .map((file) => readFileSync(join(dir, file), 'utf8'))
    .join('\n');
  const out = new Map<string, ReadonlySet<string>>();
  for (const name of KEYS) out.set(name, methodsIn(source, name));
  return out;
}

/** lib.esnext.iterator.d.ts, where IteratorObject's helpers are declared inside `declare global`. */
const LIB_ITERATOR = readFileSync(
  join(dirname(require.resolve('typescript/package.json')), 'lib', 'lib.esnext.iterator.d.ts'),
  'utf8',
);
const ITERATOR_HELPER = (member: string): RegExp => new RegExp(`\\n {8}${member}[<(]`);

function declared(
  libs: ReadonlyMap<string, ReadonlySet<string>>,
  key: string,
  member: string,
): boolean {
  if (libs.get(key)?.has(member) === true) return true;
  if (libs.get('Object')?.has(member) === true) return true;
  if (ITERATORS.includes(key))
    return member === 'next' || ITERATOR_HELPER(member).test(LIB_ITERATOR);
  return ERRORS.includes(key) && libs.get('Error')?.has(member) === true;
}

describe('ES_PROTOTYPE_MEMBERS (BMO-229 R1-lib)', () => {
  it('has the 43 ES2025 keys and the 3 iterator keys of decision 529, each the sorted own list unioned along the prototype chain', () => {
    const problems: string[] = [];
    if (KEYS.length !== 46) problems.push(`oracle has ${String(KEYS.length)} keys`);
    const gotKeys = [...ES_PROTOTYPE_MEMBERS.keys()].toSorted();
    if (gotKeys.join(' ') !== KEYS.join(' ')) {
      problems.push(`keys: ${gotKeys.join(' ') || '(empty)'}`);
    }
    for (const key of KEYS) {
      const have = ES_PROTOTYPE_MEMBERS.get(key);
      const got = have === undefined ? [] : [...have].toSorted();
      const want = expectedMembers(key);
      if (got.join(' ') !== want.join(' ')) {
        problems.push(`${key}: [${got.join(' ')}]`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('every listed member is a method of interface K, Object, or Error for the seven errors', () => {
    const problems: string[] = [];
    // Anti-vacuity: an empty SEAT would otherwise make "every member" succeed.
    if (ES_PROTOTYPE_MEMBERS.size === 0) problems.push('ES_PROTOTYPE_MEMBERS is empty');
    const libs = libMethods();
    for (const key of KEYS) {
      const listed = ES_PROTOTYPE_MEMBERS.get(key);
      if (listed === undefined || listed.size === 0) {
        problems.push(`${key}: no members`);
        continue;
      }
      for (const member of listed) {
        if (!declared(libs, key, member)) problems.push(`${key}.${member} is not in lib.es*.d.ts`);
      }
    }
    // The oracle's own words, so a typo in the lists above fails even once the map is filled.
    for (const key of KEYS) {
      for (const member of expectedMembers(key)) {
        if (!declared(libs, key, member)) problems.push(`oracle ${key}.${member} is not declared`);
      }
    }
    expect(problems).toEqual([]);
  });
});
