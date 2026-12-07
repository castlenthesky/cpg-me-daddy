// SEAT (BMO-170 part 1, sprint J1; controller decisions 338 and its S1 answer C1): the JavaScript
// adapter, for the javascript grammar (tree-sitter-javascript 0.25.0: .js, .mjs, .cjs, .jsx, C-PARSE
// I5). It reads declarations, ESM imports, `export ... from` and calls by the TypeScript adapter's
// rules where the grammars agree (typescript.ts, whose additive branches key on shapes only the
// javascript grammar produces), and adds what is JavaScript's alone: require() imports under the
// file's require names (`forFile`), the CommonJS exports rule, its own MODULE name, language and
// CoverageManifest. Not given to a JavaScript file (gap rows, trackingId BMO-170): types, JSDoc,
// CommonJS exports as declarations, ES5 class patterns, `using` declarations, `RefSite.thisMethod`
// (part 3), the statement tier (J1b).
import type { LanguageAdapter } from './contract';

function seat(): never {
  throw new Error('SEAT: the JavaScript adapter (BMO-170 part 1, sprint J1)');
}

/**
 * SEAT: the javascript grammar's adapter (`grammarId` and `language` `javascript`, `moduleRootType`
 * `program`, `writesCallEdges` false, `boundLocallyByFirstPart` true, no `rebindsThis`).
 *
 * - `moduleName(path)`: the path less ONE extension anchored at its end, case-insensitive: `.js`,
 *   `.jsx`, `.mjs` or `.cjs` (`src/api/routes.mjs` -> `src/api/routes`, `x.min.js` -> `x.min`).
 * - `forFile(root)`: this adapter bound to the root's REQUIRE NAMES and the root's MODULE-LEVEL
 *   REQUIRE STATEMENTS (below); every member but `forFile` and `coverage` is the bound adapter's.
 *   The unbound adapter (no `forFile` asked) reads as a file with no require name.
 * - `classify`: the TypeScript adapter's, except a module-level require statement (F1 or F2 below,
 *   container `MODULE`), which declares nothing (its names are its IMPORT's bindings).
 * - `classifyExpression`: an F1 or F2 module-level require statement, and an F3 statement at any
 *   depth, is its `ImportInfo` (never descended, so its require() is no CALL); anything else is the
 *   TypeScript adapter's answer.
 * - `functionScope`, `localBindings`, `exportedNames`: the TypeScript adapter's.
 * - `moduleExports(root)`: the TypeScript adapter's table, with `complete` false also when the root
 *   holds, at any depth, an `identifier` or `shorthand_property_identifier` `exports`, wherever it
 *   stands (`exports.x`, `exports['x']`, `Object.assign(exports, ..)`); a `member_expression` whose
 *   object is the identifier `module` and whose property is `exports` (`module.exports`, as a target
 *   or not); or a `subscript_expression` whose object is the identifier `module` and whose index is a
 *   closed quote string `exports` (`module['exports']`). CommonJS exports, read in part 2. The
 *   checkpoint's conservative reading, which C1.4 approved ("holds `exports` or `module.exports`";
 *   round two, review B D5): a comment, a string and a property name (`o.exports`, `{ exports: 1 }`)
 *   are none of these.
 *
 * REQUIRE NAMES of a file (Node's rules: CommonJS gives each module a free `require`, and
 * `module.createRequire(filename)` returns one):
 * - (a) `require`, when the file has no `import_statement` and no `export_statement` directly under
 *   the program (with either it is an ES module, which Node gives no `require`; esm.md, "No require,
 *   exports, or module.exports") and NOTHING in the file binds the name `require`, at any depth.
 *   Binding forms: a variable declarator's name or any
 *   identifier its pattern binds (object, array, rest and default patterns, shorthand properties);
 *   a parameter, or any identifier a parameter pattern binds, and an arrow's one bare parameter; a
 *   function, generator or class name (declaration or expression); a catch parameter or pattern; a
 *   for-in or for-of head's bare identifier target; an import binding's local name; an assignment
 *   (`=` or an operator assignment) or update (`++`, `--`) whose target is the bare identifier.
 *   `forFile` reads the tree alone, so a `.mjs` file, or a `.js` file under package.json `"type":
 *   "module"`, with no such statement reads as CommonJS (Node would throw there): the gap row
 *   `require in an ES module` names it (review A, round two).
 * - (b) each N bound by a module-level `const N = C(...)` with ONE declarator whose name is an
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
 * The forms, each an `ImportInfo` with `sourceText` the module, `typeOnly` false:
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
 * A MODULE-LEVEL REQUIRE STATEMENT is an F1 or F2 statement directly under the program. F1 and F2
 * anywhere else (a function, block or inline function) are no form: the TypeScript reading stands
 * (a CALL `require`, a local binding). An exported statement (`export const x = R`) is no form.
 */
export const javaScriptAdapter: LanguageAdapter = {
  grammarId: 'javascript',
  language: 'javascript',
  moduleRootType: 'program',
  moduleName: seat,
  classify: seat,
  forFile: seat,
  coverage: seat,
};
