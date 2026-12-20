// Controller decision 529: ES_PROTOTYPE_RETURNS and ES_STATIC_RETURNS, the return kinds rule 5d
// follows through a built-in inner result. Two oracles, neither read from the tables under test:
// - the examples the decision names (C-RESOLVE, decision 529's `now`), written out by hand;
// - the ES lib declarations themselves (typescript/lib/lib.esnext.d.ts and everything it
//   references), parsed with the TypeScript parser: for each (K, N) the nearest interface that
//   declares N (K's own declarations merged, else its `extends` bases, else Object's), every
//   overload's declared return type with the `undefined` and `null` members of a union removed. All
//   must name the same built-in key; any type parameter, `any`, `unknown`, `void`, `this` of another
//   type, a union of two types, or a type with no key is `open` and must be absent from the table.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ES_PROTOTYPE_MEMBERS, ES_PROTOTYPE_RETURNS, ES_STATIC_RETURNS } from './es-prototypes';

const words = (line: string): readonly string[] => line.split(/\s+/).filter((word) => word !== '');

const ITERATORS = words('ArrayIterator MapIterator SetIterator');

// decision 529's own examples: `self`, `builtin` B, `iterator` I, and `open` (absent).
const NAMED = `
Array filter Array
Array slice Array
Array concat Array
Array toSorted Array
Array toReversed Array
Array toSpliced Array
Array with Array
Array flat Array
Array map Array
Array flatMap Array
Array sort Array
Array reverse Array
Array fill Array
Array copyWithin Array
ReadonlyArray filter Array
ReadonlyArray map Array
ReadonlyArray slice Array
Map set Map
Set add Set
Promise then Promise
Promise catch Promise
Promise finally Promise
String split Array
String trim String
String slice String
String replace String
String padEnd String
String toLowerCase String
Array join String
Number toFixed String
Array includes Boolean
Map has Boolean
RegExp test Boolean
Array keys ArrayIterator
Array entries ArrayIterator
Array values ArrayIterator
Map keys MapIterator
Map values MapIterator
Map entries MapIterator
Array find -
Array at -
Array pop -
Array shift -
Array reduce -
Map get -
`;
const NAMED_STATIC = `
Object keys Array
Object entries Array
Object values Array
Array from Array
Array of Array
JSON stringify String
JSON parse -
`;

const tableRows = (raw: string): (readonly string[])[] =>
  raw
    .trim()
    .split('\n')
    .map((line) => words(line));

describe('decision 529: the return kinds the decision names', () => {
  it.each(tableRows(NAMED).map((row) => [row.join(' '), row]))('%s', (_label, row) => {
    const [key = '', member = '', want = ''] = row;
    expect(ES_PROTOTYPE_RETURNS.get(key)?.get(member) ?? '-').toBe(want);
  });
  it.each(tableRows(NAMED_STATIC).map((row) => [row.join(' '), row]))(
    'static %s',
    (_label, row) => {
      const [key = '', member = '', want = ''] = row;
      expect(ES_STATIC_RETURNS.get(key)?.get(member) ?? '-').toBe(want);
    },
  );
});

// ---- the lib oracle -------------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const LIB_DIR = join(dirname(require.resolve('typescript/package.json')), 'lib');

function add<T>(map: Map<string, T[]>, key: string, value: T): void {
  map.set(key, [...(map.get(key) ?? []), value]);
}

interface Lib {
  readonly interfaces: ReadonlyMap<string, readonly ts.InterfaceDeclaration[]>;
  readonly functions: ReadonlyMap<string, readonly ts.FunctionDeclaration[]>;
}

/** An empty root file: with no root, the program loads no lib. */
const ROOT = '/decision-529-root.ts';

/** Every `interface X` (top level or in `declare global`) and `declare namespace NS { function }`. */
function readLib(): Lib {
  const options: ts.CompilerOptions = { lib: ['lib.esnext.d.ts'], noEmit: true, types: [] };
  const host = ts.createCompilerHost(options);
  const libFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, language) =>
    fileName === ROOT ? ts.createSourceFile(fileName, '', language) : libFile(fileName, language);
  host.fileExists = (fileName) => fileName === ROOT || ts.sys.fileExists(fileName);
  const program = ts.createProgram([ROOT], options, host);
  const interfaces = new Map<string, ts.InterfaceDeclaration[]>();
  const functions = new Map<string, ts.FunctionDeclaration[]>();
  const flat = (statements: readonly ts.Statement[]): ts.Statement[] =>
    statements.flatMap((statement) =>
      ts.isModuleDeclaration(statement) &&
      statement.name.text === 'global' &&
      statement.body !== undefined &&
      ts.isModuleBlock(statement.body)
        ? flat(statement.body.statements)
        : [statement],
    );
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(LIB_DIR.replaceAll('\\', '/'))) continue;
    for (const statement of flat(file.statements)) {
      if (ts.isInterfaceDeclaration(statement)) add(interfaces, statement.name.text, statement);
      else if (
        ts.isModuleDeclaration(statement) &&
        statement.body !== undefined &&
        ts.isModuleBlock(statement.body)
      ) {
        for (const inner of statement.body.statements) {
          if (ts.isFunctionDeclaration(inner) && inner.name !== undefined) {
            add(functions, `${statement.name.text}.${inner.name.text}`, inner);
          }
        }
      }
    }
  }
  return { interfaces, functions };
}

const entityText = (name: ts.EntityName | ts.Expression): string => {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isQualifiedName(name)) return `${entityText(name.left)}.${name.right.text}`;
  if (ts.isPropertyAccessExpression(name))
    return `${entityText(name.expression)}.${name.name.text}`;
  return '?';
};

const memberName = (name: ts.PropertyName | undefined): string | undefined =>
  name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;

interface Declared {
  readonly member: ts.TypeElement;
  readonly owner: ts.InterfaceDeclaration;
}

/** N on interface `name`: its own merged declarations, else the nearest base's that has one. */
function declarationsOf(
  lib: Lib,
  name: string,
  member: string,
  seen = new Set<string>(),
): Declared[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const decls = lib.interfaces.get(name) ?? [];
  const own = decls.flatMap((owner) =>
    owner.members.filter((m) => memberName(m.name) === member).map((m) => ({ member: m, owner })),
  );
  if (own.length > 0) return own;
  for (const owner of decls) {
    for (const clause of owner.heritageClauses ?? []) {
      for (const base of clause.types) {
        const found = declarationsOf(lib, entityText(base.expression), member, seen);
        if (found.length > 0) return found;
      }
    }
  }
  return [];
}

const KEY_NAMES = new Set([...ES_PROTOTYPE_MEMBERS.keys(), ...ITERATORS]);
const OPEN = '-';

/** The key a declared return type names, or OPEN. `self` is the interface that declares it. */
function kindOf(node: ts.TypeNode | undefined, params: ReadonlySet<string>, self: string): string {
  if (node === undefined) return OPEN;
  if (ts.isTypePredicateNode(node)) return node.assertsModifier === undefined ? 'Boolean' : OPEN;
  if (ts.isParenthesizedTypeNode(node)) return kindOf(node.type, params, self);
  if (ts.isUnionTypeNode(node)) {
    const rest = node.types.filter(
      (t) =>
        t.kind !== ts.SyntaxKind.UndefinedKeyword &&
        !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword),
    );
    const [only] = rest;
    return rest.length === 1 && only !== undefined ? kindOf(only, params, self) : OPEN;
  }
  if (node.kind === ts.SyntaxKind.StringKeyword) return 'String';
  if (node.kind === ts.SyntaxKind.NumberKeyword) return 'Number';
  if (node.kind === ts.SyntaxKind.BooleanKeyword) return 'Boolean';
  if (node.kind === ts.SyntaxKind.BigIntKeyword) return 'BigInt';
  if (node.kind === ts.SyntaxKind.SymbolKeyword) return 'Symbol';
  if (ts.isThisTypeNode(node)) return `this:${self}`;
  if (ts.isArrayTypeNode(node) || ts.isTupleTypeNode(node)) return 'Array';
  if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) {
    return ts.isArrayTypeNode(node.type) || ts.isTupleTypeNode(node.type) ? 'ReadonlyArray' : OPEN;
  }
  if (ts.isTypeReferenceNode(node)) {
    const name = entityText(node.typeName);
    return !params.has(name) && KEY_NAMES.has(name) ? name : OPEN;
  }
  return OPEN;
}

const paramNames = (list: ts.NodeArray<ts.TypeParameterDeclaration> | undefined): string[] =>
  (list ?? []).map((p) => p.name.text);

/** Every overload's kind; one shared key, else OPEN. `this` counts only on `key` itself. */
function agreed(decls: readonly Declared[], key: string | undefined): string {
  const kinds = new Set<string>();
  for (const { member, owner } of decls) {
    const signature = ts.isMethodSignature(member)
      ? member
      : ts.isPropertySignature(member) &&
          member.type !== undefined &&
          ts.isFunctionTypeNode(member.type)
        ? member.type
        : undefined;
    if (signature === undefined) return OPEN;
    const params = new Set([
      ...paramNames(signature.typeParameters),
      ...paramNames(owner.typeParameters),
    ]);
    const kind = kindOf(signature.type, params, owner.name.text);
    kinds.add(kind.startsWith('this:') ? (kind.slice(5) === key ? key : OPEN) : kind);
  }
  const [only] = kinds;
  return kinds.size === 1 && only !== undefined ? only : OPEN;
}

const ITERATOR_MEMBERS = words(
  'next drop every filter find flatMap forEach map reduce some take toArray hasOwnProperty isPrototypeOf propertyIsEnumerable toLocaleString toString valueOf',
);

function libPrototypeReturns(lib: Lib): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  const keys: [string, readonly string[]][] = [
    ...[...ES_PROTOTYPE_MEMBERS].map(([key, set]): [string, readonly string[]] => [key, [...set]]),
    ...ITERATORS.map((key): [string, readonly string[]] => [key, ITERATOR_MEMBERS]),
  ];
  for (const [key, members] of keys) {
    for (const member of members) {
      let decls = declarationsOf(lib, key, member);
      if (decls.length === 0) decls = declarationsOf(lib, 'Object', member);
      const kind = decls.length === 0 ? OPEN : agreed(decls, key);
      if (kind === OPEN) continue;
      const row = out.get(key) ?? new Map<string, string>();
      row.set(member, kind);
      out.set(key, row);
    }
  }
  return out;
}

/** ES_STATIC_MEMBERS' names, read from ts-path.ts's text (the table is not exported). */
function staticNames(): Readonly<Record<string, string>> {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ts-path.ts'), 'utf8');
  const from = source.indexOf('const ES_STATIC_MEMBERS');
  const block = source.slice(from, source.indexOf(']);', from));
  const out: Record<string, string> = {};
  for (const match of block.matchAll(/\[\s*'(\w+)',\s*words\(`([^`]*)`\)/g)) {
    out[match[1] ?? ''] = match[2] ?? '';
  }
  return out;
}
const STATIC_NAMES = staticNames();

function libStaticReturns(lib: Lib): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const [object, names] of Object.entries(STATIC_NAMES)) {
    const iface = lib.interfaces.has(`${object}Constructor`) ? `${object}Constructor` : object;
    for (const member of words(names)) {
      const decls = declarationsOf(lib, iface, member);
      let kind = OPEN;
      if (decls.length > 0) kind = agreed(decls, undefined);
      else {
        const fns = lib.functions.get(`${object}.${member}`) ?? [];
        const kinds = new Set(
          fns.map((fn) => kindOf(fn.type, new Set(paramNames(fn.typeParameters)), object)),
        );
        const [only] = kinds;
        kind = kinds.size === 1 && only !== undefined && !only.startsWith('this:') ? only : OPEN;
      }
      if (kind === OPEN) continue;
      const row = out.get(object) ?? new Map<string, string>();
      row.set(member, kind);
      out.set(object, row);
    }
  }
  return out;
}

const flatten = (table: ReadonlyMap<string, ReadonlyMap<string, string>>): string[] =>
  [...table]
    .flatMap(([key, row]) => [...row].map(([member, kind]) => `${key}#${member} -> ${kind}`))
    .toSorted();

describe('decision 529: the return kinds equal the ES lib declarations', () => {
  const lib = readLib();

  it('reads the lib (anti-vacuity: Array, String, ObjectConstructor and Reflect are found)', () => {
    expect(readdirSync(LIB_DIR).includes('lib.esnext.d.ts')).toBe(true);
    for (const name of ['Array', 'String', 'ObjectConstructor', 'IteratorObject']) {
      expect(`${name}: ${String(lib.interfaces.has(name))}`).toBe(`${name}: true`);
    }
    expect(lib.functions.has('Reflect.ownKeys')).toBe(true);
    expect(Object.keys(STATIC_NAMES).length).toBeGreaterThan(15);
    expect(words(STATIC_NAMES.Object ?? '')).toContain('keys');
  });

  it('ES_PROTOTYPE_RETURNS lists exactly the non-open (K, N) the lib declares', () => {
    expect(flatten(ES_PROTOTYPE_RETURNS)).toEqual(flatten(libPrototypeReturns(lib)));
  });

  it('ES_STATIC_RETURNS lists exactly the non-open (NS, N) the lib declares', () => {
    expect(flatten(ES_STATIC_RETURNS)).toEqual(flatten(libStaticReturns(lib)));
  });

  it('every result key is itself a key of ES_PROTOTYPE_MEMBERS', () => {
    const results = [...ES_PROTOTYPE_RETURNS.values(), ...ES_STATIC_RETURNS.values()].flatMap(
      (row) => [...row.values()],
    );
    expect(results.length).toBeGreaterThan(0);
    expect(results.filter((key) => !ES_PROTOTYPE_MEMBERS.has(key))).toEqual([]);
  });

  it('every listed member is a member of its key (prototype) or of ES_STATIC_MEMBERS (static)', () => {
    const problems: string[] = [];
    for (const [key, row] of ES_PROTOTYPE_RETURNS) {
      for (const member of row.keys()) {
        if (ES_PROTOTYPE_MEMBERS.get(key)?.has(member) !== true) problems.push(`${key}#${member}`);
      }
    }
    for (const [object, row] of ES_STATIC_RETURNS) {
      for (const member of row.keys()) {
        if (!words(STATIC_NAMES[object] ?? '').includes(member))
          problems.push(`${object}.${member}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
