// What the JSDoc types of a JavaScript file give its graph (issue 125): the receivers of its calls, and for the code of any
// file the types of its classes' fields and of its `@typedef`s. All are what typescript-receivers.ts reads from the
// same code in TypeScript, asked of the view that jsdoc-view.ts makes.

import { requiredName, typedefOwner } from '@cpg/model';
import type {
  DeclaredReturn,
  EdgeElement,
  NodeElement,
  RefSite,
  SyntaxNode,
  ThisAliases,
  TypeMember,
} from './contract';
import { objectType } from './jsdoc-types';
import { jsdocViewOf, type JsdocTypes } from './jsdoc-view';
import {
  jsdocReceiversOf,
  propertyTypesOf,
  returnTypesOf,
  typeMembersOf,
} from './typescript-receivers';

export interface JsdocFacts {
  /** `site` with what the comments say of its receiver, if anything. */
  readonly withReceiver: (site: RefSite) => RefSite;
  /** The entries of `C#:` and of each `@typedef` (C-EXTRACT, typeMembers). */
  readonly members: readonly TypeMember[];
  /** What each function with a `@returns` gives (C-EXTRACT, returnTypes). */
  readonly returns: readonly DeclaredReturn[];
}

/** REAL: undefined when no comment of the file writes a type. */
export function jsdocFactsOf(
  path: string,
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
  refSites: readonly RefSite[],
  aliases: ThisAliases | undefined,
): JsdocFacts | undefined {
  const types = jsdocViewOf(root, refSites);
  if (types === undefined) return undefined;
  const receivers = jsdocReceiversOf(types.view, refSites, aliases);
  const declared = types.hasFields ? typeMembersOf(types.view, nodes, edges) : undefined;
  const fields = (declared ?? []).flatMap((member) => {
    const { typeFqn, name, kind, type, typeBuiltin } = member;
    const isTyped = type !== undefined || typeBuiltin !== undefined;
    if (!isTyped || kind !== 'property' || member.static || member.overwritten === true) return [];
    const { fqn: _fqn, ...typed } = member;
    return { ...typed, typeFqn: `${typeFqn}:`, name };
  });
  const returned = types.hasReturns ? returnTypesOf(types.view, nodes, edges) : undefined;
  return {
    withReceiver: (site) => {
      const jsdocReceiver = receivers.get(site.id);
      const isUsed =
        jsdocReceiver !== undefined &&
        (jsdocReceiver.narrowed !== true || site.receiverPath !== undefined);
      return isUsed ? { ...site, jsdocReceiver } : site;
    },
    members: [...fields, ...typedefMembers(path, types)],
    returns: (returned ?? []).filter(
      ({ returnType, returnBuiltin }) => returnType !== undefined || returnBuiltin !== undefined,
    ),
  };
}

/** The properties of each `@typedef` that is an object, and for any other the type it names, as the property `=`. */
function typedefMembers(path: string, { view, typedefs }: JsdocTypes): readonly TypeMember[] {
  const typesOf = propertyTypesOf(view);
  const listed = (name: string, object: SyntaxNode): readonly TypeMember[] =>
    typesOf(object).flatMap(([property, fields]): readonly TypeMember[] => {
      const key = property.childForFieldName('name')?.text ?? '';
      const member = {
        typeFqn: typedefOwner(path, name),
        name: key,
        kind: 'property',
        static: false,
      } as const;
      const type = property.childForFieldName('type')?.namedChildren[0];
      if (type?.type !== 'object_type') {
        return fields.type === undefined && fields.typeBuiltin === undefined
          ? []
          : [{ ...member, ...fields }];
      }
      const inner = `${name}/${key}`;
      const own = { ...member, type: requiredName({ module: '', imported: inner }) };
      return [own, ...listed(inner, type)];
    });
  return [...typedefs].flatMap(([name, type]) =>
    listed(
      name,
      type.type === 'object_type'
        ? type
        : objectType({ from: type.startIndex, to: type.endIndex }, new Map([['=', type]])),
    ),
  );
}
