// What the tests of the METHODs' complexity numbers share: a text through the real grammar and the
// Extractor, and one short line for each METHOD.
import { createHash } from 'node:crypto';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll } from 'vitest';
import type { NodeElement } from '../src/contract';
import { createExtractor } from '../src/extractor';

const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
afterAll(() => service.dispose());

/** The file's METHODs in source order. */
async function methodsOf(source: string, path: string, cfg: boolean): Promise<NodeElement[]> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
      ...(cfg ? {} : { tiers: { cfg: false } }),
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file.nodes
      .filter((n) => n.label === 'METHOD')
      .toSorted(
        (a, b) => a.range.startRow - b.range.startRow || a.range.startColumn - b.range.startColumn,
      );
  } finally {
    parsed.handle.release();
  }
}

/**
 * The METHODs in source order, `<name>=<property>/<property>`, a `-` for a property that is absent;
 * `<name>` when every one is.
 */
export async function methodNumbers(
  properties: readonly string[],
  source: string,
  path = 'a.ts',
  cfg = true,
): Promise<string[]> {
  return (await methodsOf(source, path, cfg)).map(({ properties: p }) => {
    const name = String(p['name']);
    if (!properties.some((key) => Object.hasOwn(p, key))) return name;
    return `${name}=${properties.map((key) => (Object.hasOwn(p, key) ? String(p[key]) : '-')).join('/')}`;
  });
}
