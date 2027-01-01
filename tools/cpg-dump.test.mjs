// bench/joern-diff/cpg-dump.mjs takes the graph from the engine's read while `cpg analyze` runs, by whichever
// of its two reads cpg uses: `inspectShared` since sprint 15L, `inspect` before. A run that read no graph
// must say so: a dump with no rows and exit 0 would count as a project with no calls. Vitest collects no test
// under bench/, so this file stands here. The cpg it runs is a stand-in: an `apps/cli` whose `run` reads a
// graph of two nodes and one edge the way the case says.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DUMP = join(dirname(fileURLToPath(import.meta.url)), '../bench/joern-diff/cpg-dump.mjs');
let dir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cpg-dump-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const GRAPH = {
  seq: 1,
  nodes: [
    { id: 'a', type: 'METHOD' },
    { id: 'b', type: 'METHOD' },
  ],
  edges: [{ source: 'a', target: 'b', type: 'CALLS' }],
};

const ENGINE = `
const read = async () => (${JSON.stringify(GRAPH)});
exports.createEngine = () => ({ index: async () => ({}), inspect: read, inspectShared: read });
exports.locateCpython = () => undefined;
exports.nodeProcessHost = () => undefined;
exports.isFileSync = () => false;
`;

/** A cpg whose run does `body` with its engine; the dump of it. */
function dumpOf(name, body) {
  const repo = join(dir, name);
  const out = join(repo, 'out');
  const files = {
    'apps/cli/package.json': '{ "name": "cli", "version": "1.2.3" }',
    'apps/cli/dist/run.js': `exports.run = async (argv, io, { createEngine }) => {
  const engine = createEngine({});
  await engine.index({ config: {} });
  ${body}
};`,
    'node_modules/@cpg/engine/package.json': '{ "name": "@cpg/engine", "main": "index.js" }',
    'node_modules/@cpg/engine/index.js': ENGINE,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const { status, stderr } = spawnSync(process.execPath, [DUMP, repo, repo, out], {
    encoding: 'utf8',
  });
  const rows = (file) =>
    existsSync(join(out, file))
      ? readFileSync(join(out, file), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : undefined;
  const phases = JSON.parse(readFileSync(join(out, 'cpg-phases.json'), 'utf8'));
  return { status, stderr, nodes: rows('cpg-nodes.jsonl'), edges: rows('cpg-edges.jsonl'), phases };
}

describe('cpg-dump.mjs', () => {
  it.each(['inspectShared', 'inspect'])('dumps the graph that cpg reads with %s', (read) => {
    const given = dumpOf(read, `await engine.${read}(); return 3;`);
    expect([given.status, given.stderr]).toEqual([0, '']);
    expect([given.nodes, given.edges]).toEqual([GRAPH.nodes, GRAPH.edges]);
    expect(given.phases).toMatchObject({ nodes: 2, edges: 1, exitCode: 3 });
    expect(given.phases.inspectMs).toBeGreaterThanOrEqual(0);
  });

  it('a run that reads no graph fails and says so, whatever cpg exits with', () => {
    const given = dumpOf('none', 'return 0;');
    expect(given.status).toBe(1);
    expect(given.stderr).toContain('no graph');
    expect(given.stderr).toContain('exited 0');
    expect(given.nodes).toBeUndefined();
  });

  it('with what cpg said, when it said something', () => {
    const given = dumpOf('failed', "io.err('cpg: analyze failed: disk on fire'); return 1;");
    expect(given.status).toBe(1);
    expect(given.stderr).toContain('exited 1');
    expect(given.stderr).toContain('cpg: analyze failed: disk on fire');
  });
});
