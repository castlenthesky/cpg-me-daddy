import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { Language, Parser } from 'web-tree-sitter';
import type { GrammarRef, LanguageRegistration } from './contract';
import { BUILTIN_LANGUAGES, createLanguageRegistry } from './registry';

function builtins() {
  const registry = createLanguageRegistry();
  for (const r of BUILTIN_LANGUAGES) expect(registry.register(r)).toEqual({ ok: true });
  registry.freeze();
  return registry;
}

const fake = (id: string, extensions: string[]): LanguageRegistration => ({
  id,
  grammar: { packageName: 'p', wasmFile: `${id}.wasm` },
  compiled: {
    crate: `c-${id}`,
    crateVersion: '1.0.0',
    abiVersion: 15,
    nodeKindCount: 1,
    fieldCount: 0,
    parseStateCount: 1,
  },
  rootNodeType: 'root',
  extensions,
});

describe('routing (C-PARSE I5)', () => {
  it.each([
    ['view.tsx', 'tsx'],
    ['a.ts', 'typescript'],
    ['a.mts', 'typescript'],
    ['a.cts', 'typescript'],
    ['a.js', 'javascript'],
    ['a.jsx', 'javascript'],
    ['a.mjs', 'javascript'],
    ['a.cjs', 'javascript'],
    ['main.py', 'python'],
    ['shapes/square.py', 'python'],
    ['A.PY', 'python'],
    ['View.TSX', 'tsx'],
    ['types.d.ts', 'typescript'],
  ])('%s routes to %s', (path, language) => {
    expect(builtins().languageForPath(path)).toBe(language);
  });

  it.each(['Makefile', 'notes.txt', '.py', 'pkg/.py', 'dir.py/README', 'a.', 'script'])(
    '%s routes nowhere',
    (path) => {
      expect(builtins().languageForPath(path)).toBeUndefined();
    },
  );

  it('accepts an extension with or without the dot, in any case', () => {
    const registry = builtins();
    expect(['py', '.py', 'PY', '.Py'].map((e) => registry.languageForExtension(e))).toEqual([
      'python',
      'python',
      'python',
      'python',
    ]);
  });
});

describe('no aliasing and no default (C-PARSE I6)', () => {
  it('an unregistered id or extension is undefined, never a fallback grammar', () => {
    const registry = builtins();
    expect(registry.get('js')).toBeUndefined();
    expect(registry.get('ts')).toBeUndefined();
    expect(registry.languageForExtension('.rb')).toBeUndefined();
  });

  it('an empty registry routes nothing', () => {
    expect(createLanguageRegistry().languageForPath('main.py')).toBeUndefined();
  });
});

describe('registration', () => {
  it('lists ids in registration order and returns each registration with normalized extensions', () => {
    const registry = createLanguageRegistry();
    registry.register(fake('one', ['ONE', '.Uno']));
    registry.register(fake('two', ['.two']));
    expect(registry.ids()).toEqual(['one', 'two']);
    expect(registry.get('one')?.extensions).toEqual(['.one', '.uno']);
  });

  it('refuses a duplicate id and an extension another language claims, changing nothing', () => {
    const registry = createLanguageRegistry();
    registry.register(fake('one', ['.one']));
    expect(registry.register(fake('one', ['.other']))).toEqual({
      ok: false,
      reason: 'duplicate-id',
      id: 'one',
    });
    expect(registry.register(fake('two', ['.two', '.ONE']))).toEqual({
      ok: false,
      reason: 'extension-claimed',
      extension: '.one',
      by: 'one',
    });
    expect(registry.ids()).toEqual(['one']);
    expect(registry.languageForExtension('.two')).toBeUndefined();
    expect(registry.languageForExtension('.other')).toBeUndefined();
  });

  it('refuses every registration after freeze()', () => {
    const registry = createLanguageRegistry();
    expect(registry.frozen).toBe(false);
    registry.freeze();
    expect(registry.frozen).toBe(true);
    expect(registry.register(fake('late', ['.late']))).toEqual({ ok: false, reason: 'frozen' });
    expect(registry.ids()).toEqual([]);
  });

  it('the builtins are python, typescript, tsx and javascript with their root node types', () => {
    const registry = builtins();
    expect(registry.ids().map((id) => [id, registry.get(id)?.rootNodeType])).toEqual([
      ['python', 'module'],
      ['typescript', 'program'],
      ['tsx', 'program'],
      ['javascript', 'program'],
    ]);
  });
});

// BMO-154 unit 2 (decision 180a): the build-time facts the service checks the addon against. The oracle
// is the wasm grammar each one is held equal to, as web-tree-sitter 0.27.0 reads it, and the crate
// versions are Cargo.toml's exact pins.
/**
 * The wasm a grammar ref names, at its package anchor (`<package dir>/wasm`, as resolveGrammarDir finds
 * it), gunzipped when it is `.gz`: typescript and tsx are vendored in @cpg/parse (decision 337d).
 */
function oracleWasm(ref: GrammarRef): Uint8Array {
  const dir = join(dirname(require.resolve(`${ref.packageName}/package.json`)), 'wasm');
  const bytes = readFileSync(join(dir, ref.wasmFile));
  return ref.wasmFile.endsWith('.gz') ? gunzipSync(bytes) : bytes;
}
const CARGO = readFileSync(join(__dirname, '../native/Cargo.toml'), 'utf8');
/** Cargo.toml's exact pin of `crate` (`<crate> = "=<version>"`). */
const pin = (crate: string) => new RegExp(`^${crate} = "=([^"]+)"$`, 'm').exec(CARGO)?.[1];

describe("the builtins' compiled grammars", () => {
  it('name the crate each language is compiled from, at the version Cargo.toml pins', () => {
    expect(BUILTIN_LANGUAGES.map((r) => [r.id, r.compiled.crate, r.compiled.crateVersion])).toEqual(
      [
        ['python', 'tree-sitter-python', pin('tree-sitter-python')],
        ['typescript', 'tree-sitter-typescript-next', pin('tree-sitter-typescript-next')],
        ['tsx', 'tree-sitter-typescript-next', pin('tree-sitter-typescript-next')],
        ['javascript', 'tree-sitter-javascript', pin('tree-sitter-javascript')],
      ],
    );
    expect(BUILTIN_LANGUAGES.every((r) => /^\d+\.\d+\.\d+$/.test(r.compiled.crateVersion))).toBe(
      true,
    );
  });

  it('hold the ABI, node kind, field and parse state counts of the wasm grammar they equal', async () => {
    await Parser.init();
    const oracle = await Promise.all(
      BUILTIN_LANGUAGES.map(async (r) => {
        const lang = await Language.load(oracleWasm(r.grammar));
        return {
          abiVersion: lang.abiVersion,
          nodeKindCount: lang.nodeTypeCount,
          fieldCount: lang.fieldCount,
          parseStateCount: lang.stateCount,
        };
      }),
    );
    const facts = BUILTIN_LANGUAGES.map(
      ({ compiled: { crate: _c, crateVersion: _v, ...rest } }) => rest,
    );
    expect(facts).toEqual(oracle);
    // ABI 15 for all four since BMO-173 (typescript and tsx were 14; service.test.ts's ranges rely on it).
    expect(facts.map((f) => f.abiVersion)).toEqual([15, 15, 15, 15]);
  });
});
