// REAL (loop 13 decision 630, U12.2.1, sprint NET-2b): the functions a C# body or a member's initial value
// holds, and what each is called: local functions (ECMA-334 13.6.4), lambdas and anonymous methods (12.19). A
// lambda has no name of its own, so it takes one from where it stands, as a TypeScript arrow does (controller
// decisions 416 and 417). csharp.ts reads the METHOD each one is.

import type { SyntaxNode } from './contract';

export const childOf = (node: SyntaxNode, type: string): SyntaxNode | undefined =>
  node.namedChildren.find((child) => child.type === type);

/** An identifier's name: `@class` names `class` (6.4.3). Undefined for a MISSING one. */
export function nameOf(node: SyntaxNode | null | undefined): string | undefined {
  const name = node?.text.replace(/^@/, '');
  return name === undefined || name === '' ? undefined : name;
}

/** What a function is called where it stands. */
interface Called {
  /** `lambda_named` when a variable, a member or an assignment names it; `function` for a local function. */
  readonly kind: 'function' | 'lambda' | 'lambda_named';
  readonly name: string;
  readonly nameNode?: SyntaxNode;
  /** What its id calls it, when that is not its name: `I.P` for what an explicit implementation starts with. */
  readonly segment?: string;
  /** The id segments between the declaration that holds it and its name. */
  readonly anchor: readonly string[];
  /** It is what its function returns: named after that function, whatever stands between. */
  readonly returned?: true;
  /** It is a local variable's initial value, so the variable's name is its SYMBOL. */
  readonly bindsName?: true;
}

export interface FoundFunction extends Called {
  readonly node: SyntaxNode;
}

/** Where a node stands. */
interface Place {
  /** What a lambda here is called; undefined when nothing around gives it a name. */
  readonly called?: Called | undefined;
  /** What a name in here begins with: the variable or member around, else the nearest call; then the object members. */
  readonly anchor: readonly string[];
  /** Whether a variable or a member begins `anchor`: no call takes its place then. */
  readonly inVariable?: true | undefined;
  /** Whether the node is an entry of an object initializer. */
  readonly inObject?: true;
  /** The statement around: damage in it leaves its lambdas out (controller decision 215). */
  readonly statement: SyntaxNode;
}

const LAMBDAS: ReadonlySet<string> = new Set(['lambda_expression', 'anonymous_method_expression']);
const MEMBERS: ReadonlySet<string> = new Set([
  'field_declaration',
  'event_field_declaration',
  'property_declaration',
  'event_declaration',
  'indexer_declaration',
]);

const isSame = (a: SyntaxNode | null | undefined, b: SyntaxNode): boolean =>
  a?.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;

/** The last name of a callee or a type: `B` of `a.B<int>`, `A.B` and `a?.B`. */
function lastName(node: SyntaxNode | null | undefined): string | undefined {
  if (node?.type === 'identifier') return nameOf(node);
  if (node?.type === 'generic_name') return nameOf(childOf(node, 'identifier'));
  return /^(?:member_access|member_binding|qualified|alias_qualified)_/.test(node?.type ?? '')
    ? lastName(node?.childForFieldName('name'))
    : undefined;
}

/** What `call`, the node that holds the argument list `list`, calls: `Where()`, `Lazy()`, `base()`. */
function calleeOf(call: SyntaxNode, list: SyntaxNode): string | undefined {
  let name: string | undefined;
  if (call.type === 'implicit_object_creation_expression') name = 'new';
  else if (call.type === 'constructor_initializer') name = /\b(?:base|this)\b/.exec(call.text)?.[0];
  else if (call.type === 'base_list') {
    name = lastName(call.namedChildren.findLast((child) => child.endIndex <= list.startIndex));
  } else name = lastName(call.childForFieldName('function') ?? call.childForFieldName('type'));
  return name === undefined ? undefined : `${name}()`;
}

/** The names of an assignment's target, the written one last: `this.a.B`, `a?.B`; of `f().B` and `a[0].B`, `B` alone. */
function targetOf(left: SyntaxNode | null | undefined): readonly SyntaxNode[] {
  switch (left?.type) {
    case 'identifier':
    case 'this':
    case 'base':
      return [left];
    case 'conditional_access_expression':
      return [
        ...targetOf(left.childForFieldName('condition')),
        ...targetOf(left.namedChildren.at(-1)),
      ];
    case 'member_binding_expression':
      return targetOf(left.childForFieldName('name'));
    case 'member_access_expression': {
      const name = left.childForFieldName('name');
      return name?.type === 'identifier'
        ? [...targetOf(left.childForFieldName('expression')), name]
        : [];
    }
    default:
      return [];
  }
}

/** The place of the value that `target`, a name and the names before it, is given in `place`. */
function givenTo(target: readonly SyntaxNode[], place: Place): Place {
  const { anchor, statement, inVariable } = place;
  const nameNode = target.at(-1);
  const name = nameOf(nameNode);
  if (nameNode === undefined || name === undefined) return { anchor, statement, inVariable };
  const path = target.slice(0, -1).map((node) => nameOf(node) ?? '');
  return {
    called: { kind: 'lambda_named', name, nameNode, anchor: [...anchor, ...path] },
    anchor: place.inObject === true ? [...anchor, name] : anchor,
    statement,
    inVariable,
  };
}

/**
 * Where `child` of `node` stands, `node` standing at `place`; `memberOf` when a type's member holds both: the
 * interface it implements, with its dot, or `''`.
 */
function placeIn(node: SyntaxNode, child: SyntaxNode, place: Place, memberOf?: string): Place {
  const { called, anchor, inVariable, statement } = place;
  const plain: Place = { anchor, statement, inVariable };
  const isField = (field: string): boolean => isSame(node.childForFieldName(field), child);
  switch (node.type) {
    case 'block':
    case 'switch_section':
      return { ...plain, statement: child };
    // What each of these gives is the value of `child`.
    case 'parenthesized_expression':
    case 'cast_expression':
    case 'argument_list':
    case 'argument':
      return place;
    // So it is of these, on some paths: a variable then has other values too.
    case 'conditional_expression':
      return isField('condition') ? plain : { ...plain, called: unbound(called) };
    case 'binary_expression':
      return isField('right') && node.childForFieldName('operator')?.type === '??'
        ? { ...plain, called: unbound(called) }
        : plain;
    case 'switch_expression':
      return child.type === 'switch_expression_arm' ? place : plain;
    case 'switch_expression_arm':
      return child.endIndex === node.endIndex ? { ...plain, called: unbound(called) } : plain;
    case 'return_statement':
    case 'arrow_expression_clause':
      return { ...plain, called: RETURNED };
    case 'invocation_expression':
    case 'object_creation_expression':
    case 'implicit_object_creation_expression':
    case 'primary_constructor_base_type':
    case 'constructor_initializer':
    case 'base_list': {
      if (isField('function'))
        return { ...plain, called: { kind: 'lambda', name: '$iife', anchor } };
      const name = child.type === 'argument_list' ? calleeOf(node, child) : undefined;
      if (name === undefined) return plain;
      return {
        ...plain,
        called: { kind: 'lambda', name, anchor },
        anchor: inVariable === true ? anchor : [name],
      };
    }
    case 'variable_declarator':
    case 'property_declaration': {
      const nameNode = node.childForFieldName('name');
      const name = nameOf(nameNode);
      if (nameNode === null || name === undefined) return plain;
      const segment = `${memberOf ?? ''}${name}`;
      return {
        called: {
          kind: 'lambda_named',
          name,
          nameNode,
          segment,
          anchor: [],
          ...(memberOf === undefined ? { bindsName: true } : {}),
        },
        anchor: [segment],
        inVariable: true,
        statement,
      };
    }
    case 'initializer_expression':
      return { ...plain, inObject: true };
    case 'assignment_expression':
      return isField('right') ? givenTo(targetOf(node.childForFieldName('left')), place) : plain;
    case 'with_initializer':
      return givenTo(node.namedChildren.slice(0, 1), { ...place, inObject: true });
    default:
      return plain;
  }
}

const RETURNED: Called = { kind: 'lambda', name: '$return', anchor: [], returned: true };

/** `called` when what it names has other values too. */
function unbound(called: Called | undefined): Called | undefined {
  if (called?.bindsName !== true) return called;
  const { bindsName: _, ...rest } = called;
  return rest;
}

/**
 * The functions under `root`, in source order, and `root` when it is one; what stands in one of them is not
 * looked at. `root` is a statement, a block, a member with an initial value, what a constructor hands on
 * (`: base(..)`), a `=> e`, or the expression a lambda returns. `ofInterface` is what a member's id has before
 * its name: the interface an explicit implementation names, with its dot.
 */
export function functionsIn(root: SyntaxNode, ofInterface: string): readonly FoundFunction[] {
  const found: FoundFunction[] = [];
  const memberOf = MEMBERS.has(root.type) ? ofInterface : undefined;
  const visit = (node: SyntaxNode, place: Place): void => {
    if (node.type === 'ERROR') return;
    if (node.type === 'local_function_statement') {
      const nameNode = node.childForFieldName('name');
      const name = nameOf(nameNode);
      if (nameNode !== null && name !== undefined) {
        found.push({ node, kind: 'function', name, nameNode, anchor: [] });
      }
      return;
    }
    if (LAMBDAS.has(node.type)) {
      if (place.statement.hasError === true) return;
      found.push({
        node,
        ...(place.called ?? { kind: 'lambda', name: '$lambda', anchor: place.anchor }),
      });
      return;
    }
    for (const child of node.namedChildren) {
      // An accessor's body is its own METHOD's, `=> e` too.
      if (
        node === root &&
        memberOf !== undefined &&
        /^(?:accessor_list|arrow_expression_clause)$/.test(child.type)
      )
        continue;
      visit(child, placeIn(node, child, place, memberOf));
    }
  };
  visit(root, { called: RETURNED, anchor: [], statement: root });
  return found;
}
