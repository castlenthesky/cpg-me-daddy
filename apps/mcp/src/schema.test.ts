// The cpg://schema resource body (U10.1 part 1c, C-MCP I-24), per schema.ts's doc: CPG_SCHEMA sorted
// in plain code-unit order, the input untouched, nothing but the six named parts.

import { CPG_SCHEMA } from '@cpg/model';
import type { EdgeTypeSpec, NodeLabelSpec, PropertySpec } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { SCHEMA_URI, schemaText, schemaToJson } from './schema';
import type { SchemaShape } from './schema';

const [NODE] = CPG_SCHEMA.nodes;
const [EDGE] = CPG_SCHEMA.edges;
const [PROP] = CPG_SCHEMA.nodes.flatMap((n) => n.properties);
if (NODE === undefined || EDGE === undefined || PROP === undefined) throw new Error('empty schema');

const prop = (name: string): PropertySpec => ({ ...PROP, name });
const node = (label: string, names: readonly string[]): NodeLabelSpec => ({
  ...NODE,
  label,
  properties: names.map(prop),
});
const edgeOf = (type: string, names: readonly string[]): EdgeTypeSpec => ({
  ...EDGE,
  type,
  properties: names.map(prop),
});

// Labels and names whose code-unit order differs from a locale's: capitals before lower case, '_'
// (0x5f) before a letter.
const MIXED: SchemaShape = {
  version: 9,
  idRule: 'rule',
  nodes: [
    node('b', ['zeta', 'Zeta', 'a_b', 'ab']),
    node('B', []),
    node('a_b', []),
    node('ab', []),
    node('A', []),
  ],
  edges: [edgeOf('ab', ['y', 'X']), edgeOf('a_b', []), edgeOf('B', [])],
  indexes: [
    { label: 'CPG', properties: ['id'], kind: 'RANGE' },
    { label: 'CPG', properties: ['file'], kind: 'RANGE' },
    { label: 'A', properties: ['x', 'b'], kind: 'RANGE' },
    { label: 'A', properties: ['x'], kind: 'RANGE' },
    // Within a label, joined properties whose code-unit order is not a locale's: 'Zb' before 'x'.
    { label: 'A', properties: ['za'], kind: 'RANGE' },
    { label: 'A', properties: ['Zb'], kind: 'RANGE' },
  ],
  constraints: [
    { type: 'UNIQUE', label: 'b', properties: ['k'], entityType: 'NODE' },
    { type: 'UNIQUE', label: 'B', properties: ['k', 'j'], entityType: 'NODE' },
    { type: 'UNIQUE', label: 'B', properties: ['j'], entityType: 'NODE' },
    { type: 'UNIQUE', label: 'B', properties: ['K'], entityType: 'NODE' },
  ],
};

describe('schemaToJson', () => {
  it('sorts nodes, edges and their properties in code-unit order, never a locale’s', () => {
    const out = schemaToJson(MIXED);
    expect(out.nodes.map((n) => n.label)).toStrictEqual(['A', 'B', 'a_b', 'ab', 'b']);
    expect(out.nodes.at(-1)?.properties.map((p) => p.name)).toStrictEqual([
      'Zeta',
      'a_b',
      'ab',
      'zeta',
    ]);
    expect(out.edges.map((e) => e.type)).toStrictEqual(['B', 'a_b', 'ab']);
    expect(out.edges.at(-1)?.properties.map((p) => p.name)).toStrictEqual(['X', 'y']);
  });

  it('sorts indexes and constraints by label, then their properties joined with commas', () => {
    const out = schemaToJson(MIXED);
    expect(out.indexes).toStrictEqual([
      { label: 'A', properties: ['Zb'], kind: 'RANGE' },
      { label: 'A', properties: ['x'], kind: 'RANGE' },
      { label: 'A', properties: ['x', 'b'], kind: 'RANGE' },
      { label: 'A', properties: ['za'], kind: 'RANGE' },
      { label: 'CPG', properties: ['file'], kind: 'RANGE' },
      { label: 'CPG', properties: ['id'], kind: 'RANGE' },
    ]);
    expect(out.constraints).toStrictEqual([
      { type: 'UNIQUE', label: 'B', properties: ['K'], entityType: 'NODE' },
      { type: 'UNIQUE', label: 'B', properties: ['j'], entityType: 'NODE' },
      { type: 'UNIQUE', label: 'B', properties: ['k', 'j'], entityType: 'NODE' },
      { type: 'UNIQUE', label: 'b', properties: ['k'], entityType: 'NODE' },
    ]);
  });

  it('keeps every other field of a node, edge and property as it is', () => {
    const out = schemaToJson(MIXED);
    expect(out.version).toBe(9);
    expect(out.idRule).toBe('rule');
    expect(out.nodes.find((n) => n.label === 'b')).toStrictEqual({
      ...NODE,
      label: 'b',
      properties: ['Zeta', 'a_b', 'ab', 'zeta'].map(prop),
    });
    expect(out.edges.find((e) => e.type === 'ab')).toStrictEqual({
      ...EDGE,
      type: 'ab',
      properties: ['X', 'y'].map(prop),
    });
  });

  it('changes nothing of its input', () => {
    const before = JSON.stringify(MIXED);
    schemaToJson(MIXED);
    expect(JSON.stringify(MIXED)).toBe(before);
    expect(MIXED.nodes[0]?.properties.map((p) => p.name)).toStrictEqual([
      'zeta',
      'Zeta',
      'a_b',
      'ab',
    ]);
  });

  it('gives the same bytes whatever order the input declares', () => {
    const reversed: SchemaShape = {
      ...MIXED,
      nodes: MIXED.nodes.toReversed().map((n) => ({ ...n, properties: n.properties.toReversed() })),
      edges: MIXED.edges.toReversed().map((e) => ({ ...e, properties: e.properties.toReversed() })),
      indexes: MIXED.indexes.toReversed(),
      constraints: MIXED.constraints.toReversed(),
    };
    expect(JSON.stringify(schemaToJson(reversed))).toBe(JSON.stringify(schemaToJson(MIXED)));
  });

  it('copies only the six parts: CPG_SCHEMA’s reserved edges are not in it', () => {
    const out = schemaToJson(CPG_SCHEMA);
    expect(Object.keys(out).toSorted()).toStrictEqual([
      'constraints',
      'edges',
      'idRule',
      'indexes',
      'nodes',
      'version',
    ]);
    const types = new Set(out.edges.map((e) => e.type));
    for (const r of CPG_SCHEMA.reservedEdges) expect(types.has(r.type)).toBe(false);
  });
});

// Post-implementation (sprint 90d sabotage gap): the expected order comes from schema.ts's doc.
describe('schemaToJson: a gap sabotage found', () => {
  it('joins an index’s properties with commas before comparing them', () => {
    // 'a,c' sorts before 'ab' (',' is 0x2c, 'b' 0x62); joined with nothing, 'ac' would sort after.
    const out = schemaToJson({
      ...MIXED,
      indexes: [
        { label: 'L', properties: ['ab'], kind: 'RANGE' },
        { label: 'L', properties: ['a', 'c'], kind: 'RANGE' },
      ],
    });
    expect(out.indexes).toStrictEqual([
      { label: 'L', properties: ['a', 'c'], kind: 'RANGE' },
      { label: 'L', properties: ['ab'], kind: 'RANGE' },
    ]);
  });
});

describe('the cpg://schema text', () => {
  it('is named cpg://schema', () => {
    expect(SCHEMA_URI).toBe('cpg://schema');
  });

  it('is the unindented JSON of CPG_SCHEMA sorted: its live version, every label and type once', () => {
    const text = schemaText();
    expect(text).toBe(JSON.stringify(schemaToJson(CPG_SCHEMA)));
    expect(text).not.toContain('\n');
    const parsed: unknown = JSON.parse(text);
    expect(parsed).toMatchObject({ version: CPG_SCHEMA.version, idRule: CPG_SCHEMA.idRule });
    const labels = CPG_SCHEMA.nodes.map((n) => n.label);
    const types = CPG_SCHEMA.edges.map((e) => e.type);
    expect(
      typeof parsed === 'object' &&
        parsed !== null &&
        'nodes' in parsed &&
        Array.isArray(parsed.nodes)
        ? parsed.nodes.map((n: unknown) =>
            typeof n === 'object' && n !== null && 'label' in n ? n.label : null,
          )
        : null,
    ).toStrictEqual(labels.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(
      typeof parsed === 'object' &&
        parsed !== null &&
        'edges' in parsed &&
        Array.isArray(parsed.edges)
        ? parsed.edges.length
        : null,
    ).toBe(types.length);
  });
});
