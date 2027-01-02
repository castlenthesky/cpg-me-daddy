// Issue 126, its own example: `importers` and `imports` on a file that only a `require` inside a function loads,
// through the real engine and the memory store. Node runs that require when the function is called, so user2.js
// depends on lazy.js, and the IMPORT says it is loaded late.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createEngine } from '@cpg/engine';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Envelope } from './envelope';
import { attachGraph, type GraphSource } from './graph-source';
import { importers } from './importers';

const sources: GraphSource[] = [];
const roots: string[] = [];
afterAll(async () => {
  await Promise.all(sources.map((source) => source.close()));
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function sourceOf(files: Readonly<Record<string, string>>): Promise<GraphSource> {
  const workspace = await mkdtemp(join(tmpdir(), 'cpg-late-'));
  roots.push(workspace);
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(workspace, path)), { recursive: true });
      await writeFile(join(workspace, path), text);
    }),
  );
  const source = attachGraph({
    workspace,
    configFile: undefined,
    version: '0.0.1',
    createEngine: (config) => createEngine(config),
    log: () => {},
    now: () => 0,
  });
  sources.push(source);
  await vi.waitFor(() => expect(source.status().state).toBe('ready'), {
    timeout: 20_000,
    interval: 50,
  });
  return source;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function rowsOf({ result }: Envelope): readonly Record<string, unknown>[] {
  const rows = isRecord(result) ? result['rows'] : undefined;
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

describe('importers of a file that a require in a function loads (126)', () => {
  it('lists the file that requires it, and no other', async () => {
    const source = await sourceOf({
      'lib/lazy.js': 'class Lazy { static check(x) { return x; } }\nmodule.exports = Lazy;\n',
      'lib/user2.js':
        'function go() {\n  const L = require("./lazy");\n  return L.check(1);\n}\nmodule.exports = go;\n',
      'lib/other.js': 'function go() {\n  return require("./nowhere");\n}\nmodule.exports = go;\n',
    });
    const answer = await importers(source, { path: 'lib/lazy.js' });
    expect(
      rowsOf(answer).map(({ file, source_text, range }) => [file, source_text, range]),
    ).toEqual([['lib/user2.js', './lazy', '2:12-2:29']]);
    const { nodes } = (await source.read()) ?? { nodes: [] };
    const late = nodes
      .filter(({ type }) => type === 'IMPORT')
      .map(({ data }) => `${String(data?.['source_text'])} ${String(data?.['is_deferred'])}`);
    expect(new Set(late)).toEqual(new Set(['./lazy true', './nowhere true']));
  }, 60_000);
});
