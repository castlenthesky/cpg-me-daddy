// The TypeScript and TSX statement reader (CPG layers phase 5, U11.5 L6.2a, BMO-159; controller
// decisions 312, 314 and 326). It reads a METHOD body's statements into the shared builder's shapes
// (cfg/types.ts). Wired by L6.2b (decision 326d):
// registry.ts's statementsFor serves it for typescript and tsx; the independent TypeScript-compiler oracle
// (tools/ts-tier-oracle.mjs) agrees at zero diff on this repo and yggdrasil. No REACHING_DEF reader (`flow`): L6.3.
// Loop 13 decision 589 (sprint 13N): and the JavaScript one (`javascriptStatements`), the same reading of the
// javascript grammar's tree. Each function that reads calls takes `classify`, the file's own answer to what
// an expression is.

import type { Branch, Clause, Handler, Header, StatementHook, StatementShape } from './cfg/types';
import type { LanguageAdapter, SyntaxNode } from './contract';
import { typeScriptAdapter } from './typescript';
import { firstMisread } from './typescript-misread';

type Node = SyntaxNode;

/** The expression bodies `methodBody` has given: the only non-statement nodes `statement` reads. */
const EXPRESSION_BODIES = new WeakSet<SyntaxNode>();
type Roots = readonly (Node | null)[];
/** What Pass B reads an expression as: the file's adapter's `classifyExpression`. */
type Classify = NonNullable<LanguageAdapter['classifyExpression']>;

/** Statements with no node (decision 326 Q3). */
const NO_NODE = new Set([
  'comment',
  'empty_statement',
  'function_declaration',
  'generator_function_declaration',
  'function_signature',
  'interface_declaration',
  'type_alias_declaration',
  'ambient_declaration',
]);
const CLOSURE_TYPES = new Set([
  'arrow_function',
  'function_expression',
  'generator_function',
  'method_definition',
  'class_body',
]);
/** Creating one of these runs nothing: their bodies are deferred. */
const DEFERRED = new Set(['arrow_function', 'function_expression', 'generator_function']);
const NOT_AN_EXPRESSION =
  /(_statement|_declaration|_signature)$|^(module|internal_module|import_alias)$/;

const field = (node: Node, name: string): Node | null => node.childForFieldName(name);
const notComment = (nodes: readonly Node[]): Node[] => nodes.filter((n) => n.type !== 'comment');
const firstChild = (node: Node): Node | null => notComment(node.namedChildren)[0] ?? null;

/** `node` less its parentheses (and the `;` wrapper of an expression statement). */
function stripped(node: Node): Node {
  let current = node;
  while (current.type === 'parenthesized_expression' || current.type === 'expression_statement') {
    const inner = firstChild(current);
    if (inner === null) break;
    current = inner;
  }
  return current;
}

// ── methodBody ──

function isDamaged(node: Node): boolean {
  if (node.type === 'ERROR' || node.endIndex === node.startIndex) return true;
  if (node.type !== 'assignment_expression') return false;
  const left = field(node, 'left');
  return left !== null && left.startIndex > node.startIndex;
}

function hasNoTier(body: Node): boolean {
  if (body.hasError === true) return true;
  const stack = [body];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (isDamaged(node)) return true;
    for (const child of node.namedChildren) stack.push(child);
  }
  return false;
}

function isNoNode(node: Node): boolean {
  return (
    NO_NODE.has(node.type) || (node.type === 'enum_declaration' && node.text.startsWith('const'))
  );
}

/** The statement list of a body: a block's children, or the one statement, less those with no node. */
function listOf(node: Node | null): readonly Node[] {
  if (node === null) return [];
  const items = node.type === 'statement_block' ? node.namedChildren : [node];
  return items.filter((item) => !isNoNode(item));
}

/** `methodBody` for a body no rule of the language itself refuses. */
function bodyStatements(body: Node): readonly Node[] | undefined {
  if (hasNoTier(body)) return undefined;
  if (body.type === 'statement_block') return listOf(body);
  EXPRESSION_BODIES.add(body);
  return [body];
}

// ── raises ──

function isLiteralKey(pair: Node): boolean {
  const key = field(pair, 'key');
  const value = field(pair, 'value');
  const keyOk = key !== null && ['property_identifier', 'string', 'number'].includes(key.type);
  return keyOk && value !== null && !raises(value);
}

function objectRaises(object: Node): boolean {
  return notComment(object.namedChildren).some((child) =>
    child.type === 'pair'
      ? !isLiteralKey(child)
      : child.type !== 'method_definition' ||
        field(child, 'name')?.type === 'computed_property_name',
  );
}

/** Whether running `part` may raise (decision 326 Q2: anything off the closed list does). */
function raises(part: Node | null): boolean {
  if (part === null) return false;
  const node = stripped(part);
  switch (node.type) {
    case 'number':
    case 'string':
    case 'true':
    case 'false':
    case 'null':
    case 'regex':
    case 'arrow_function':
    case 'function_expression':
    case 'generator_function':
      return false;
    case 'template_string':
      return node.namedChildren.some((child) => child.type === 'template_substitution');
    case 'object':
      return objectRaises(node);
    case 'array':
      return notComment(node.namedChildren).some((e) => e.type === 'spread_element' || raises(e));
    default:
      return true;
  }
}

// ── calls and closures ──

function collectCalls(roots: Roots, classify: Classify): readonly Node[] {
  const calls: Node[] = [];
  const visit = (node: Node | null): void => {
    if (node === null || DEFERRED.has(node.type)) return;
    if (node.type === 'method_definition') {
      const name = field(node, 'name');
      if (name?.type === 'computed_property_name') visit(name);
      return;
    }
    const verdict = classify(node);
    if (verdict?.emits === 'CALL') {
      calls.push(node);
      // No decorator CALL is reachable here (see the contract's calls paragraph), so no args walk.
      for (const child of verdict.walkInto ?? node.namedChildren) visit(child);
    } else if (verdict?.emits === 'IMPORT') {
      for (const child of verdict.walkInto ?? []) visit(child);
    } else if (verdict?.emits === 'none' && verdict.descend === 'into') {
      for (const child of verdict.walkInto) visit(child);
    } else if (verdict === undefined || (verdict.emits === 'none' && verdict.descend !== 'stop')) {
      for (const child of node.namedChildren) visit(child);
    }
  };
  for (const root of roots) visit(root);
  return calls;
}

function collectClosures(roots: Roots): readonly Node[] {
  const closures: Node[] = [];
  const visit = (node: Node | null): void => {
    if (node === null) return;
    if (CLOSURE_TYPES.has(node.type)) closures.push(node);
    else for (const child of node.namedChildren) visit(child);
  };
  for (const root of roots) visit(root);
  return closures;
}

function header(node: Node, doesRaise: boolean, roots: Roots, classify: Classify): Header {
  const closures = collectClosures(roots);
  const base = { node, raises: doesRaise, calls: collectCalls(roots, classify) };
  return closures.length === 0 ? base : { ...base, closures };
}

/** A header whose `raises` is its parts' own. */
const partsHeader = (node: Node, roots: Roots, classify: Classify): Header =>
  header(node, roots.some(raises), roots, classify);

/** A header that never raises and has no calls: a try, a label, a block, a finally. */
const plainHeader = (node: Node): Header => ({ node, raises: false, calls: [] });

// ── literal truth ──

function numberTruth(text: string): boolean {
  return Number(text.replaceAll('_', '').replace(/n$/, '')) !== 0;
}

function literalTruth(part: Node | null): boolean | undefined {
  if (part === null) return undefined;
  const node = stripped(part);
  switch (node.type) {
    case 'true':
    case 'regex':
      return true;
    case 'false':
    case 'null':
      return false;
    case 'number':
      return numberTruth(node.text);
    case 'string':
    case 'template_string': {
      if (node.namedChildren.some((child) => child.type === 'template_substitution'))
        return undefined;
      if (node.namedChildren.length === 0) return false;
      return node.namedChildren.some((child) => child.type === 'string_fragment')
        ? true
        : undefined;
    }
    default:
      return undefined;
  }
}

// ── statements ──

function declaration(node: Node, classify: Classify): StatementShape {
  const declarators = node.namedChildren.filter((child) => child.type === 'variable_declarator');
  const roots = declarators.flatMap((d) => [field(d, 'name'), field(d, 'value')]);
  const doesRaise = declarators.some(
    (d) => field(d, 'name')?.type !== 'identifier' || raises(field(d, 'value')),
  );
  return { kind: 'statement', type: 'variable', header: header(node, doesRaise, roots, classify) };
}

function isDeclaration(node: Node): boolean {
  return node.type === 'lexical_declaration' || node.type === 'variable_declaration';
}

function ifBranches(
  node: Node,
  classify: Classify,
): { branches: [Branch, ...Branch[]]; orelse: readonly Node[] } {
  const condition = field(node, 'condition');
  const first: Branch = {
    header: partsHeader(node, [condition], classify),
    truth: literalTruth(condition),
    body: listOf(field(node, 'consequence')),
  };
  const branches: [Branch, ...Branch[]] = [first];
  let current = node;
  for (;;) {
    const alternative = field(current, 'alternative');
    const inner = alternative === null ? [] : notComment(alternative.namedChildren);
    const next = inner.length === 1 ? inner[0] : undefined;
    if (alternative === null) return { branches, orelse: [] };
    if (next?.type !== 'if_statement') return { branches, orelse: listOf(inner[0] ?? null) };
    const nextCondition = field(next, 'condition');
    branches.push({
      header: partsHeader(next, [nextCondition], classify),
      truth: literalTruth(nextCondition),
      body: listOf(field(next, 'consequence')),
    });
    current = next;
  }
}

const classifyTypeScript: Classify = (node) => typeScriptAdapter.classifyExpression?.(node);

/** The words of a for-in or for-of before its target, comments out: `for await (const `, `for (using `. */
function headWords(node: Node): string {
  const left = field(node, 'left');
  const before = node.text.slice(0, left === null ? 0 : left.startIndex - node.startIndex);
  return before.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');
}

function forKindOf(node: Node): 'in' | 'await' | 'of' {
  if (field(node, 'operator')?.text === 'in') return 'in';
  return /\bawait\b/.test(headWords(node)) ? 'await' : 'of';
}

function classicFor(node: Node, classify: Classify): StatementShape {
  const body = listOf(field(node, 'body'));
  const initializer = field(node, 'initializer');
  const condition = field(node, 'condition');
  const increment = field(node, 'increment');
  const hasCondition = condition !== null && condition.type !== 'empty_statement';
  const hasInit = initializer !== null && initializer.type !== 'empty_statement';
  const roots = hasCondition ? [condition] : [];
  const truth = hasCondition ? literalTruth(condition) : true;
  const init = !hasInit
    ? undefined
    : isDeclaration(initializer)
      ? declarationPart(initializer, classify)
      : { type: 'expression' as const, header: partsHeader(initializer, [initializer], classify) };
  const update =
    increment === null
      ? undefined
      : { type: 'expression' as const, header: partsHeader(increment, [increment], classify) };
  return {
    kind: 'for',
    header: partsHeader(node, roots, classify),
    body,
    orelse: [],
    forKind: 'classic',
    ...(init === undefined ? {} : { init }),
    ...(update === undefined ? {} : { update }),
    ...(truth === undefined ? {} : { truth }),
  };
}

function declarationPart(node: Node, classify: Classify): { type: 'variable'; header: Header } {
  const shape = declaration(node, classify);
  if (shape.kind !== 'statement') throw new Error('a declaration reads as a statement');
  return { type: 'variable', header: shape.header };
}

function switchShape(node: Node, classify: Classify): StatementShape {
  const clauses = notComment(field(node, 'body')?.namedChildren ?? [])
    .filter((c) => c.type === 'switch_case' || c.type === 'switch_default')
    .map((clause): Clause => {
      const isDefault = clause.type === 'switch_default';
      const value = isDefault ? null : field(clause, 'value');
      const isValue = (child: Node): boolean =>
        value !== null &&
        child.startIndex === value.startIndex &&
        child.endIndex === value.endIndex;
      return {
        header: partsHeader(clause, [value], classify),
        isDefault,
        body: clause.namedChildren.filter((child) => !isValue(child) && !isNoNode(child)),
      };
    });
  return {
    kind: 'switch',
    header: partsHeader(node, [field(node, 'value')], classify),
    clauses,
  };
}

function tryShape(node: Node, classify: Classify): StatementShape {
  const catchClause = node.namedChildren.find((child) => child.type === 'catch_clause');
  const finallyClause = node.namedChildren.find((child) => child.type === 'finally_clause');
  const handlers: Handler[] = [];
  if (catchClause !== undefined) {
    const parameter = field(catchClause, 'parameter');
    const binding = parameter !== null && parameter.type !== 'identifier';
    handlers.push({
      header: header(catchClause, binding, [parameter], classify),
      catchAll: true,
      body: listOf(field(catchClause, 'body')),
    });
  }
  return {
    kind: 'try',
    header: plainHeader(node),
    star: false,
    body: listOf(field(node, 'body')),
    handlers,
    orelse: [],
    ...(finallyClause === undefined
      ? {}
      : {
          final: { header: plainHeader(finallyClause), body: listOf(field(finallyClause, 'body')) },
        }),
  };
}

function labeledShape(node: Node): StatementShape {
  const body = field(node, 'body');
  const label = field(node, 'label')?.text;
  if (body === null || label === undefined)
    return { kind: 'block', header: plainHeader(node), body: [] };
  if (body.type === 'empty_statement')
    return { kind: 'block', header: plainHeader(node), body: [] };
  return { kind: 'labeled', header: plainHeader(node), label, body };
}

function jumpShape(node: Node, kind: 'break' | 'continue'): StatementShape {
  const label = field(node, 'label')?.text;
  return { kind, header: plainHeader(node), ...(label === undefined ? {} : { label }) };
}

function loopShape(node: Node, kind: 'while' | 'do', classify: Classify): StatementShape {
  const condition = field(node, 'condition');
  const head = partsHeader(node, [condition], classify);
  const body = listOf(field(node, 'body'));
  const truth = literalTruth(condition);
  return kind === 'do'
    ? { kind, header: head, truth, body }
    : { kind, header: head, truth, body, orelse: [], backJumpRaises: false };
}

/** The shape of one statement node, or `undefined` for a node type the contract does not name. */
function readStatement(node: Node, classify: Classify): StatementShape | undefined {
  switch (node.type) {
    case 'expression_statement': {
      const expression = firstChild(node);
      const unread = expression !== null && NOT_AN_EXPRESSION.test(expression.type);
      return unread
        ? undefined
        : {
            kind: 'statement',
            type: 'expression',
            header: partsHeader(node, [expression], classify),
          };
    }
    case 'lexical_declaration':
    case 'variable_declaration':
      return declaration(node, classify);
    case 'class_declaration':
    case 'abstract_class_declaration':
      return {
        kind: 'statement',
        type: 'class',
        header: header(node, true, [node], classify),
      };
    case 'enum_declaration':
      return { kind: 'statement', type: 'enum', header: { node, raises: true, calls: [] } };
    case 'debugger_statement':
      return { kind: 'statement', type: 'debugger', header: plainHeader(node) };
    case 'return_statement':
      return { kind: 'return', header: partsHeader(node, [firstChild(node)], classify) };
    case 'throw_statement':
      return { kind: 'throw', header: header(node, true, [firstChild(node)], classify) };
    case 'break_statement':
      return jumpShape(node, 'break');
    case 'continue_statement':
      return jumpShape(node, 'continue');
    case 'if_statement':
      return { kind: 'if', ...ifBranches(node, classify) };
    case 'while_statement':
      return loopShape(node, 'while', classify);
    case 'do_statement':
      return loopShape(node, 'do', classify);
    case 'for_statement':
      return classicFor(node, classify);
    case 'for_in_statement':
      return {
        kind: 'for',
        header: header(
          node,
          true,
          ['left', 'value', 'right'].map((name) => field(node, name)),
          classify,
        ),
        body: listOf(field(node, 'body')),
        orelse: [],
        forKind: forKindOf(node),
      };
    case 'switch_statement':
      return switchShape(node, classify);
    case 'try_statement':
      return tryShape(node, classify);
    case 'labeled_statement':
      return labeledShape(node);
    case 'statement_block':
      return { kind: 'block', header: plainHeader(node), body: listOf(node) };
    default:
      // The one non-statement node the hook is given: an arrow's expression body.
      return EXPRESSION_BODIES.has(node)
        ? { kind: 'return', header: partsHeader(node, [node], classify) }
        : undefined;
  }
}

/**
 * REAL (L6.2a): the statement reader for the `typescript` and `tsx` grammars (one tree-sitter node
 * vocabulary; TSX adds JSX expressions only).
 *
 * ## methodBody(body)
 *
 * `body` is a METHOD's `body` field: a `statement_block`, or an expression (an arrow with an
 * expression body). `undefined` (no tier, decision 326) when, anywhere under `body`:
 * - an `ERROR` or MISSING node, named or anonymous: `body.hasError === true` (tree-sitter's flag,
 *   decision 327); and, whatever the flag, an `ERROR` or zero-width named node at any depth (automatic
 *   semicolon insertion leaves no zero-width node);
 * - an `assignment_expression`'s `left` operand starts after the assignment does: the grammar's
 *   reading of a `using` or `await using` declaration, which it does not know (it drops the keyword);
 * - a form the grammar misreads silently (typescript-misread.ts `firstMisread`, owner decision 346).
 *
 * Otherwise: for a `statement_block`, its statement list (below); for an expression, `[body]`.
 *
 * ## Statement lists
 *
 * Every list the hook gives (`methodBody`, and every body in a shape) holds the block's named children
 * in source order, less those with no node (decision 326 Q3): `comment`, `empty_statement`,
 * `function_declaration` and `generator_function_declaration` (hoisted: their binding is L6.3's),
 * `function_signature` (an overload: erased),
 * `interface_declaration`, `type_alias_declaration`, `ambient_declaration` (any `declare`), and an
 * `enum_declaration` whose text starts with `const` (a const enum: erased). A body that is one statement
 * rather than a block (`if (a) b();`) is the same list of that one statement.
 *
 * ## statement(node)
 *
 * Every Header below: `node` the statement (or clause) node itself; `raises`, `calls` and `closures`
 * from the parts named, by the rules after this list. `undefined` (the METHOD gets no tier): a
 * `with_statement`, and any node type this list does not name.
 * - `expression_statement`: `statement` `expression`; parts: its expression.
 * - `lexical_declaration`, `variable_declaration`: `statement` `variable`; raises when any declarator
 *   has a `value` that raises or a `name` that is not an `identifier` (a destructuring pattern always
 *   raises); a declarator with no value does not raise. Calls and closures: the declarators' values
 *   and names (a pattern's default values).
 * - `class_declaration`, `abstract_class_declaration`: `statement` `class`; raises; calls: those in its
 *   members' computed names (loop 13, sprint 13P), all Pass B walks of a nested class; closures: the declaration itself is the part (so its
 *   `class_body`, and any closure in its `extends` clause or decorators). Named gap (as Python's
 *   decision 235.2 row): a nested class's decorator, `extends` and field value calls do run, but Pass B
 *   does not walk them (decision 92), so they have no CALL id and no HAS_CALL.
 * - `enum_declaration` (not const): `statement` `enum`; raises; no calls; no closures.
 * - `debugger_statement`: `statement` `debugger`; does not raise.
 * - `return_statement`: `return`; parts: its expression (none: does not raise).
 * - `throw_statement`: `throw`; raises; parts: its expression for calls and closures.
 * - `break_statement`, `continue_statement`: `break` / `continue`, with `label` the text of its
 *   `label` field when present; does not raise; no calls.
 * - `if_statement`: `if`. Branches: this one (header the `if_statement`; parts: its `condition`; body
 *   the statement list of its `consequence`), then, while the `alternative` (an `else_clause`) has
 *   exactly one named child other than comments and it is an `if_statement`, that one as the next
 *   branch. `orelse`: the statement list of the last `else_clause`'s statement, or `[]`. Each branch's
 *   `truth`: its condition's literal truth.
 * - `while_statement`: `while`, `backJumpRaises: false`; parts: `condition`; `truth` its literal
 *   truth; `orelse` `[]`.
 * - `do_statement`: `do`; header the `do_statement`; parts: `condition`; `truth` its literal truth.
 * - `for_statement`: `for`, `forKind` `classic`, `orelse` `[]`. Header parts: `condition`, unless it is
 *   an `empty_statement`. `truth`: `true` when the condition is an `empty_statement`, else its literal
 *   truth (absent when undefined). `init`: the `initializer` unless it is an `empty_statement`: type
 *   `variable` for a `lexical_declaration` or `variable_declaration` (raises by the declaration rule),
 *   else `expression`; its header node is the initializer. `update`: the `increment` when present,
 *   type `expression`, header node the increment.
 * - `for_in_statement`: `for`, `orelse` `[]`, `forKind` `in` when its `operator` field's text is `in`;
 *   else `await` when it has an anonymous `await` child; else `of`. Raises (the iteration protocol). Parts: `left`,
 *   `value` (a sloppy `for (var i = e in o)`'s e; JavaScript only) and `right`.
 * - `switch_statement`: `switch`; parts: `value` (the discriminant). One clause per `switch_case`
 *   or `switch_default` child of its `switch_body`, in order (comments skipped): a `switch_case` (parts: its `value`; `isDefault` false) or a
 *   `switch_default` (`isDefault` true, no parts); header the clause; body the clause's statement list:
 *   its named children other than its `value` (the grammar's `body` field names only the first).
 * - `try_statement`: `try`; header the `try_statement`, does not raise, no calls; `star` false;
 *   `orelse` `[]`. Its `catch_clause`, when present, is the one handler: `catchAll` true; raises only
 *   when its `parameter` is present and not an `identifier`; parts: the parameter. Its
 *   `finally_clause`, when present, is `final` (does not raise, no calls).
 * - `labeled_statement`: `labeled`, `label` its `label` field's text, `body` its `body` node; header
 *   the statement, does not raise, no calls. When its body is an `empty_statement` (`L: ;`, decision
 *   326b): `block` with body `[]` instead, header the labeled statement (a no-op, as if absent).
 * - `statement_block`: `block`; header the block, does not raise, no calls.
 * - the `body` of an `arrow_function` when it is not a `statement_block` (an expression body, the only
 *   item `methodBody` gives for one): `return`, header that expression; parts: itself.
 *
 * ## raises (decision 326 Q2)
 *
 * A part raises unless it is, after removing `parenthesized_expression`s, on this closed list:
 * - a `number` (bigints included), `string`, `template_string` with no `template_substitution`,
 *   `true`, `false`, `null` or `regex`;
 * - an `arrow_function`, `function_expression` or `generator_function` (creating one runs nothing);
 * - an `object` whose every child (comments skipped) is a `pair` with a key that is a `property_identifier`, `string` or
 *   `number` and a value that does not raise, or a `method_definition` whose name is not a
 *   `computed_property_name`; no spread, no shorthand property, no computed key;
 * - an `array` with no `spread_element` whose every element (comments skipped) does not raise.
 * Everything else raises: an identifier (`undefined`, `NaN` and `Infinity` included), `this`, an
 * operator, a member access, a call, a type assertion (`as`, `satisfies`, `!`). A node with several
 * parts raises when any part does.
 *
 * ## calls
 *
 * The parts' nodes for which `typeScriptAdapter.classifyExpression` emits a `CALL`, in pre-order,
 * walked as Pass B walks them (so exactly the nodes it gives CALL ids): after a CALL, into its verdict's
 * `walkInto` when set (`await f()` is one CALL, the await), else into its named children (no
 * `decorator` CALL is reachable from a part: decorators sit on classes, where the walk reads computed member names alone, or on deferred functions' parameters); after an `IMPORT` verdict (BMO-221: a literal dynamic `import()`), into its `walkInto` (any arguments after its specifier) and nothing else; after a `descend: 'into'` verdict (decision 345),
 * into its `walkInto` in place of the node's named children. Not descended: a node it answers `stop`
 * for, an
 * `arrow_function`, a `function_expression` and a `generator_function` (their bodies and default
 * parameters run later: deferred, as Python's lambda), and a `method_definition` except its `name`
 * when that is a `computed_property_name` (evaluated when the object is created).
 *
 * ## closures (decision 326 Q4)
 *
 * The parts' outermost nodes of type `arrow_function`, `function_expression`, `generator_function`,
 * `method_definition` (an object literal's, accessors included) or `class_body` (a class declaration's
 * or a class expression's), in source pre-order; never one inside another. Absent when there is none.
 *
 * ## literal truth
 *
 * After removing `parenthesized_expression`s: `true` and `false`; `null` is false; a `string` or a
 * `template_string` with no `template_substitution`: false when it has no named child (`''`, `""`, or
 * an empty template: two backquotes and nothing between them), true when it has a `string_fragment`, else undefined (escapes only: `'\n'`); a `number` is false
 * when its value is zero (underscores and a trailing `n` removed: `0`, `0.0`, `0x0`, `0n`, `0e5`), else
 * true; a `regex` is true. Anything else: undefined (`undefined`, `NaN`, `!0` and `void 0` included).
 */
export const typescriptStatements: StatementHook = {
  methodBody: (body) => (firstMisread(body) === undefined ? bodyStatements(body) : undefined),
  statement: (node) => readStatement(node, classifyTypeScript),
};

/**
 * REAL (loop 13 decision 589, sprint 13N): the statement reader for the `javascript` grammar, for one file.
 * `adapter` is that file's (`forFile`'s answer when there is one): it alone knows whether `require` is Node's
 * there. The contract is `typescriptStatements`' above, its `calls` read through `adapter`, less what the
 * grammar has no node for (types, enums, abstract classes, overloads), and with these differences:
 * - `methodBody` never asks `firstMisread`: its forms are TypeScript's generics, and `a < b, c > (d)` is two
 *   comparisons in JavaScript.
 * - An `expression_statement` that `adapter` answers an `IMPORT` for (`require('m');` alone, decision 338's
 *   F3) is `import`: its node is the IMPORT Pass B writes for the statement. It raises (loading runs the
 *   module) and has no calls.
 * - `undefined` (the METHOD gets no tier) for a `using_declaration`, `await using` included, and for a
 *   `for_in_statement` whose head declares with either: the dispose call where the block or the pass ends
 *   is at no statement. One in a nested function is not in this body, so it refuses that METHOD only.
 */
export function javascriptStatements(adapter: LanguageAdapter): StatementHook {
  const classify: Classify = (node) => adapter.classifyExpression?.(node);
  return {
    methodBody: bodyStatements,
    statement: (node) => {
      if (node.type === 'expression_statement' && classify(node)?.emits === 'IMPORT')
        return { kind: 'import', header: { node, raises: true, calls: [] } };
      if (node.type === 'for_in_statement' && /\busing\b/.test(headWords(node))) return undefined;
      return readStatement(node, classify);
    },
  };
}
