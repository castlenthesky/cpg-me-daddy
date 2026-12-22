// Python's statements and match patterns as python-flow.ts's `flow` reads them, in CPython's evaluation order.

import type { SyntaxNode } from '../contract';
import {
  collectCaptureBindings,
  importLocalNames,
  pythonAdapter,
  typeAliasNameNode,
  typeParameterNames,
  withItemValue,
} from '../python';
import {
  argumentList,
  attribute,
  callExpression,
  defaults,
  expr,
  exprOf,
  operation,
  parts,
  SEQUENCE_TARGETS,
  subscript,
  targetParts,
} from './expressions';
import { type FlowWalk, kids, load, raise, store } from './walk';

type Reader = (ctx: FlowWalk, node: SyntaxNode) => void;

/** A kind that gives no event. */
function nothing(): void {}

function displayElements(value: SyntaxNode | undefined): readonly SyntaxNode[] | undefined {
  if (value === undefined) return undefined;
  if (value.type !== 'tuple' && value.type !== 'list' && value.type !== 'expression_list') {
    return undefined;
  }
  const items = kids(value);
  return items.some((item) => item.type === 'list_splat') ? undefined : items;
}

function target(ctx: FlowWalk, node: SyntaxNode, value: SyntaxNode | undefined): void {
  if (node.type === 'identifier') {
    store(ctx, node.text);
  } else if (SEQUENCE_TARGETS.has(node.type)) {
    const items = kids(node);
    const given = displayElements(value);
    const same =
      given !== undefined &&
      given.length === items.length &&
      !items.some((item) => item.type === 'list_splat_pattern' || item.type === 'list_splat');
    if (!same) raise(ctx);
    items.forEach((item, index) => target(ctx, item, same ? given[index] : undefined));
  } else if (node.type === 'parenthesized_expression' || node.type === 'as_pattern_target') {
    for (const child of kids(node)) target(ctx, child, value);
  } else if (node.type === 'list_splat_pattern' || node.type === 'list_splat') {
    for (const child of kids(node)) target(ctx, child, undefined);
  } else if (node.type === 'attribute') {
    attribute(ctx, node);
  } else if (node.type === 'subscript') {
    subscript(ctx, node);
  } else {
    expr(ctx, node);
  }
}

function deletion(ctx: FlowWalk, node: SyntaxNode): void {
  if (node.type === 'identifier') {
    if (ctx.tracked.has(node.text)) {
      raise(ctx, node.text);
      ctx.out.push({ kind: 'kill', name: node.text });
    } else {
      raise(ctx);
    }
  } else if (node.type === 'attribute') {
    attribute(ctx, node);
  } else if (node.type === 'subscript') {
    subscript(ctx, node);
  } else if (
    SEQUENCE_TARGETS.has(node.type) ||
    node.type === 'parenthesized_expression' ||
    node.type === 'as_pattern_target'
  ) {
    for (const child of kids(node)) deletion(ctx, child);
  } else {
    expr(ctx, node);
  }
}

function assignment(ctx: FlowWalk, node: SyntaxNode): void {
  const targets: SyntaxNode[] = [];
  let current = node;
  let value: SyntaxNode | undefined;
  for (;;) {
    const left = current.childForFieldName('left');
    if (left !== null) targets.push(left);
    const right = current.childForFieldName('right');
    if (right?.type === 'assignment') {
      current = right;
      continue;
    }
    value = right ?? undefined;
    break;
  }
  if (value !== undefined) expr(ctx, value);
  for (const t of targets) {
    if (value === undefined) targetParts(ctx, t);
    else target(ctx, t, value);
  }
}

function augmented(ctx: FlowWalk, node: SyntaxNode): void {
  const left = node.childForFieldName('left');
  if (left?.type === 'identifier') load(ctx, left.text);
  else {
    targetParts(ctx, left);
    raise(ctx);
  }
  exprOf(ctx, node.childForFieldName('right'));
  raise(ctx);
  if (left?.type === 'identifier') store(ctx, left.text);
  else raise(ctx);
}

function imports(ctx: FlowWalk, node: SyntaxNode): void {
  if (node.type !== 'import_statement') raise(ctx);
  for (const name of importLocalNames(node)) {
    raise(ctx);
    store(ctx, name);
  }
}

function definition(ctx: FlowWalk, node: SyntaxNode): void {
  const inner = node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
  // The decorator nodes that are a CALL of their own application.
  const applied: SyntaxNode[] = [];
  for (const child of kids(node)) {
    if (child.type !== 'decorator') continue;
    const [expression] = kids(child);
    if (expression === undefined) continue;
    const isCall = pythonAdapter.classifyExpression?.(child)?.emits === 'CALL';
    if (isCall && expression.type === 'call') {
      callExpression(ctx, expression, child);
    } else {
      expr(ctx, expression);
      if (isCall) applied.push(child);
    }
  }
  if (inner === null) return;
  const name = inner.childForFieldName('name');
  if (inner.type === 'class_definition') {
    raise(ctx);
    const bases = inner.childForFieldName('superclasses');
    // A generic class's bases read its type parameters from their own scope (decision 350d).
    ctx.masks.push(new Set(typeParameterNames(inner.childForFieldName('type_parameters'))));
    if (bases !== null) argumentList(ctx, bases);
    ctx.masks.pop();
    raise(ctx);
  } else {
    defaults(ctx, inner.childForFieldName('parameters'));
    raise(ctx);
  }
  for (const decorator of applied.toReversed()) {
    ctx.out.push({ kind: 'call', call: decorator, args: [] });
    raise(ctx);
  }
  if (name !== null) store(ctx, name.text);
}

// Match patterns.
function dottedLoad(ctx: FlowWalk, node: SyntaxNode): void {
  kids(node).forEach((part, index) => (index === 0 ? load(ctx, part.text) : raise(ctx)));
}

function eachPattern(ctx: FlowWalk, node: SyntaxNode): void {
  for (const child of kids(node)) pattern(ctx, child);
}

/** `p as x` and `k=p`: the pattern; its name is a capture or a keyword. */
function namedPattern(ctx: FlowWalk, node: SyntaxNode): void {
  for (const child of kids(node)) {
    if (child.type !== 'identifier') pattern(ctx, child);
  }
}

function sequencePattern(ctx: FlowWalk, node: SyntaxNode): void {
  raise(ctx);
  for (const child of kids(node)) pattern(ctx, child);
}

function classPattern(ctx: FlowWalk, node: SyntaxNode): void {
  for (const [index, child] of kids(node).entries()) {
    if (index === 0 && child.type === 'dotted_name') {
      dottedLoad(ctx, child);
      raise(ctx);
    } else {
      pattern(ctx, child);
    }
  }
}

function mappingPattern(ctx: FlowWalk, node: SyntaxNode): void {
  raise(ctx);
  const items = kids(node);
  for (const key of items) {
    if (key.type === 'case_pattern' || key.type === 'splat_pattern') continue;
    if (key.type === 'dotted_name') dottedLoad(ctx, key);
    else expr(ctx, key);
  }
  raise(ctx);
  for (const item of items) {
    if (item.type === 'case_pattern') pattern(ctx, item);
  }
}

/** A dotted name of two or more parts is a value; one of one part is a capture. */
function dottedPattern(ctx: FlowWalk, node: SyntaxNode): void {
  if (kids(node).length < 2) return;
  dottedLoad(ctx, node);
  raise(ctx);
}

/** `None`, `True` and `False`: an identity comparison. */
function singletonPattern(ctx: FlowWalk): void {
  raise(ctx);
}

function valuePattern(ctx: FlowWalk, node: SyntaxNode): void {
  expr(ctx, node);
  raise(ctx);
}

/** The reader of each kind of match pattern; any other kind is `valuePattern`'s. */
const PATTERNS: ReadonlyMap<string, Reader> = new Map(
  Object.entries<Reader>({
    case_pattern: eachPattern,
    union_pattern: eachPattern,
    as_pattern: namedPattern,
    keyword_pattern: namedPattern,
    list_pattern: sequencePattern,
    tuple_pattern: sequencePattern,
    class_pattern: classPattern,
    dict_pattern: mappingPattern,
    splat_pattern: nothing,
    dotted_name: dottedPattern,
    none: singletonPattern,
    true: singletonPattern,
    false: singletonPattern,
  }),
);

function pattern(ctx: FlowWalk, node: SyntaxNode): void {
  (PATTERNS.get(node.type) ?? valuePattern)(ctx, node);
}

function caseClause(ctx: FlowWalk, node: SyntaxNode): void {
  const captures: Parameters<typeof collectCaptureBindings>[1] = [];
  if (kids(node).filter((child) => child.type === 'case_pattern').length > 1) raise(ctx);
  for (const child of kids(node)) {
    if (child.type !== 'case_pattern') continue;
    pattern(ctx, child);
    collectCaptureBindings(child, captures);
  }
  for (const name of new Set(captures.map((capture) => capture.name))) store(ctx, name);
  const guard = node.childForFieldName('guard');
  if (guard !== null) {
    if (guard.type === 'if_clause') for (const part of kids(guard)) expr(ctx, part);
    else expr(ctx, guard);
    raise(ctx);
  }
}

function withItems(ctx: FlowWalk, node: SyntaxNode): void {
  const items: SyntaxNode[] = [];
  for (const child of node.namedChildren) {
    if (child.type === 'with_clause') {
      items.push(...child.namedChildren.filter((part) => part.type === 'with_item'));
    } else if (child.type === 'with_item') {
      items.push(child);
    }
  }
  let first = true;
  for (const item of items) {
    const value = withItemValue(item);
    const afterEnter = (): void => {
      if (first) ctx.onward = ctx.steps.length;
      first = false;
    };
    if (value?.type === 'as_pattern') {
      const alias = value.childForFieldName('alias');
      for (const part of kids(value)) {
        if (alias === null || part.startIndex !== alias.startIndex) expr(ctx, part);
      }
      raise(ctx);
      afterEnter();
      if (alias !== null) target(ctx, alias, undefined);
    } else {
      exprOf(ctx, value);
      raise(ctx);
      afterEnter();
    }
  }
}

function exceptClause(ctx: FlowWalk, node: SyntaxNode): void {
  let alias: SyntaxNode | null = null;
  let any = false;
  for (const child of kids(node)) {
    if (child.type === 'block') continue;
    any = true;
    if (child.type === 'as_pattern') {
      alias = child.childForFieldName('alias');
      for (const part of kids(child)) {
        if (alias === null || part.startIndex !== alias.startIndex) expr(ctx, part);
      }
    } else {
      expr(ctx, child);
    }
  }
  if (any) raise(ctx);
  if (alias !== null) target(ctx, alias, undefined);
}

function condition(ctx: FlowWalk, node: SyntaxNode): void {
  exprOf(ctx, node.childForFieldName('condition'));
  raise(ctx);
}

function expressionStatement(ctx: FlowWalk, node: SyntaxNode): void {
  for (const child of kids(node)) statement(ctx, child);
}

function deleteStatement(ctx: FlowWalk, node: SyntaxNode): void {
  for (const child of kids(node)) deletion(ctx, child);
}

function assertStatement(ctx: FlowWalk, node: SyntaxNode): void {
  const [test, message] = kids(node);
  if (test !== undefined) expr(ctx, test);
  raise(ctx);
  if (message === undefined) return;
  ctx.noDefs = true;
  expr(ctx, message);
  ctx.noDefs = false;
  raise(ctx);
}

function typeAlias(ctx: FlowWalk, node: SyntaxNode): void {
  raise(ctx);
  const alias = typeAliasNameNode(node);
  if (alias !== undefined) store(ctx, alias.text);
}

function forStatement(ctx: FlowWalk, node: SyntaxNode): void {
  ctx.out = ctx.entry;
  exprOf(ctx, node.childForFieldName('right'));
  raise(ctx);
  ctx.out = ctx.steps;
  raise(ctx);
  const left = node.childForFieldName('left');
  if (left !== null) target(ctx, left, undefined);
}

function matchStatement(ctx: FlowWalk, node: SyntaxNode): void {
  const body = node.childForFieldName('body');
  for (const child of kids(node)) {
    if (body === null || child.startIndex < body.startIndex) expr(ctx, child);
  }
}

/** The reader of each kind of statement; any other kind is an expression. */
const STATEMENTS: ReadonlyMap<string, Reader> = new Map(
  Object.entries<Reader>({
    expression_statement: expressionStatement,
    assignment,
    augmented_assignment: augmented,
    delete_statement: deleteStatement,
    assert_statement: assertStatement,
    return_statement: parts,
    raise_statement: operation,
    import_statement: imports,
    import_from_statement: imports,
    future_import_statement: imports,
    function_definition: definition,
    class_definition: definition,
    decorated_definition: definition,
    type_alias_statement: typeAlias,
    pass_statement: nothing,
    break_statement: nothing,
    continue_statement: nothing,
    global_statement: nothing,
    nonlocal_statement: nothing,
    try_statement: nothing,
    finally_clause: nothing,
    if_statement: condition,
    elif_clause: condition,
    while_statement: condition,
    for_statement: forStatement,
    with_statement: withItems,
    except_clause: exceptClause,
    match_statement: matchStatement,
    case_clause: caseClause,
  }),
);

export function statement(ctx: FlowWalk, node: SyntaxNode): void {
  (STATEMENTS.get(node.type) ?? expr)(ctx, node);
}
