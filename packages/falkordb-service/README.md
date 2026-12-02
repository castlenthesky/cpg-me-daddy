# @cpg/falkordb-service

The FalkorDB client, service facade and server lifecycle (remote and docker modes). See `AGENTS.md`.

```ts
const config = defineFalkorConfig({ connection: { graph: 'my_graph', port: 6382 } });
const falkor = await startFalkorService(config);
const n = await falkor.graph.scalar('MATCH (n) RETURN count(n)');
await falkor.close();
```
