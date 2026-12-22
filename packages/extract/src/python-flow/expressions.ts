// Python's expressions as python-flow.ts's `flow` reads them, in CPython's evaluation order.

import type { SyntaxNode } from '../contract';
import { collectScopeBindings, collectTargetNames, parameterNames, pythonAdapter } from '../python';
import { allMasked, conditionally, type FlowWalk, kids, load, masked, raise, store } from './walk';

type Reader = (ctx: FlowWalk, node: SyntaxNode) => void;

const COMPREHENSIONS: ReadonlySet<string> = new Set([
  'list_comprehension',
  'set_comprehension',
  'dictionary_comprehension',
  'generator_expression',
]);

export const SEQUENCE_TARGETS: ReadonlySet<string> = new Set([
  'pattern_list',
  'tuple_pattern',
  'list_pattern',
  'tuple',
  'list',
  'expression_list',
]);

function callArgNames(call: SyntaxNode): string[] {
  const list = call.childForFieldName('arguments');
  if (list?.type !== 'argument_list') return [];
  const names: string[] = [];
  for (const arg of kids(list)) {
    const value = arg.type === 'keyword_argument' ? arg.childForFieldName('value') : arg;
    if (value?.type === 'identifier') names.push(value.text);
  }
  return names;
}

function scanLambda(ctx: FlowWalk, node: SyntaxNode, bound: ReadonlySet<string>): void {
  const params = node.childForFieldName('parameters');
  const body = node.childForFieldName('body');
  if (params !== null) scan(ctx, params, bound);
  const inner = new Set(bound);
  for (const name of parameterNames(params)) inner.add(name);
  for (const binding of collectScopeBindings(body).bindings) inner.add(binding.name);
  if (body !== null) scan(ctx, body, inner);
}

function scanComprehension(ctx: FlowWalk, node: SyntaxNode, bound: ReadonlySet<string>): void {
  const targets: string[] = [];
  let first: SyntaxNode | undefined;
  for (const child of kids(node)) {
    if (child.type !== 'for_in_clause') continue;
    first ??= child;
    collectTargetNames(child.childForFieldName('left'), targets);
  }
  const inner = new Set([...bound, ...targets]);
  for (const child of kids(node)) {
    if (child === first || (first !== undefined && child.startIndex === first.startIndex)) {
      const right = child.childForFieldName('right');
      if (right !== null) scan(ctx, right, bound);
    } else {
      scan(ctx, child, inner);
    }
  }
}

// Deferred calls: code that runs later, scanned with the names bound in between.
function scan(ctx: FlowWalk, node: SyntaxNode, bound: ReadonlySet<string>): void {
  if (node.type === 'lambda') {
    scanLambda(ctx, node, bound);
    return;
  }
  if (COMPREHENSIONS.has(node.type)) {
    scanComprehension(ctx, node, bound);
    return;
  }
  if (node.type === 'call' && pythonAdapter.classifyExpression?.(node)?.emits === 'CALL') {
    const args = callArgNames(node).filter((name) => ctx.tracked.has(name) && !bound.has(name));
    if (args.length > 0) ctx.deferred.push({ call: node, args });
  }
  for (const child of node.namedChildren) scan(ctx, child, bound);
}

// Positional and `*` arguments first, then keyword and `**` ones.
export function argumentList(ctx: FlowWalk, list: SyntaxNode): void {
  const all = kids(list);
  for (const arg of all) {
    if (arg.type !== 'keyword_argument' && arg.type !== 'dictionary_splat') expr(ctx, arg);
  }
  for (const arg of all) {
    if (arg.type === 'dictionary_splat') expr(ctx, arg);
    else if (arg.type === 'keyword_argument') exprOf(ctx, arg.childForFieldName('value'));
  }
}

/** `expr` of a field that may be missing. It asks the table itself: one stack frame less a level. */
export function exprOf(ctx: FlowWalk, node: SyntaxNode | null): void {
  if (node !== null) (EXPRESSIONS.get(node.type) ?? operation)(ctx, node);
}

function interpolation(ctx: FlowWalk, node: SyntaxNode): void {
  for (const child of kids(node)) {
    if (child.type === 'type_conversion') continue;
    if (child.type === 'format_specifier') {
      for (const part of child.namedChildren) {
        if (part.type === 'interpolation' || part.type === 'format_expression') {
          interpolation(ctx, part);
        }
      }
    } else {
      expr(ctx, child);
    }
  }
  raise(ctx);
}

function strings(ctx: FlowWalk, node: SyntaxNode): void {
  if (node.type === 'concatenated_string') {
    for (const part of node.namedChildren) strings(ctx, part);
    return;
  }
  for (const part of node.namedChildren) {
    if (part.type === 'interpolation') interpolation(ctx, part);
  }
}

export function defaults(ctx: FlowWalk, params: SyntaxNode | null): void {
  if (params === null) return;
  for (const param of kids(params)) {
    if (param.type === 'default_parameter' || param.type === 'typed_default_parameter') {
      exprOf(ctx, param.childForFieldName('value'));
    }
  }
}

function subscripts(ctx: FlowWalk, node: SyntaxNode): void {
  const value = node.childForFieldName('value');
  exprOf(ctx, value);
  for (const part of kids(node)) {
    if (value === null || part.startIndex !== value.startIndex) expr(ctx, part);
  }
}

// The parts of a target a store would read, with no store event.
export function targetParts(ctx: FlowWalk, node: SyntaxNode | null): void {
  if (node === null) return;
  if (node.type === 'attribute') exprOf(ctx, node.childForFieldName('object'));
  else if (node.type === 'subscript') subscripts(ctx, node);
  else if (
    SEQUENCE_TARGETS.has(node.type) ||
    node.type === 'parenthesized_expression' ||
    node.type === 'as_pattern_target' ||
    node.type === 'list_splat_pattern' ||
    node.type === 'list_splat'
  ) {
    for (const child of kids(node)) targetParts(ctx, child);
  }
}

function comprehension(ctx: FlowWalk, node: SyntaxNode): void {
  const all = kids(node);
  const clauses = all.filter(
    (child) => child.type === 'for_in_clause' || child.type === 'if_clause',
  );
  const targets: string[] = [];
  for (const clause of clauses) {
    if (clause.type === 'for_in_clause')
      collectTargetNames(clause.childForFieldName('left'), targets);
  }
  const first = clauses.find((clause) => clause.type === 'for_in_clause');
  if (first !== undefined) {
    exprOf(ctx, first.childForFieldName('right'));
    raise(ctx);
  }
  if (node.type === 'generator_expression') {
    const bound = allMasked(ctx);
    for (const name of targets) bound.add(name);
    for (const child of all) {
      if (first !== undefined && child.startIndex === first.startIndex) {
        continue;
      }
      scan(ctx, child, bound);
    }
    return;
  }
  ctx.masks.push(new Set(targets));
  ctx.depth += 1;
  for (const clause of clauses) {
    if (clause.type === 'if_clause') {
      for (const condition of kids(clause)) expr(ctx, condition);
      raise(ctx);
      continue;
    }
    if (clause !== first) {
      exprOf(ctx, clause.childForFieldName('right'));
      raise(ctx);
    }
    raise(ctx);
    targetParts(ctx, clause.childForFieldName('left'));
  }
  const body = node.childForFieldName('body');
  exprOf(ctx, body);
  raise(ctx);
  ctx.depth -= 1;
  ctx.masks.pop();
}

function display(ctx: FlowWalk, node: SyntaxNode, always: boolean): void {
  const items = kids(node);
  for (const item of items) expr(ctx, item);
  if (always || items.some((item) => item.type === 'list_splat')) raise(ctx);
}

function dictionary(ctx: FlowWalk, node: SyntaxNode): void {
  const items = kids(node);
  if (items.length === 0) raise(ctx);
  let run = false;
  for (const item of items) {
    if (item.type === 'pair') {
      exprOf(ctx, item.childForFieldName('key'));
      exprOf(ctx, item.childForFieldName('value'));
      run = true;
    } else {
      if (run) raise(ctx);
      run = false;
      expr(ctx, item);
    }
  }
  if (run) raise(ctx);
}

// `site` is the node Pass B's CALL is keyed on: the call itself, or the `decorator` that is it.
export function callExpression(ctx: FlowWalk, node: SyntaxNode, site: SyntaxNode = node): void {
  exprOf(ctx, node.childForFieldName('function'));
  const list = node.childForFieldName('arguments');
  if (list?.type === 'argument_list') argumentList(ctx, list);
  else exprOf(ctx, list);
  if (pythonAdapter.classifyExpression?.(site)?.emits === 'CALL') {
    ctx.out.push({
      kind: 'call',
      call: site,
      args: callArgNames(node).filter((name) => !masked(ctx, name)),
    });
  }
  raise(ctx);
}

function lambda(ctx: FlowWalk, node: SyntaxNode): void {
  defaults(ctx, node.childForFieldName('parameters'));
  raise(ctx);
  const params = node.childForFieldName('parameters');
  const body = node.childForFieldName('body');
  const bound = allMasked(ctx);
  for (const name of parameterNames(params)) bound.add(name);
  for (const binding of collectScopeBindings(body).bindings) bound.add(binding.name);
  if (body !== null) scan(ctx, body, bound);
}

function loadName(ctx: FlowWalk, node: SyntaxNode): void {
  load(ctx, node.text);
}

/** A constant gives no event. */
function constant(): void {}

export function attribute(ctx: FlowWalk, node: SyntaxNode): void {
  exprOf(ctx, node.childForFieldName('object'));
  raise(ctx);
}

export function subscript(ctx: FlowWalk, node: SyntaxNode): void {
  subscripts(ctx, node);
  raise(ctx);
}

/** Each part of `node` in order, and nothing of its own. */
export function parts(ctx: FlowWalk, node: SyntaxNode): void {
  for (const child of kids(node)) expr(ctx, child);
}

function pair(ctx: FlowWalk, node: SyntaxNode): void {
  exprOf(ctx, node.childForFieldName('key'));
  exprOf(ctx, node.childForFieldName('value'));
}

function comparison(ctx: FlowWalk, node: SyntaxNode): void {
  const operands = kids(node);
  for (const operand of operands.slice(0, 2)) expr(ctx, operand);
  raise(ctx);
  conditionally(ctx, () => {
    for (const operand of operands.slice(2)) {
      expr(ctx, operand);
      raise(ctx);
    }
  });
}

function logical(ctx: FlowWalk, node: SyntaxNode): void {
  exprOf(ctx, node.childForFieldName('left'));
  raise(ctx);
  conditionally(ctx, () => exprOf(ctx, node.childForFieldName('right')));
}

function ternary(ctx: FlowWalk, node: SyntaxNode): void {
  const [body, condition, alternative] = kids(node);
  if (condition !== undefined) expr(ctx, condition);
  raise(ctx);
  conditionally(ctx, () => {
    if (body !== undefined) expr(ctx, body);
    if (alternative !== undefined) expr(ctx, alternative);
  });
}

function walrus(ctx: FlowWalk, node: SyntaxNode): void {
  exprOf(ctx, node.childForFieldName('value'));
  const target = node.childForFieldName('name');
  if (target !== null) store(ctx, target.text);
}

const sequence: Reader = (ctx, node) => display(ctx, node, false);
const set: Reader = (ctx, node) => display(ctx, node, true);

/** Operators, splats, `await`, `yield` and any kind not in the table: the operands, then `raise`. */
export function operation(ctx: FlowWalk, node: SyntaxNode): void {
  for (const child of kids(node)) expr(ctx, child);
  raise(ctx);
}

/** The reader of each kind of expression; any other kind is `operation`'s. */
const EXPRESSIONS: ReadonlyMap<string, Reader> = new Map(
  Object.entries<Reader>({
    identifier: loadName,
    integer: constant,
    float: constant,
    true: constant,
    false: constant,
    none: constant,
    ellipsis: constant,
    string: strings,
    concatenated_string: strings,
    attribute,
    subscript,
    slice: parts,
    parenthesized_expression: parts,
    keyword_argument: parts,
    pair,
    call: callExpression,
    comparison_operator: comparison,
    boolean_operator: logical,
    conditional_expression: ternary,
    named_expression: walrus,
    tuple: sequence,
    expression_list: sequence,
    list: sequence,
    set,
    dictionary,
    lambda,
    list_comprehension: comprehension,
    set_comprehension: comprehension,
    dictionary_comprehension: comprehension,
    generator_expression: comprehension,
  }),
);

export function expr(ctx: FlowWalk, node: SyntaxNode): void {
  (EXPRESSIONS.get(node.type) ?? operation)(ctx, node);
}
