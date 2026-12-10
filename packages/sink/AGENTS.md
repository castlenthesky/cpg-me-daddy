# packages/sink: agent notes

Status: the C-SINK types and MemoryStore, both halves: the GraphSink (U2a.2b) and the GraphStore (U2a.2c),
whose replace-file and delete-file are `file-writes.ts` (U6a.3-1, controller decisions 97 and 98; U6c.2b, decision 138: a
replace-file at an unchanged revision applies when its CALLS/IMPORTS/INHERITS_FROM edges differ from the stored ones;
U6d.1b, decisions 148 and 155: or when its file-owned nodes' resolution carrier, `resolution_status`, `resolution_reason` and
`target_module`, differs), and
`nextWriteSeq()`, the code tier's write seq (U6a.3-2, decision 98a: SINK is the one allocator).
Layout and rules: `docs/outline/03-architecture.md` §2. Root `AGENTS.md` applies.

- No host SDK and no I/O.
- BMO-147 (owner decision 2026-11-29, superseding decision 104; C-STORE INV-25): every applied replace-file and delete-file
  ends with `sweepOrphanSymbols`, which removes each SYMBOL the write touched and left with no incoming edge; the receipt
  names them (`removedSymbolIds`) and `nodesDeleted` counts them. A SYMBOL another file still references stays. Since
  BMO-158 (controller decision 196) the sweep is the greatest fixpoint, linear in what the write's SYMBOLs reach: a SYMBOL
  goes when no edge from outside that region reaches it, so a dead alias cycle goes too.
- Schema version 15 (ND-17, C-STORE INV-25 as amended): after the SYMBOL sweep, `sweepOrphanPackages` removes each
  candidate PACKAGE (an end of a removed edge, or a PACKAGE row of the op) left with no incoming edge; the receipt names
  them (`removedPackageIds`). DECLARES_PACKAGE, REQUIRES and IMPORTS_PACKAGE are resolve edge types for revision-unchanged.
- BMO-153 part 1 (controller decision 167): the cell holds an `IndexedGraph` (`indexed-graph.ts`): nodes in
  order with every copy of a repeated id, edge slots with per-node out/in adjacency, and each file's file-owned
  copies. replace-file, delete-file and the sweep change it in place and visit only the file's slice;
  `payload()` reads back master's order. Part 2 (controller decision 169) made merge-filesystem, the delta apply
  (`createSinkHalf`) and the reads (`fileStates`, `nodeKeys`, `readFile`, `staleNodes`) index-backed in place,
  and added `readShared()`, which `verifyStore` reads without copying. `test/oracle/` is master 833e244's
  whole-graph store, test-only: `memory-store.differential.test.ts` compares the two and `write-locality.test.ts`
  counts a write's visits.
- BMO-186 (C-STORE INV-30): MemoryStore refuses a replace-file whose `build` is not a non-empty string
  (WRITE_SHAPE_VIOLATION, after stale-seq and no-FILE), records `extract_build` on every applied replace-file, and
  needs the stored `extract_build` to equal the op's for revision-unchanged. The oracle (`test/oracle/`) was
  amended by contract to match.
