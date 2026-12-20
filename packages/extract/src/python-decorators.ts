// REAL. What the source says of a def that is used as a decorator (BMO-271, controller decision 526):
// PythonClasses.givesBack and PythonClassMember.superGet, read by python-path's class rules. A pure syntax
// pass over a Python tree: no I/O, no cross-file knowledge.
import type { PythonGivesBack, SyntaxNode } from './contract';
import { collectScopeBindings, typeParameterNames } from './python';

const TYPE_VAR = /^(?:\w+\.)?TypeVar\s*\(/;
const OWN_SCOPE = new Set(['function_definition', 'class_definition', 'lambda']);

/** The expressions that the `return` statements of a def's own body give; undefined for a bare one. */
function returnedBy(node: SyntaxNode): (SyntaxNode | undefined)[] {
  if (node.type === 'return_statement')
    return [node.namedChildren.find((c) => c.type !== 'comment')];
  return OWN_SCOPE.has(node.type) ? [] : node.namedChildren.flatMap(returnedBy);
}

/** Whether `body`, a `__get__`'s, returns what its base's `__get__` gives and nothing else. */
export function returnsSuperGet(body: SyntaxNode): boolean {
  const values = returnedBy(body);
  return (
    values.length > 0 &&
    values.every((value) => {
      const callee = value?.type === 'call' ? value.childForFieldName('function') : null;
      return callee?.text.replaceAll(/\s/g, '') === 'super().__get__';
    })
  );
}

/** An annotation's text, without spaces and quotes, `Type` and `typing.Type` read as `type`. */
const textOf = (node: SyntaxNode | null | undefined): string =>
  (node?.text ?? '').replaceAll(/[\s'"]/g, '').replaceAll(/(?:\b\w+\.)?\b[tT]ype\[/g, 'type[');

/** The members of the union that an annotation's text is: `A|B`, `Union[A,B]` and `Optional[A]`. */
function membersOf(text: string): string[] {
  const members = [''];
  let depth = 0;
  for (const char of text) {
    if (char === '[') depth += 1;
    if (char === ']') depth -= 1;
    if (depth === 0 && (char === '|' || char === ',')) members.push('');
    else members[members.length - 1] += char;
  }
  return members.flatMap((member) => {
    const [, name, inner] = /^(?:\w+\.)?(Optional|Union)\[(.*)\]$/.exec(member) ?? [];
    if (inner === undefined) return [member];
    return name === 'Union' ? membersOf(inner) : [...membersOf(inner), 'None'];
  });
}

/** Whether an annotation's member is a function that gives back its argument, a `form`. */
const makes = (form: string, member: string): boolean =>
  member.replace(/^(?:\w+\.)+/, '') === `Callable[[${form}],${form}]`;

/**
 * The module's functions typed to give back what they are given, in the order of their first def. `f`
 * GIVES BACK when an undecorated module-level def of it, or one under `overload` alone, and never an
 * `async` one, says so by its annotations, read as text without spaces and quotes, with `Type` and
 * `typing.Type` as `type`:
 * - `bare`: its first parameter's annotation and its return annotation share a member T or `type[T]`, T
 *   a type variable: a module-level `T = TypeVar(..)`, or a type parameter of the def (PEP 695);
 * - `called`: its return annotation has the member `Callable[[T], T]` or `Callable[[type[T]], type[T]]`.
 * The members are those of `A | B`, `Union[..]` and `Optional[..]`; a return annotation with any other
 * member (`T | int`, `Optional[T]`) gives neither, since that may be what comes back. A type variable
 * stands for one type in one signature, so what comes back has the class's own type: a checker reads the
 * decorated name as the same class. An annotation that is wrong is believed; the body is not read.
 * Overloads add up, and the implementation after them counts only when it has a return annotation: then it
 * says all, as any later def does. A name that anything but these defs binds in the module is left out.
 */
export function givesBackOf(root: SyntaxNode): PythonGivesBack[] {
  const typeVars: string[] = [];
  const found = new Map<string, { bare: boolean; called: boolean }>();
  const defs = new Map<string, number>();
  for (const statement of root.namedChildren) {
    const assignment = statement.namedChildren[0];
    if (assignment?.type === 'assignment') {
      if (TYPE_VAR.test(assignment.childForFieldName('right')?.text ?? ''))
        typeVars.push(assignment.childForFieldName('left')?.text ?? '');
      continue;
    }
    const decorators = statement.namedChildren.filter((child) => child.type === 'decorator');
    const def =
      statement.type === 'decorated_definition'
        ? statement.childForFieldName('definition')
        : statement;
    const name = def?.childForFieldName('name')?.text;
    if (def?.type !== 'function_definition' || name === undefined) continue;
    defs.set(name, (defs.get(name) ?? 0) + 1);
    const isAsync = /^async\b/.test(def.text); // it gives a coroutine
    const overload = decorators.length === 1 && /\boverload$/.test(decorators[0]?.text ?? '');
    const returns = def.childForFieldName('return_type');
    if (isAsync || (!overload && (returns !== null || decorators.length > 0))) found.delete(name);
    if (isAsync || returns === null || (decorators.length > 0 && !overload)) continue;
    const gives = membersOf(textOf(returns));
    const first = def.childForFieldName('parameters')?.namedChildren[0];
    const given = membersOf(textOf(first?.childForFieldName('type')));
    const own = typeParameterNames(def.childForFieldName('type_parameters'));
    const forms = [...typeVars, ...own].flatMap((t) => [t, `type[${t}]`]);
    const before = found.get(name);
    // Every member of the return annotation must be one of the two: `T | int` may be an int.
    const only = gives.every((member) => forms.some((f) => f === member || makes(f, member)));
    const bare = only && forms.some((form) => given.includes(form) && gives.includes(form));
    const called = only && forms.some((form) => gives.some((member) => makes(form, member)));
    found.set(name, {
      bare: bare || before?.bare === true,
      called: called || before?.called === true,
    });
  }
  const kept = [...found].filter(([, { bare, called }]) => bare || called);
  if (kept.length === 0) return [];
  const { bindings } = collectScopeBindings(root);
  const isDefAlone = (name: string): boolean =>
    bindings.filter((binding) => binding.name === name).length === defs.get(name);
  return kept
    .filter(([name]) => isDefAlone(name))
    .map(([name, { bare, called }]) => ({
      name,
      ...(bare ? { bare: true as const } : {}),
      ...(called ? { called: true as const } : {}),
    }));
}
