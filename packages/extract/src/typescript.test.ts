// The TypeScript and TSX adapter's surface (U6b.1a, sprint 84, controller decision 201): one table for
// two grammar ids, the MODULE name rule, and the CoverageManifest. Expected values come from C-EXTRACT
// (I13 totality, the dispositions), decision 201 (declarations; every construct read and not emitted
// is a declared gap), decision 203 (sprint 85: import statements and `export ... from` are IMPORTs,
// DECLARES from their container; dynamic and type-level `import()`, `require()`, import aliases and
// imports in a namespace, module or ambient block are gaps; calls stay sprint 88's), C-PARSE I5 and
// Q2 (`.ts`/`.mts`/`.cts` are typescript, `.tsx` is tsx, javascript keeps no adapter) and the ladder's
// rung 10 (`main.ts` is the MODULE `main`). The table on real trees is typescript-decl.test.ts and
// typescript-imports.test.ts; the corpus is ladder.test.ts.
import { EDGE_TYPES, NODE_LABELS, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { CoverageManifest, Disposition } from './contract';
import { createExtractor } from './extractor';
import { javaScriptAdapter } from './javascript';
import { pythonAdapter } from './python';
import { ADAPTER_GRAMMARS, adapterFor } from './registry';
import { makeTypeScriptAdapter, tsxAdapter, typeScriptAdapter } from './typescript';
import { EXTRACT_CONTRACT_VERSION } from './version';

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}

const LABELS: string[] = NODE_LABELS.map((n) => n.label);
const EDGES: string[] = EDGE_TYPES.map((e) => e.type);

const BOTH = [
  ['typescript', typeScriptAdapter],
  ['tsx', tsxAdapter],
] as const;

describe('the typescript and tsx adapters (decision 201)', () => {
  it.each(BOTH)('%s: its grammar id, the one SYMBOL language, the program root', (grammarId, a) => {
    expect(a.grammarId).toBe(grammarId);
    expect(a.language).toBe('typescript');
    expect(a.moduleRootType).toBe('program');
  });

  // J1 (BMO-170 part 1, decision 338): javascript has its own adapter, the fourth entry, not theirs.
  it('are the registry entries for typescript and tsx, after python; javascript has its own', () => {
    expect(ADAPTER_GRAMMARS).toEqual(['python', 'typescript', 'tsx', 'javascript', 'csharp']);
    expect(adapterFor('typescript')).toBe(typeScriptAdapter);
    expect(adapterFor('tsx')).toBe(tsxAdapter);
    expect(adapterFor('javascript')).toBe(javaScriptAdapter);
    expect(createExtractor().grammars).toEqual([
      'python',
      'typescript',
      'tsx',
      'javascript',
      'csharp',
    ]);
  });

  it('makes an adapter for either grammar id that agrees with the registered one', () => {
    const made = makeTypeScriptAdapter('tsx');
    expect(made.grammarId).toBe('tsx');
    expect(made.language).toBe('typescript');
    expect(made.coverage().grammarId).toBe('tsx');
    expect(made.coverage().nodes).toEqual(tsxAdapter.coverage().nodes);
  });
});

describe("the MODULE's name: the workspace path without its TypeScript extension", () => {
  it.each([
    ['main.ts', 'main'],
    ['util.ts', 'util'],
    ['view.tsx', 'view'],
    ['src/api/routes.ts', 'src/api/routes'],
    ['lib/a.mts', 'lib/a'],
    ['lib/a.cts', 'lib/a'],
    ['types.d.ts', 'types'],
    ['src/env.d.mts', 'src/env'],
    ['src/env.d.cts', 'src/env'],
    ['Upper.TS', 'Upper'],
    ['Page.TSX', 'Page'],
    ['a.b.ts', 'a.b'],
    ['src/index.ts', 'src/index'],
    ['README', 'README'],
    ['a.js', 'a.js'],
    ['d.ts', 'd'],
    // Review round 2: only the last extension, anchored at the end; `.d.` only before ts/mts/cts;
    // every branch case-insensitive.
    ['pkg.ts/mod.ts', 'pkg.ts/mod'],
    ['a.ts.bak', 'a.ts.bak'],
    ['a.d.tsx', 'a.d'],
    ['a.ts.d.ts', 'a.ts'],
    ['types.D.TS', 'types'],
    ['x.MTS', 'x'],
    ['y.D.CTS', 'y'],
  ])('%s is %s', (path, name) => {
    expect(typeScriptAdapter.moduleName(wsPath(path))).toBe(name);
    expect(tsxAdapter.moduleName(wsPath(path))).toBe(name);
  });
});

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const emits = (manifest: CoverageManifest, key: string): Disposition | undefined =>
  (manifest.nodes as Record<string, Disposition>)[key] ??
  (manifest.edges as Record<string, Disposition>)[key];

describe('the CoverageManifest (I13, decision 201)', () => {
  it.each(BOTH)('%s: under the contract version, total over 20 labels and 25 edges', (id, a) => {
    const manifest = a.coverage();
    expect(manifest.contractVersion).toBe(EXTRACT_CONTRACT_VERSION);
    expect(manifest.grammarId).toBe(id);
    expect(Object.keys(manifest.nodes).toSorted()).toEqual(LABELS.toSorted());
    expect(Object.keys(manifest.edges).toSorted()).toEqual(EDGES.toSorted());
    expect([LABELS.length, EDGES.length]).toEqual([20, 25]);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(a.coverage()).toBe(manifest);
  });

  it.each(BOTH)('%s: each label and edge in its state', (_id, a) => {
    const manifest = a.coverage();
    const state = (key: string) => {
      const d = emits(manifest, key);
      if (d === undefined) return undefined;
      if (d.state === 'not-mine') return `not-mine ${d.owner}`;
      if (d.state === 'declared-not-emitted') return `declared-not-emitted ${d.trackingId}`;
      return 'emits';
    };
    const keys = [...LABELS, ...EDGES];
    expect(Object.fromEntries(keys.map((k) => [k, state(k)]))).toEqual({
      DIRECTORY: 'not-mine filesystem-tier',
      FILE: 'not-mine filesystem-tier',
      MODULE: 'emits',
      TYPE_DECL: 'emits',
      METHOD: 'emits',
      PARAM: 'emits',
      MEMBER: 'emits',
      CALL: 'emits',
      IMPORT: 'emits',
      SYMBOL: 'emits',
      COMMUNITY: 'not-mine analysis-pass',
      TAG: 'not-mine meta',
      UNKNOWN: 'emits',
      META_DATA: 'not-mine meta',
      MANIFEST: 'not-mine manifest-pass',
      PACKAGE: 'not-mine manifest-pass',
      STATEMENT: 'emits',
      CONTROL_STRUCTURE: 'emits',
      RETURN: 'emits',
      METHOD_RETURN: 'emits',
      HAS_ENTRY: 'not-mine filesystem-tier',
      DECLARES: 'emits',
      HAS_PARAM: 'emits',
      DEFINES: 'emits',
      CALLS: 'declared-not-emitted decision 224',
      IN_SCOPE: 'emits',
      IMPORTS: 'not-mine resolve-pass',
      LOADS: 'not-mine resolve-pass',
      DECLARES_PACKAGE: 'not-mine manifest-pass',
      REQUIRES: 'not-mine manifest-pass',
      IMPORTS_PACKAGE: 'not-mine resolve-pass',
      INHERITS_FROM: 'not-mine resolve-pass',
      MEMBER_OF: 'not-mine analysis-pass',
      ALIAS_OF: 'not-mine resolve-pass',
      TAGGED_BY: 'not-mine meta',
      TARGETS: 'not-mine analysis-pass',
      REFERENCES: 'not-mine resolve-pass',
      USES_TYPE: 'not-mine resolve-pass',
      DEPENDS_ON: 'not-mine analysis-pass',
      REACHING_DEF: 'emits',
      SOURCE_FILE: 'not-mine filesystem-tier',
      CFG: 'emits',
      CONTAINS: 'emits',
      HAS_CALL: 'emits',
      CDG: 'emits',
    });
    // L2c (owner decision 229a): DOMINATE and POST_DOMINATE are computed, never stored: no row.
    expect([emits(manifest, 'DOMINATE'), emits(manifest, 'POST_DOMINATE')]).toEqual([
      undefined,
      undefined,
    ]);
  });

  it.each(BOTH)('%s: a declared-not-emitted row says why', (_id, a) => {
    const manifest = a.coverage();
    // L6.2b (decision 326d): the statement tier's 8 rows emit (statement-tier-coverage.test.ts pins
    // their node types); CALLS is the one row left declared-not-emitted.
    const unexplained = ['CALLS'].filter((key) => {
      const d = emits(manifest, key);
      return d?.state !== 'declared-not-emitted' || d.reason.trim() === '';
    });
    expect(unexplained).toEqual([]);
  });

  // Sprint 88a (controller decisions 224, 227): CALL and IN_SCOPE are emitted. CALLS is no extract
  // edge for TypeScript (writesCallEdges false: call sites are the resolver's, sprint 88b). Sprint 88a2
  // (decision 224(c)): REACHING_DEF is emitted, and the CALLS reason no longer says there is no
  // local-scope rule (decisions 232, 234 add one); the only reason that names a sprint, word for word.
  it.each(BOTH)('%s: the CALLS row says why it is not emitted', (_id, a) => {
    const manifest = a.coverage();
    const reasons = ['CALLS', 'REACHING_DEF'].map((key) => {
      const d = emits(manifest, key);
      return d?.state === 'declared-not-emitted' ? d.reason : undefined;
    });
    expect(reasons).toEqual([
      "No CALLS edge from extract: TypeScript call sites are the resolver's, sprint 88b",
      undefined,
    ]);
    expect((manifest.gaps ?? []).filter((g) => /sprint/i.test(g.reason))).toEqual([]);
  });

  it.each(BOTH)('%s: the emits rows name the grammar node types they come from', (_id, a) => {
    const manifest = a.coverage();
    const from = (key: string) => {
      const d = emits(manifest, key);
      return d?.state === 'emits' ? d.fromNodeTypes : [];
    };
    // Review round 2: exactly the node types each row comes from (design notes 2 and 3), so a gap's
    // node type, or one no declaration comes from, cannot hide in a row. PARAM includes `identifier`,
    // an arrow function's one bare parameter (`x => x`).
    const classes = ['class_declaration', 'abstract_class_declaration'];
    // Sprint 86c (decision 211(b)): an interface, a type alias and an enum are TYPE_DECLs; an
    // interface's property signature and an enum's member (a bare name or `name = value`) MEMBERs.
    const typeLike = ['interface_declaration', 'type_alias_declaration', 'enum_declaration'];
    const typeMembers = ['property_signature', 'property_identifier', 'enum_assignment'];
    const functionLike = [
      'function_declaration',
      'generator_function_declaration',
      'function_signature',
      'method_definition',
      'method_signature',
      'abstract_method_signature',
      'lexical_declaration',
      'export_statement',
    ];
    const declared = [
      ...classes,
      ...typeLike,
      ...functionLike,
      'public_field_definition',
      ...typeMembers,
      'variable_declaration',
    ];
    // Sprint 85 (decision 203): an IMPORT comes from an import statement or an `export ... from`, and
    // its DECLARES from the import statement (an export_statement is already a DECLARES source). An
    // IMPORT mints no SYMBOL, so SYMBOL and DEFINES keep their rows.
    // Sprint 88a (decision 224(a)): a CALL, and its IN_SCOPE, from a call, a `new`, an await of a
    // call and a decorator. Sprint 88a2 (decision 224(c)): a REACHING_DEF from the same four, as
    // Python's row names its call and decorator.
    const calls = ['await_expression', 'call_expression', 'decorator', 'new_expression'];
    const rows = Object.fromEntries(
      ['MODULE', 'UNKNOWN', 'TYPE_DECL', 'METHOD', 'PARAM', 'MEMBER', 'IMPORT', 'CALL']
        .concat(['SYMBOL', 'DECLARES', 'HAS_PARAM', 'DEFINES', 'IN_SCOPE', 'REACHING_DEF'])
        .map((key) => [key, from(key).toSorted(byText)]),
    );
    expect(rows).toEqual({
      MODULE: ['program'],
      UNKNOWN: ['ERROR'],
      // `class`: a class expression (loop 13 decision 617).
      TYPE_DECL: ['class', ...classes, ...typeLike, 'export_statement'].toSorted(byText),
      METHOD: functionLike.toSorted(byText),
      PARAM: ['identifier', 'optional_parameter', 'required_parameter'],
      MEMBER: [
        'export_statement',
        'lexical_declaration',
        'public_field_definition',
        ...typeMembers,
        'variable_declaration',
      ].toSorted(byText),
      // BMO-221: a literal import() call is an IMPORT its container DECLARES.
      IMPORT: ['call_expression', 'export_statement', 'import_statement'],
      CALL: calls,
      SYMBOL: ['program', ...declared].toSorted(byText),
      DECLARES: [...declared, 'call_expression', 'import_statement'].toSorted(byText),
      HAS_PARAM: functionLike.toSorted(byText),
      DEFINES: ['program', ...declared].toSorted(byText),
      IN_SCOPE: calls,
      REACHING_DEF: calls,
    });
  });

  // Cross-lane change by lane B (L2b, controller decisions 235.2 and 236): python declared one gap.
  // N2 (BMO-196, controller decision 350): was the row ['nested def or class statement',
  // ['function_definition', 'class_definition', 'decorated_definition'], 'BMO-159']. Now none: a
  // nested def or class statement's calls are CALLs and its tier node has HAS_CALL to what it runs.
  // Loop 13 decision 596: a use of a function as a value has places it is not read in, the only row.
  it('python declares no construct gap but for uses (decision 350 retires 235.2)', () => {
    expect((pythonAdapter.coverage().gaps ?? []).map((g) => g.construct)).toEqual([
      'function used as a value',
    ]);
  });

  // Review round 2 (design note 8): python's export is its name, read by classify.
  it('python has no exportedNames hook', () => {
    expect('exportedNames' in pythonAdapter).toBe(false);
  });
});

/**
 * Decision 201(b): never silently drop. Each construct the adapter reads and does not emit is a gap,
 * in this order, with the node types it is written as and its tracking id: the decision's list
 * (interface, type alias, enum, namespace/module blocks, anonymous default export, multi-declarator
 * const, decorators, doc comments, calls) and the sprint's own (ambient declarations, destructuring,
 * computed names, index signatures, class expressions (constructor parameter properties left in
 * BMO-263: each is a MEMBER), block-nested declarations, class heritage, decision 105's `export type *`). Sprint 85 (decision
 * 203(c)): the one import row becomes the import forms that give no IMPORT, in its place: an import
 * in a namespace, module or ambient block (Pass B does not descend one), an import alias (`import a =
 * N.b`, `export import a = N.b`), a dynamic `import()`, a `require()` call, a type-level `import()`,
 * a re-export with import attributes (the pinned grammar reads `export ... from 'm' with {..}` as a
 * labeled statement and an ERROR), and an import statement the grammar could not read (decision
 * 203(d): never invent, never drop silently). Sprint 86c (decision 211(b)): the interface, type alias
 * and enum rows leave (they are TYPE_DECLs); in their place what those hold and the graph does not
 * emit: a type alias's type (an object type included: no MEMBERs) and an interface's call and
 * construct signatures (no name); and, after class heritage, an interface's `extends`. An index
 * signature and a string or computed name are the rows already there. Sprint 88a (controller decisions
 * 224, 227): calls are CALLs, so the decorator, class heritage and call site rows leave; in their
 * places what a call reading still does not give: after block-nested declarations, a nested
 * declaration's body (decision 92: its calls are not walked); a parameter's default or decorator
 * (parameters are not walked, as Python's); after doc comments, `implements` (no base site: a base
 * site has no relation) and an extends value that is no name chain or sits in a damaged header; after
 * interface heritage, a callee that is no name (`decorator` included), a JSX element (no CALL), and a
 * call site's local binding (no TypeScript local-scope rule: no boundLocally). Sprint 88a2 (controller
 * decisions 222, 224(c), 232, 234): that last row leaves; in its place what the conservative rules
 * still do not give: a local binding's precise scope (a binding anywhere in an enclosing scope marks
 * every site there), REACHING_DEF beyond a bare argument from a PARAM or a module const, and an
 * annotation the grammar ended early whose ERROR falls in the class or interface body (a member with
 * no value: the adapter is not given the body). Loop 13 decision 628: the multi-declarator row leaves
 * (each declarator is a METHOD, a MEMBER or a TYPE_DECL).
 */
const GAPS = [
  ['type alias type', ['object_type'], 'decision 211'],
  [
    'interface call or construct signature',
    ['call_signature', 'construct_signature'],
    'decision 211',
  ],
  // Loop 13 decision 642 (sprint 13Y-a): a namespace is read; the rows say what of one still is not.
  ['namespace or module block', ['internal_module', 'module'], 'loop 13 decision 642'],
  ['ambient declaration', ['ambient_declaration'], 'loop 13 decision 642'],
  ['anonymous default export', ['export_statement'], 'BMO-45'],
  ['destructuring variable declarator', ['object_pattern', 'array_pattern'], 'BMO-45'],
  ['destructuring parameter', ['object_pattern', 'array_pattern'], 'BMO-45'],
  ['computed or literal member name', ['computed_property_name', 'string', 'number'], 'BMO-45'],
  ['index signature', ['index_signature'], 'BMO-45'],
  ['declaration in a nested block', ['statement_block'], 'BMO-45'],
  // Decision 399 (BMO-181): trackingId updated from decision 224; A1 (decision 415) from 399; A2a
  // (decision 416) from 415; A2b (decision 417) from 416.
  [
    'nested declaration body',
    [
      'function_declaration',
      'generator_function_declaration',
      'class_declaration',
      'abstract_class_declaration',
      'lexical_declaration',
    ],
    'decision 417',
  ],
  ['parameter default', ['required_parameter', 'optional_parameter'], 'loop 13 decision 622'],
  ['parameter decorator', ['decorator'], 'BMO-45'],
  ['doc comment', ['comment'], 'C-PARSE Q4'],
  ['class implements', ['implements_clause'], 'decision 224'],
  ['class heritage expression', ['extends_clause'], 'BMO-45'],
  ['interface heritage', ['extends_type_clause'], 'decision 211'],
  ['member through a dotted type name', ['nested_type_identifier'], 'loop 13 decision 642'],
  ['computed callee', ['call_expression', 'new_expression', 'decorator'], 'BMO-45'],
  ['JSX element', ['jsx_element', 'jsx_self_closing_element'], 'decision 224'],
  [
    'call site local binding scope',
    ['call_expression', 'new_expression', 'await_expression'],
    'decision 232',
  ],
  [
    'sparse reaching definition',
    ['call_expression', 'new_expression', 'await_expression', 'decorator'],
    'decision 224',
  ],
  [
    'annotation ended early in a class or interface body',
    [
      'public_field_definition',
      'property_signature',
      'method_signature',
      'abstract_method_signature',
    ],
    'decision 222',
  ],
  [
    'import in a namespace, module or ambient block',
    ['import_statement', 'export_statement', 'import_alias'],
    'BMO-45',
  ],
  ['import alias', ['import_alias'], 'loop 13 decision 642'],
  ['dynamic import', ['call_expression'], 'BMO-45'],
  ['require call', ['call_expression'], 'BMO-45'],
  ['type-level import', ['call_expression'], 'BMO-45'],
  ['re-export with import attributes', ['labeled_statement'], 'BMO-45'],
  ['unreadable import statement', ['import_statement', 'export_statement'], 'BMO-45'],
  ['export type *', ['export_statement'], 'decision 105'],
  ['export assignment', ['export_statement'], 'loop 13 decision 642'],
  ['function used as a value', ['identifier', 'member_expression'], 'loop 13 decision 596'],
] as const;

describe('the construct gaps (decision 201(b))', () => {
  it.each(BOTH)('%s: every construct read and not emitted, in order', (_id, a) => {
    const gaps = a.coverage().gaps ?? [];
    expect(gaps.map((g) => [g.construct, g.nodeTypes, g.trackingId])).toEqual(
      GAPS.map(([c, types, t]) => [c, [...types], t]),
    );
  });

  it.each(BOTH)('%s: each says why, and the list is frozen', (_id, a) => {
    const gaps = a.coverage().gaps ?? [];
    expect(gaps.filter((g) => g.reason.trim() === '').map((g) => g.construct)).toEqual([]);
    expect(Object.isFrozen(gaps)).toBe(true);
    expect(gaps.every((g) => Object.isFrozen(g) && Object.isFrozen(g.nodeTypes))).toBe(true);
  });

  // Loop 13, sprint 13Y-a: what each row said of a namespace is no longer so.
  it.each(BOTH)('%s: no row says that a namespace is not descended', (_id, a) => {
    const gaps = a.coverage().gaps ?? [];
    const reasonOf = (construct: string): string =>
      gaps.find((g) => g.construct === construct)?.reason ?? '';
    expect(
      gaps.filter((g) => /not descend(?:ed)?\b.*namespace|Not descended:/.test(g.reason)),
    ).toEqual([]);
    expect(reasonOf('namespace or module block')).toMatch(/type-only-namespace/);
    expect(reasonOf('ambient declaration')).toMatch(/interfaces and type aliases/);
    expect(reasonOf('function used as a value')).not.toMatch(/namespace/);
  });

  it('no gap names an interface, type alias or enum declaration: they are TYPE_DECLs (decision 211)', () => {
    const gaps = typeScriptAdapter.coverage().gaps ?? [];
    const declarations = ['interface_declaration', 'type_alias_declaration', 'enum_declaration'];
    expect(
      gaps.filter((g) => g.nodeTypes.some((t) => declarations.includes(t))).map((g) => g.construct),
    ).toEqual([]);
  });

  // BMO-221: literal dynamic import() is an IMPORT and non-literal is a dynamic CALL; only an empty
  // or U+0000 literal stays a gap. Type-level import() stays unchanged.
  it.each(BOTH)(
    '%s: dynamic import gap row names empty or U+0000 literals; type-level import stays (BMO-221)',
    (_id, a) => {
      const gaps = a.coverage().gaps ?? [];
      expect(gaps.find((g) => g.construct === 'dynamic import')).toStrictEqual({
        construct: 'dynamic import',
        nodeTypes: ['call_expression'],
        reason:
          'Dynamic `import()` whose specifier is an empty or U+0000 literal gives no IMPORT and no CALL, as an unreadable import statement',
        trackingId: 'BMO-45',
      });
      expect(gaps.find((g) => g.construct === 'type-level import')).toStrictEqual({
        construct: 'type-level import',
        nodeTypes: ['call_expression'],
        // Owner decision 385: the row names the misread generic-call shape.
        reason:
          "Type-level `import()` expression is not an import statement, nor is an `import()` that is an operand of `<` or `>` through member accesses or `typeof` (a generic call's import-type argument the pinned grammar misreads as comparisons: `f<import('./m').T>(x)`)",
        trackingId: 'BMO-45',
      });
    },
  );
});
