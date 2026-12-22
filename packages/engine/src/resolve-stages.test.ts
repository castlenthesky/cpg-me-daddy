// Post-implementation tests of the resolve pass's stages (resolve-stages/): each closes a survivor of
// sprint 13E's sabotage, named on it. Expected values are written from runResolvePass's step 4 (its
// MODULE QUESTIONS, BMO-204, controller decisions 354 and 354a), never from running the code: one per
// import site with a binding, in refSites order; then, unless the file is Python, one per IMPORT node
// that no import site names and whose source_text is a non-empty string.
import type { ExtractedFile } from '@cpg/extract';
import { createExtractor } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { NullResolver, type ModuleQuestion, type Resolver } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { createCodeTier } from './code-tier';
import { runResolvePass } from './resolve-pass';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

async function extract(path: string, text: string): Promise<ExtractedFile> {
  const bytes = new TextEncoder().encode(text);
  const result = await tier.run(
    {
      path: wp(path),
      parent: wp('.'),
      language: path.endsWith('.ts') ? 'typescript' : 'python',
      sizeBytes: bytes.byteLength,
      revision_id: '5d'.repeat(32),
    },
    bytes,
  );
  if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code} ${result.message}`);
  return result.file;
}

/** The module questions the pass asks the chain about `file`; undefined when it asks none. */
async function questionsOf(file: ExtractedFile): Promise<readonly ModuleQuestion[] | undefined> {
  let asked: readonly ModuleQuestion[] | undefined;
  const none = new NullResolver();
  const recording: Resolver = {
    id: 'recording',
    precision: 'syntactic',
    capabilities: { ...none.capabilities, extensions: ['.ts', '.py'] },
    open: async (workspace) => none.open(workspace),
    fileChanged: async () => {},
    resolve: async (path, refs, ctx) => none.resolve(path, refs, ctx),
    loads: async (_path, questions) => {
      asked = questions;
      return new Map();
    },
    status: () => ({ resolverId: 'recording', state: 'ready', restarts: 0 }),
    close: async () => none.close(),
  };
  const outcome = await runResolvePass([file], {
    rootPath: '/ws',
    sourceRoots: 'auto',
    createLinks: () => [recording],
  });
  if (outcome.kind !== 'resolved') throw new Error(`the pass failed: ${outcome.message}`);
  return asked;
}

const importIds = (file: ExtractedFile): string[] =>
  file.nodes.filter((n) => n.label === 'IMPORT').map((n) => n.id);

/** `file` with the source_text of each of its IMPORT nodes set to `text`. */
const withSourceText = (file: ExtractedFile, text: string): ExtractedFile => ({
  ...file,
  nodes: file.nodes.map((n) =>
    n.label === 'IMPORT' ? { ...n, properties: { ...n.properties, source_text: text } } : n,
  ),
});

describe('runResolvePass: the module questions of one file (step 4, BMO-204)', () => {
  // Survivors whole-file #5 (an IMPORT a site names is asked about again) and #15 (the site-less
  // IMPORTs first). The side-effect import is written first, so source order is not question order.
  it('the sites in refSites order, then only the IMPORT no site names', async () => {
    const file = await extract(
      'main.ts',
      "import './polyfill';\nimport { x, y as z } from './util';\nimport * as ns from './other';\n",
    );
    const [polyfill = '', util = '', other = ''] = importIds(file);
    expect(file.refSites.filter((s) => s.kind === 'import')).toHaveLength(3);
    expect(await questionsOf(file)).toStrictEqual([
      { id: `${util}#0`, nodeId: util, module: './util', relativeDepth: 0, imported: 'x' },
      { id: `${util}#1`, nodeId: util, module: './util', relativeDepth: 0, imported: 'y' },
      { id: `${other}#0`, nodeId: other, module: './other', relativeDepth: 0 },
      { id: polyfill, nodeId: polyfill, module: './polyfill', relativeDepth: 0 },
    ]);
  });

  // Survivor whole-file #7. The extractor gives `import ''` no IMPORT, so the node is made by hand.
  it('an IMPORT no site names whose source_text is empty is not asked about', async () => {
    const file = await extract('main.ts', "import './polyfill';\n");
    expect(await questionsOf(file)).toHaveLength(1);
    expect(await questionsOf(withSourceText(file, ''))).toBeUndefined();
  });

  // Survivor whole-file #4. Every Python import the extractor reads has a site, so the sites are
  // taken away by hand; the same file asks one question with them.
  it('a Python IMPORT with no site is not asked about', async () => {
    const file = await extract('app.py', 'from pkg import f\n');
    expect(await questionsOf(file)).toHaveLength(1);
    expect(await questionsOf({ ...file, refSites: [] })).toBeUndefined();
  });
});
