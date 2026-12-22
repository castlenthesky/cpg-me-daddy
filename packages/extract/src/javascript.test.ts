// The JavaScript adapter's surface (BMO-170 part 1, sprint J1; controller decision 338 and its S1
// answer C1): its registration, the MODULE name rule and the CoverageManifest. Expected values come
// from C-EXTRACT (I13 totality, I25, the BMO-170 amendment), C-PARSE I5 and Q2 (javascript is the
// fourth registered grammar; .js, .mjs, .cjs and .jsx route to it), and the J1 checkpoint's design
// (reports/J1-checkpoint.md): the TypeScript adapter's rules where the grammars agree, the statement
// tier included since loop 13 decision 589 (its node types: statement-tier-coverage.test.ts), and every
// construct a JavaScript file is not given a gap row whose trackingId is BMO-170. The table on real trees is javascript-decl.test.ts,
// javascript-imports.test.ts and javascript-calls.test.ts; the corpus is ladder.test.ts (js-layered).
import { EDGE_TYPES, NODE_LABELS, isWorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { CoverageManifest, Disposition } from './contract';
import { createExtractor } from './extractor';
import { javaScriptAdapter } from './javascript';
import { ADAPTER_GRAMMARS, adapterFor } from './registry';
import { typeScriptAdapter } from './typescript';
import { EXTRACT_CONTRACT_VERSION } from './version';

const LABELS: string[] = NODE_LABELS.map((n) => n.label);
const EDGES: string[] = EDGE_TYPES.map((e) => e.type);

const row = (manifest: CoverageManifest, key: string): Disposition | undefined =>
  (manifest.nodes as Record<string, Disposition>)[key] ??
  (manifest.edges as Record<string, Disposition>)[key];

const state = (manifest: CoverageManifest, key: string): string | undefined => {
  const d = row(manifest, key);
  if (d === undefined) return undefined;
  if (d.state === 'not-mine') return `not-mine ${d.owner}`;
  if (d.state === 'declared-not-emitted') return `declared-not-emitted ${d.trackingId}`;
  return 'emits';
};

/**
 * The 32 node types the TypeScript adapter names that the javascript grammar (0.25.0) does not have
 * (measured at the J1 checkpoint from the two grammars' node-types.json): no JavaScript row may come
 * from one.
 */
const TS_ONLY_NODE_TYPES =
  `abstract_class_declaration abstract_method_signature accessibility_modifier
ambient_declaration call_signature constraint construct_signature enum_assignment enum_declaration
extends_clause extends_type_clause function_signature implements_clause import_alias
import_require_clause index_signature interface_declaration internal_module method_signature module
non_null_expression object_type optional_parameter property_signature public_field_definition
required_parameter type type_alias_declaration type_arguments type_identifier type_parameter
type_parameters`.split(/\s+/);

describe('the javascript adapter (decision 338)', () => {
  it('its grammar id, its own SYMBOL language, the program root, no CALLS of its own', () => {
    expect(javaScriptAdapter.grammarId).toBe('javascript');
    expect(javaScriptAdapter.language).toBe('javascript');
    expect(javaScriptAdapter.moduleRootType).toBe('program');
    expect(javaScriptAdapter.writesCallEdges).toBe(false);
    expect(javaScriptAdapter.boundLocallyByFirstPart).toBe(true);
    // RefSite.thisMethod reads JavaScript too (BMO-174, decision 496a): TypeScript's own hook.
    expect(typeof Reflect.get(javaScriptAdapter, 'rebindsThis')).toBe('function');
    expect(Reflect.get(javaScriptAdapter, 'rebindsThis')).toBe(
      Reflect.get(typeScriptAdapter, 'rebindsThis'),
    );
  });

  it('is the registry entry for javascript, after python, typescript and tsx (C-PARSE Q2 amended)', () => {
    expect(ADAPTER_GRAMMARS).toEqual(['python', 'typescript', 'tsx', 'javascript']);
    expect(adapterFor('javascript')).toBe(javaScriptAdapter);
    expect(createExtractor().grammars).toEqual(['python', 'typescript', 'tsx', 'javascript']);
    expect(createExtractor().coverage('javascript')).toBe(javaScriptAdapter.coverage());
  });
});

describe("the MODULE's name: the workspace path less one JavaScript extension", () => {
  it.each([
    ['main.js', 'main'],
    ['src/api/routes.mjs', 'src/api/routes'],
    ['lib/item.cjs', 'lib/item'],
    ['src/view.jsx', 'src/view'],
    ['x.min.js', 'x.min'],
    ['a.js.mjs', 'a.js'],
    ['LOUD.MJS', 'LOUD'],
    ['Mixed.Jsx', 'Mixed'],
  ])('%s -> %s', (path, name) => {
    if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
    expect(javaScriptAdapter.moduleName(path)).toBe(name);
  });
});

describe('the CoverageManifest (I13; the J1 checkpoint)', () => {
  it('is under the contract version, total over every label and edge, frozen and the same object', () => {
    const manifest = javaScriptAdapter.coverage();
    expect(manifest.contractVersion).toBe(EXTRACT_CONTRACT_VERSION);
    expect(manifest.grammarId).toBe('javascript');
    expect(Object.keys(manifest.nodes).toSorted()).toEqual(LABELS.toSorted());
    expect(Object.keys(manifest.edges).toSorted()).toEqual(EDGES.toSorted());
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(javaScriptAdapter.coverage()).toBe(manifest);
  });

  // Loop 13 decision 589: the statement tier's eight rows were BMO-170's too.
  it("is TypeScript's in every row but CALLS, which is BMO-170's", () => {
    const js = javaScriptAdapter.coverage();
    const ts = typeScriptAdapter.coverage();
    const keys = [...LABELS, ...EDGES];
    const want = Object.fromEntries(
      keys.map((k) => [k, k === 'CALLS' ? 'declared-not-emitted BMO-170' : state(ts, k)]),
    );
    expect(Object.fromEntries(keys.map((k) => [k, state(js, k)]))).toEqual(want);
    const calls = row(js, 'CALLS');
    expect(calls?.state === 'declared-not-emitted' ? calls.reason.trim() : '').not.toBe('');
  });

  it('names the javascript node types each declaration, call and import row comes from', () => {
    const js = javaScriptAdapter.coverage();
    const from = (key: string) => {
      const d = row(js, key);
      return d?.state === 'emits' ? d.fromNodeTypes : [];
    };
    expect(from('MODULE')).toEqual(['program']);
    expect(from('TYPE_DECL')).toEqual(['class_declaration', 'export_statement']);
    expect(from('METHOD')).toEqual([
      'function_declaration',
      'generator_function_declaration',
      'method_definition',
      'lexical_declaration',
      'export_statement',
    ]);
    // A bare parameter, a default (`b = 1`) and a rest (`...r`): formal_parameters' own children.
    expect(from('PARAM')).toEqual(['identifier', 'assignment_pattern', 'rest_pattern']);
    expect(from('MEMBER')).toEqual([
      'export_statement',
      'lexical_declaration',
      'field_definition',
      'variable_declaration',
    ]);
    expect(from('CALL')).toEqual([
      'call_expression',
      'new_expression',
      'await_expression',
      'decorator',
    ]);
    // ESM statements, then F1 and F2 (a variable statement) and F3 (an expression statement).
    expect(from('IMPORT')).toEqual([
      'import_statement',
      'export_statement',
      'lexical_declaration',
      'variable_declaration',
      'expression_statement',
      // BMO-221: a literal import() call.
      'call_expression',
    ]);
    expect(from('UNKNOWN')).toEqual(['ERROR']);
  });

  it('no row and no gap names a node type only the TypeScript grammars have', () => {
    const js = javaScriptAdapter.coverage();
    const rows = [...Object.entries(js.nodes), ...Object.entries(js.edges)].flatMap(([key, d]) =>
      d.state === 'emits' ? d.fromNodeTypes.map((t) => `${key} ${t}`) : [],
    );
    const gaps = (js.gaps ?? []).flatMap((g) => g.nodeTypes.map((t) => `${g.construct} ${t}`));
    expect(TS_ONLY_NODE_TYPES).toHaveLength(32);
    expect(
      [...rows, ...gaps].filter((entry) =>
        TS_ONLY_NODE_TYPES.includes(entry.split(' ').at(-1) ?? ''),
      ),
    ).toEqual([]);
  });
});

/**
 * Every construct a JavaScript file is read for and not given (C-EXTRACT's BMO-170 amendment), in
 * order: the TypeScript rows that hold for the javascript grammar, with their tracking ids where the
 * row is the same construct over the same node types; then a JavaScript row, BMO-170, for each one
 * the checkpoint and answer C1 name (C1.1's narrowings: a require binding below module level, a
 * require in an ES module).
 */
const GAPS = [
  ['anonymous default export', ['export_statement'], 'BMO-45'],
  [
    'multi-declarator variable statement',
    ['lexical_declaration', 'variable_declaration'],
    'BMO-45',
  ],
  ['destructuring variable declarator', ['object_pattern', 'array_pattern'], 'BMO-45'],
  ['destructuring parameter', ['object_pattern', 'array_pattern'], 'BMO-45'],
  ['computed or literal member name', ['computed_property_name', 'string', 'number'], 'BMO-45'],
  ['class expression body', ['class'], 'BMO-45'],
  ['declaration in a nested block', ['statement_block'], 'BMO-45'],
  [
    'nested declaration body',
    [
      'function_declaration',
      'generator_function_declaration',
      'class_declaration',
      'lexical_declaration',
    ],
    'decision 444',
  ],
  ['parameter default', ['assignment_pattern'], 'BMO-170'],
  ['doc comment', ['comment'], 'C-PARSE Q4'],
  ['class heritage expression', ['class_heritage'], 'BMO-170'],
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
  ['dynamic import', ['call_expression'], 'BMO-45'],
  ['re-export with import attributes', ['labeled_statement'], 'BMO-45'],
  ['unreadable import statement', ['import_statement', 'export_statement'], 'BMO-45'],
  ['type annotation', ['comment'], 'BMO-170'],
  ['JSDoc type declaration', ['comment'], 'BMO-170'],
  ['CommonJS export', ['assignment_expression'], 'BMO-170'],
  ['ES5 class pattern', ['assignment_expression', 'call_expression'], 'BMO-170'],
  [
    'require binding below module level',
    ['lexical_declaration', 'variable_declaration'],
    'BMO-170',
  ],
  ['require call outside the import forms', ['call_expression'], 'BMO-170'],
  ['require in an ES module', ['call_expression'], 'BMO-170'],
  ['other require function', ['call_expression'], 'BMO-170'],
  ['using declaration', ['using_declaration'], 'BMO-170'],
  ['call of a function named await', ['await_expression'], 'BMO-255'],
  ['function used as a value', ['identifier', 'member_expression'], 'loop 13 decision 596'],
] as const;

describe('the construct gaps (the J1 checkpoint: what a JavaScript file is not given)', () => {
  it('every construct read and not emitted, in order', () => {
    const gaps = javaScriptAdapter.coverage().gaps ?? [];
    expect(gaps.map((g) => [g.construct, g.nodeTypes, g.trackingId])).toEqual(
      GAPS.map(([c, types, t]) => [c, [...types], t]),
    );
  });

  it('each says why, and the list is frozen', () => {
    const gaps = javaScriptAdapter.coverage().gaps ?? [];
    expect(gaps.filter((g) => g.reason.trim() === '').map((g) => g.construct)).toEqual([]);
    expect(Object.isFrozen(gaps)).toBe(true);
    expect(gaps.every((g) => Object.isFrozen(g) && Object.isFrozen(g.nodeTypes))).toBe(true);
  });

  // Decision 444 (sprint 11D): JavaScript walks nested bodies and inline functions as TypeScript does
  // (decisions 399, 415, 416 and 417), so what stays unwalked is TypeScript's row, over the node types
  // the javascript grammar has (no abstract class); a declared function's parameters stay unwalked,
  // an inline function's are the enclosing region's (decision 415; JavaScript has no parameter
  // decorators).
  // Loop 13, sprint 13P: those names run where the class stands (ECMA-262 15.7.14), so their calls are CALLs.
  // Loop 13 decision 591: the graph says nothing of these, so the manifest must (owner decision 346).
  it("'call of a function named await' says which calls of one are not read", () => {
    const gap = javaScriptAdapter
      .coverage()
      .gaps?.find((g) => g.construct === 'call of a function named await');
    expect(gap?.reason).toBe(
      'Outside async code and modules `await` is a name, and `await (e)` calls it: with nothing after it the grammar reads an await, so it gives no CALL. A .js file that is a module by package.json alone reads as a script, so `await (e).m()` at its top level is a call of `await`',
    );
  });

  it("'class expression body' leaves out its members' computed names, as TypeScript's row does", () => {
    for (const adapter of [javaScriptAdapter, typeScriptAdapter]) {
      const gap = adapter.coverage().gaps?.find((g) => g.construct === 'class expression body');
      expect(gap?.reason).toBe(
        "At module level: emits binding MEMBER only: not its body, heritage or decorators, and no CALL inside but in its members' computed names. In a function it is a TYPE_DECL with its METHODs, as a class declared there is (loop 13 decision 591)",
      );
    }
  });

  it("'nested declaration body' and 'parameter default' say what TypeScript's rows say (decision 444)", () => {
    const gaps = javaScriptAdapter.coverage().gaps ?? [];
    expect(gaps.find((g) => g.construct === 'nested declaration body')).toStrictEqual({
      construct: 'nested declaration body',
      nodeTypes: [
        'function_declaration',
        'generator_function_declaration',
        'class_declaration',
        'lexical_declaration',
      ],
      reason:
        "A function, generator, function-valued const or class declared in an inline function or block with no enclosing METHOD (at module level; an object-literal function member, a call or `new` argument function, an IIFE, a returned function, a class field's function, a JSX attribute's function and an assigned function are METHODs, decisions 415, 416 and 417), anything declared inside one, a module-level class expression's methods, and a nested class's static blocks and field values but for the functions they hold, are not walked: their calls are no CALL (decisions 92, 399, 415, 416 and 417; loop 13 decision 591)",
      trackingId: 'decision 444',
    });
    expect(gaps.find((g) => g.construct === 'parameter default')).toStrictEqual({
      construct: 'parameter default',
      nodeTypes: ['assignment_pattern'],
      reason:
        "A declared function's parameters are not walked for calls, as Python's: a default's call is no CALL (an inline function's or an object-literal function member's parameters are walked in the enclosing region, decision 415)",
      trackingId: 'BMO-170',
    });
  });

  // BMO-221: literal dynamic import() is an IMPORT and non-literal is a dynamic CALL; only an empty
  // or U+0000 literal stays a gap.
  it('dynamic import gap row names empty or U+0000 literals (BMO-221)', () => {
    const gaps = javaScriptAdapter.coverage().gaps ?? [];
    expect(gaps.find((g) => g.construct === 'dynamic import')).toStrictEqual({
      construct: 'dynamic import',
      nodeTypes: ['call_expression'],
      reason:
        'Dynamic `import()` whose specifier is an empty or U+0000 literal gives no IMPORT and no CALL, as an unreadable import statement',
      trackingId: 'BMO-45',
    });
  });
});
