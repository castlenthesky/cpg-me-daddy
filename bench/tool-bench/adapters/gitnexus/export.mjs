#!/usr/bin/env node
// Export a GitNexus LadybugDB index to JSONL, through the same embedded DB library GitNexus uses
// (@ladybugdb/core from the tool install dir). Read-only. Usage: export.mjs <lbug-file> <outdir>
// Writes: gnx-nodes.jsonl (symbols, no source text), gnx-edges.jsonl (CodeRelation rows),
// gnx-communities.jsonl, gnx-processes.jsonl, gnx-taint.jsonl, gnx-totals.json.
import { createRequire } from 'node:module';
import { createWriteStream, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dbPath, out] = process.argv.slice(2);
const TOOL = process.env.GITNEXUS_TOOL_DIR;
const lbug = createRequire(join(TOOL, 'package.json'))('@ladybugdb/core');
const db = new lbug.Database(dbPath, 0, true, true); // bufferPool default, compression, readOnly
const conn = new lbug.Connection(db);
const all = async (q) => (await conn.query(q)).getAll();

const tables = (await all('CALL show_tables() RETURN *')).filter((t) => t.type === 'NODE');
const totals = { nodeKinds: {}, edgeKinds: {} };
const nodes = createWriteStream(join(out, 'gnx-nodes.jsonl'));
for (const { name } of tables) {
  const cols = new Set((await all(`CALL table_info('${name}') RETURN *`)).map((c) => c.name));
  const n = (await all(`MATCH (n:\`${name}\`) RETURN count(n) AS c`))[0].c;
  totals.nodeKinds[name] = Number(n);
  if (!n || name === 'CodeEmbedding' || name === 'BasicBlock') continue;
  const want = ['id', 'name', 'filePath', 'startLine', 'endLine', 'isExported'].filter((c) =>
    cols.has(c),
  );
  if (!cols.has('filePath')) continue;
  const rows = await all(
    `MATCH (n:\`${name}\`) RETURN ${want.map((c) => `n.${c} AS ${c}`).join(', ')}`,
  );
  for (const r of rows) nodes.write(JSON.stringify({ label: name, ...r }) + '\n');
}
await new Promise((r) => nodes.end(r));

// Statement-level PDG layers (only with --pdg) are counted, not dumped; taint rows go to gnx-taint.
const PDG = ['CFG', 'CDG', 'REACHING_DEF', 'POST_DOMINATE'];
const TAINT = ['TAINTED', 'TAINT_PATH', 'SANITIZES'];
for (const r of await all('MATCH ()-[r:CodeRelation]->() RETURN r.type AS type, count(*) AS c'))
  totals.edgeKinds[r.type] = Number(r.c);
const edges = createWriteStream(join(out, 'gnx-edges.jsonl'));
const skip = [...PDG, ...TAINT].map((t) => `'${t}'`).join(',');
const er = await conn.query(
  `MATCH (a)-[r:CodeRelation]->(b) WHERE NOT r.type IN [${skip}] RETURN a.id AS s, b.id AS t, r.type AS type, r.confidence AS confidence, r.reason AS reason, r.step AS step`,
);
while (er.hasNext()) edges.write(JSON.stringify(await er.getNext()) + '\n');
await new Promise((r) => edges.end(r));

// Taint findings, decoded with GitNexus's own path codec (the one its MCP `explain` tool uses).
const { decodeTaintPath } = await import(
  join(TOOL, 'node_modules/gitnexus/dist/core/ingestion/taint/path-codec.js')
);
const taint = TAINT.some((t) => totals.edgeKinds[t])
  ? await all(
      `MATCH (a)-[r:CodeRelation]->(b) WHERE r.type IN ['TAINTED','TAINT_PATH'] RETURN r.type AS type, a.id AS s, b.id AS t, a.filePath AS sFile, b.filePath AS tFile, a.startLine AS sLine, b.startLine AS tLine, a.name AS sName, b.name AS tName, r.reason AS reason`,
    )
  : [];
for (const t of taint) t.decoded = decodeTaintPath(t.reason);

const w = (f, rows) =>
  writeFileSync(join(out, f), rows.map((r) => JSON.stringify(r) + '\n').join(''));
if (totals.nodeKinds.Community)
  w(
    'gnx-communities.jsonl',
    await all(
      'MATCH (c:Community) RETURN c.id AS id, c.label AS label, c.heuristicLabel AS heuristicLabel, c.cohesion AS cohesion, c.symbolCount AS symbolCount',
    ),
  );
if (totals.nodeKinds.Process)
  w(
    'gnx-processes.jsonl',
    await all(
      'MATCH (p:Process) RETURN p.id AS id, p.label AS label, p.processType AS processType, p.stepCount AS stepCount, p.entryPointId AS entryPointId, p.terminalId AS terminalId, p.communities AS communities',
    ),
  );
w('gnx-taint.jsonl', taint);
writeFileSync(join(out, 'gnx-totals.json'), JSON.stringify(totals, null, 2));
await conn.close?.();
await db.close?.();
