// SEAT (loop 15, sprint 15I): finding a child by its place. The tests stand in child-around.test.ts.

import type { SyntaxNode } from './contract';

/** SEAT: the first of `node`'s named children whose span holds `target`'s. */
export function childAround(_node: SyntaxNode, _target: SyntaxNode): SyntaxNode | undefined {
  throw new Error('SEAT: sprint 15I');
}

/** SEAT: typescript.ts's `endsEarly` (controller decision 222(3)), without a scan of the siblings. */
export function endsEarly(_node: SyntaxNode, _scope: SyntaxNode): boolean {
  throw new Error('SEAT: sprint 15I');
}
