// Decision 250 on the op side of decision 138's comparison (sprint 9H-fix, controller decision 380):
// the outcome head's resolveEdges parameter merges resolve edge rows per (fromKey, type, toLabel,
// toKey) AND the type's identity property values, null-pruned (cypher.ts resolveEdgeParams). REQUIRES
// declares `group` (decision 250: one edge per group), so a manifest requiring one package from two
// dependency lists keeps two edges, and two rows repeating the whole identity merge into one, the later
// value over the earlier and a null over nothing. A row whose properties are not a plain record has
// every identity value null, as has a row missing its group. No FalkorDB. Expected values are written
// by hand from decision 250 and the function's doc comment, never from a run.

import { edgeSpec, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { EdgeRow, NodeRow, WriteOp } from '../contract';
import { planFileOutcome } from './cypher';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

/** Deliberately ill-typed input: a value the types would refuse, as a JS caller could pass it. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T is the type the input lies about.
function illTyped<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one sanctioned cast in this file.
  return value as T;
}

const FILE = wp('package.json');
const MANIFEST = 'file:package.json:MANIFEST:$root';
const ZOD = 'pkg:npm/zod';
const YAML = 'pkg:npm/yaml';
const LEFT = 'pkg:npm/left-pad';

const manifestRow: NodeRow = {
  label: 'MANIFEST',
  key: MANIFEST,
  properties: { file: FILE, revision_id: 'r1' },
};

const requires = (purl: string, properties: EdgeRow['properties']): EdgeRow => ({
  type: 'REQUIRES',
  fromLabel: 'MANIFEST',
  fromKey: MANIFEST,
  toLabel: 'PACKAGE',
  toKey: purl,
  properties,
});

/** One entry of the resolveEdges parameter: a REQUIRES to a PACKAGE, which is keyed by purl. */
const bound = (i: number, purl: string, props: Record<string, unknown>) => ({
  i,
  from: MANIFEST,
  type: 'REQUIRES',
  label: 'PACKAGE',
  key: purl,
  keyProp: 'purl',
  props,
});

/** The resolveEdges parameter planFileOutcome binds for a replace-file of the manifest. */
function resolveEdgesOf(edges: readonly EdgeRow[]): unknown {
  const op: Extract<WriteOp, { kind: 'replace-file' }> = {
    kind: 'replace-file',
    file: FILE,
    seq: 3,
    revision_id: 'r1',
    build: 'build-1',
    nodes: [manifestRow],
    edges,
  };
  return planFileOutcome(op, 1).params['resolveEdges'];
}

describe('resolveEdges keeps REQUIRES one edge per group (decision 250)', () => {
  it('the precondition: REQUIRES declares group, and only group, as its identity', () => {
    expect(edgeSpec('REQUIRES')?.identityProperties).toEqual(['group']);
  });

  it('one package from two dependency lists stays two edges; repeating the whole identity merges', () => {
    const resolveEdges = resolveEdgesOf([
      requires(ZOD, { group: 'dependencies', spec: '4.6.7', link: 'remote' }),
      requires(YAML, { group: 'dependencies', spec: '2.9.0', link: 'remote' }),
      requires(ZOD, { group: 'devDependencies', spec: '^4.0.0', link: 'remote' }),
      // The second row's whole identity again: merged onto it, a later value over an earlier one,
      // a null over nothing.
      requires(YAML, { group: 'dependencies', spec: '2.9.1', link: null }),
    ]);
    expect(resolveEdges).toStrictEqual([
      bound(0, ZOD, { group: 'dependencies', spec: '4.6.7', link: 'remote' }),
      bound(1, YAML, { group: 'dependencies', spec: '2.9.1', link: 'remote' }),
      bound(2, ZOD, { group: 'devDependencies', spec: '^4.0.0', link: 'remote' }),
    ]);
  });

  it('properties that are not a plain record give a null identity: apart from a grouped row, merged with a group-less one', () => {
    const resolveEdges = resolveEdgesOf([
      requires(LEFT, { group: 'dependencies', spec: '1.3.0' }),
      // An array is no record, even one holding the group's text: identity [null], props {}.
      requires(LEFT, illTyped<EdgeRow['properties']>(['dependencies'])),
      requires(LEFT, { spec: '1.0.0' }),
    ]);
    expect(resolveEdges).toStrictEqual([
      bound(0, LEFT, { group: 'dependencies', spec: '1.3.0' }),
      bound(1, LEFT, { spec: '1.0.0' }),
    ]);
  });
});
