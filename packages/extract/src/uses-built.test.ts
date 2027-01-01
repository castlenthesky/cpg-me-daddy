// What a use costs (sprint 15L, controller order C6): a ref site that no reader gets is not built. The bare name
// of a local variable or a parameter is no site unless a function of the file has that name (C-EXTRACT,
// RefKind `reference`), and a name that something else reads (a callee, a target) is not read as a value. What
// sites there are is uses.test.ts's subject; here it is that no others were made on the way.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import type { SyntaxNode } from '@cpg/parse';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { ElementBuilder } from './builder';
import type { LanguageAdapter, RefSite } from './contract';
import { createExtractor, extractFile } from './extractor';
import { javaScriptAdapter } from './javascript';
import { pythonAdapter } from './python';
import { typeScriptAdapter } from './typescript';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());
afterEach(() => {
  vi.restoreAllMocks();
});

/** `read` of the tree of `source`. */
async function parsed<T>(
  path: string,
  source: string,
  read: (root: SyntaxNode, language: string) => T,
): Promise<T> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const answer = await service.parse({ key: path, text: source });
  if (!answer.ok) throw new Error(answer.error.message);
  try {
    return read(answer.handle.root, answer.handle.language);
  } finally {
    answer.handle.release();
  }
}

const nameOf = (site: RefSite): string =>
  `${String(site.position.row + 1)}:${String(site.position.column)} ${site.nameParts.join('.')}`;
const uses = (sites: readonly RefSite[]): string[] =>
  sites
    .filter((site) => site.kind === 'reference')
    .map(nameOf)
    .toSorted();

/** What the extractor is asked for a file. */
function requestOf(path: string, grammarId: string, root: SyntaxNode, source: string) {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const revision_id = createHash('sha256').update(source).digest('hex');
  return { path, grammarId, root, revision_id, lineCount: source.split('\n').length };
}

/** The uses that were built for the file, and those that are in it. */
async function madeAndKept(path: string, source: string): Promise<[string[], string[]]> {
  const added = vi.spyOn(ElementBuilder.prototype, 'addRefSite');
  const kept = await parsed(path, source, (root, grammarId) => {
    const outcome = createExtractor().extract(requestOf(path, grammarId, root, source));
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return uses(outcome.file.refSites);
  });
  const made = uses(added.mock.calls.map(([site]) => site));
  added.mockRestore();
  return [made, kept];
}

describe('a use that is no site is not built', () => {
  it('TypeScript: local names, but for those a function has, wherever that function stands', async () => {
    const source = [
      "import { f } from './lib';",
      'export function outer(cb: any, run: any, deep: any, kept: any) {',
      '  const local = f;',
      '  use(cb, local, run, deep, kept, cb.name);',
      '  return () => { const kept = () => local; return kept; };',
      '}',
      'class C { run() { function deep() {} } }',
    ].join('\n');
    const [made, kept] = await madeAndKept('m.ts', source);
    expect(kept).toEqual([
      '3:16 f',
      '4:17 run',
      '4:22 deep',
      '4:28 kept',
      '4:37 cb.name',
      '5:50 kept',
    ]);
    expect(made).toEqual(kept);
  });

  it('JavaScript: the same, and a function that is stored on a property', async () => {
    const source = [
      'function outer(cb, run) {',
      '  const o = {};',
      '  o.run = function () {};',
      '  return [cb, run, o];',
      '}',
    ].join('\n');
    const [made, kept] = await madeAndKept('m.js', source);
    expect(kept).toEqual(['4:14 run']);
    expect(made).toEqual(kept);
  });

  it('Python: the same', async () => {
    const source = [
      'from lib import f',
      'def outer(cb, run, deep):',
      '    local = f',
      '    return [cb, local, run, deep, cb.name]',
      'class C:',
      '    def run(self):',
      '        def deep(): ...',
    ].join('\n');
    const [made, kept] = await madeAndKept('m.py', source);
    expect(kept).toEqual(['3:12 f', '4:23 run', '4:28 deep', '4:37 cb.name']);
    expect(made).toEqual(kept);
  });

  it('a source file of this package: as many as it keeps', async () => {
    const source = await readFile(join(__dirname, 'local-functions.ts'), 'utf8');
    const [made, kept] = await madeAndKept('local-functions.ts', source);
    expect(kept.length).toBeGreaterThan(50);
    expect(made).toEqual(kept);
  });
});

/** Every node of `root` with the text `text`. */
function nodesOf(root: SyntaxNode, text: string): SyntaxNode[] {
  const below = root.namedChildren.flatMap((child) => nodesOf(child, text));
  return root.text === text ? [root, ...below] : below;
}

describe('a name that something else reads is not read as a value', () => {
  const cases: readonly (readonly [string, string, LanguageAdapter, string])[] = [
    ['TypeScript', 'm.ts', typeScriptAdapter, 'f; o.p.q; ({ s });'],
    ['JavaScript', 'm.js', javaScriptAdapter, 'f; o.p.q; ({ s });'],
    ['Python', 'm.py', pythonAdapter, 'f\no.p.q\n[s]\n'],
  ];

  it.each(cases)(
    '%s: by the start of its own token, never by its object`s',
    async (_, path, adapter, source) => {
      const told = await parsed(path, source, (root) =>
        ['f', 'o.p.q', 'o.p', 's'].map((text) => {
          const node = nodesOf(root, text).at(-1);
          if (node === undefined) throw new Error(`no ${text}`);
          const read = (unread?: ReadonlySet<number>) =>
            adapter.readValue?.(node, unread)?.nameParts.join('.');
          const token = source.indexOf(text) + text.lastIndexOf('.') + 1;
          const others = new Set([source.indexOf(text) - 1, token - 1, token + 1]);
          if (text.includes('.')) others.add(source.indexOf(text));
          return [read(), read(others), read(new Set([token]))];
        }),
      );
      expect(told).toEqual([
        ['f', 'f', undefined],
        ['o.p.q', 'o.p.q', undefined],
        ['o.p', 'o.p', undefined],
        ['s', 's', undefined],
      ]);
    },
  );

  it.each([
    ['TypeScript', 'm.ts', typeScriptAdapter],
    ['JavaScript', 'm.js', javaScriptAdapter],
    ['Python', 'm.py', pythonAdapter],
  ] satisfies [string, string, LanguageAdapter][])(
    '%s: the extractor says which names those are',
    async (_, path, adapter) => {
      const source = 'o.p.q(o.r)\n';
      const told: (readonly [string, string | undefined])[] = [];
      const noting = (own: LanguageAdapter): LanguageAdapter => ({
        ...own,
        readValue(node, unread) {
          const value = own.readValue?.(node, unread);
          if (/^[\w.]+$/.test(node.text)) told.push([node.text, value?.nameParts.join('.')]);
          return value;
        },
        // JavaScript reads a file with an adapter made for it.
        ...(own.forFile ? { forFile: (root) => noting(own.forFile?.(root) ?? own) } : {}),
      });
      await parsed(path, source, (root, grammarId) =>
        extractFile(requestOf(path, grammarId, root, source), noting(adapter)),
      );
      // The call reads `q`; the object before it and the argument are values. `p`, `q` and `r` alone are no names.
      expect(told.filter(([text]) => text.length > 1)).toEqual([
        ['o.p.q', undefined],
        ['o.p', 'o.p'],
        ['o.r', 'o.r'],
      ]);
      expect(told.filter(([text, read]) => text.length === 1 && read !== undefined)).toEqual([
        ['o', 'o'],
        ['o', 'o'],
      ]);
    },
  );
});
