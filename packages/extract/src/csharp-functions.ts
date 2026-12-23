// SEAT (loop 13 decision 630, U12.2.1, sprint NET-2b): the functions a C# body or a member's initial value
// holds, and what each is called. It finds none yet, and csharp.ts does not ask it.

import type { SyntaxNode } from './contract';

/** SEAT: finds no function yet. */
export function functionsIn(_root: SyntaxNode): readonly SyntaxNode[] {
  return [];
}
