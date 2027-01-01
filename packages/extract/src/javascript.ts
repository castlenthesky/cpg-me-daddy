// REAL (BMO-170 part 1, sprint J1; controller decisions 338 and its S1 answer C1): the JavaScript
// adapter, for the javascript grammar (tree-sitter-javascript 0.25.0: .js, .mjs, .cjs, .jsx, C-PARSE
// I5). It reads declarations, ESM imports, `export ... from` and calls by the TypeScript adapter's
// rules where the grammars agree (typescript.ts, whose additive branches key on shapes only the
// javascript grammar produces), and adds what is JavaScript's alone: require() imports under the
// file's require names (`forFile`), the CommonJS exports rule, its own MODULE name, language and
// CoverageManifest. What a CommonJS file exports is commonjs-exports.ts's (BMO-267). Not given to a
// JavaScript file (gap rows, trackingId BMO-170): types, JSDoc, ES5 class patterns, `using`
// declarations. Its statement tier is TypeScript's (typescript-statements.ts `javascriptStatements`,
// loop 13 decision 589).
import type {
  ConstructGap,
  CoverageManifest,
  ImportBindingInfo,
  ImportInfo,
  LanguageAdapter,
  SyntaxNode,
} from './contract';
import { type ClassReader, liftClasses } from './class-expressions';
import { thisPartsOf } from './class-this';
import { declaredNotEmitted, emits, gap, notMine } from './coverage-helpers';
import { repairAwaits } from './javascript-await';
import {
  CONTROL_NODE_TYPES,
  HAS_CALL_NODE_TYPES,
  RETURN_NODE_TYPES,
  classifyExpression,
  declarationsWithFunction,
  localBindings,
  nestedDeclarations,
  parametersOf,
  readStringLiteral,
  readValue,
  rebindsThis,
  typeScriptAdapter,
} from './typescript';
import { unreadNamesOf } from './typescript-uses';
import { splitStatements, unwrapValues } from './typescript-views';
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
    'A default function that an operator gives (`a || function () {}`) emits no declaration (no name to emit); an anonymous default function, generator or arrow, in parentheses or under a cast too, is METHOD `default` (BMO-248, sprint 15N), and an anonymous default class TYPE_DECL `default` (loop 13 decision 617)',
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
    'JSDoc types (@param {T}, @returns, @type, @template) are comments: no type_text, no return type',
    'BMO-170',
  ),
  gap(
    'JSDoc type declaration',
    ['comment'],
    "@typedef, @callback, @enum, @implements and @extends declare nothing; a JSDoc import('./x') type is no IMPORT",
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
    'An F1, F2 or F4 require in a function, block or inline function is no import form: its require() is a CALL and its name a local binding (C2.a)',
    'BMO-170',
  ),
  gap(
    'require call outside the import forms',
    ['call_expression'],
    'A require() as an argument, a member of the result (except F4, `const x = require(m).p`), in a template, with a second argument, as require?.(), in a parenthesised statement, with an array pattern or in an exported statement is a CALL',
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

/** A node's identity: tree-sitter hands out a new object on every access. */
function nodeKey(node: SyntaxNode): string {
  return `${node.type}:${node.startIndex}:${node.endIndex}`;
}

/** The named children that are not comments. */
function codeChildren(node: SyntaxNode): SyntaxNode[] {
  return node.namedChildren.filter((child) => child.type !== 'comment');
}

/** Every named node under `root` (root included), in no particular order, without recursion. */
function* descendants(root: SyntaxNode): Generator<SyntaxNode> {
  const stack: SyntaxNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    yield node;
    for (const child of node.namedChildren) stack.push(child);
  }
}

const countOf = (counts: ReadonlyMap<string, number>, name: string): number =>
  counts.get(name) ?? 0;

/** The module a require call names, or `undefined` when `node` is no require call under `names`. */
export function requireModule(node: SyntaxNode, names: ReadonlySet<string>): string | undefined {
  if (node.type !== 'call_expression') return undefined;
  if (node.namedChildren.some((child) => child.type === 'optional_chain')) return undefined;
  const callee = node.childForFieldName('function');
  if (callee?.type !== 'identifier' || !names.has(callee.text)) return undefined;
  const args = node.childForFieldName('arguments');
  if (args?.type !== 'arguments') return undefined;
  const [only, ...rest] = codeChildren(args);
  if (only === undefined || rest.length > 0) return undefined;
  return readStringLiteral(only);
}

/** The string node of a require call whose module `requireModule` read. */
function requireString(node: SyntaxNode): SyntaxNode {
  const args = node.childForFieldName('arguments');
  const [only] = args === null ? [] : codeChildren(args);
  if (only === undefined) throw new Error('requireString: not a require call');
  return only;
}

function bindingOf(
  nameNode: SyntaxNode,
  module: string,
  imported: string | undefined,
  local: string,
): ImportBindingInfo {
  return {
    nameNode,
    nameParts: [imported ?? module],
    binding: {
      module,
      relativeDepth: 0,
      ...(imported !== undefined ? { imported } : {}),
      local,
    },
    exported: false,
  };
}

/** F2's bindings, in order, and whether each is a `key: value` pair. */
function objectPatternBindings(
  pattern: SyntaxNode,
  module: string,
): { readonly info: ImportBindingInfo; readonly pair: boolean }[] {
  const out: { info: ImportBindingInfo; pair: boolean }[] = [];
  for (const child of pattern.namedChildren) {
    if (child.type === 'shorthand_property_identifier_pattern' && child.text !== '') {
      out.push({ info: bindingOf(child, module, child.text, child.text), pair: false });
    } else if (child.type === 'object_assignment_pattern') {
      const left = child.childForFieldName('left');
      if (left?.type === 'shorthand_property_identifier_pattern' && left.text !== '') {
        out.push({ info: bindingOf(left, module, left.text, left.text), pair: false });
      }
    } else if (child.type === 'pair_pattern') {
      const key = child.childForFieldName('key');
      const value = child.childForFieldName('value');
      const imported =
        key?.type === 'property_identifier'
          ? key.text
          : key?.type === 'string'
            ? readStringLiteral(key)
            : undefined;
      const target = value?.type === 'assignment_pattern' ? value.childForFieldName('left') : value;
      if (
        key !== null &&
        imported !== undefined &&
        imported !== '' &&
        target?.type === 'identifier' &&
        target.text !== ''
      ) {
        out.push({ info: bindingOf(key, module, imported, target.text), pair: true });
      }
    }
  }
  return out;
}

/** The ImportInfo of a module-level `const|let|var` statement of one declarator (each of several is one) holding a require call. */
function requireStatementImport(
  statement: SyntaxNode,
  names: ReadonlySet<string>,
): ImportInfo | undefined {
  const children = codeChildren(statement);
  const declarators = children.filter((child) => child.type === 'variable_declarator');
  const [declarator] = declarators;
  if (declarator === undefined || declarators.length !== 1) return undefined;
  if (children.some((child) => child.type !== 'variable_declarator')) return undefined;
  const value = declarator.childForFieldName('value');
  const name = declarator.childForFieldName('name');
  if (value === null || name === null) return undefined;
  const module = requireModule(value, names);
  if (module === undefined) return requireMemberImport(value, name, names);
  if (name.type === 'identifier') {
    if (name.text === '') return undefined;
    return {
      emits: 'IMPORT',
      sourceText: module,
      importedNames: [],
      typeOnly: false,
      bindings: [bindingOf(requireString(value), module, undefined, name.text)],
    };
  }
  if (name.type === 'object_pattern') {
    const found = objectPatternBindings(name, module);
    const [first] = found;
    if (first === undefined) return undefined;
    return {
      emits: 'IMPORT',
      sourceText: module,
      importedNames: found.map((b) => b.info.binding.imported ?? ''),
      ...(found.length === 1 && first.pair ? { alias: first.info.binding.local } : {}),
      typeOnly: false,
      bindings: found.map((b) => b.info),
    };
  }
  return undefined;
}

/** F4: `const x = require('m').p`. */
function requireMemberImport(
  value: SyntaxNode,
  name: SyntaxNode,
  names: ReadonlySet<string>,
): ImportInfo | undefined {
  const object = value.childForFieldName('object');
  const property = value.childForFieldName('property');
  if (value.type !== 'member_expression' || object === null || property === null) return undefined;
  if (value.namedChildren.some((child) => child.type === 'optional_chain')) return undefined;
  const module = requireModule(object, names);
  if (module === undefined || name.type !== 'identifier' || name.text === '') return undefined;
  return {
    emits: 'IMPORT',
    sourceText: module,
    importedNames: [property.text],
    ...(property.text === name.text ? {} : { alias: name.text }),
    typeOnly: false,
    bindings: [bindingOf(property, module, property.text, name.text)],
  };
}

/** The names a file's `require` calls are read under (see the doc above), and its module-level forms. */
interface FileFacts {
  readonly requireNames: ReadonlySet<string>;
  readonly forms: ReadonlyMap<string, ImportInfo>;
}

const NO_FACTS: FileFacts = { requireNames: new Set(), forms: new Map() };

function readFacts(root: SyntaxNode): FileFacts {
  const direct = root.namedChildren;
  const esm = direct.some((c) => c.type === 'import_statement' || c.type === 'export_statement');

  // Import bindings at any depth; `direct` ones remember where they stand.
  const importLocals = new Map<string, number>();
  const createRequireLocals = new Map<string, true>();
  const directKeys = new Set(direct.filter((c) => c.type === 'import_statement').map(nodeKey));
  for (const node of descendants(root)) {
    if (node.type !== 'import_statement') continue;
    const verdict = typeScriptAdapter.classifyExpression?.(node);
    if (verdict?.emits !== 'IMPORT') continue;
    for (const { binding } of verdict.bindings) {
      importLocals.set(binding.local, countOf(importLocals, binding.local) + 1);
      if (
        directKeys.has(nodeKey(node)) &&
        binding.imported === 'createRequire' &&
        (binding.module === 'node:module' || binding.module === 'module')
      ) {
        createRequireLocals.set(binding.local, true);
      }
    }
  }

  const bound = new Map<string, number>();
  for (const name of localBindings(root)) bound.set(name, countOf(bound, name) + 1);

  const requireNames = new Set<string>();
  if (!esm && countOf(bound, 'require') === 0 && countOf(importLocals, 'require') === 0) {
    requireNames.add('require');
  }
  for (const statement of direct) {
    if (statement.type !== 'lexical_declaration') continue;
    if (statement.childForFieldName('kind')?.text !== 'const') continue;
    const declarators = codeChildren(statement).filter((c) => c.type === 'variable_declarator');
    const [declarator] = declarators;
    if (declarator === undefined || declarators.length !== 1) continue;
    const name = declarator.childForFieldName('name');
    const value = declarator.childForFieldName('value');
    if (name?.type !== 'identifier' || value?.type !== 'call_expression') continue;
    if (value.namedChildren.some((c) => c.type === 'optional_chain')) continue;
    const maker = value.childForFieldName('function');
    if (maker?.type !== 'identifier') continue;
    if (
      createRequireLocals.has(maker.text) &&
      countOf(importLocals, maker.text) === 1 &&
      countOf(bound, maker.text) === 0 &&
      countOf(bound, name.text) === 1 &&
      countOf(importLocals, name.text) === 0
    ) {
      requireNames.add(name.text);
    }
  }
  if (requireNames.size === 0) return NO_FACTS;

  const forms = new Map<string, ImportInfo>();
  for (const statement of direct) {
    if (statement.type !== 'lexical_declaration' && statement.type !== 'variable_declaration') {
      continue;
    }
    const info = requireStatementImport(statement, requireNames);
    if (info !== undefined) forms.set(nodeKey(statement), info);
  }
  return { requireNames, forms };
}

/** F3: an expression statement whose expression is the require call itself. */
function requireStatementModule(node: SyntaxNode, names: ReadonlySet<string>): string | undefined {
  if (node.type !== 'expression_statement' || names.size === 0) return undefined;
  const [expression] = codeChildren(node);
  return expression === undefined ? undefined : requireModule(expression, names);
}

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

function makeAdapter(facts: FileFacts): LanguageAdapter {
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
      if (module !== undefined) {
        return {
          emits: 'IMPORT',
          sourceText: module,
          importedNames: [],
          typeOnly: false,
          bindings: [],
        };
      }
      return classifyExpression(node);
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
    treeFor: (root, path) =>
      liftClasses(
        splitStatements(unwrapValues(repairAwaits(root, path))),
        path,
        JAVASCRIPT_CLASSES,
      ),
    forFile: (root) => makeAdapter(readFacts(root)),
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
 * - `classifyExpression`: an F1, F2 or F4 module-level require statement, and an F3 statement at any
 *   depth, is its `ImportInfo` (never descended, so its require() is no CALL); anything else is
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
 * A MODULE-LEVEL REQUIRE STATEMENT is an F1, F2 or F4 statement directly under the program. These
 * anywhere else (a function, block or inline function) are no form: the TypeScript reading stands
 * (a CALL `require`, a local binding). An exported statement (`export const x = R`) is no form.
 */
export const javaScriptAdapter: LanguageAdapter = makeAdapter(NO_FACTS);
