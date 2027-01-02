/**
 * The 23 edge types, as data. Deliberate shapes: INHERITS_FROM points at SYMBOL, not TYPE_DECL, and
 * REACHING_DEF is sparse, widened at version 5 to statement-tier defs and uses (decision 220).
 * docs/outline/04-schema.yaml documents each edge, including how it aligns with Joern's CPG.
 */
import { CFG_KIND, INHERITS_RELATION, PACKAGE_LINK, RESOLUTION_STATUS } from './enums';
import { ownedBy } from './owner';
import type { EdgeTypeSpec } from './types';

export const EDGE_TYPES = [
  {
    type: 'HAS_ENTRY',
    from: ['DIRECTORY'],
    to: ['DIRECTORY', 'FILE'],
    ownership: 'filesystem',
    write: 'move-rename-only',
    properties: [],
    firstWrittenIn: 'M0.2',
    doc: 'Filesystem nesting only. Code nesting is DECLARES; file membership is the `file` property plus SOURCE_FILE.',
  },
  {
    type: 'DECLARES',
    from: ['MODULE', 'TYPE_DECL', 'METHOD'],
    to: ['TYPE_DECL', 'METHOD', 'MEMBER', 'IMPORT'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'M0.6',
    doc: 'Lexical nesting.',
  },
  {
    type: 'HAS_PARAM',
    from: ['METHOD'],
    to: ['PARAM'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'M0.6',
    doc: '',
  },
  {
    type: 'DEFINES',
    from: ['MODULE', 'TYPE_DECL', 'METHOD', 'MEMBER', 'PARAM'],
    to: ['SYMBOL'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'M0.7',
    doc: 'A declaration mints exactly one SYMBOL, except an inline METHOD (METHOD.inline: an object-literal function member, decision 415; a call or `new` argument function or an IIFE, decision 416), which mints none unless an assignment stores it on a property of something the file names (`app.use = function () {}`, decision 514) or on `this` in a class (decision 516). Every CALLS/IMPORTS target must have a DEFINES edge or a recorded non-resolved status (verify check `resolution-health`).',
  },
  {
    type: 'CALLS',
    from: ['CALL'],
    to: ['SYMBOL'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: ownedBy('code', [
      {
        name: 'status',
        type: 'string',
        cardinality: 'one',
        enumValues: RESOLUTION_STATUS,
        golden: 'include',
        doc: 'Shared vocabulary with IMPORTS.status.',
      },
      {
        name: 'reason',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'include',
        doc: 'Closed enum of resolver reason codes (05-contracts C-RESOLVE).',
      },
      {
        name: 'confidence',
        type: 'float',
        cardinality: 'zeroOrOne',
        golden: 'exclude',
        doc: 'EXCLUDED from goldens (DQ-09).',
      },
      {
        name: 'resolvedBy',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'exclude',
        doc: 'EXCLUDED from goldens (DQ-09).',
      },
    ]),
    firstWrittenIn: 'M0.7',
    doc: 'CALL site to the SYMBOL it resolves to. An ambiguous call has one edge to each SYMBOL it may reach, all `ambiguous` (BMO-266), so count distinct CALLs, not edges. No edge does not mean no call (issue 127): a CALL the resolver could not link has none, and its resolution_status and resolution_reason say why (external: known to call outside code); find it by callee_name. A call of a computed callee (`obj[key]()`, `f()()`) has no CALL either.',
  },
  {
    type: 'IN_SCOPE',
    from: ['CALL'],
    to: ['METHOD', 'MODULE'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'M0.7',
    doc: 'Which method or module body contains the call. Enables callers_of without a CFG.',
  },
  {
    type: 'IMPORTS',
    from: ['IMPORT'],
    to: ['SYMBOL'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: ownedBy('code', [
      {
        name: 'status',
        type: 'string',
        cardinality: 'one',
        enumValues: RESOLUTION_STATUS,
        golden: 'include',
        doc: 'Identical enum object to CALLS.status.',
      },
    ]),
    firstWrittenIn: 'M0.7',
    doc: '',
  },
  {
    type: 'INHERITS_FROM',
    from: ['TYPE_DECL'],
    to: ['SYMBOL'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: ownedBy('code', [
      {
        name: 'relation',
        type: 'string',
        cardinality: 'one',
        enumValues: INHERITS_RELATION,
        golden: 'include',
        doc: '',
      },
    ]),
    firstWrittenIn: 'M0.10',
    doc: 'Python duck-typed Protocol conformance has no edge here: an acknowledged v1 limitation.',
  },
  {
    type: 'MEMBER_OF',
    from: ['FILE', 'METHOD', 'TYPE_DECL'],
    to: ['COMMUNITY'],
    ownership: 'overlay',
    write: 'overlay-job',
    properties: ownedBy('code', [
      { name: 'run_id', type: 'string', cardinality: 'one', golden: 'redact', doc: '' },
    ]),
    firstWrittenIn: 'M4',
    doc: '',
  },
  {
    type: 'ALIAS_OF',
    from: ['SYMBOL'],
    to: ['SYMBOL'],
    ownership: 'identity',
    write: 'merge-on-key',
    properties: [],
    firstWrittenIn: 'M0.10',
    doc: '',
  },
  {
    type: 'TAGGED_BY',
    from: ['SYMBOL', 'MEMBER', 'CALL'],
    to: ['TAG'],
    ownership: 'identity',
    write: 'merge-on-key',
    properties: [],
    firstWrittenIn: 'M0.6',
    doc: '',
  },
  {
    type: 'TARGETS',
    from: ['CALL', 'IMPORT', 'TYPE_DECL'],
    to: ['METHOD', 'TYPE_DECL'],
    ownership: 'overlay',
    write: 'overlay-job',
    properties: ownedBy('code', [
      { name: 'computed_at', type: 'string', cardinality: 'one', golden: 'redact', doc: '' },
      { name: 'run_id', type: 'string', cardinality: 'one', golden: 'redact', doc: '' },
    ]),
    firstWrittenIn: 'M4',
    doc: '',
  },
  {
    type: 'DEPENDS_ON',
    from: ['FILE'],
    to: ['FILE'],
    ownership: 'overlay',
    write: 'overlay-job',
    properties: ownedBy('code', [
      { name: 'computed_at', type: 'string', cardinality: 'one', golden: 'redact', doc: '' },
      { name: 'run_id', type: 'string', cardinality: 'one', golden: 'redact', doc: '' },
    ]),
    firstWrittenIn: 'M4',
    doc: '',
  },
  {
    type: 'REACHING_DEF',
    from: ['MEMBER', 'PARAM', 'STATEMENT', 'CONTROL_STRUCTURE', 'IMPORT', 'RETURN'],
    to: ['CALL', 'STATEMENT', 'CONTROL_STRUCTURE', 'RETURN'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: ownedBy('code', [
      {
        name: 'variable',
        type: 'string',
        cardinality: 'one',
        golden: 'include',
        doc: 'Name of the binding whose definition reaches the use.',
      },
    ]),
    identityProperties: ['variable'],
    firstWrittenIn: 'M0.7',
    doc:
      'Data flow inside one file: a definition reaches a use of its binding along some path with no ' +
      'redefinition; one edge per (definition, use, variable). Sparse form: a MEMBER or PARAM ' +
      'definition reaches a CALL that uses the binding (e.g. as an argument). Inside a body with a ' +
      'statement tier (ND-14): every definition (PARAM, STATEMENT, CONTROL_STRUCTURE, IMPORT, RETURN) ' +
      'reaches each statement-tier node that reads it and each CALL taking it as a bare argument, ' +
      'computed on the CFG with each finally copied per way in. No expression-tier hops. Version 10 ' +
      '(L4b.2, decision 281): outside a statement tier the sparse form is conservative, by CPython ' +
      'scoping: a parameter reaches a CALL only if the function never rebinds it, a name a lambda, ' +
      'comprehension or type-parameter list binds or a global the function writes gets no edge, and a ' +
      'sole generator argument is no bare name. It may miss flows and never invents one, except a ' +
      "never-rebound parameter's edge to a CALL that no path reaches.",
  },
  {
    type: 'SOURCE_FILE',
    from: ['MODULE', 'MANIFEST'],
    to: ['FILE'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'M0.7',
    doc: 'Written by the indexer alongside the filesystem tier, not by extraction. A MANIFEST to its manifest FILE since schema version 15.',
  },
  {
    type: 'CFG',
    from: ['METHOD', 'STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT'],
    to: ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT', 'METHOD_RETURN'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: ownedBy('code', [
      {
        name: 'kind',
        type: 'string',
        cardinality: 'one',
        enumValues: CFG_KIND,
        golden: 'include',
        doc: 'next: sequential or unconditional. true/false: the outcome of IF, WHILE, FOR (an item or none left), CATCH and CASE (a match or not). exception: the source raised, so its own bindings may not have happened.',
      },
    ]),
    identityProperties: ['kind'],
    firstWrittenIn: 'U11.2',
    doc:
      'Control flow inside one METHOD: execution can go from the source to the target, one edge per ' +
      '(source, target, kind); parallel kinds are allowed. A literal condition keeps only its ' +
      'feasible edge. A raise is an edge only where the function can observe it: from a statement ' +
      'that can raise inside a try body (to its first CATCH or its FINALLY) or a with body (past the ' +
      'with, which may suppress it, and outward), and from raise and assert. ' +
      'An except clause that names a type may raise, a literal one included (decision 235.1). ' +
      'A finally body is one set of nodes, left by every way it was entered (normal, exception, ' +
      'return, break, continue), each edge out keeping its own kind (reading 3.1). ' +
      "After an except* handler's body, control also goes to the next CATCH, and after the last " +
      "one's also outward, since every matching handler of a group runs (reading 3.2). " +
      'An implicit raise outside any try or with, and an asynchronous exception, are not modelled.',
  },
  {
    type: 'CONTAINS',
    from: ['METHOD'],
    to: ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT', 'METHOD_RETURN'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'U11.2',
    doc: "A METHOD -> each statement-tier node of its body, METHOD_RETURN and body IMPORTs included; one in-edge each. Joern's meaning; a CALL keeps IN_SCOPE instead.",
  },
  {
    type: 'HAS_CALL',
    from: ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN'],
    to: ['CALL'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'U11.2',
    doc:
      "Evaluation: a statement -> each CALL that running its own source (a compound statement's " +
      "header only) may evaluate, the CFG's may-semantics (controller decision 231): a call in an " +
      'and/or operand, a ternary arm or a comprehension counts, though it may not run. One in-edge ' +
      'for every CALL a body with a statement tier may evaluate. A call in a lambda body, in a ' +
      "generator expression's lazy parts (past its first iterable), in a local variable annotation " +
      'or in a type alias value or type parameter has none: no statement runs it (known gaps).',
  },
  {
    type: 'CDG',
    from: ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT'],
    to: ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'U11.3',
    doc:
      'Control dependence: whether the target runs depends on which successor the source takes; one ' +
      'edge per (source, target), with no property, so never parallel; never from METHOD or to ' +
      'METHOD_RETURN. Computed on the CFG with each finally copied once per way in: the target ' +
      'depends on the source when some copy of the source has two successors that reach ' +
      'METHOD_RETURN, every path from one meeting a copy of the target and some path from the other ' +
      'meeting none (Ferrante, Ottenstein and Warren where each node has one copy). A loop header ' +
      'whose body always returns to it depends on itself. A node that cannot reach METHOD_RETURN (an ' +
      'endless loop) has none either way. An implicit raise outside any try or with, and an ' +
      'asynchronous exception, are not modelled.',
  },
  {
    type: 'LOADS',
    from: ['IMPORT'],
    to: ['SYMBOL'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'BMO-204',
    doc: "Controller decisions 354 and 354a (BMO-204): an import statement to the own SYMBOL of each indexed module file whose code the statement needs to have run (the fqn `<file>`/, the SYMBOL that file's MODULE DEFINES): each package __init__ on the dotted path, the module, and the submodules a from-import loads (Python), or the one file the specifier names (TypeScript and JavaScript), except the importing file itself and the packages that contain it, which are necessarily already initialised. A type-only or TYPE_CHECKING import gets the LOADS it would have at run time (IMPORT.is_type_only says which). Written by the resolve pass (C-RESOLVE Resolver.loads); one edge per IMPORT and module. So importers of a package __init__ or a barrel index, and impact through re-export chains, are edges.",
  },
  {
    type: 'DECLARES_PACKAGE',
    from: ['MANIFEST'],
    to: ['PACKAGE'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'packages',
    doc: 'A manifest to the package it declares (its name): what makes a PACKAGE first-party. At most one per MANIFEST.',
  },
  {
    type: 'REQUIRES',
    from: ['MANIFEST'],
    to: ['PACKAGE'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: ownedBy('code', [
      {
        name: 'group',
        type: 'string',
        cardinality: 'one',
        golden: 'include',
        doc: 'The dependency list that declares it: dependencies, devDependencies, peerDependencies or optionalDependencies (npm); dependencies or optional-dependencies.<extra> (pypi).',
      },
      {
        name: 'spec',
        type: 'string',
        cardinality: 'one',
        golden: 'include',
        doc: 'The declaration as written (`workspace:*`, `^1.2.0`, `requests>=2`).',
      },
      {
        name: 'link',
        type: 'string',
        cardinality: 'one',
        enumValues: PACKAGE_LINK,
        golden: 'include',
        doc: '',
      },
    ]),
    identityProperties: ['group'],
    firstWrittenIn: 'packages',
    doc: 'A manifest to each package one of its dependency lists declares, one edge per (package, group).',
  },
  {
    type: 'IMPORTS_PACKAGE',
    from: ['IMPORT'],
    to: ['PACKAGE'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: [],
    firstWrittenIn: 'packages',
    doc: "An import statement to the package it reaches outside its own: an external package its specifier names, or the first-party package holding the module it loads. Written by the resolve pass only where the answer stands (no guessed distribution names); never to the importer's own package.",
  },
  {
    type: 'REFERENCES',
    from: ['METHOD', 'MODULE'],
    to: ['SYMBOL'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: ownedBy('code', [
      {
        name: 'line',
        type: 'int',
        cardinality: 'one',
        golden: 'include',
        doc: 'The 1-based line of the name read, the last one of a member read.',
      },
      {
        name: 'column',
        type: 'int',
        cardinality: 'one',
        golden: 'include',
        doc: "The 0-based column of that name, in UTF-16 units as a CALL's start_column.",
      },
      {
        name: 'status',
        type: 'string',
        cardinality: 'one',
        enumValues: RESOLUTION_STATUS,
        golden: 'include',
        doc: 'Shared vocabulary with CALLS.status.',
      },
      {
        name: 'reason',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'include',
        doc: 'Closed enum of resolver reason codes (05-contracts C-RESOLVE).',
      },
      {
        name: 'confidence',
        type: 'float',
        cardinality: 'zeroOrOne',
        golden: 'exclude',
        doc: 'EXCLUDED from goldens (DQ-09).',
      },
      {
        name: 'resolvedBy',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'exclude',
        doc: 'EXCLUDED from goldens (DQ-09).',
      },
    ]),
    identityProperties: ['line', 'column'],
    firstWrittenIn: 'references',
    doc: 'A function or a class read as a value (loop 13 decision 596; classes since 2026-12-22, owner request): passed, stored, returned, exported by value, a JSX tag, tested against (`isinstance(x, C)`, `except C`, `case C():`), or an object whose member is read (`f.call(x)`, `C.m`). Not a call: what is read runs nothing by being read. From the METHOD the read is in, or the MODULE for one that runs when the file or a class body does, to the SYMBOL a call of the same expression at the same place would reach; one edge per place, and for an ambiguous one an edge to each function or class it may be. A variable read as a value has none, nor has the callee of a CALL, nor `export { f }`, nor a type (an annotation names a class without reading it). A class field that holds a function written there counts as one (decision 597). No edge does not mean no use (issue 127): a read the resolver could not link leaves no edge and no record.',
  },
  {
    type: 'USES_TYPE',
    from: ['METHOD', 'TYPE_DECL', 'MODULE'],
    to: ['SYMBOL'],
    ownership: 'file-owned',
    write: 'delete-create',
    properties: ownedBy('code', [
      {
        name: 'line',
        type: 'int',
        cardinality: 'one',
        golden: 'include',
        doc: 'The 1-based line of the name written as a type, the last one of a dotted name.',
      },
      {
        name: 'column',
        type: 'int',
        cardinality: 'one',
        golden: 'include',
        doc: "The 0-based column of that name, in UTF-16 units as a CALL's start_column.",
      },
      {
        name: 'status',
        type: 'string',
        cardinality: 'one',
        enumValues: RESOLUTION_STATUS,
        golden: 'include',
        doc: 'Shared vocabulary with CALLS.status.',
      },
      {
        name: 'reason',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'include',
        doc: 'Closed enum of resolver reason codes (05-contracts C-RESOLVE).',
      },
      {
        name: 'confidence',
        type: 'float',
        cardinality: 'zeroOrOne',
        golden: 'exclude',
        doc: 'EXCLUDED from goldens (DQ-09).',
      },
      {
        name: 'resolvedBy',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'exclude',
        doc: 'EXCLUDED from goldens (DQ-09).',
      },
    ]),
    identityProperties: ['line', 'column'],
    firstWrittenIn: 'type-uses',
    doc: "A class named as a type (2026-12-22, owner request): in an annotation of a parameter, a return, a variable or a field, or a type alias's value, through subscripts and unions. An annotation runs nothing, so this is neither a CALLS nor a REFERENCES edge: it says the code depends on the class without using it at run time. From the METHOD whose signature or body writes it, else the TYPE_DECL whose body does (a field), else the MODULE, to the SYMBOL of the class the name binds; one edge per place, and for an ambiguous one an edge to each class it may be. A name that binds no class of the workspace (a typing name, a builtin, a function) has none. Python only for now; a string annotation (a forward reference) is not read yet.",
  },
] as const satisfies readonly EdgeTypeSpec[];

export type EdgeType = (typeof EDGE_TYPES)[number]['type'];
