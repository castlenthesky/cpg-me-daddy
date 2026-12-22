// REAL. The language registry (C-PARSE I5, I6): extension routing with no aliasing and no default.
import type {
  LanguageId,
  LanguageRegistration,
  LanguageRegistry,
  RegisterOutcome,
} from './contract';

const GRAMMAR_PACKAGE = '@vscode/tree-sitter-wasm';

/**
 * The five grammars cpg parses. typescript and tsx are separate on purpose: the typescript grammar has
 * no JSX and the tsx grammar rejects `<T>x` casts, so routing `.tsx` to typescript yields an ERROR
 * tree (ladder rung 12). csharp is parseable with no extract adapter yet (decision NET-1, C-PARSE Q2): its
 * wasm is tree-sitter-c-sharp's own, since VS Code's builds an unreleased commit. Each is compiled into
 * the native addon (`compiled`), and `grammar` names the wasm it is held equal to.
 */
export const BUILTIN_LANGUAGES: readonly LanguageRegistration[] = [
  {
    id: 'python',
    grammar: { packageName: GRAMMAR_PACKAGE, wasmFile: 'tree-sitter-python.wasm' },
    compiled: {
      crate: 'tree-sitter-python',
      crateVersion: '0.25.0',
      abiVersion: 15,
      nodeKindCount: 274,
      fieldCount: 32,
      parseStateCount: 2786,
    },
    rootNodeType: 'module',
    extensions: ['.py'],
  },
  {
    id: 'typescript',
    grammar: { packageName: GRAMMAR_PACKAGE, wasmFile: 'tree-sitter-typescript.wasm' },
    compiled: {
      crate: 'tree-sitter-typescript',
      crateVersion: '0.23.2',
      abiVersion: 14,
      nodeKindCount: 383,
      fieldCount: 40,
      parseStateCount: 5870,
    },
    rootNodeType: 'program',
    extensions: ['.ts', '.mts', '.cts'],
  },
  {
    id: 'tsx',
    grammar: { packageName: GRAMMAR_PACKAGE, wasmFile: 'tree-sitter-tsx.wasm' },
    compiled: {
      crate: 'tree-sitter-typescript',
      crateVersion: '0.23.2',
      abiVersion: 14,
      nodeKindCount: 400,
      fieldCount: 43,
      parseStateCount: 5986,
    },
    rootNodeType: 'program',
    extensions: ['.tsx'],
  },
  {
    id: 'javascript',
    grammar: { packageName: GRAMMAR_PACKAGE, wasmFile: 'tree-sitter-javascript.wasm' },
    compiled: {
      crate: 'tree-sitter-javascript',
      crateVersion: '0.25.0',
      abiVersion: 15,
      nodeKindCount: 265,
      fieldCount: 36,
      parseStateCount: 1870,
    },
    rootNodeType: 'program',
    extensions: ['.js', '.jsx', '.mjs', '.cjs'],
  },
  {
    id: 'csharp',
    grammar: { packageName: 'tree-sitter-c-sharp', dir: '', wasmFile: 'tree-sitter-c_sharp.wasm' },
    compiled: {
      crate: 'tree-sitter-c-sharp',
      crateVersion: '0.25.0',
      abiVersion: 15,
      nodeKindCount: 599,
      fieldCount: 31,
      parseStateCount: 8905,
    },
    rootNodeType: 'compilation_unit',
    extensions: ['.cs'],
  },
];

function normalizeExtension(extension: string): string {
  const lower = extension.toLowerCase();
  return lower.startsWith('.') ? lower : `.${lower}`;
}

/** An empty, unfrozen registry. The composition root registers what it needs, then freezes it. */
export function createLanguageRegistry(): LanguageRegistry {
  const byId = new Map<LanguageId, LanguageRegistration>();
  const byExtension = new Map<string, LanguageId>();
  let frozen = false;

  const languageForExtension = (extension: string): LanguageId | undefined =>
    byExtension.get(normalizeExtension(extension));

  return {
    register(registration): RegisterOutcome {
      if (frozen) return { ok: false, reason: 'frozen' };
      if (byId.has(registration.id))
        return { ok: false, reason: 'duplicate-id', id: registration.id };
      const extensions = registration.extensions.map(normalizeExtension);
      for (const extension of extensions) {
        const by = byExtension.get(extension);
        if (by !== undefined) return { ok: false, reason: 'extension-claimed', extension, by };
      }
      byId.set(registration.id, { ...registration, extensions });
      for (const extension of extensions) byExtension.set(extension, registration.id);
      return { ok: true };
    },
    freeze() {
      frozen = true;
    },
    get frozen() {
      return frozen;
    },
    get: (id) => byId.get(id),
    languageForExtension,
    languageForPath(path) {
      const base = path.slice(path.lastIndexOf('/') + 1);
      const dot = base.lastIndexOf('.');
      return dot <= 0 ? undefined : languageForExtension(base.slice(dot));
    },
    ids: () => [...byId.keys()],
  };
}
