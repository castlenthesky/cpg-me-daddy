// BMO-222 (owner decision 371): the repository walks itself without its fixtures or its VS Code host
// tests. The resolved config comes from the CLI's own loader (`cpg config` on the repo, which finds
// the root cpg.config.yaml), and walkWorkspace walks the repo with its include and exclude. Walk only:
// nothing is parsed. Expected values are the repository's own paths, never captured from running cpg.

import { resolve } from 'node:path';
import { walkWorkspace } from '@cpg/engine';
import { describe, expect, it } from 'vitest';
import { captureIo } from './io';
import { EXIT, run } from './run';

const REPO = resolve(__dirname, '../../..');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The value at a dotted path, undefined when any step is missing. */
function at(v: unknown, path: string): unknown {
  let x: unknown = v;
  for (const k of path.split('.')) x = isRecord(x) ? x[k] : undefined;
  return x;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** Every file path walkWorkspace yields for REPO under the CLI's resolved include and exclude. */
async function selfWalk(): Promise<readonly string[]> {
  const io = captureIo({ isTty: false });
  const code = await run(['config', '--format=json', REPO], io, {
    manifest: { bin: 'cpg', version: '0.0.0' },
  });
  if (code !== EXIT.OK)
    throw new Error(`cpg config exited ${String(code)}: ${io.stderr.join('\n')}`);
  const doc: unknown = JSON.parse(io.stdout[0] ?? '');
  const include = strings(at(doc, 'body.include.value'));
  const exclude = strings(at(doc, 'body.exclude.value'));
  if (include.length === 0 || exclude.length === 0) throw new Error('no include or exclude');
  const walked = await walkWorkspace({ root: REPO, languageOf: () => undefined, include, exclude });
  return walked.files.map((f) => f.path);
}

/** One walk, shared by the cases. */
let walked: Promise<readonly string[]> | undefined;
const paths = async (): Promise<readonly string[]> => (walked ??= selfWalk());

describe('walking the repository with its own cpg.config.yaml (BMO-222)', () => {
  it('yields no fixture file and no VS Code host-test file', async () => {
    const all = await paths();
    expect(all.filter((p) => p.startsWith('fixtures/'))).toEqual([]);
    expect(all.filter((p) => p.startsWith('apps/vscode/host-tests/'))).toEqual([]);
  });

  // Guard (green before and after): an overbroad exclude that hides real source, or a dropped test
  // default that lets tests back in.
  it('still walks real source, and still leaves test files out', async () => {
    const all = await paths();
    expect(all).toEqual(
      expect.arrayContaining([
        'packages/model/src/index.ts',
        'apps/cli/src/run.ts',
        'apps/vscode/src/extension.ts',
        'apps/mcp/src/path.ts',
      ]),
    );
    expect(all.filter((p) => /\.test\.ts$|\.test-d\.ts$|(?:^|\/)test\//.test(p))).toEqual([]);
  });
});
