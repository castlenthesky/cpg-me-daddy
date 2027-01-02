// REAL (BMO-170 part 1, sprint J1; controller decisions 338 and its S1 answer C1): the JavaScript
// adapter, for the javascript grammar (tree-sitter-javascript 0.25.0: .js, .mjs, .cjs, .jsx, C-PARSE
// I5). It reads declarations, ESM imports, `export ... from` and calls by the TypeScript adapter's
// rules where the grammars agree (typescript.ts, whose additive branches key on shapes only the
// javascript grammar produces), and adds what is JavaScript's alone: require() imports under the
// file's require names (`forFile`; javascript-requires.ts), the CommonJS exports rule, its own MODULE
// name, language and CoverageManifest. What a CommonJS file exports is commonjs-exports.ts's (BMO-267).
// Not given to a JavaScript file (gap rows, trackingId BMO-170): types, ES5 class patterns, `using`
// declarations, and JSDoc but for what it says of a call's receiver (jsdoc-facts.ts, issue 125). Its
// statement tier is TypeScript's (typescript-statements.ts `javascriptStatements`, loop 13 decision 589).
import type { WorkspacePath } from '@cpg/model';
import type { ConstructGap, CoverageManifest, LanguageAdapter, SyntaxNode } from './contract';
import { type ClassReader, liftClasses } from './class-expressions';
import { thisPartsOf } from './class-this';
import { declaredNotEmitted, emits, gap, notMine } from './coverage-helpers';
import { repairAwaits } from './javascript-await';
import {
  descendants,
  NO_REQUIRES,
  nodeKey,
  requireAlone,
  type RequireFacts,
  requiresOf,
  requireStatementModule,
  withRequiredNames,
} from './javascript-requires';
import {
  CONTROL_NODE_TYPES,
  HAS_CALL_NODE_TYPES,
  RETURN_NODE_TYPES,
  classifyExpression,
  declarationsWithFunction,
  nestedDeclarations,
  parametersOf,
  readStringLiteral,
  readValue,
  rebindsThis,
  typeScriptAdapter,
} from './typescript';
import { unreadNamesOf } from './typescript-uses';
import { splitStatements, unwrapCallees } from './typescript-views';
import { EXTRACT_CONTRACT_VERSION } from './version';

const JS_METHOD_TYPES = [
  'function_declaration',
  'generator_function_declaration',
  'method_definition',
  'lexical_declaration',
  'export_statement',
] as const;

const JS_CALL_TYPES = [
  'call_expression',
  'new_expression',
  'await_expression',
  'decorator',
] as const;

/** What a JavaScript file declares: the TypeScript adapter's declared node types the grammar has. */
const JS_DECLARED_TYPES = [
  'class_declaration',
  'function_declaration',
  'generator_function_declaration',
  'method_definition',
  'field_definition',
  'lexical_declaration',
  'variable_declaration',
  'export_statement',
] as const;

/** The node types a STATEMENT comes from: TypeScript's, less the two the grammar does not have. */
const JS_STATEMENT_TYPES = [
  'expression_statement',
  'lexical_declaration',
  'variable_declaration',
  'class_declaration',
  'debugger_statement',
  'for_statement',
] as const;

const JS_NODE_COVERAGE: CoverageManifest['nodes'] = Object.freeze({
  DIRECTORY: notMine('filesystem-tier'),
  FILE: notMine('filesystem-tier'),
  MODULE: emits('program'),
  TYPE_DECL: emits('class', 'class_declaration', 'export_statement'),
  METHOD: emits(...JS_METHOD_TYPES),
  PARAM: emits('identifier', 'assignment_pattern', 'rest_pattern'),
  MEMBER: emits(
    'export_statement',
    'lexical_declaration',
    'field_definition',
    'variable_declaration',
  ),
  CALL: emits(...JS_CALL_TYPES),
  IMPORT: emits(
    'import_statement',
    'export_statement',
    'lexical_declaration',
    'variable_declaration',
    'expression_statement',
    'call_expression',
  ),
  SYMBOL: emits('program', ...JS_DECLARED_TYPES),
  COMMUNITY: notMine('analysis-pass'),
  TAG: notMine('meta'),
  UNKNOWN: emits('ERROR'),
  META_DATA: notMine('meta'),
  MANIFEST: notMine('manifest-pass'),
  PACKAGE: notMine('manifest-pass'),
  STATEMENT: emits(...JS_STATEMENT_TYPES),
  CONTROL_STRUCTURE: emits(...CONTROL_NODE_TYPES),
  RETURN: emits(...RETURN_NODE_TYPES),
  METHOD_RETURN: emits(...JS_METHOD_TYPES),
});

const JS_EDGE_COVERAGE: CoverageManifest['edges'] = Object.freeze({
  HAS_ENTRY: notMine('filesystem-tier'),
  DECLARES: emits(
    ...new Set([
      ...JS_DECLARED_TYPES,
      'import_statement',
      'expression_statement',
      'call_expression',
    ]),
  ),
  HAS_PARAM: emits(...JS_METHOD_TYPES),
  DEFINES: emits('program', ...JS_DECLARED_TYPES),
  REFERENCES: notMine('resolve-pass'),
  USES_TYPE: notMine('resolve-pass'),
  CALLS: declaredNotEmitted(
    "No CALLS edge from extract: JavaScript call sites are the resolver's (BMO-170 part 2)",
    'BMO-170',
  ),
  IN_SCOPE: emits(...JS_CALL_TYPES),
  IMPORTS: notMine('resolve-pass'),
  LOADS: notMine('resolve-pass'),
  DECLARES_PACKAGE: notMine('manifest-pass'),
  REQUIRES: notMine('manifest-pass'),
  IMPORTS_PACKAGE: notMine('resolve-pass'),
  INHERITS_FROM: notMine('resolve-pass'),
  MEMBER_OF: notMine('analysis-pass'),
  ALIAS_OF: notMine('resolve-pass'),
  TAGGED_BY: notMine('meta'),
  TARGETS: notMine('analysis-pass'),
  DEPENDS_ON: notMine('analysis-pass'),
  REACHING_DEF: emits(...JS_CALL_TYPES),
  SOURCE_FILE: notMine('filesystem-tier'),
  CFG: emits(...JS_METHOD_TYPES),
  CONTAINS: emits(...JS_METHOD_TYPES),
  HAS_CALL: emits(...HAS_CALL_NODE_TYPES),
  CDG: emits(...JS_METHOD_TYPES),
});

const JS_CONSTRUCT_GAPS: readonly ConstructGap[] = Object.freeze([
  gap(
    'anonymous default export',
    ['export_statement'],
    'A default function in parentheses emits no declaration (no name to emit); an anonymous default function, generator or arrow is METHOD `default` (BMO-248), and an anonymous default class TYPE_DECL `default` (loop 13 decision 617)',
  ),
  gap(
    'destructuring variable declarator',
    ['object_pattern', 'array_pattern'],
    "Not unpacked, except the object pattern of an F2 require (`const { a } = require('m')`), which is an IMPORT",
  ),
  gap(
    'destructuring parameter',
    ['object_pattern', 'array_pattern'],
    'Keeps ordinal; emits no PARAM',
  ),
  gap(
    'computed or literal member name',
    ['computed_property_name', 'string', 'number'],
    'Non-identifier member name',
  ),
  gap(
    'declaration in a nested block',
    ['statement_block'],
    'Block-nested declarations not descended',
  ),
  gap(
    'nested declaration body',
    [
      'function_declaration',
      'generator_function_declaration',
      'class_declaration',
      'lexical_declaration',
    ],
    "A function, generator, function-valued const or class declared in an inline function or block with no enclosing METHOD (at module level; an object-literal function member, a call or `new` argument function, an IIFE, a returned function, a class field's function, a JSX attribute's function and an assigned function are METHODs, decisions 415, 416 and 417), anything declared inside one, and a nested class's static blocks and field values but for the functions they hold, are not walked: their calls are no CALL (decisions 92, 399, 415, 416 and 417; loop 13 decision 591)",
    'decision 444',
  ),
  gap(
    'parameter default',
    ['assignment_pattern'],
    "A call in a parameter default is the function's CALL, with no HAS_CALL: the statement tier has no node for a parameter list (loop 13 decision 622)",
    'loop 13 decision 622',
  ),
  gap('doc comment', ['comment'], 'Sibling outside declaration subtree', 'C-PARSE Q4'),
  gap(
    'class heritage expression',
    ['class_heritage'],
    'An extends value that is no name chain, or any base of a damaged class header, gives no base site and bases_complete false; heritage is not walked for calls',
    'BMO-170',
  ),
  gap(
    'computed callee',
    ['call_expression', 'new_expression', 'decorator'],
    'A callee that is no name or property (a[0](), f()()), that chooses one ((c ? f : g)(), (f || g)()), the indirect (0, eval)(), or one read beside a syntax error, gives no CALL; it is descended. Parentheses and commas around a name are read through (loop 13 decision 628). A decorator that is no name and no call of one gives no CALL: before a method it is descended, on a class or a field it is not walked',
  ),
  gap(
    'JSX element',
    ['jsx_element', 'jsx_self_closing_element'],
    'A JSX element is no CALL; calls in its expressions are',
    'decision 224',
  ),
  gap(
    'call site local binding scope',
    ['call_expression', 'new_expression', 'await_expression'],
    'A binding anywhere in an enclosing function, block, loop, catch or switch scope marks every call site of that scope whose first name part it names (boundLocally), before or after it; a precise scope rule would mark fewer',
    'decision 232',
  ),
  gap(
    'sparse reaching definition',
    ['call_expression', 'new_expression', 'await_expression', 'decorator'],
    "REACHING_DEF only from a bare identifier argument to its METHOD's PARAM or an earlier module const; a binding or write of the name anywhere in the region gives none; no local definition is a source",
    'decision 224',
  ),
  gap(
    'dynamic import',
    ['call_expression'],
    'Dynamic `import()` whose specifier is an empty or U+0000 literal gives no IMPORT and no CALL, as an unreadable import statement',
  ),
  gap(
    're-export with import attributes',
    ['labeled_statement'],
    'Pinned grammar misreads `export ... from ... with {..}` as a labeled statement',
  ),
  gap(
    'unreadable import statement',
    ['import_statement', 'export_statement'],
    'Import statement with syntax error, missing name or alias, empty source or U+0000 is not invented',
  ),
  gap(
    'type annotation',
    ['comment'],
    'JSDoc types (@param {T}, @returns, @type, @template) are comments: no type_text, no return type in the graph. What a @param, a @type or a @returns says of a receiver is read (issue 125, jsdoc-view.ts)',
    'BMO-170',
  ),
  gap(
    'JSDoc type declaration',
    ['comment'],
    "@typedef, @callback, @enum, @implements and @extends declare nothing, and a JSDoc import('./x') type is no IMPORT: a receiver's type reads the @typedef and the import (issue 125), and no node says so",
    'BMO-170',
  ),
  gap(
    'CommonJS export',
    ['assignment_expression'],
    "What a file stores on module.exports and exports.x gives export entries (decision 518) beside complete false. An unknown value (a call's result, an instance, `x ? f : g`) is an entry that tells nothing; what Object.assign, Object.defineProperty or another call stores there gives none; a class expression there has no TYPE_DECL, so no target",
    'BMO-170',
  ),
  gap(
    'ES5 class pattern',
    ['assignment_expression', 'call_expression'],
    'A constructor function gives no TYPE_DECL, and Object.defineProperty no METHOD or MEMBER. Foo.prototype.m = function gives a METHOD and a SYMBOL (BMO-263)',
    'BMO-170',
  ),
  gap(
    'require binding below module level',
    ['lexical_declaration', 'variable_declaration'],
    'The name of a require in a function or block is the module only where nothing may give it another value: one that is written again, declared twice, beside a direct eval or inside `with` is a local name of unknown value. The require is an IMPORT all the same (issues 125 and 126)',
    'BMO-170',
  ),
  gap(
    'require call outside the import forms',
    ['call_expression'],
    'A require() with a second argument, a module that is no fixed string, or `?.` is a CALL. What a variable holds that is given a require in any way but the forms is not known, though the require is an IMPORT (`T = require(m)`, `const T = x ? require(m) : require(n)`). One in the value a class extends, or in the default of a top-level F2 pattern, is not read, as no call there is',
    'BMO-170',
  ),
  gap(
    'require in an ES module',
    ['call_expression'],
    'Node\'s ESM has no require (esm.md, "No require, exports, or module.exports"): a free require there is the file\'s own binding or a runtime error, so it is a CALL (C2.b). An ES module is known only by an import or export statement directly under the program: forFile reads the tree, never the path (passing it is a C-EXTRACT change; C3.2), so a .mjs file with neither statement is read as CommonJS, and so is a .js file under package.json "type": "module" (package.json is read in part 2)',
    'BMO-170',
  ),
  gap(
    'other require function',
    ['call_expression'],
    'A shadowed require, module.require, require.resolve, or a createRequire result other than a module-level const N with a named import of createRequire is no IMPORT',
    'BMO-170',
  ),
  gap(
    'using declaration',
    ['using_declaration'],
    "A `using` declaration gives no MEMBER; its initializer's calls are CALLs. A function with one in its own body has no statement tier: its dispose call at the block's end is no shape the tier has",
    'BMO-170',
  ),
  gap(
    'call of a function named await',
    ['await_expression'],
    'Outside async code and modules `await` is a name, and `await (e)` calls it: with nothing after it the grammar reads an await, so it gives no CALL. A .js file that is a module by package.json alone reads as a script, so `await (e).m()` at its top level is a call of `await`',
    'BMO-255',
  ),
  gap(
    'function used as a value',
    ['identifier', 'member_expression'],
    "A name or member access read as a value is a `reference` ref site where a call there is a CALL; none in a class's `extends`. A use has no REFERENCES where a call of it would have no CALLS: one that reaches its function through a parameter, a variable or a container, or a function declared in a block at module level (a loop's const arrow)",
    'loop 13 decision 596',
  ),
]);

const JS_COVERAGE: CoverageManifest = Object.freeze({
  contractVersion: EXTRACT_CONTRACT_VERSION,
  grammarId: 'javascript',
  nodes: JS_NODE_COVERAGE,
  edges: JS_EDGE_COVERAGE,
  gaps: JS_CONSTRUCT_GAPS,
});

const JS_EXTENSION = /\.(?:jsx?|mjs|cjs)$/i;

/**
 * Whether `node` is, or is a property of, CommonJS's export object: an `exports` identifier or
 * shorthand property, `module.exports`, or `module['exports']`.
 */
function isCommonJsExport(node: SyntaxNode): boolean {
  if (node.type === 'identifier' || node.type === 'shorthand_property_identifier') {
    return node.text === 'exports';
  }
  if (node.type === 'member_expression') {
    const object = node.childForFieldName('object');
    const property = node.childForFieldName('property');
    return (
      object?.type === 'identifier' &&
      object.text === 'module' &&
      property?.type === 'property_identifier' &&
      property.text === 'exports'
    );
  }
  if (node.type === 'subscript_expression') {
    const object = node.childForFieldName('object');
    const index = node.childForFieldName('index');
    return (
      object?.type === 'identifier' &&
      object.text === 'module' &&
      index?.type === 'string' &&
      readStringLiteral(index) === 'exports'
    );
  }
  return false;
}

function moduleExports(
  root: SyntaxNode,
): ReturnType<NonNullable<LanguageAdapter['moduleExports']>> {
  const table = typeScriptAdapter.moduleExports?.(root);
  if (table === undefined || !table.complete) return table;
  for (const node of descendants(root)) {
    if (isCommonJsExport(node)) return { entries: table.entries, complete: false };
  }
  return table;
}

const JAVASCRIPT_CLASSES: ClassReader = {
  classify: (node, containerKind) => typeScriptAdapter.classify(node, containerKind),
  nestedDeclarations,
  nameType: 'identifier',
};

/** What `treeFor` read of each tree it gave, for `forFile`. */
const READ = new WeakMap<SyntaxNode, RequireFacts>();

function treeFor(root: SyntaxNode, path: WorkspacePath): SyntaxNode {
  const plain = liftClasses(
    splitStatements(unwrapCallees(repairAwaits(root, path))),
    path,
    JAVASCRIPT_CLASSES,
  );
  const facts = requiresOf(plain);
  const tree = withRequiredNames(plain, facts);
  READ.set(tree, facts);
  return tree;
}

function makeAdapter(facts: RequireFacts): LanguageAdapter {
  const adapter: LanguageAdapter = {
    grammarId: 'javascript',
    language: 'javascript',
    moduleRootType: 'program',
    moduleName: (path) => path.replace(JS_EXTENSION, ''),
    classify: (node, container, containerType) =>
      facts.forms.has(nodeKey(node))
        ? undefined
        : typeScriptAdapter.classify(node, container, containerType),
    classifyExpression: (node) => {
      const form = facts.forms.get(nodeKey(node));
      if (form !== undefined) return form;
      const module = requireStatementModule(node, facts.requireNames);
      return module === undefined ? classifyExpression(node) : requireAlone(module);
    },
    localBindings: (region) => typeScriptAdapter.localBindings?.(region),
    functionScope: (node) => typeScriptAdapter.functionScope?.(node),
    exportedNames: (root) => typeScriptAdapter.exportedNames?.(root),
    moduleExports,
    writesCallEdges: false,
    walksNestedBodies: true,
    nestedDeclarations,
    compoundChildren: declarationsWithFunction,
    tiersNestedBodies: true,
    boundLocallyByFirstPart: true,
    rebindsThis,
    thisPartsOf,
    readValue,
    unreadNames: unreadNamesOf,
    parametersOf,
    treeFor,
    forFile: (root) => makeAdapter(READ.get(root) ?? requiresOf(root)),
    coverage: () => JS_COVERAGE,
  };
  return Object.freeze(adapter);
}

/**
 * REAL: the javascript grammar's adapter (`grammarId` and `language` `javascript`, `moduleRootType`
 * `program`, `writesCallEdges` false, `boundLocallyByFirstPart` true, no `rebindsThis`).
 *
 * - `moduleName(path)`: the path less ONE extension anchored at its end, case-insensitive: `.js`,
 *   `.jsx`, `.mjs` or `.cjs` (`src/api/routes.mjs` -> `src/api/routes`, `x.min.js` -> `x.min`).
 * - `treeFor`: `repairAwaits` (javascript-await.ts), so all below read `await (e).m()` as an await where
 *   `await` is a keyword (BMO-255, loop 13 decision 591).
 * - `forFile(root)`: this adapter bound to the root's REQUIRE NAMES and the root's MODULE-LEVEL
 *   REQUIRE STATEMENTS (below); every member but `forFile` and `coverage` is the bound adapter's.
 *   The unbound adapter (no `forFile` asked) reads as a file with no require name and no
 *   module-level require statement: its `classify` is the TypeScript adapter's, and its
 *   `classifyExpression` is `classifyExpression` (typescript.ts), the TypeScript adapter's answer
 *   without the TypeScript-only `<`/`>` import-operand rule (owner decision 385).
 * - `classify`: the TypeScript adapter's, except a module-level require statement (F1, F2 or F4 below,
 *   container `MODULE`), which declares nothing (its names are its IMPORT's bindings).
 * - `classifyExpression`: an F1, F2 or F4 module-level require statement, an F3 statement at any depth,
 *   and any other require call (javascript-requires.ts, OTHER REQUIRES) is its `ImportInfo` (never
 *   descended, so its require() is no CALL); anything else is
 *   `classifyExpression` (typescript.ts). An `import()` that is an operand of `<` or `>` through
 *   member accesses or `typeof` stays an IMPORT (owner decision 385); the TypeScript adapter gives
 *   nothing.
 * - `functionScope`, `localBindings`, `exportedNames`: the TypeScript adapter's.
 * - `walksNestedBodies` true and `nestedDeclarations` the TypeScript adapter's (sprint 11D,
 *   controller decision 444 reversing A3: nested and inline functions are read as TypeScript reads
 *   them, decisions 399 and 415-417; a JavaScript class field is a field_definition named by
 *   `property`, read as TypeScript's public_field_definition); `tiersNestedBodies`, for the
 *   statement tier of every METHOD (loop 13 decision 589; its reader is `javascriptStatements`).
 * - `moduleExports(root)`: the TypeScript adapter's table, with `complete` false also when the root
 *   holds, at any depth, an `identifier` or `shorthand_property_identifier` `exports`, wherever it
 *   stands (`exports.x`, `exports['x']`, `Object.assign(exports, ..)`); a `member_expression` whose
 *   object is the identifier `module` and whose property is `exports` (`module.exports`, as a target
 *   or not); or a `subscript_expression` whose object is the identifier `module` and whose index is a
 *   closed quote string `exports` (`module['exports']`). The
 *   checkpoint's conservative reading, which C1.4 approved ("holds `exports` or `module.exports`";
 *   round two, review B D5): a comment, a string and a property name (`o.exports`, `{ exports: 1 }`)
 *   are none of these.
 *
 * REQUIRE NAMES of a file (Node's rules: CommonJS gives each module a free `require`, and
 * `module.createRequire(filename)` returns one):
 * - (a) `require`, when the file has no `import_statement` and no `export_statement` directly under
 *   the program (with either it is an ES module, which Node gives no `require`; esm.md, "No require,
 *   exports, or module.exports") and NOTHING in the file binds the name `require`, at any depth.
 *   Binding forms: a variable declarator's name or any identifier its pattern binds (object, array,
 *   rest and default patterns, shorthand properties);
 *   a parameter, or any identifier a parameter pattern binds, and an arrow's one bare parameter; a
 *   function, generator or class name (declaration or expression); a catch parameter or pattern; a
 *   for-in or for-of head's bare identifier target; an import binding's local name; an assignment
 *   (`=` or an operator assignment) or update (`++`, `--`) whose target is the bare identifier.
 *   `forFile` reads the tree alone, never the path (passing it would change C-EXTRACT; controller
 *   answer C3.2), so a `.mjs` file, or a `.js` file under package.json `"type": "module"`, with no
 *   such statement reads as CommonJS (Node would throw there): the gap row `require in an ES module`
 *   names it (review A, round two); package.json is read in part 2.
 * - (b) each N bound by a module-level `const N = C(...)` (or one of several declarators) whose name is an
 *   identifier and whose value is a call whose callee is the identifier C, where C is the local name
 *   of a named import of `createRequire` (`import { createRequire }` or `import { createRequire as
 *   C }`) from `'node:module'` or `'module'`, when nothing else in the file binds C and nothing else
 *   binds N (by the binding forms above, at any depth).
 *
 * A REQUIRE CALL is a `call_expression` whose callee is a bare `identifier` that is a require name
 * (no optional chain), with exactly one argument, a closed quote string read by the TypeScript
 * adapter's `readStringLiteral` rule (ECMA-262 12.9.4 StringLiteral: `'m'` or `"m"`, not empty, no
 * U+0000, no ERROR; never a template). Its content is the module.
 *
 * The forms, each an `ImportInfo` with `sourceText` the module, `typeOnly` false. Each of several declarators
 * is a statement of its own before this (typescript-views.ts, DECLARATORS; loop 13 decision 628):
 * - F1 `const|let|var x = R;` (a `lexical_declaration` or `variable_declaration`, one declarator, its
 *   name an identifier, its value a require call R): one whole-module binding (`local` x, no
 *   `imported`, nameNode the string, nameParts `[module]`), `importedNames` `[]`, no alias.
 * - F2 `const|let|var { ... } = R;` (one declarator, its name an `object_pattern`): one named binding
 *   per property, in order, whose value is an identifier: a shorthand property `a` (or `a = d`:
 *   imported and local `a`, at the shorthand node), or a pair `k: v` / `k: v = d` with key a
 *   `property_identifier` or a closed quote string (imported the key's name or content, local v, at
 *   the key node, nameParts `[imported]`). A nested pattern, a rest element or a computed or numeric
 *   key binds nothing and its siblings keep theirs. `importedNames` lists the bindings' imported
 *   names, in order. `alias` (the TypeScript rule for `{ b as c }`): the local name when there is
 *   exactly one binding and it is a pair, else none. With no binding left the statement is no form.
 * - F3 `R;`: an `expression_statement` whose expression is the require call itself: no binding,
 *   `importedNames` `[]` (a side-effect import, as `import 'm'`).
 * - F4 `const|let|var x = R.p;` (one declarator, its name an identifier; no optional chain): one named
 *   binding (imported p, local x, at p), `importedNames` `[p]`, `alias` x when it is another name.
 * A MODULE-LEVEL REQUIRE STATEMENT is an F1, F2 or F4 statement directly under the program none of whose
 * names some code writes. Anywhere else, and where one is written, the statement declares its names as
 * any other does and its require call is the IMPORT (javascript-requires.ts). An exported statement
 * (`export const x = R`) is no form.
 */
export const javaScriptAdapter: LanguageAdapter = makeAdapter(NO_REQUIRES);
