// SEAT (BMO-269, controller decision 522c): the variables that are another name for `this`. It finds none yet.

import type { SyntaxNode, ThisAliases } from './contract';

export function thisAliasesOf(_root: SyntaxNode): ThisAliases {
  return new Map();
}
