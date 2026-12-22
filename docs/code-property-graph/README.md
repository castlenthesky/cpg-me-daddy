# What is a code property graph?

A **code property graph** (CPG) is one graph that holds three views of a program: how the code is
written, the order it can run in, and how its values and conditions affect each other. You can then
ask questions that need more than one view, such as "can the result of `source()` reach `sink()`,
and what has to be true for that to happen?"

Fabian Yamaguchi and co-authors introduced the idea in
[a 2014 paper](https://doi.org/10.1109/SP.2014.44) as a way to find security vulnerabilities in C
and C++ code.

## The three graphs inside it

| Graph | What an edge means | Question it answers |
| --- | --- | --- |
| **Abstract syntax tree** (AST) | This piece of code is part of that one | What is written here? |
| **Control-flow graph** (CFG) | This can run right after that | What can run next? |
| **Program dependence graph** (PDG) | This uses a value set there (data dependence), or runs only because of a condition there (control dependence) | What does this depend on? |

All three have a node for each statement and each condition (a *predicate*), so a CPG merges them at
those nodes.

It is a *property* graph because nodes and edges carry key-value pairs. A call node can store the
name of the function it calls, and a control-flow edge can store whether it is the `true` or the
`false` branch. Graph databases use this same model, so a CPG can be stored in one and queried.

## Example

This is the example from [Wikipedia](https://en.wikipedia.org/wiki/Code_property_graph), a small C
function:

```c
void foo() {
  int x = source();
  if (x < MAX) {
    int y = 2 * x;
    sink(y);
  }
}
```

Its code property graph:

![Code property graph of foo(): the statements run left to right from ENTRY to EXIT, each with its syntax tree hanging below it, joined by control-flow and dependence edges](code-property-graph.png)

*[Code property graph of a sample C code snippet](https://commons.wikimedia.org/wiki/File:CodePropertyGraph.png)
by Suchakra, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0), via Wikimedia Commons.*

The middle row is the function's statements: `int x = source()`, the condition `x < MAX`,
`int y = 2 * x`, and `sink(y)`. `ENTRY` and `EXIT` mark where the function starts and ends.

- **Light blue, AST.** Each statement's syntax hangs below it. Under the first `DECL` are the type
  `int` and the assignment of `source()` to `x`.
- **Teal, CFG.** `E` is an unconditional step. The condition has two ways out: `true` goes into the
  `if` body, and `false` goes straight to `EXIT`.
- **Orange, PDG.** `Dx` and `Dy` are data dependences: the value of `x` or `y` set at one end is used
  at the other. `C true` is a control dependence: the statement runs only if the condition is true.

To answer the opening question, follow the orange edges. `Dx` goes from `x = source()` to
`y = 2 * x`, and `Dy` goes from there to `sink(y)`, so the result of `source()` does reach `sink()`.
The `C true` edge into `sink(y)` adds that this happens only when `x < MAX`.

A text search finds the names `source` and `sink`, but not that a value travels between them. That
path is what a CPG adds.

## The same example in cpg

cpg reads TypeScript, JavaScript and Python, not C. Here is the function in Python:

```python
def foo():
    x = source()
    if x < MAX:
        y = 2 * x
        sink(y)
```

cpg's graph for it has every control-flow and dependence edge in the figure, under these names:

| In the figure | In cpg | Edges cpg writes for `foo` |
| --- | --- | --- |
| CFG | `CFG`, with a `kind` | `foo` → `x = source()` (`next`)<br>`x = source()` → `if x < MAX` (`next`)<br>`if x < MAX` → `y = 2 * x` (`true`)<br>`if x < MAX` → exit (`false`)<br>`y = 2 * x` → `sink(y)` (`next`)<br>`sink(y)` → exit (`next`) |
| PDG, `Dx` and `Dy` | `REACHING_DEF`, with a `variable` | `x = source()` → `if x < MAX` (`x`)<br>`x = source()` → `y = 2 * x` (`x`)<br>`y = 2 * x` → `sink(y)` (`y`), to both the statement and the call in it |
| PDG, `C true` | `CDG` | `if x < MAX` → `y = 2 * x`<br>`if x < MAX` → `sink(y)` |

In Cypher, "does the result of `source()` reach `sink()`?" is:

```cypher
MATCH (:CALL {callee_name: 'source'})<-[:HAS_CALL]-(def)
      -[:REACHING_DEF*1..]->(sink:CALL {callee_name: 'sink'})
RETURN def.file, def.range, sink.range
```

### What each language gets

The query above works on the Python version of `foo` but finds nothing in the TypeScript or
JavaScript version, because those languages get fewer data-flow edges:

| Language | `CFG` and `CDG` | `REACHING_DEF` |
| --- | --- | --- |
| Python | Yes | Between statements, as shown above |
| TypeScript and JavaScript | Yes, the same edges for `foo` | Only from a parameter or module-level constant to a call that takes it as an argument |

### Where cpg differs from the textbook

- **It stops at statements and calls.** cpg has no nodes for the small pieces at the bottom of the
  figure, such as `<`, `2` or `int`. It keeps declarations, statements and calls, linked by edges
  such as `DECLARES`, `CONTAINS` and `HAS_CALL`.
- **It covers the whole repo.** The figure shows one function. cpg also links files, imports,
  classes, packages, and calls to the functions they resolve to.
- **Data flow stays inside one file.** `REACHING_DEF` edges never cross from one file to another.

The full list of node labels and edge types is in
[`docs/outline/04-schema.yaml`](../outline/04-schema.yaml).

## Further reading

- [Code property graph](https://en.wikipedia.org/wiki/Code_property_graph) on Wikipedia, the source
  of the C example and the figure
- [Modeling and Discovering Vulnerabilities with Code Property Graphs](https://doi.org/10.1109/SP.2014.44),
  the 2014 paper
- [Code Property Graph Specification](https://cpg.joern.io/), from the Joern project
- [cpg's glossary](../outline/09-glossary.md)
