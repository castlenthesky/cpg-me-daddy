// What the C# adapter's tests share: a .cs text through the real grammar and the Extractor, and the short
// forms they compare.
import { createHash } from 'node:crypto';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll } from 'vitest';
import type { ExtractedFile, ExtractOutcome, NodeElement, SyntaxNode } from '../src/contract';
import { createExtractor } from '../src/extractor';

const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
afterAll(() => service.dispose());

/** Parses `source` and extracts it, its root as `view` gives it. */
export async function outcomeOf(
  source: string,
  view: (root: SyntaxNode) => SyntaxNode,
  budget?: { readonly maxDepth: number },
): Promise<ExtractOutcome> {
  const path = 'main.cs';
  if (!isWorkspacePath(path)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: view(parsed.handle.root),
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
      ...(budget === undefined ? {} : { budget }),
    });
  } finally {
    parsed.handle.release();
  }
}

export async function extract(
  source: string,
  view: (root: SyntaxNode) => SyntaxNode = (root) => root,
): Promise<ExtractedFile> {
  const outcome = await outcomeOf(source, view);
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return outcome.file;
}

/** An id without its file: `METHOD:C.M(int)`. */
export const short = (id: string): string => id.replace(/^file:main\.cs:/, '');

/** The declarations of a file as short ids, in order: no MODULE, no PARAM. */
export const declared = (file: ExtractedFile): string[] =>
  file.nodes.filter((n) => !['MODULE', 'PARAM'].includes(n.label)).map((n) => short(n.id));

export function node(file: ExtractedFile, id: string): NodeElement {
  const found = file.nodes.find((n) => short(n.id) === id);
  if (found === undefined) {
    throw new Error(`no ${id} among ${file.nodes.map((n) => short(n.id)).join(', ')}`);
  }
  return found;
}

/** The SYMBOL each declaration DEFINES, by short id, less the file's `main.cs`/. */
export const symbols = (file: ExtractedFile): Record<string, string> =>
  Object.fromEntries(
    file.edges
      .filter((e) => e.type === 'DEFINES')
      .map((e) => [short(e.from.key), e.to.key.replace(/^`main\.cs`\//, '')]),
  );
