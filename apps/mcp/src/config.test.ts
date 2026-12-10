// loadConfig (U10.1.1, C-MCP attach step 1; ND-1): the CLI's discovery rule over real directories.
// Each case's tree is built in a fresh temp dir; expected values come from the doc comment and the
// engine's CONFIG_DEFAULTS (memory store, 127.0.0.1:6382, graph `cpg`).

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ConfigError, DEFAULT_EXCLUDES } from '@cpg/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** Builds `files` under a fresh dir: a path ending in `/` is a directory, else a file with that text. */
async function tree(files: Readonly<Record<string, string>>): Promise<string> {
  const top = await mkdtemp(join(tmpdir(), 'cpg-mcp-config-'));
  dirs.push(top);
  for (const [path, text] of Object.entries(files)) {
    if (path.endsWith('/')) await mkdir(join(top, path), { recursive: true });
    else {
      await mkdir(dirname(join(top, path)), { recursive: true });
      await writeFile(join(top, path), text);
    }
  }
  return top;
}

const FALKOR_G1 =
  'version: 1\nconsumers:\n  store: falkor\nstore:\n  falkor:\n    port: 7001\n    graph: g1\n';
const GRAPH_G2 = 'version: 1\nstore:\n  falkor:\n    graph: g2\n';

describe('loadConfig: discovery', () => {
  it('finds no file under a .git boundary and resolves the defaults with the root', async () => {
    const top = await tree({ 'repo/.git/': '', 'repo/ws/': '' });
    const ws = join(top, 'repo/ws');
    const loaded = await loadConfig(ws, undefined);
    expect(loaded.file).toBeNull();
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config.root).toBe(ws);
    expect(loaded.config.consumers.store).toBe('memory');
    expect(loaded.config.store).toMatchObject({ host: '127.0.0.1', port: 6382, graph: 'cpg' });
  });

  it("reads the root's own cpg.config.yaml", async () => {
    const top = await tree({ 'repo/.git/': '', 'repo/ws/cpg.config.yaml': FALKOR_G1 });
    const ws = join(top, 'repo/ws');
    const loaded = await loadConfig(ws, undefined);
    expect(loaded.file).toBe(join(ws, 'cpg.config.yaml'));
    expect(loaded.config.consumers.store).toBe('falkor');
    expect(loaded.config.store).toMatchObject({ port: 7001, graph: 'g1' });
  });

  it('reads the nearest file when the root and a farther ancestor both hold one', async () => {
    const top = await tree({
      'repo/.git/': '',
      'repo/cpg.config.yaml': GRAPH_G2,
      'repo/a/cpg.config.yaml': FALKOR_G1,
      'repo/a/b/': '',
    });
    const loaded = await loadConfig(join(top, 'repo/a/b'), undefined);
    expect(loaded.file).toBe(join(top, 'repo/a/cpg.config.yaml'));
    expect(loaded.config.store.graph).toBe('g1');
  });

  it('climbs to an ancestor holding .git and reads its file; the root does not move', async () => {
    const top = await tree({
      'repo/.git/': '',
      'repo/cpg.config.yaml': FALKOR_G1,
      'repo/a/b/': '',
    });
    const ws = join(top, 'repo/a/b');
    const loaded = await loadConfig(ws, undefined);
    expect(loaded.file).toBe(join(top, 'repo/cpg.config.yaml'));
    expect(loaded.config.root).toBe(ws);
    expect(loaded.config.store.graph).toBe('g1');
  });

  it('never climbs above the directory holding .git', async () => {
    const top = await tree({ 'cpg.config.yaml': FALKOR_G1, 'repo/.git/': '', 'repo/ws/': '' });
    const loaded = await loadConfig(join(top, 'repo/ws'), undefined);
    expect(loaded.file).toBeNull();
    expect(loaded.config.consumers.store).toBe('memory');
  });

  it('stops at a .git that is a file (a worktree) too', async () => {
    const top = await tree({
      'cpg.config.yaml': FALKOR_G1,
      'repo/.git': 'gitdir: x\n',
      'repo/ws/': '',
    });
    const loaded = await loadConfig(join(top, 'repo/ws'), undefined);
    expect(loaded.file).toBeNull();
  });

  it('skips a directory named cpg.config.yaml and keeps climbing', async () => {
    const top = await tree({
      'repo/.git/': '',
      'repo/cpg.config.yaml': GRAPH_G2,
      'repo/ws/cpg.config.yaml/': '',
    });
    const loaded = await loadConfig(join(top, 'repo/ws'), undefined);
    expect(loaded.file).toBe(join(top, 'repo/cpg.config.yaml'));
    expect(loaded.config.store.graph).toBe('g2');
  });

  // BMO-91: the MCP server's loadConfig adds a file's exclude to DEFAULT_EXCLUDES in order.
  it("adds the file's exclude to DEFAULT_EXCLUDES in order (BMO-91)", async () => {
    const top = await tree({
      'repo/.git/': '',
      'repo/cpg.config.yaml': 'version: 1\nexclude: ["**/gen/**", /out2/]\n',
    });
    const loaded = await loadConfig(join(top, 'repo'), undefined);
    expect(loaded.config.exclude).toEqual([...DEFAULT_EXCLUDES, '**/gen/**', '/out2/']);
  });
});

describe('loadConfig: an explicit file', () => {
  it('reads the named file instead of the one discovery would find', async () => {
    const top = await tree({
      'repo/.git/': '',
      'repo/ws/cpg.config.yaml': FALKOR_G1,
      'elsewhere/other.yaml': GRAPH_G2,
    });
    const loaded = await loadConfig(join(top, 'repo/ws'), join(top, 'elsewhere/other.yaml'));
    expect(loaded.file).toBe(join(top, 'elsewhere/other.yaml'));
    expect(loaded.config.root).toBe(join(top, 'repo/ws'));
    expect(loaded.config.store.graph).toBe('g2');
    expect(loaded.config.consumers.store).toBe('memory');
  });

  it('rejects an unreadable file with a ConfigError naming its path', async () => {
    const top = await tree({ 'ws/': '' });
    const missing = join(top, 'nope.yaml');
    const failure = await loadConfig(join(top, 'ws'), missing).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(ConfigError);
    expect(String(failure)).toContain(missing);
  });

  it('rejects a file the engine refuses with a ConfigError', async () => {
    const top = await tree({ 'ws/cpg.config.yaml': 'version: 2\n' });
    const failure = await loadConfig(join(top, 'ws'), undefined).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(ConfigError);
  });

  it("passes the file layer's warnings through", async () => {
    const top = await tree({ 'ws/cpg.config.yaml': 'version: 1\nlanguages:\n  python: true\n' });
    const loaded = await loadConfig(join(top, 'ws'), undefined);
    expect(loaded.warnings).toHaveLength(1);
    expect(loaded.warnings[0]).toContain("'languages'");
  });
});
