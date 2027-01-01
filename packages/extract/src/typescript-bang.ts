import type { SyntaxNode } from './contract';

/** SEAT (sprint 15N): the tree under `root` with each `!`, `as` and `satisfies` on what it binds to. */
export function rebindOperators(root: SyntaxNode): SyntaxNode {
  return root;
}
