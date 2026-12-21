// Controller decision 533: ES_ELEMENT_RETURNS, per (K, N), which of K's own type parameters the
// lib's declared return names and whether `| undefined` comes with it. Two oracles, neither read
// from the table under test:
// - the members the decision names (C-RESOLVE, decision 533's `now`), written out by hand;
// - the ES lib declarations (typescript/lib/lib.esnext.d.ts and everything it references), parsed
//   with the TypeScript parser: for each (K, N) the nearest interface that declares N (K's own
//   declarations merged, else its `extends` bases), every overload's return type with the
//   `undefined` and `null` members of a union removed. Every overload must name the same type
//   parameter of the declaring interface (never one of the method's own, such as find's S), with no
//   type arguments, and agree on whether a `null` or `undefined` member was removed.
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ES_ELEMENT_RETURNS, ES_PROTOTYPE_MEMBERS } from './es-prototypes';

const words = (line: string): readonly string[] => line.split(/\s+/).filter((word) => word !== '');

// K N want: `<index>` and `?` when nullable, `-` when absent (open).
const NAMED = `
Array pop 0?
Array shift 0?
Array at 0?
ReadonlyArray at 0?
Map get 1?
ReadonlyMap get 1?
WeakMap get 1?
WeakRef deref 0?
Array find -
Array findLast -
Array reduce -
Array reduceRight -
ReadonlyArray find -
ReadonlyArray reduce -
Array filter -
Array includes -
Set has -
Map has -
Map set -
Promise then -
String at -
Int8Array at -
`;

const shown = (entry: { readonly param: number; readonly nullable: boolean } | undefined): string =>
  entry === undefined ? '-' : `${String(entry.param)}${entry.nullable ? '?' : ''}`;

describe('decision 533: the element returns the decision names', () => {
  const rows = NAMED.trim()
    .split('\n')
    .map((line) => words(line));
  it.each(rows.map((row) => [row.join(' '), row]))('%s', (_label, row) => {
    const [key = '', member = '', want = ''] = row;
    expect(shown(ES_ELEMENT_RETURNS.get(key)?.get(member))).toBe(want);
  });
});

// ---- the lib oracle -------------------------------------------------------------------------------

const LIB_DIR = join(dirname(require.resolve('typescript/package.json')), 'lib');
const ROOT = '/decision-533-root.ts';

function readInterfaces(): ReadonlyMap<string, readonly ts.InterfaceDeclaration[]> {
  const options: ts.CompilerOptions = { lib: ['lib.esnext.d.ts'], noEmit: true, types: [] };
  const host = ts.createCompilerHost(options);
  const libFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, language) =>
    fileName === ROOT ? ts.createSourceFile(fileName, '', language) : libFile(fileName, language);
  host.fileExists = (fileName) => fileName === ROOT || ts.sys.fileExists(fileName);
  const program = ts.createProgram([ROOT], options, host);
  const out = new Map<string, ts.InterfaceDeclaration[]>();
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(LIB_DIR.replaceAll('\\', '/'))) continue;
    for (const statement of file.statements) {
      if (ts.isInterfaceDeclaration(statement)) {
        out.set(statement.name.text, [...(out.get(statement.name.text) ?? []), statement]);
      }
    }
  }
  return out;
}

interface Declared {
  readonly member: ts.TypeElement;
  readonly owner: ts.InterfaceDeclaration;
}

const memberName = (name: ts.PropertyName | undefined): string | undefined =>
  name !== undefined && ts.isIdentifier(name) ? name.text : undefined;

function declarationsOf(
  lib: ReadonlyMap<string, readonly ts.InterfaceDeclaration[]>,
  name: string,
  member: string,
  seen = new Set<string>(),
): Declared[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const decls = lib.get(name) ?? [];
  const own = decls.flatMap((owner) =>
    owner.members.filter((m) => memberName(m.name) === member).map((m) => ({ member: m, owner })),
  );
  if (own.length > 0) return own;
  for (const owner of decls) {
    for (const clause of owner.heritageClauses ?? []) {
      for (const base of clause.types) {
        if (!ts.isIdentifier(base.expression)) continue;
        const found = declarationsOf(lib, base.expression.text, member, seen);
        if (found.length > 0) return found;
      }
    }
  }
  return [];
}

/** One overload's element return, `<index>` or `<index>?`, else undefined. */
function overloadKind({ member, owner }: Declared): string | undefined {
  if (!ts.isMethodSignature(member) || member.type === undefined) return undefined;
  let node: ts.TypeNode = member.type;
  let nullable = false;
  if (ts.isUnionTypeNode(node)) {
    const rest = node.types.filter(
      (t) =>
        t.kind !== ts.SyntaxKind.UndefinedKeyword &&
        !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword),
    );
    const [only] = rest;
    if (rest.length !== 1 || only === undefined) return undefined;
    nullable = rest.length !== node.types.length;
    node = only;
  }
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName)) return undefined;
  if (node.typeArguments !== undefined) return undefined;
  const name = node.typeName.text;
  if ((member.typeParameters ?? []).some((p) => p.name.text === name)) return undefined;
  const index = (owner.typeParameters ?? []).findIndex((p) => p.name.text === name);
  return index < 0 ? undefined : `${String(index)}${nullable ? '?' : ''}`;
}

function libElementReturns(): string[] {
  const lib = readInterfaces();
  const out: string[] = [];
  for (const [key, members] of ES_PROTOTYPE_MEMBERS) {
    for (const member of members) {
      const decls = declarationsOf(lib, key, member);
      const kinds = new Set(decls.map(overloadKind));
      const [only] = kinds;
      if (decls.length > 0 && kinds.size === 1 && only !== undefined) {
        out.push(`${key}#${member} -> ${only}`);
      }
    }
  }
  return out.toSorted();
}

describe('decision 533: the element returns equal the ES lib declarations', () => {
  it('ES_ELEMENT_RETURNS lists exactly the (K, N) whose every overload names one type parameter of K', () => {
    const table = [...ES_ELEMENT_RETURNS].flatMap(([key, row]) =>
      [...row].map(([member, entry]) => `${key}#${member} -> ${shown(entry)}`),
    );
    const lib = libElementReturns();
    // Anti-vacuity: the oracle finds Map#get.
    expect(lib).toContain('Map#get -> 1?');
    expect(table.toSorted()).toEqual(lib);
  });

  it('every listed member is a member of its key', () => {
    const problems = [...ES_ELEMENT_RETURNS].flatMap(([key, row]) =>
      [...row.keys()].filter((member) => ES_PROTOTYPE_MEMBERS.get(key)?.has(member) !== true),
    );
    expect(problems).toEqual([]);
  });
});
