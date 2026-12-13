# Grading rubric: call-site discrepancies between cpg and Joern

You are grading sampled call sites where cpg and Joern disagree about which definition a call
reaches. Be equally skeptical of both tools. Neither is the reference; the source code is.

## Input

A JSONL file of samples. Each record has:

- `id`, `bucket`, `file`, `line`, `name` (callee name), `receiver` (cpg's receiver text), `code` (Joern's call code)
- `cpg`: `status` (resolved / external / unresolved / ambiguous / dynamic), `reason`, `resolvedBy`, `targets` (definition keys `file:line`, empty if none)
- `joern`: `candidates` (how many workspace definitions Joern linked), `first` (key of its first candidate), `targets` (all candidate keys), `firstFullName`
- `excerpts`: the call site (`>` marks the line) and the first lines of each claimed target

The workspace root is given in the task. **Open the real files** to trace the call: follow imports,
class bodies, base classes, assignments and annotations. The excerpts are a starting point only.

## What "truth" is

The definition this call invokes when the program runs, as far as static reading can establish it:

- `workspace:<file>:<line>`: a function, method or class defined in the workspace. For a constructor
  call, the class or its `__init__`/`constructor` both count.
- `external:<what>`: a builtin, stdlib or third-party definition (e.g. `dict.get`, `os.path.join`).
- `undeterminable:<why>`: the target depends on runtime values that reading cannot fix (a callable
  parameter with no annotation, `getattr` with a computed name, a plugin registry). Use this
  only when you can name the reason. If an annotation or a single assignment fixes the type, the
  call is determinable.

For a method call on a declared Protocol, ABC or interface type, the declared method is the
**statically correct** answer; record it as `workspace:` and note `dispatch: interface`.

For a call to an overloaded TypeScript function or method, the truth is the **implementation**
(the signature with a body), since that is the code that runs. A tool that links one of the
bodiless overload signatures of the same function gets `partial`, not `correct` or `wrong`, and
the `pattern` is `overload-signature`. This applies to cpg as well as Joern.
This rule covers only signature-instead-of-implementation. Linking a _different_ overload's
signature when the call's argument types pick a specific one (for example an event-name overload)
is not a partial match of that kind: grade the declared signature the arguments select as the
truth, as for an interface call, and the other signature as `wrong`.

When the same name is defined in more than one branch of a runtime condition (`if is_psycopg3:`,
`try: import x / except ImportError: def x`, platform checks), each of those definitions is a
truth: a tool that links any one of them is `correct`, and the `pattern` is
`conditional-definition`. Record the first as `truth` and list the others in `evidence`.

## Per-tool verdict

For each tool, one of:

- `correct`: its target (Joern: its **first** candidate) is the truth.
- `partial`: Joern only. The truth is among its candidates but not first.
- `wrong`: it links a workspace definition that is not the truth.
- `missed`: no workspace target, but the truth is a workspace definition.
- `abstained`: no workspace target, and the truth is external or undeterminable. This is right.

## Output

Write one JSON object per sample, one per line, to the output file named in the task:

```json
{
  "id": "...",
  "truth": "workspace:src/x.py:120",
  "dispatch": "direct|method|interface|constructor|callback|dynamic",
  "cpg": "correct|partial|wrong|missed|abstained",
  "joern": "correct|partial|wrong|missed|abstained",
  "winner": "cpg|joern|both|neither",
  "pattern": "<short kebab-case cause, e.g. self-method, name-match-into-tests, fake-recursion, reexport, decorator, inherited-method>",
  "evidence": "<= 3 sentences citing file:line for the deciding facts"
}
```

`winner`: `both` when both verdicts are correct or abstained; `neither` when both are wrong or
missed; otherwise the tool with the better verdict (correct > partial > abstained > missed > wrong;
a wrong link is worse than a miss because consumers act on it).

Do not guess. If you can't trace a call after reading the relevant files, set truth to
`undeterminable:` with the reason, and grade each tool against that.

---

## Other bucket kinds

The `bucket` field says which kind a sample is. Everything above applies to `agree-not-first`,
`disagree`, `cpg-only` and `joern-only`. Two more kinds use the same output line with these meanings.

### `site:cpg-only` / `site:joern-only`: a call site only one tool reported

The other tool has no call node there at all. Decide first whether the source has a real call at
that position (a decorator application `@x` counts as a call of `x`; a `new X()` counts as a
constructor call of `X`; compiler-generated iterator or temp-variable calls do not).

- `truth`: as above if it is a real call; `not-a-call:<what it is>` if it is not.
- The tool that reported the site: grade its target as above. If it is not a real call, it is `wrong`.
- The tool with no site: `missed` if the call is real and its target is a workspace definition,
  `abstained` if the call is real but external or undeterminable, `correct` if it is not a call.
- `pattern`: what the site is, e.g. `decorator`, `new-expression`, `require`, `for-loop-iterator`.

### `method:*` / `type:*`: a definition only one tool reported (or `method:param-mismatch`)

- `truth`: `definition:<file>:<line> <kind>` if the source defines a function/method/class there
  (say which: function declaration, method, function expression assigned to a property, arrow
  function in a variable, lambda, nested function, overload signature, ...), or
  `not-a-definition:<what>` if not.
- The tool that has it: `correct` if real, `wrong` if not a definition.
- The tool that lacks it: `missed` if it is a real, named definition a code graph should list;
  `abstained` if it is anonymous or synthetic (a lambda, a generated wrapper) where omission is a
  defensible modelling choice. Say which in `evidence`.
- **Named vs anonymous.** A function is _named_ if a name binds it: a declaration, a variable or
  `const` it is assigned to, an object property or class field (`res.send = function () {}`,
  `{ parse() {} }`), or a named function expression. Omitting it is `missed`. It is _anonymous_
  only if nothing names it: an inline callback argument, an IIFE, an unnamed `export default
  function () {}`. Omitting that is `abstained`.
- **The tool that lacks a non-definition.** If `truth` is `not-a-definition:...`, the tool that does
  not list it is `correct` (not `abstained`), and the tool that lists it is `wrong`.
- **Joern TYPE_DECLs for functions.** Joern's jssrc2cpg emits a TYPE_DECL for many function
  values: object-literal methods, getters and setters, and named function expressions, often with
  a numeric suffix (`handler1`, `get1`, `action3`). That is not a type definition. In a `type:*`
  sample, if the function is in the other tool's graph as a METHOD at that line, grade that tool
  `correct` and Joern `wrong`, with pattern `joern-function-typedecl`. Check cpg's
  `cpg-nodes.jsonl` before grading cpg `missed`.
- **Bodiless declarations.** An overload signature, an interface or type-literal call signature, or
  an abstract method has no body. It is a declaration a graph may list or not: listing it is
  `correct`, omitting it is `abstained`, for either tool.
- `method:param-mismatch`: grade which tool's parameter list matches the source (`correct`/`wrong`
  for each); `pattern` names the cause (receiver counted, `*args`, destructuring, overloads, ...).
  Compare parameter **counts** against the source. Joern prepends a synthetic receiver (`this` in
  JS/TS on every function, arrow functions included; `self`/`cls` stays a real Python parameter):
  drop Joern's leading `this` before comparing, and do not count it against Joern. Synthetic names
  such as `param1_0` for a destructured parameter count as one parameter.
