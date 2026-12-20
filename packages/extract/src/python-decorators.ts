// SEAT (BMO-271, controller decision 526). What the source says of a def that is used as a decorator:
// PythonClasses.givesBack and PythonClassMember.superGet, read by python-path's class rules.
import type { PythonGivesBack, SyntaxNode } from './contract';

/** Whether `body`, a `__get__`'s, returns what its base's `__get__` gives and nothing else. */
export function returnsSuperGet(_body: SyntaxNode): boolean {
  // SEAT: never.
  return false;
}

/** The module's functions typed to give back what they are given. */
export function givesBackOf(_root: SyntaxNode): PythonGivesBack[] {
  // SEAT: none.
  return [];
}
