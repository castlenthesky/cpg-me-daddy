// What a stand-in FalkorDB answers the engine's look at META_DATA (sprint 15D): the graph is whole.

/** A FalkorStore's `read` for a test in which the engine reads no other Cypher. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- FalkorStore.read's own signature
export const wholeRead = async <T>() => ({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fake's one row
  data: [{ created_at: 't' }] as readonly unknown[] as readonly T[],
  wallMs: 1,
  serverMs: 1,
  meta: [],
  columns: [],
});
