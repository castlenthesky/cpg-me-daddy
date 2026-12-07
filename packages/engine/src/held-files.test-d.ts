// The watch holds no extraction after ready (BMO-157; controller decision 191c as decision 192
// amends it): the index seeds the watch with held files, never ExtractedFiles, and a held file has
// no `nodes` array and no full `edges` array (its CALLS list is the only edges it keeps). The runtime
// half is held-files.test.ts's shape test.
import type { WorkspacePath } from '@cpg/model';
import { describe, expectTypeOf, it } from 'vitest';
import type { HeldFile, HeldLookupNode } from './held-files';
import type { IndexRun } from './watch';

describe('the held state after ready (decisions 191c, 192)', () => {
  it('IndexRun seeds the watch with held files and keeps no extraction', () => {
    expectTypeOf<IndexRun>().toHaveProperty('heldFiles');
    expectTypeOf<IndexRun['heldFiles']>().toEqualTypeOf<ReadonlyMap<WorkspacePath, HeldFile>>();
    expectTypeOf<IndexRun>().not.toHaveProperty('extracted');
  });

  it('a held file has no nodes and no edges, and its lookup entries are not NodeElements', () => {
    expectTypeOf<HeldFile>().not.toHaveProperty('nodes');
    expectTypeOf<HeldFile>().not.toHaveProperty('edges');
    expectTypeOf<HeldLookupNode>().not.toHaveProperty('properties');
    expectTypeOf<HeldLookupNode>().not.toHaveProperty('tier');
  });

  it('a held file has no pythonFloor: the floor is report-only (BMO-160 1a R6)', () => {
    expectTypeOf<HeldFile>().not.toHaveProperty('pythonFloor');
  });
});
