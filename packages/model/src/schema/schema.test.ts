/** The assembled v1 CPG schema: shape and self-consistency (M0.0), plus the v3 revision_id rule. */
import { describe, expect, test } from 'vitest';

import {
  CFG_KIND,
  CONTROL_STRUCTURE_TYPE,
  CPG_SCHEMA,
  EDGE_TYPES,
  ID_RULE,
  METHOD_KIND,
  NODE_LABELS,
  NODE_STATUS,
  PACKAGE_ECOSYSTEM,
  PACKAGE_LINK,
  RESERVED_EDGES,
  RESOLUTION_STATUS,
  SCHEMA_CONSTRAINTS,
  SCHEMA_INDEXES,
  STATEMENT_TYPE,
  TYPE_DECL_KIND,
  edgeSpec,
  nodeSpec,
  type EdgeTypeSpec,
  type NodeLabelSpec,
  type PropertySpec,
  type ReservedEdgeSpec,
} from '../index';
import { ownedBy } from './owner';

describe('v1 schema shape', () => {
  test('declares exactly the 14 R6-approved node labels, the 4 statement-tier labels (decision 220) and MANIFEST and PACKAGE', () => {
    const labels: string[] = NODE_LABELS.map((n) => n.label);
    const expected: string[] = [
      'CALL',
      'COMMUNITY',
      'CONTROL_STRUCTURE',
      'DIRECTORY',
      'FILE',
      'IMPORT',
      'MANIFEST',
      'MEMBER',
      'META_DATA',
      'METHOD',
      'METHOD_RETURN',
      'MODULE',
      'PACKAGE',
      'PARAM',
      'RETURN',
      'STATEMENT',
      'SYMBOL',
      'TAG',
      'TYPE_DECL',
      'UNKNOWN',
    ];
    expect(labels).toHaveLength(20);
    expect(new Set(labels)).toEqual(new Set(expected));
  });

  test('declares exactly the 15 v1 edge types (R6 + sparse REACHING_DEF + SOURCE_FILE), the 4 stored statement-tier types (decisions 220, 229a), LOADS and the 3 package edges', () => {
    const types: string[] = EDGE_TYPES.map((e) => e.type);
    const expected: string[] = [
      'ALIAS_OF',
      'CALLS',
      'CDG',
      'CFG',
      'CONTAINS',
      'DECLARES',
      'DECLARES_PACKAGE',
      'DEFINES',
      'DEPENDS_ON',
      'HAS_CALL',
      'HAS_ENTRY',
      'HAS_PARAM',
      'IMPORTS',
      'IMPORTS_PACKAGE',
      'IN_SCOPE',
      'INHERITS_FROM',
      'LOADS',
      'MEMBER_OF',
      'REACHING_DEF',
      'REFERENCES',
      'REQUIRES',
      'SOURCE_FILE',
      'TAGGED_BY',
      'TARGETS',
      'USES_TYPE',
    ];
    expect(types).toHaveLength(25);
    expect(new Set(types)).toEqual(new Set(expected));
  });

  test('no duplicate labels or edge types', () => {
    expect(new Set(NODE_LABELS.map((n) => n.label)).size).toBe(NODE_LABELS.length);
    expect(new Set(EDGE_TYPES.map((e) => e.type)).size).toBe(EDGE_TYPES.length);
  });

  test("every edge's endpoint labels are declared node labels", () => {
    const declared = new Set<string>(NODE_LABELS.map((n) => n.label));
    for (const edge of EDGE_TYPES) {
      for (const label of [...edge.from, ...edge.to]) {
        expect(declared.has(label)).toBe(true);
      }
    }
  });

  test('nodeSpec/edgeSpec resolve every declared label and type, and nothing else', () => {
    for (const n of NODE_LABELS) {
      expect(nodeSpec(n.label)).toBe(n);
    }
    for (const e of EDGE_TYPES) {
      expect(edgeSpec(e.type)).toBe(e);
    }
    expect(nodeSpec('NOT_A_LABEL')).toBeUndefined();
    expect(edgeSpec('NOT_AN_EDGE')).toBeUndefined();
  });
});

// Version 4: controller decision 193 (4) (BMO-156 78b) descends nested declarations, which ids.ts's
// known limitation (name-only scope frames) says raises a schema-version change. Version 5: decision
// 220 admits the statement tier (4 labels, 6 edge types, 3 enums, wider REACHING_DEF endpoints).
// Version 6 (L2c, controller decision 242): the extractor writes the tier, and DOMINATE and
// POST_DOMINATE leave the edge types (owner decision 229a), so a graph written at 5 is rebuilt.
// Version 7 (L3, CPG layers phase 3): the extractor writes CDG, so a graph written at 6 (none) is
// rebuilt, never mixed (decision 242's rule).
// Version 8 (L3c, controller decision 270): every IMPORT carries bound_names and bound_imports, so a
// graph written at 7 (IMPORTs without them) is rebuilt, never mixed (decision 242's rule).
// Version 9 (sprint 89c, controller decisions 270 Q4, 272, 273): every TYPE_DECL carries base_names
// and bases_complete, so a graph written at 8 (TYPE_DECLs without them) is rebuilt, never mixed.
// Version 11 (sprint 89e, controller decisions 284, 285; C-STORE INV-28): META_DATA carries
// write_seq, written on every META_DATA from creation, so a graph written before it is rebuilt
// (decision 242's rule). Version 10 is lane B's (L4b.2, statement-level REACHING_DEF).
// Version 12 (L6.1, U11.5, controller decisions 312 and 314): control_structure_type gains SWITCH and
// DO, statement_type variable, enum and debugger, and the tier's nodes carry for_kind, label and
// closures, so a graph written at 11 is rebuilt, never mixed (decision 242's rule).
// Version 13 (L5f, decision 328b): FILE.syntax_error, so a graph written at 12 is rebuilt rather than
// leaving damaged files unmarked.
// Version 14 (BMO-204, controller decisions 354 and 354a): the LOADS edge type, so a graph written at
// 13 is rebuilt rather than read as loading nothing.
// Version 15 (first-party packages, 2026-12-10): MANIFEST, PACKAGE, DECLARES_PACKAGE, REQUIRES and
// IMPORTS_PACKAGE, and SOURCE_FILE from a MANIFEST, so a graph written at 14 is rebuilt rather than
// read as having no packages.
// Version 16 (BMO-221, 2026-12-10; decisions 366, 367, 368, 376, 377): IMPORT.is_dynamic and
// IMPORT.is_deferred, and CALL.resolution_status written by the extractor for non-literal import(),
// so a graph written at 15 is rebuilt.
// Version 17 (BMO-224, 2026-12-10; decisions 372, 376, 392): METHOD.bodiless marks TypeScript
// signature-only METHODs so flow rules separate no-body from no-tier; a graph written at 16 is rebuilt.
// Version 18 (BMO-226 U-a, 2026-12-10; decisions 373, 398): METHOD.body_hash carries the normalised
// body sha256 on bodied non-empty METHODs; a graph written at 17 is rebuilt.
// Version 19 (A1, 2026-12-12; decision 415): METHOD.inline marks an object-literal function member's
// METHOD, which binds no name; a graph written at 18 is rebuilt (decision 242's rule).
// Version 20 (A2a, 2026-12-12; decision 416): METHOD kind lambda, a call or `new` argument function
// or an IIFE; a graph written at 19 is rebuilt (decision 242's rule: a new enum value).
// Version 21 (loop 13 decision 587): METHOD.seat_stub, IMPORT.type_specifiers_only and
// CALL.resolves_module, which cpg analyze reads; a graph written at 20 is rebuilt.
// Version 22 (loop 13 decision 596): the REFERENCES edge type, a use of a function as a value; a
// graph written at 21 is rebuilt rather than read as having no function used as one.
// Version 24 (loop 13 decision 625): METHOD.name_unread and private_names on MODULE and MANIFEST, which
// cpg analyze's unused-function reads; a graph written at 23 is rebuilt rather than read as having none.
// Version 25 (loop 13 decision 630): FILE.unextracted and four TYPE_DECL kinds, for C#'s declarations; a
// graph written at 24 holds each .cs FILE without its code, and is rebuilt.
// Version 26 (loop 13 decision 636): C#'s local functions, lambdas and anonymous methods are METHODs, and its
// METHODs have a body_hash; a graph written at 25 is rebuilt rather than read as having none.
// Version 27 (loop 14 decision 647): METHOD.cognitive_complexity, and max_nesting_depth written; a graph
// written at 26 is rebuilt rather than read as having neither.
// Version 28 (loop 14 decision 665): MANIFEST.entries, IMPORT.is_reexport and METHOD.name_unread on exported
// functions; a graph written at 27 is rebuilt rather than read as having none.
describe('schema version 28 and revision_id (P-B, F-1, ND-5)', () => {
  test('CPG_SCHEMA is version 28 and assembles the registry', () => {
    expect(CPG_SCHEMA).toEqual({
      version: 28,
      idRule: ID_RULE,
      nodes: NODE_LABELS,
      edges: EDGE_TYPES,
      reservedEdges: RESERVED_EDGES,
      indexes: SCHEMA_INDEXES,
      constraints: SCHEMA_CONSTRAINTS,
    });
  });

  test('FILE and every :CPG label carry revision_id as a required, golden-excluded string', () => {
    const carriers = NODE_LABELS.filter((n) =>
      n.properties.some((p) => p.name === 'revision_id'),
    ).map((n) => n.label);
    expect(carriers).toEqual([
      'FILE',
      'MODULE',
      'TYPE_DECL',
      'METHOD',
      'PARAM',
      'MEMBER',
      'CALL',
      'IMPORT',
      'UNKNOWN',
      'STATEMENT',
      'CONTROL_STRUCTURE',
      'RETURN',
      'METHOD_RETURN',
      'MANIFEST',
    ]);
    const cpgLabels = NODE_LABELS.filter((n) => n.cpgCoLabel).map((n) => n.label);
    expect(carriers).toEqual(expect.arrayContaining(cpgLabels));
    for (const label of carriers) {
      expect(nodeSpec(label)?.properties.find((p) => p.name === 'revision_id')).toMatchObject({
        type: 'string',
        cardinality: 'one',
        golden: 'exclude',
      });
    }
  });

  test('DIRECTORY, SYMBOL, TAG, COMMUNITY, META_DATA, PACKAGE and every edge carry no revision_id', () => {
    for (const label of ['DIRECTORY', 'SYMBOL', 'TAG', 'COMMUNITY', 'META_DATA', 'PACKAGE']) {
      expect(nodeSpec(label)?.properties.map((p) => p.name)).not.toContain('revision_id');
    }
    for (const e of EDGE_TYPES) {
      expect(e.properties.map((p) => p.name)).not.toContain('revision_id');
    }
  });
});

describe('ownership, write mechanism and identity key (unchanged from the archived registry)', () => {
  test('every node label keeps its ownership, write and key', () => {
    const columns = Object.fromEntries(
      NODE_LABELS.map((n) => [n.label, [n.ownership, n.write, n.key]]),
    );
    expect(columns).toEqual({
      DIRECTORY: ['filesystem', 'merge-on-key', ['path']],
      FILE: ['filesystem', 'merge-on-key', ['path']],
      MODULE: ['file-owned', 'delete-create', ['id']],
      TYPE_DECL: ['file-owned', 'delete-create', ['id']],
      METHOD: ['file-owned', 'delete-create', ['id']],
      PARAM: ['file-owned', 'delete-create', ['id']],
      MEMBER: ['file-owned', 'delete-create', ['id']],
      CALL: ['file-owned', 'delete-create', ['id']],
      IMPORT: ['file-owned', 'delete-create', ['id']],
      SYMBOL: ['identity', 'merge-on-key', ['fqn']],
      COMMUNITY: ['overlay', 'overlay-job', ['id']],
      TAG: ['identity', 'merge-on-key', ['name']],
      UNKNOWN: ['file-owned', 'delete-create', ['id']],
      META_DATA: ['graph-singleton', 'merge-on-key', []],
      STATEMENT: ['file-owned', 'delete-create', ['id']],
      CONTROL_STRUCTURE: ['file-owned', 'delete-create', ['id']],
      RETURN: ['file-owned', 'delete-create', ['id']],
      METHOD_RETURN: ['file-owned', 'delete-create', ['id']],
      MANIFEST: ['file-owned', 'delete-create', ['id']],
      PACKAGE: ['identity', 'merge-on-key', ['purl']],
    });
  });

  test('every edge type keeps its ownership and write', () => {
    const columns = Object.fromEntries(EDGE_TYPES.map((e) => [e.type, [e.ownership, e.write]]));
    expect(columns).toEqual({
      HAS_ENTRY: ['filesystem', 'move-rename-only'],
      DECLARES: ['file-owned', 'delete-create'],
      HAS_PARAM: ['file-owned', 'delete-create'],
      DEFINES: ['file-owned', 'delete-create'],
      CALLS: ['file-owned', 'delete-create'],
      IN_SCOPE: ['file-owned', 'delete-create'],
      IMPORTS: ['file-owned', 'delete-create'],
      LOADS: ['file-owned', 'delete-create'],
      INHERITS_FROM: ['file-owned', 'delete-create'],
      MEMBER_OF: ['overlay', 'overlay-job'],
      ALIAS_OF: ['identity', 'merge-on-key'],
      TAGGED_BY: ['identity', 'merge-on-key'],
      TARGETS: ['overlay', 'overlay-job'],
      DEPENDS_ON: ['overlay', 'overlay-job'],
      REACHING_DEF: ['file-owned', 'delete-create'],
      SOURCE_FILE: ['file-owned', 'delete-create'],
      CFG: ['file-owned', 'delete-create'],
      CONTAINS: ['file-owned', 'delete-create'],
      HAS_CALL: ['file-owned', 'delete-create'],
      CDG: ['file-owned', 'delete-create'],
      DECLARES_PACKAGE: ['file-owned', 'delete-create'],
      REQUIRES: ['file-owned', 'delete-create'],
      IMPORTS_PACKAGE: ['file-owned', 'delete-create'],
      REFERENCES: ['file-owned', 'delete-create'],
      USES_TYPE: ['file-owned', 'delete-create'],
    });
  });
});

describe('SYMBOL indirection invariants (D5)', () => {
  test('SYMBOL is not :CPG and has no `file` property', () => {
    const symbol = nodeSpec('SYMBOL');
    expect(symbol?.cpgCoLabel).toBe(false);
    expect(symbol?.hasFileProperty).toBe(false);
  });

  test('META_DATA is not :CPG and has no `file` property', () => {
    const metaData = nodeSpec('META_DATA');
    expect(metaData?.cpgCoLabel).toBe(false);
    expect(metaData?.hasFileProperty).toBe(false);
  });

  // L2d (controller decision 256): META_DATA records the optional tiers the graph holds (['cfg'] or
  // []); a writer whose tiers differ drops and rebuilds, as on a schema_version mismatch. The record
  // goes last and is golden-included like overlays, a list owned by the code.
  test('META_DATA records its tiers: a string list after created_at', () => {
    const metaData = nodeSpec('META_DATA');
    expect(metaData?.properties.map((p) => p.name)).toEqual([
      'schema_version',
      'engine_version',
      'overlays',
      'created_at',
      'tiers',
      'write_seq',
      'unfinished',
    ]);
    expect(metaData?.properties.find((p) => p.name === 'tiers')).toMatchObject({
      type: 'string[]',
      cardinality: 'list',
      golden: 'include',
      owner: 'code',
    });
  });

  // Sprint 15D: a graph is marked from its creation until an index has written all of it. Optional: a
  // graph written before has no mark and is whole, so the schema version stands.
  test('META_DATA carries unfinished: an optional bool, owned by the code', () => {
    expect(nodeSpec('META_DATA')?.properties.find((p) => p.name === 'unfinished')).toMatchObject({
      type: 'bool',
      cardinality: 'zeroOrOne',
      owner: 'code',
    });
  });

  // Sprint 89e (C-STORE INV-28): the graph-wide write counter goes last. It moves with every write,
  // so a golden graph redacts it, as it does created_at.
  test('META_DATA carries write_seq: one int after tiers, owned by the code, redacted in goldens', () => {
    expect(nodeSpec('META_DATA')?.properties.find((p) => p.name === 'write_seq')).toMatchObject({
      type: 'int',
      cardinality: 'one',
      golden: 'redact',
      owner: 'code',
    });
  });

  test('every other :CPG-bearing label DOES carry a `file` property', () => {
    const nodes: readonly NodeLabelSpec[] = NODE_LABELS;
    expect(nodes.filter((n) => n.cpgCoLabel && !n.hasFileProperty)).toEqual([]);
  });
});

describe('overlay classification (R6 overlay-edge rule)', () => {
  test('TARGETS, DEPENDS_ON and MEMBER_OF are overlay-owned, overlay-job written', () => {
    for (const type of ['TARGETS', 'DEPENDS_ON', 'MEMBER_OF']) {
      const edge = edgeSpec(type);
      expect(edge?.ownership).toBe('overlay');
      expect(edge?.write).toBe('overlay-job');
    }
  });

  test('file-owned edges are never overlay-job written', () => {
    const edges: readonly EdgeTypeSpec[] = EDGE_TYPES;
    expect(edges.filter((e) => e.ownership === 'file-owned' && e.write === 'overlay-job')).toEqual(
      [],
    );
  });
});

describe('shared resolution status vocabulary', () => {
  test('CALLS.status and IMPORTS.status reference the same array object, not a copy', () => {
    const callsStatus = edgeSpec('CALLS')?.properties.find((p) => p.name === 'status');
    const importsStatus = edgeSpec('IMPORTS')?.properties.find((p) => p.name === 'status');
    expect(callsStatus?.enumValues).toBe(RESOLUTION_STATUS);
    expect(importsStatus?.enumValues).toBe(RESOLUTION_STATUS);
  });
});

describe('INHERITS_FROM points at SYMBOL (M0.0 planning decision)', () => {
  test('from TYPE_DECL to SYMBOL, not directly to TYPE_DECL', () => {
    const edge = edgeSpec('INHERITS_FROM');
    expect(edge?.from).toEqual(['TYPE_DECL']);
    expect(edge?.to).toEqual(['SYMBOL']);
  });
});

describe('id rule', () => {
  test('matches the AM1/D31 formula, not the superseded content-hash formula', () => {
    expect(ID_RULE).toBe('path:kind:qualifiedScopePath[:ordinal|:bodyHash]');
    expect(ID_RULE).not.toContain('fileHash');
  });
});

describe('bootstrap data for M0.4', () => {
  test('declares the CPG.id / CPG.file / FILE.path / DIRECTORY.path / SYMBOL.fqn / PACKAGE.purl indexes', () => {
    expect(SCHEMA_INDEXES).toEqual([
      { label: 'CPG', properties: ['id'], kind: 'RANGE' },
      { label: 'CPG', properties: ['file'], kind: 'RANGE' },
      { label: 'FILE', properties: ['path'], kind: 'RANGE' },
      { label: 'DIRECTORY', properties: ['path'], kind: 'RANGE' },
      { label: 'SYMBOL', properties: ['fqn'], kind: 'RANGE' },
      { label: 'PACKAGE', properties: ['purl'], kind: 'RANGE' },
    ]);
  });

  test('every UNIQUE constraint has a supporting index (FalkorDB refuses one without it)', () => {
    for (const c of SCHEMA_CONSTRAINTS) {
      expect(SCHEMA_INDEXES).toContainEqual({
        label: c.label,
        properties: c.properties,
        kind: 'RANGE',
      });
    }
  });

  test('declares the UNIQUE SYMBOL.fqn and PACKAGE.purl constraints, and only those', () => {
    expect(SCHEMA_CONSTRAINTS).toEqual([
      { type: 'UNIQUE', label: 'SYMBOL', properties: ['fqn'], entityType: 'NODE' },
      { type: 'UNIQUE', label: 'PACKAGE', properties: ['purl'], entityType: 'NODE' },
    ]);
  });
});

const ownersOf = (label: string): Record<string, string> =>
  Object.fromEntries((nodeSpec(label)?.properties ?? []).map((p) => [p.name, p.owner]));

describe('per-property owner (DQ-01c, D3, D4)', () => {
  test('every property of every node label and edge type declares owner filesystem|code', () => {
    const all = [
      ...NODE_LABELS.flatMap((n) => n.properties.map((p) => [n.label, p] as const)),
      ...EDGE_TYPES.flatMap((e) => e.properties.map((p) => [e.type, p] as const)),
    ];
    expect(all.length).toBeGreaterThan(0);
    for (const [, property] of all) {
      expect(['filesystem', 'code']).toContain(property.owner);
    }
  });

  test('FILE is split: the walker owns identity and hashes, the code tier owns the rest', () => {
    const owners = ownersOf('FILE');
    expect(owners).toEqual({
      path: 'filesystem',
      name: 'filesystem',
      language: 'filesystem',
      content_hash: 'filesystem',
      revision_id: 'filesystem',
      interface_hash: 'code',
      status: 'code',
      error_reason: 'code',
      // Decision 264 (sprint 89b): why a FILE is stale.
      stale_reason: 'code',
      version: 'code',
      indexed_at: 'code',
      loc: 'code',
      // L5f (decisions 327, 328b): the file's first parse damage.
      syntax_error: 'code',
      // Loop 13 decision 630: what the extractor does not read of the file's language yet.
      unextracted: 'code',
      // BMO-186 (C-STORE INV-30): the extraction build of the last applied replace-file.
      extract_build: 'code',
    });
  });

  // L5f (decisions 327, 328b): the first damage in the file's parse tree. Optional, code-owned, in
  // goldens, with no enum (the kind is inside the `<line>:<column> <kind>` string), after loc, and
  // before `unextracted` (loop 13 decision 630).
  test('FILE.syntax_error: an optional code-owned string right after loc, in goldens (L5f)', () => {
    const properties = nodeSpec('FILE')?.properties ?? [];
    const at = properties.findIndex((p) => p.name === 'syntax_error');
    expect([at, properties[at - 1]?.name, properties[at], properties[at + 1]?.name]).toEqual([
      properties.length - 3,
      'loc',
      expect.objectContaining({
        name: 'syntax_error',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'include',
        owner: 'code',
      }),
      'unextracted',
    ]);
    expect(properties[at]).not.toHaveProperty('enumValues');
  });

  // Loop 13 decision 630: a list of what is missing, free text to the schema, so no enum.
  test('FILE.unextracted: an optional code-owned list right after syntax_error, in goldens', () => {
    const properties = nodeSpec('FILE')?.properties ?? [];
    const at = properties.findIndex((p) => p.name === 'unextracted');
    expect([properties[at - 1]?.name, properties[at], properties[at + 1]?.name]).toEqual([
      'syntax_error',
      expect.objectContaining({
        name: 'unextracted',
        type: 'string[]',
        cardinality: 'zeroOrOne',
        golden: 'include',
        owner: 'code',
      }),
      'extract_build',
    ]);
    expect(properties[at]).not.toHaveProperty('enumValues');
    for (const kind of ['bases', 'calls', 'imports'])
      expect(properties[at]?.doc).toContain(`\`${kind}\``);
    // NET-2b: a C# FILE has the METHODs of these, so the list no longer names them.
    for (const kind of ['lambdas', 'local-functions'])
      expect(properties[at]?.doc).not.toContain(`\`${kind}\``);
  });

  // C# (loop 13 decision 630): a struct is no class, and a reader who asks for classes gets none.
  test('TYPE_DECL.kind names the kinds of type C# declares', () => {
    expect(TYPE_DECL_KIND).toEqual([
      'class',
      'interface',
      'enum',
      'type_alias',
      'protocol',
      'dataclass',
      'struct',
      'record',
      'delegate',
      'union',
    ]);
  });

  // Decisions 257, 258 (sprint 89p): why a FILE has no code. Optional (CPG_SCHEMA.version bumps only
  // for a required property), code-owned, compared in goldens, with no enum.
  test('FILE.error_reason: an optional code-owned string after status, in goldens (decision 258)', () => {
    const properties = nodeSpec('FILE')?.properties ?? [];
    const at = properties.findIndex((p) => p.name === 'error_reason');
    expect([properties[at - 1]?.name, properties[at]]).toEqual([
      'status',
      expect.objectContaining({
        name: 'error_reason',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'include',
        owner: 'code',
      }),
    ]);
    expect(properties[at]).not.toHaveProperty('enumValues');
  });

  // Decision 264 (sprint 89b, C-STORE INV-27): which files' saves left a FILE stale. Optional (no
  // version bump), code-owned, compared in goldens, with no enum; status already names 'stale'.
  test('FILE.stale_reason: an optional code-owned string after error_reason, in goldens (decision 264)', () => {
    const properties = nodeSpec('FILE')?.properties ?? [];
    const at = properties.findIndex((p) => p.name === 'stale_reason');
    expect([properties[at - 1]?.name, properties[at]]).toEqual([
      'error_reason',
      expect.objectContaining({
        name: 'stale_reason',
        type: 'string',
        cardinality: 'zeroOrOne',
        golden: 'include',
        owner: 'code',
      }),
    ]);
    expect(properties[at]).not.toHaveProperty('enumValues');
    expect(properties.find((p) => p.name === 'status')?.enumValues).toContain('stale');
  });

  test('DIRECTORY is entirely filesystem-owned', () => {
    expect(new Set(Object.values(ownersOf('DIRECTORY')))).toEqual(new Set(['filesystem']));
    expect(Object.keys(ownersOf('DIRECTORY'))).toEqual(['path', 'name', 'status']);
  });

  test('every other label, including revision_id on :CPG labels, is code-owned', () => {
    for (const n of NODE_LABELS) {
      if (n.label === 'FILE' || n.label === 'DIRECTORY') continue;
      for (const p of n.properties)
        expect([n.label, p.name, p.owner]).toEqual([n.label, p.name, 'code']);
    }
    expect(ownersOf('METHOD')['revision_id']).toBe('code');
  });

  test('every edge property is code-owned', () => {
    for (const e of EDGE_TYPES) {
      for (const p of e.properties)
        expect([e.type, p.name, p.owner]).toEqual([e.type, p.name, 'code']);
    }
  });
});

describe('ownedBy', () => {
  test('stamps owner on each property and leaves every other field unchanged', () => {
    const enumValues = ['x', 'y'] as const;
    const input = [
      { name: 'a', type: 'string', cardinality: 'one', golden: 'include' },
      { name: 'b', type: 'string', cardinality: 'one', golden: 'redact', enumValues },
    ] as const;
    const out = ownedBy('code', input);
    expect(out).toEqual([
      { name: 'a', type: 'string', cardinality: 'one', golden: 'include', owner: 'code' },
      {
        name: 'b',
        type: 'string',
        cardinality: 'one',
        golden: 'redact',
        enumValues,
        owner: 'code',
      },
    ]);
    // enumValues keeps its identity (R6: shared vocabulary compared by ===).
    expect(out[1]?.enumValues).toBe(enumValues);
  });
});

describe('golden corrections (U1.1.2 D4)', () => {
  test('FILE.content_hash is golden-excluded, like revision_id whose value it equals', () => {
    expect(nodeSpec('FILE')?.properties.find((p) => p.name === 'content_hash')?.golden).toBe(
      'exclude',
    );
  });

  test.each(['confidence', 'resolvedBy'])('CALLS.%s is golden-excluded (DQ-09)', (name) => {
    expect(
      EDGE_TYPES.find((e) => e.type === 'CALLS')?.properties.find((p) => p.name === name)?.golden,
    ).toBe('exclude');
  });
});

// U6a.2-3 (decisions 108, 113; stop-list 194): every extracted node carries a range (C-EXTRACT's
// NodeElement.range), and a METHOD its name token's. Both are optional strings in range's format, added
// under the evolution policy's "add a property" (no version bump: neither is required).
describe('navigation properties the code tier writes (U6a.2-3)', () => {
  // Controller decision 193 (BMO-156): a TYPE_DECL's and a MEMBER's name token too, so a checker
  // answer maps only at a definition's name (C-RESOLVE symbolAt, exact); added the same way.
  test.each([
    ['METHOD', 'name_range'],
    ['PARAM', 'range'],
    ['TYPE_DECL', 'name_range'],
    ['MEMBER', 'name_range'],
  ] as const)('%s.%s is an optional code-owned string', (label, name) => {
    expect(nodeSpec(label)?.properties.find((p) => p.name === name)).toMatchObject({
      type: 'string',
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
  });
});

// Decision 134 (sprint 46): a literal module-level `__all__`'s names, added under the evolution
// policy's "add a property" (no version bump: it is not required). r2 (review 7).
describe("MEMBER.all_names, a literal __all__'s names (decision 134)", () => {
  test('is an optional, golden-included, code-owned string list', () => {
    expect(nodeSpec('MEMBER')?.properties.find((p) => p.name === 'all_names')).toMatchObject({
      type: 'string[]',
      cardinality: 'list',
      golden: 'include',
      owner: 'code',
    });
  });
});

// BMO-187 (controller decision 347f Q3 B, Q2): an exact literal `__all__` (the file names it nowhere
// else, written directly in the module) and an annotated assignment with no value, both added under
// the evolution policy's "add a property" (no version bump: neither is required; CPG_SCHEMA stays 13).
describe('MEMBER.all_exact and MEMBER.annotation_only (decision 347f)', () => {
  test('all_exact is an optional, golden-included, code-owned bool, right after all_names', () => {
    const properties = nodeSpec('MEMBER')?.properties ?? [];
    expect(properties.find((p) => p.name === 'all_exact')).toMatchObject({
      type: 'bool',
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
    const names = properties.map((p) => p.name);
    expect(names.indexOf('all_exact')).toBe(names.indexOf('all_names') + 1);
  });

  test('annotation_only is an optional, golden-included, code-owned bool', () => {
    expect(nodeSpec('MEMBER')?.properties.find((p) => p.name === 'annotation_only')).toMatchObject({
      type: 'bool',
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
  });
});

// Sprint 86c (owner decision 208, controller decision 211(a)): a TypeScript module-level variable's
// MEMBER says whether the file exports it, so an import of it resolves. Added under the evolution
// policy's "add a property" (no version bump: it is not required; Python never writes it).
describe('MEMBER.exported, a TypeScript module-level variable is exported (decision 211(a))', () => {
  test('is an optional, golden-included, code-owned bool, after name_range', () => {
    const properties = nodeSpec('MEMBER')?.properties ?? [];
    expect(properties.find((p) => p.name === 'exported')).toMatchObject({
      type: 'bool',
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
    const names = properties.map((p) => p.name);
    expect(names.indexOf('exported')).toBe(names.indexOf('name_range') + 1);
  });
});

// L3c (controller decision 270, C-EXTRACT I26): two lists aligned one-to-one with an IMPORT's import
// ref sites, entry k for site #k: the name it binds, and the name it imports ('' for a whole module).
describe('IMPORT.bound_names and bound_imports, the bound-name carrier (decision 270)', () => {
  test('are golden-included, code-owned string lists, right after imported_names, in that order', () => {
    const properties = nodeSpec('IMPORT')?.properties ?? [];
    for (const name of ['bound_names', 'bound_imports']) {
      expect(properties.find((p) => p.name === name)).toMatchObject({
        type: 'string[]',
        cardinality: 'list',
        golden: 'include',
        owner: 'code',
      });
    }
    const names = properties.map((p) => p.name);
    expect(
      names.slice(names.indexOf('imported_names'), names.indexOf('imported_names') + 3),
    ).toEqual(['imported_names', 'bound_names', 'bound_imports']);
  });
});

// Sprint 89c (controller decisions 270 Q4, 272, 273; C-EXTRACT I27, C-RESOLVE INV-28 and INV-29):
// TYPE_DECL's base carrier and IMPORT.target_symbol. The extractor writes base_names (one entry per
// base site) and bases_complete on every TYPE_DECL; the resolve pass writes the four base lists and
// target_symbol. All are golden-included and code-owned, as IMPORT's resolution lists are.
const specOf = (label: string, name: string) =>
  nodeSpec(label)?.properties.find((p) => p.name === name);
const propertyNames = (label: string) => (nodeSpec(label)?.properties ?? []).map((p) => p.name);

describe('the base carrier and IMPORT.target_symbol (decisions 270 Q4, 272, 273)', () => {
  test('TYPE_DECL: base_names a string list, bases_complete a required bool', () => {
    expect(specOf('TYPE_DECL', 'base_names')).toMatchObject({
      type: 'string[]',
      cardinality: 'list',
      golden: 'include',
      owner: 'code',
    });
    expect(specOf('TYPE_DECL', 'bases_complete')).toMatchObject({
      type: 'bool',
      cardinality: 'one',
      golden: 'include',
      owner: 'code',
    });
  });

  test('TYPE_DECL ends with the six carrier properties, in order; IMPORT ends with target_symbol', () => {
    expect(propertyNames('TYPE_DECL').slice(-7)).toEqual([
      'structural',
      'base_names',
      'bases_complete',
      'base_resolution_status',
      'base_resolution_reason',
      'base_target_symbol',
      'base_target_module',
    ]);
    expect(propertyNames('IMPORT').slice(-4)).toEqual([
      'resolution_status',
      'resolution_reason',
      'target_module',
      'target_symbol',
    ]);
  });

  test('the five resolve-written lists are golden-included, code-owned string lists', () => {
    for (const [label, name] of [
      ['TYPE_DECL', 'base_resolution_status'],
      ['TYPE_DECL', 'base_resolution_reason'],
      ['TYPE_DECL', 'base_target_symbol'],
      ['TYPE_DECL', 'base_target_module'],
      ['IMPORT', 'target_symbol'],
    ] as const) {
      expect([label, name, specOf(label, name)]).toMatchObject([
        label,
        name,
        { type: 'string[]', cardinality: 'list', golden: 'include', owner: 'code' },
      ]);
    }
  });
});

const sorted = (labels: readonly string[] | undefined) => [...(labels ?? [])].toSorted();
const columns = (props: readonly PropertySpec[] | undefined) =>
  (props ?? []).map((p) => [p.name, p.type, p.cardinality, p.golden, p.owner]);

// Decision 220 (CPG layers phase 1; owner decisions 209 and 216): the statement tier, admitted at
// version 5 and first written by U11.2 (control flow) and U11.3 (dominators, control dependence).
// Expected values are the approved design note's tables, not the code's.
describe('the statement tier (decision 220)', () => {
  const TIER_LABELS = ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'METHOD_RETURN'];
  // L2c (owner decision 229a): DOMINATE and POST_DOMINATE are computed from the stored CFG, not stored.
  const TIER_EDGES = ['CFG', 'CONTAINS', 'HAS_CALL', 'CDG'];

  test('its labels follow META_DATA and its edge types follow SOURCE_FILE, so the v4 tables keep their order', () => {
    expect(NODE_LABELS.map((n) => n.label).slice(14, 18)).toEqual(TIER_LABELS);
    expect(EDGE_TYPES.map((e) => e.type).slice(15, 19)).toEqual(TIER_EDGES);
  });

  test.each(TIER_LABELS)('%s is :CPG with a file property, first written in U11.2', (label) => {
    const spec = nodeSpec(label);
    expect([spec?.cpgCoLabel, spec?.hasFileProperty, spec?.firstWrittenIn]).toEqual([
      true,
      true,
      'U11.2',
    ]);
  });

  // Schema 12 (L6.1, U11.5, decision 314): STATEMENT, CONTROL_STRUCTURE and RETURN carry the optional
  // TypeScript properties (for_kind and label on CONTROL_STRUCTURE, closures on all three) after their
  // type and before the columns every tier node shares.
  test.each([
    [
      'STATEMENT',
      'statement_type',
      STATEMENT_TYPE,
      [['closures', 'string[]', 'list', 'include', 'code']],
    ],
    [
      'CONTROL_STRUCTURE',
      'control_structure_type',
      CONTROL_STRUCTURE_TYPE,
      [
        ['for_kind', 'string', 'zeroOrOne', 'include', 'code'],
        ['label', 'string', 'zeroOrOne', 'include', 'code'],
        ['closures', 'string[]', 'list', 'include', 'code'],
      ],
    ],
  ] as const)(
    '%s: a required %s from its shared enum, its optional U11.5 properties, then file, revision_id, range',
    (label, name, values, optional) => {
      const properties = nodeSpec(label)?.properties;
      expect(columns(properties)).toEqual([
        [name, 'string', 'one', 'include', 'code'],
        ...optional,
        ['file', 'string', 'one', 'include', 'code'],
        ['revision_id', 'string', 'one', 'exclude', 'code'],
        ['range', 'string', 'one', 'include', 'code'],
      ]);
      expect(properties?.[0]?.enumValues).toBe(values);
    },
  );

  test('RETURN: an optional closures list, then file, revision_id and a required range', () => {
    expect(columns(nodeSpec('RETURN')?.properties)).toEqual([
      ['closures', 'string[]', 'list', 'include', 'code'],
      ['file', 'string', 'one', 'include', 'code'],
      ['revision_id', 'string', 'one', 'exclude', 'code'],
      ['range', 'string', 'one', 'include', 'code'],
    ]);
  });

  test.each(['METHOD_RETURN'])(
    '%s: file, revision_id and a required range, nothing else',
    (label) => {
      expect(columns(nodeSpec(label)?.properties)).toEqual([
        ['file', 'string', 'one', 'include', 'code'],
        ['revision_id', 'string', 'one', 'exclude', 'code'],
        ['range', 'string', 'one', 'include', 'code'],
      ]);
    },
  );

  test('control_structure_type: the seven Joern values Python uses, the five it adds, then SWITCH and DO (U11.5, decision 314)', () => {
    expect(CONTROL_STRUCTURE_TYPE).toEqual([
      'IF',
      'WHILE',
      'FOR',
      'TRY',
      'BREAK',
      'CONTINUE',
      'THROW',
      'CATCH',
      'FINALLY',
      'WITH',
      'MATCH',
      'CASE',
      'SWITCH',
      'DO',
    ]);
  });

  test('statement_type: every Python simple statement that is not a return, raise, break, continue or import, then TypeScript variable, enum and debugger (decision 314)', () => {
    expect(STATEMENT_TYPE).toEqual([
      'assignment',
      'aug_assignment',
      'ann_assignment',
      'expression',
      'pass',
      'delete',
      'assert',
      'global',
      'nonlocal',
      'def',
      'class',
      'type_alias',
      'variable',
      'enum',
      'debugger',
    ]);
  });

  test('cfg_kind: next, the two branch outcomes, and exception', () => {
    expect(CFG_KIND).toEqual(['next', 'true', 'false', 'exception']);
  });

  // Endpoint SETS (sorted): the order inside from/to carries no meaning (review r1).
  test('endpoints: entry METHOD, exit METHOD_RETURN, and REACHING_DEF widened to statement-tier defs and uses', () => {
    const ends = Object.fromEntries(
      [...TIER_EDGES, 'REACHING_DEF'].map((t) => [
        t,
        [sorted(edgeSpec(t)?.from), sorted(edgeSpec(t)?.to)],
      ]),
    );
    // A body's statement-tier nodes other than its entry and exit (an import statement's is its IMPORT).
    const BODY = ['CONTROL_STRUCTURE', 'IMPORT', 'RETURN', 'STATEMENT'];
    expect(ends).toEqual({
      CFG: [
        ['CONTROL_STRUCTURE', 'IMPORT', 'METHOD', 'RETURN', 'STATEMENT'],
        ['CONTROL_STRUCTURE', 'IMPORT', 'METHOD_RETURN', 'RETURN', 'STATEMENT'],
      ],
      CONTAINS: [
        ['METHOD'],
        ['CONTROL_STRUCTURE', 'IMPORT', 'METHOD_RETURN', 'RETURN', 'STATEMENT'],
      ],
      HAS_CALL: [['CONTROL_STRUCTURE', 'RETURN', 'STATEMENT'], ['CALL']],
      CDG: [BODY, BODY],
      REACHING_DEF: [
        ['CONTROL_STRUCTURE', 'IMPORT', 'MEMBER', 'PARAM', 'RETURN', 'STATEMENT'],
        ['CALL', 'CONTROL_STRUCTURE', 'RETURN', 'STATEMENT'],
      ],
    });
  });

  test('CFG carries a required kind from cfg_kind; the other three carry nothing; REACHING_DEF keeps variable', () => {
    const cfg = edgeSpec('CFG')?.properties;
    expect(columns(cfg)).toEqual([['kind', 'string', 'one', 'include', 'code']]);
    expect(cfg?.[0]?.enumValues).toBe(CFG_KIND);
    expect(TIER_EDGES.slice(1).map((t) => [t, edgeSpec(t)?.properties])).toEqual(
      TIER_EDGES.slice(1).map((t) => [t, []]),
    );
    expect(columns(edgeSpec('REACHING_DEF')?.properties)).toEqual([
      ['variable', 'string', 'one', 'include', 'code'],
    ]);
  });

  test('control flow, containment and calls are first written in U11.2, CDG in U11.3', () => {
    expect(
      Object.fromEntries(
        [...TIER_EDGES, 'REACHING_DEF'].map((t) => [t, edgeSpec(t)?.firstWrittenIn]),
      ),
    ).toEqual({
      CFG: 'U11.2',
      CONTAINS: 'U11.2',
      HAS_CALL: 'U11.2',
      CDG: 'U11.3',
      REACHING_DEF: 'M0.7',
    });
  });

  // Review r1: the boundary is that implicit raises are NOT modelled, and a deferred call has NO HAS_CALL.
  test('the docs state the decision 220 boundaries: implicit raises not modelled, HAS_CALL is evaluation', () => {
    const boundary =
      'An implicit raise outside any try or with, and an asynchronous exception, are not modelled.';
    for (const t of ['CFG', 'CDG']) {
      expect([t, edgeSpec(t)?.doc]).toEqual([t, expect.stringContaining(boundary)]);
    }
    const hasCall = edgeSpec('HAS_CALL')?.doc ?? '';
    expect(hasCall).toMatch(/^Evaluation: /);
    expect(hasCall).toContain('may evaluate');
    expect(hasCall).toMatch(/lambda body[^.]*has none/);
    expect(hasCall).toMatch(/generator expression[^.]*has none/);
  });

  // L2c (owner decision 229a): no edge type, so nothing stores them; 04-schema.yaml's
  // statement_tier.computed_not_stored documents them (doc.test.ts).
  test('DOMINATE and POST_DOMINATE are no edge type: computed from the stored CFG, never stored', () => {
    expect([edgeSpec('DOMINATE'), edgeSpec('POST_DOMINATE')]).toEqual([undefined, undefined]);
    expect(EDGE_TYPES.map((e) => e.type).slice(15, 19)).toEqual([
      'CFG',
      'CONTAINS',
      'HAS_CALL',
      'CDG',
    ]);
  });

  // BMO-204 (controller decisions 354 and 354a): LOADS is admitted after the statement tier, so every
  // earlier table keeps its order; an IMPORT to a SYMBOL, with no property, written by the resolve pass.
  test('LOADS follows the statement tier: IMPORT -> SYMBOL, file-owned, no property', () => {
    expect(EDGE_TYPES.map((e) => e.type).slice(19, 20)).toEqual(['LOADS']);
    const loads = edgeSpec('LOADS');
    expect([loads?.from, loads?.to, loads?.ownership, loads?.write, loads?.properties]).toEqual([
      ['IMPORT'],
      ['SYMBOL'],
      'file-owned',
      'delete-create',
      [],
    ]);
  });

  // Stop list (1), L2c: the stored CFG doc states the builder's readings 3.1 and 3.2 and decision 235.1
  // (sprint L2b's report, item 1), now that the edges are stored.
  test('the CFG doc states readings 3.1 and 3.2 and decision 235.1', () => {
    const cfg = edgeSpec('CFG')?.doc ?? '';
    // Round two (L2c review): the exact sentences, so a doc stating the opposite cannot pass.
    // 3.1: one copy of a finally body, left by every way it was entered, each keeping its kind.
    expect(cfg).toContain(
      'A finally body is one set of nodes, left by every way it was entered (normal, exception, ' +
        'return, break, continue), each edge out keeping its own kind (reading 3.1).',
    );
    // 3.2: after an except* handler's body, the next CATCH is tried too (the last one's goes outward).
    expect(cfg).toContain(
      "After an except* handler's body, control also goes to the next CATCH, and after the last " +
        "one's also outward, since every matching handler of a group runs (reading 3.2).",
    );
    // 235.1: an except clause that names a type may raise, a literal one included.
    expect(cfg).toContain(
      'An except clause that names a type may raise, a literal one included (decision 235.1).',
    );
  });

  // L2a, controller decision 231: HAS_CALL has the CFG's may-semantics, and a call no statement runs has none.
  test('the HAS_CALL doc states decision 231: running the statement may evaluate the call', () => {
    const hasCall = edgeSpec('HAS_CALL')?.doc ?? '';
    expect(hasCall).toContain('decision 231');
    // Round two (L2c review, an L2a test): the exact sentences, so a doc stating the reverse cannot pass.
    expect(hasCall).toContain(
      'a call in an and/or operand, a ternary arm or a comprehension counts, though it may not run.',
    );
    expect(hasCall).toContain(
      "A call in a lambda body, in a generator expression's lazy parts (past its first iterable), " +
        'in a local variable annotation or in a type alias value or type parameter has none: no ' +
        'statement runs it (known gaps).',
    );
  });

  // Controller decision 250 (L2c): a store tells two edges apart by (source, type, target) and the
  // values of the edge type's declared identity properties, so parallel CFG kinds and parallel
  // REACHING_DEF variables between one pair stay apart; every other type keeps (source, type, target).
  test('CFG declares kind, REACHING_DEF variable, REQUIRES group and REFERENCES its place as identity properties; no other edge type declares one (decision 250)', () => {
    const specs: readonly EdgeTypeSpec[] = EDGE_TYPES;
    expect(
      specs
        .filter((e) => (e.identityProperties ?? []).length > 0)
        .map((e) => [e.type, e.identityProperties]),
    ).toEqual([
      ['REACHING_DEF', ['variable']],
      ['CFG', ['kind']],
      ['REQUIRES', ['group']],
      ['REFERENCES', ['line', 'column']],
      ['USES_TYPE', ['line', 'column']],
    ]);
    const reserved: readonly ReservedEdgeSpec[] = RESERVED_EDGES;
    expect(reserved.filter((e) => (e.identityProperties ?? []).length > 0)).toEqual([]);
  });

  test("each identity property is one of its own edge type's single-valued string or int properties (decision 250; ints since loop 13 decision 596)", () => {
    const specs: readonly EdgeTypeSpec[] = EDGE_TYPES;
    const rows = specs.flatMap((spec) =>
      (spec.identityProperties ?? []).map((name) => {
        const p = spec.properties.find((x) => x.name === name);
        return [spec.type, name, p?.type, p?.cardinality];
      }),
    );
    expect(rows).toEqual([
      ['REACHING_DEF', 'variable', 'string', 'one'],
      ['CFG', 'kind', 'string', 'one'],
      ['REQUIRES', 'group', 'string', 'one'],
      ['REFERENCES', 'line', 'int', 'one'],
      ['REFERENCES', 'column', 'int', 'one'],
      ['USES_TYPE', 'line', 'int', 'one'],
      ['USES_TYPE', 'column', 'int', 'one'],
    ]);
  });

  test('JUMP_TARGET, BLOCK and the expression tier stay out; GOTO and ELSE are no control_structure_type, SWITCH and DO are (decisions 220 (3), 314)', () => {
    for (const name of ['JUMP_TARGET', 'JUMP_LABEL', 'BLOCK', 'IDENTIFIER', 'LITERAL', 'LOCAL']) {
      expect([name, nodeSpec(name)]).toEqual([name, undefined]);
    }
    for (const name of ['CONDITION', 'TRUE_BODY', 'FALSE_BODY', 'AST', 'ARGUMENT']) {
      expect([name, edgeSpec(name)]).toEqual([name, undefined]);
    }
    const values: readonly string[] = CONTROL_STRUCTURE_TYPE;
    expect(values.filter((v) => ['SWITCH', 'DO', 'GOTO', 'ELSE'].includes(v))).toEqual([
      'SWITCH',
      'DO',
    ]);
  });
});

// First-party packages (2026-12-10, owner decisions: a package is persisted; external packages stay
// sparse). Expected values are the approved design: a file-owned MANIFEST per manifest file anchors
// the manifest's edges, because a store only retracts edges that touch a file-owned node (C-STORE);
// PACKAGE is an identity node merged on its purl, as SYMBOL is on its fqn; no PACKAGE_ROOT edge (a
// replace-file may not end an edge at a DIRECTORY), so a package's root is MANIFEST.root.
const ecosystemOf = (label: string) =>
  nodeSpec(label)?.properties.find((p) => p.name === 'ecosystem')?.enumValues;
const shape = (type: string) => {
  const e = edgeSpec(type);
  return [e?.from, e?.to, e?.ownership, e?.write, e?.properties, e?.identityProperties];
};

describe('first-party packages: MANIFEST, PACKAGE and their edges (schema version 15)', () => {
  test('MANIFEST and PACKAGE follow the statement tier; the package edges follow LOADS', () => {
    expect(NODE_LABELS.map((n) => n.label).slice(18)).toEqual(['MANIFEST', 'PACKAGE']);
    expect(EDGE_TYPES.map((e) => e.type).slice(20, 23)).toEqual([
      'DECLARES_PACKAGE',
      'REQUIRES',
      'IMPORTS_PACKAGE',
    ]);
  });

  test('PACKAGE is an identity node keyed by purl: not :CPG, no file, merged, never deleted with a file', () => {
    const spec = nodeSpec('PACKAGE');
    expect([
      spec?.cpgCoLabel,
      spec?.hasFileProperty,
      spec?.ownership,
      spec?.write,
      spec?.key,
    ]).toEqual([false, false, 'identity', 'merge-on-key', ['purl']]);
    expect(columns(spec?.properties)).toEqual([
      ['purl', 'string', 'one', 'include', 'code'],
      ['ecosystem', 'string', 'one', 'include', 'code'],
      ['name', 'string', 'one', 'include', 'code'],
    ]);
  });

  test('MANIFEST is a file-owned :CPG node with a file and a revision_id', () => {
    const spec = nodeSpec('MANIFEST');
    expect([
      spec?.cpgCoLabel,
      spec?.hasFileProperty,
      spec?.ownership,
      spec?.write,
      spec?.key,
    ]).toEqual([true, true, 'file-owned', 'delete-create', ['id']]);
    expect(columns(spec?.properties)).toEqual([
      ['file', 'string', 'one', 'include', 'code'],
      ['revision_id', 'string', 'one', 'exclude', 'code'],
      ['ecosystem', 'string', 'one', 'include', 'code'],
      ['root', 'string', 'one', 'include', 'code'],
      ['status', 'string', 'one', 'include', 'code'],
      ['name', 'string', 'zeroOrOne', 'include', 'code'],
      ['version', 'string', 'zeroOrOne', 'include', 'code'],
      // Loop 14 decision 665 (schema version 28).
      ['entries', 'string[]', 'zeroOrOne', 'include', 'code'],
      ['private', 'bool', 'zeroOrOne', 'include', 'code'],
      // Loop 13 decision 625 (schema version 24).
      ['private_names', 'string[]', 'zeroOrOne', 'include', 'code'],
    ]);
    const enumOf = (name: string) => spec?.properties.find((p) => p.name === name)?.enumValues;
    // status is every :CPG node's lifecycle vocabulary; the manifest's own strings are free text.
    expect(enumOf('status')).toBe(NODE_STATUS);
    expect(['root', 'name', 'version'].map(enumOf)).toEqual([undefined, undefined, undefined]);
  });

  test('one ecosystem vocabulary: MANIFEST.ecosystem and PACKAGE.ecosystem share PACKAGE_ECOSYSTEM', () => {
    expect(ecosystemOf('PACKAGE')).toBe(PACKAGE_ECOSYSTEM);
    expect(ecosystemOf('MANIFEST')).toBe(PACKAGE_ECOSYSTEM);
    expect(PACKAGE_ECOSYSTEM).toEqual(['npm', 'pypi']);
  });

  test('DECLARES_PACKAGE and IMPORTS_PACKAGE end at a PACKAGE with no property', () => {
    expect(shape('DECLARES_PACKAGE')).toEqual([
      ['MANIFEST'],
      ['PACKAGE'],
      'file-owned',
      'delete-create',
      [],
      undefined,
    ]);
    expect(shape('IMPORTS_PACKAGE')).toEqual([
      ['IMPORT'],
      ['PACKAGE'],
      'file-owned',
      'delete-create',
      [],
      undefined,
    ]);
  });

  test('REQUIRES: MANIFEST -> PACKAGE, one edge per group, its spec as written and its link', () => {
    const requires = edgeSpec('REQUIRES');
    expect([
      requires?.from,
      requires?.to,
      requires?.ownership,
      requires?.identityProperties,
    ]).toEqual([['MANIFEST'], ['PACKAGE'], 'file-owned', ['group']]);
    expect(columns(requires?.properties)).toEqual([
      ['group', 'string', 'one', 'include', 'code'],
      ['spec', 'string', 'one', 'include', 'code'],
      ['link', 'string', 'one', 'include', 'code'],
    ]);
    expect(requires?.properties.find((p) => p.name === 'link')?.enumValues).toBe(PACKAGE_LINK);
    // Decision 349's PackageLink kinds, one for one.
    expect(PACKAGE_LINK).toEqual(['workspace', 'remote', 'missing', 'unread']);
  });

  test('SOURCE_FILE also leaves a MANIFEST for its FILE', () => {
    expect(edgeSpec('SOURCE_FILE')?.from).toEqual(['MODULE', 'MANIFEST']);
    expect(edgeSpec('SOURCE_FILE')?.to).toEqual(['FILE']);
  });
});

// BMO-221 (decisions 366, 367, 368, 376, 377; schema version 16): IMPORT gains is_dynamic and
// is_deferred right after is_main_only, and CALL.resolution_status's doc notes decision 367.
describe('dynamic import() properties and CALL.resolution_status (BMO-221, schema version 16)', () => {
  // is_reexport between them since schema version 28 (loop 14 decision 665).
  test('IMPORT carries is_dynamic and is_deferred right after is_main_only and is_reexport, in that order', () => {
    for (const name of ['is_reexport', 'is_dynamic', 'is_deferred'] as const) {
      expect([name, specOf('IMPORT', name)]).toMatchObject([
        name,
        { type: 'bool', cardinality: 'zeroOrOne', golden: 'include', owner: 'code' },
      ]);
    }
    const names = propertyNames('IMPORT');
    const at = names.indexOf('is_main_only');
    expect(names.slice(at, at + 4)).toEqual([
      'is_main_only',
      'is_reexport',
      'is_dynamic',
      'is_deferred',
    ]);
  });

  test("CALL.resolution_status's doc mentions decision 367", () => {
    expect(specOf('CALL', 'resolution_status')?.doc ?? '').toContain('decision 367');
  });
});

// BMO-224 (decisions 372, 376, 392; schema version 17): METHOD gains bodiless right after
// import_fallback (before body_hash in version 18), so flow rules separate signature-only METHODs
// from no-tier ones.
describe('METHOD.bodiless (BMO-224, schema version 17)', () => {
  // catches: METHOD.bodiless missing, wrong type/cardinality/golden/owner, wrong position, or doc missing BMO-224
  test('METHOD carries bodiless right after import_fallback, before body_hash, with BMO-224 in its doc', () => {
    const spec = specOf('METHOD', 'bodiless');
    expect(spec).toMatchObject({
      name: 'bodiless',
      type: 'bool',
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
    expect(propertyNames('METHOD').slice(-6, -4)).toEqual(['import_fallback', 'bodiless']);
    expect(spec?.doc ?? '').toContain('BMO-224');
  });
});

// BMO-226 U-a (decisions 373, 398; schema version 18): METHOD gains body_hash as its last property,
// right after bodiless, carrying the normalised body sha256 on bodied non-empty METHODs.
describe('METHOD.body_hash (BMO-226 U-a, schema version 18)', () => {
  // catches: METHOD.body_hash missing, wrong type/cardinality/golden/owner, wrong position, or doc missing BMO-226/sha256
  test('METHOD carries body_hash right after bodiless (before inline since version 19), with BMO-226 and sha256 in its doc', () => {
    const spec = specOf('METHOD', 'body_hash');
    expect(spec).toMatchObject({
      name: 'body_hash',
      type: 'string',
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
    expect(propertyNames('METHOD').slice(-6, -3)).toEqual([
      'import_fallback',
      'bodiless',
      'body_hash',
    ]);
    expect(spec?.doc ?? '').toContain('BMO-226');
    expect(spec?.doc ?? '').toContain('sha256');
  });
});

// A1 (decision 415; schema version 19): METHOD gains inline right after body_hash: present and true only on an object-literal function member's METHOD.
describe('METHOD.inline (A1, schema version 19)', () => {
  test('METHOD carries inline right after body_hash (before seat_stub since version 21), with decision 415 in its doc', () => {
    const spec = specOf('METHOD', 'inline');
    expect(spec).toMatchObject({
      name: 'inline',
      type: 'bool',
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
    expect(propertyNames('METHOD').slice(-4, -2)).toEqual(['body_hash', 'inline']);
    expect(spec?.doc ?? '').toContain('decision 415');
  });

  test('METHOD.kind admits lambda last (A2a, decision 416), named in the kind doc and the inline doc', () => {
    expect(METHOD_KIND).toEqual([
      'function',
      'method',
      'constructor',
      'getter',
      'setter',
      'lambda_named',
      'lambda',
    ]);
    const method = NODE_LABELS.find((n) => n.label === 'METHOD');
    expect(method?.doc ?? '').toContain('| lambda (');
    expect(method?.doc ?? '').toContain('decision 416');
    expect(specOf('METHOD', 'inline')?.doc ?? '').toContain('decision 416');
  });

  test("DEFINES's doc names the inline METHOD as the declaration that mints no SYMBOL", () => {
    const doc = EDGE_TYPES.find((e) => e.type === 'DEFINES')?.doc ?? '';
    expect(doc).toContain('except an inline METHOD');
    expect(doc).toContain('decision 415');
  });
});

// Loop 13 decision 587 (schema version 21): what cpg analyze's always-raises, import-cycle and
// unused-dependency read. Each is present only where it applies, so absent is "no".
describe('the marks cpg analyze reads (schema version 21)', () => {
  test.each([
    ['METHOD', 'seat_stub', 'bool', 'inline', 'name_unread'],
    ['IMPORT', 'type_specifiers_only', 'bool', 'is_type_only', 'is_main_only'],
    ['CALL', 'resolves_module', 'string', 'resolution_reason', undefined],
  ] as const)('%s.%s: %s, right after %s', (label, name, type, before, after) => {
    const spec = specOf(label, name);
    expect(spec).toMatchObject({
      name,
      type,
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
    expect(spec?.doc ?? '').toContain('decision 587');
    const names = propertyNames(label);
    const at = names.indexOf(name);
    expect([names[at - 1], names[at + 1]]).toEqual([before, after]);
  });
});

// Loop 14 decision 647 (schema version 27): the three numbers of a METHOD's code, all of its statement tier:
// without one a METHOD has none of them, and a reader must not take that for 0.
describe('the complexity of a METHOD (schema version 27)', () => {
  test('cyclomatic, cognitive and nesting stand together, each optional and part of the golden graph', () => {
    const names = propertyNames('METHOD');
    const at = names.indexOf('cyclomatic_complexity');
    const three = ['cyclomatic_complexity', 'cognitive_complexity', 'max_nesting_depth'];
    expect(names.slice(at, at + 3)).toEqual(three);
    for (const name of three) {
      expect(specOf('METHOD', name)).toMatchObject({
        name,
        type: 'int',
        cardinality: 'zeroOrOne',
        golden: 'include',
        owner: 'code',
      });
      expect(specOf('METHOD', name)?.doc).toContain('statement tier');
    }
  });

  test('the docs say what each counts', () => {
    expect(specOf('METHOD', 'cyclomatic_complexity')?.doc).toContain('McCabe');
    const cognitive = specOf('METHOD', 'cognitive_complexity')?.doc ?? '';
    expect(cognitive).toContain('Campbell');
    expect(cognitive).toContain('decision 647');
    // What it leaves out, for a reader who compares it with SonarQube's number.
    expect(cognitive).toContain('recursion');
  });
});

// Loop 13 decision 625 (schema version 24): what a file says of the names of its functions, which
// unused-function reads. Each is the last of its label, and present only where it says something.
describe('the names unused-function reads (schema version 24)', () => {
  test.each([
    ['METHOD', 'name_unread', 'bool', 'seat_stub'],
    ['MODULE', 'private_names', 'string[]', 'status'],
    ['MANIFEST', 'private_names', 'string[]', 'private'],
  ] as const)('%s.%s: %s, last, after %s', (label, name, type, before) => {
    const spec = specOf(label, name);
    expect(spec).toMatchObject({
      name,
      type,
      cardinality: 'zeroOrOne',
      golden: 'include',
      owner: 'code',
    });
    expect(spec?.doc ?? '').toContain('decision 625');
    expect(propertyNames(label).slice(-2)).toEqual([before, name]);
  });
});

// Loop 14 decision 665 (schema version 28): what tells an exported function that nothing uses from one that
// code outside the workspace enters by, or that a file only hands on.
describe('the facts of exported functions (schema version 28)', () => {
  test.each([
    ['MANIFEST', 'entries', ['publishConfig', 'index.js', 'entry-points', 'Not checked', 'Absent']],
    ['IMPORT', 'is_reexport', ['export .. from', 'export {} from', 'Absent']],
    ['METHOD', 'name_unread', ['or to export it', 'its own file does not use', 'Absent']],
  ] as const)('%s.%s: its doc says what it holds, and what absent means', (label, name, said) => {
    const doc = specOf(label, name)?.doc ?? '';
    for (const words of [...said, 'version 28', 'decision 665']) expect(doc).toContain(words);
  });
});

const shapeOf = (p: PropertySpec | undefined) => [
  p?.name,
  p?.type,
  p?.cardinality,
  p?.golden,
  p?.owner,
];
const statusValues = (name: string) =>
  edgeSpec(name)?.properties.find((p) => p.name === 'status')?.enumValues;

// Loop 13 decisions 539 and 596 (schema version 22): a use of a function as a value. To the SYMBOL, as
// CALLS: an edge to a METHOD of another file is lost when that file is replaced.
describe('REFERENCES: a function read as a value (schema version 22)', () => {
  const spec = edgeSpec('REFERENCES');

  test('METHOD or MODULE -> SYMBOL, next to last of the edge types (USES_TYPE follows), told apart by its place', () => {
    expect(EDGE_TYPES.at(-2)?.type).toBe('REFERENCES');
    expect([spec?.from, spec?.to, spec?.ownership, spec?.write, spec?.identityProperties]).toEqual([
      ['METHOD', 'MODULE'],
      ['SYMBOL'],
      'file-owned',
      'delete-create',
      ['line', 'column'],
    ]);
  });

  test('its place, then the four properties CALLS has, as CALLS has them', () => {
    const calls = edgeSpec('CALLS')?.properties ?? [];
    expect(spec?.properties.map(shapeOf)).toEqual([
      ['line', 'int', 'one', 'include', 'code'],
      ['column', 'int', 'one', 'include', 'code'],
      ...calls.map(shapeOf),
    ]);
    expect(statusValues('REFERENCES')).toBe(statusValues('CALLS'));
    expect(statusValues('REFERENCES')).toBe(RESOLUTION_STATUS);
  });

  test('its doc says what counts, and what does not', () => {
    const doc = spec?.doc ?? '';
    for (const said of [
      'read as a value',
      'decision 596',
      // A class has one since 2026-12-22 (owner request); a variable still has none.
      'A variable read as a value has none',
      'tested against',
      'export { f }',
    ]) {
      expect(doc).toContain(said);
    }
    for (const p of spec?.properties ?? [])
      expect([p.name, p.doc.length > 0]).toEqual([p.name, true]);
  });
});

// 2026-12-22, owner request (schema version 23): a class named as a type. Not a call and not a value
// read, so an edge type of its own, shaped as REFERENCES: one edge per place, to the class's SYMBOL.
describe('USES_TYPE: a class named as a type (schema version 23)', () => {
  const spec = edgeSpec('USES_TYPE');

  test('METHOD, TYPE_DECL or MODULE -> SYMBOL, last of the edge types, told apart by its place', () => {
    expect(EDGE_TYPES.at(-1)?.type).toBe('USES_TYPE');
    expect([spec?.from, spec?.to, spec?.ownership, spec?.write, spec?.identityProperties]).toEqual([
      ['METHOD', 'TYPE_DECL', 'MODULE'],
      ['SYMBOL'],
      'file-owned',
      'delete-create',
      ['line', 'column'],
    ]);
  });

  test('the properties REFERENCES has, as it has them', () => {
    expect(spec?.properties.map(shapeOf)).toEqual(
      (edgeSpec('REFERENCES')?.properties ?? []).map(shapeOf),
    );
    expect(statusValues('USES_TYPE')).toBe(RESOLUTION_STATUS);
  });

  test('its doc says it is no call and no value read', () => {
    const doc = spec?.doc ?? '';
    for (const said of ['named as a type', 'runs nothing', 'neither a CALLS nor a REFERENCES']) {
      expect(doc).toContain(said);
    }
    for (const p of spec?.properties ?? [])
      expect([p.name, p.doc.length > 0]).toEqual([p.name, true]);
  });
});
