// REAL: ParseService on the native parser (BMO-154 unit 2; controller decision 180): the Rust
// tree-sitter addon (native.ts) parses, with every grammar compiled in.
// SEAT: retain/releaseDocument (the retained-tree cache, I25/I26). No caller exists yet, so both throw.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { checkGrammarAbi, createAbiGate, type AbiRange } from './abi';
import type {
  CompiledGrammar,
  DocumentKey,
  GrammarProvenance,
  GrammarSource,
  LanguageId,
  LanguageRegistration,
  LanguageRegistry,
  ParseDiagnostics,
  ParseError,
  ParseHandle,
  ParseOutcome,
  ParseService,
  SyntaxNode,
} from './contract';
import {
  loadNativeParser,
  NativeParseTimeoutError,
  PARSE_BUDGET_MS,
  type NativeGrammarFacts,
  type NativeParser,
  type NativeTree,
} from './native';
import type { NativeSyntaxNode } from './native-node';

/** Reading `root` from a released handle is a caller bug (I24), one of the two throws C-PARSE allows. */
export class HandleReleasedError extends Error {
  constructor(key: string) {
    super(`ParseHandle for ${key} was released; its tree is gone`);
    this.name = 'HandleReleasedError';
  }
}

export interface ParseServiceOptions {
  /** Frozen by the composition root before it is handed here. */
  readonly registry: LanguageRegistry;
  /**
   * RETIRED (BMO-154 unit 2): grammars are compiled into the native addon, so this source is accepted
   * and never called. It stays optional so callers written before the switch compile unchanged.
   */
  readonly source?: GrammarSource;
  /**
   * The folder holding the native addon, NATIVE_ADDONS' file for this host (C-PARSE Q1, stop-list 192;
   * the VS Code extension names the folder of its install that `bun run compile` copies it into).
   * Handed to `loadParser` as it is: a relative or empty folder is refused there, never resolved
   * against the cwd (I10). Absent: `<the folder of @cpg/parse's package.json>/native/dist`, where
   * `bun run build:native` writes it, found by `require.resolve('@cpg/parse/package.json')` (the
   * package anchor, as I11's): never `__dirname`, the repo root or the cwd.
   */
  readonly runtimeDir?: string;
  /**
   * Loads the parser from the folder. Default: `(dir) => loadNativeParser({ dir })`. A test passes a
   * stand-in to fail the load, or to change the ABI range or a grammar's facts.
   */
  readonly loadParser?: (dir: string) => NativeParser;
  /**
   * BMO-176: each parse's budget in milliseconds, handed to every `parser.parse` as its third
   * argument. Default PARSE_BUDGET_MS (1000). For tests: production never sets it (C2 Q2: a
   * constant, not a config key).
   */
  readonly parseBudgetMs?: number;
}

interface StartedRuntime {
  readonly parser: NativeParser;
  readonly bytesSha256: string;
  readonly range: AbiRange;
}

interface LoadedGrammar {
  readonly parser: NativeParser;
  readonly registration: LanguageRegistration;
  readonly provenance: GrammarProvenance;
}

const GRAMMAR_FACT_KEYS = ['abiVersion', 'nodeKindCount', 'fieldCount', 'parseStateCount'] as const;

const fail = (error: ParseError): { ok: false; error: ParseError } => ({ ok: false, error });

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function factMismatches(expected: CompiledGrammar, reported: NativeGrammarFacts): string[] {
  const mismatches: string[] = [];
  for (const key of GRAMMAR_FACT_KEYS) {
    if (reported[key] !== expected[key]) {
      mismatches.push(`${key} expected ${String(expected[key])}, got ${String(reported[key])}`);
    }
  }
  return mismatches;
}

function diagnose(root: NativeSyntaxNode): ParseDiagnostics {
  let errorNodeCount = 0;
  let missingNodeCount = 0;
  let errorChars = 0;
  // An explicit stack: a deeply nested file must not overflow the JS call stack.
  const stack: NativeSyntaxNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.isMissing) missingNodeCount++;
    if (node.isError) {
      errorNodeCount++;
      errorChars += node.endIndex - node.startIndex;
    } else {
      for (const child of node.children) stack.push(child);
    }
  }
  const total = root.endIndex - root.startIndex;
  return { errorNodeCount, missingNodeCount, errorSpanRatio: total === 0 ? 0 : errorChars / total };
}

/**
 * The ParseService over the native parser. Every failure is an outcome, never a throw (C-PARSE may_not;
 * the two throws are HandleReleasedError and AbiNotReadyError).
 *
 * The runtime, started by the first `ensureReady` or `parse` and shared by promise (I16):
 * 1. `parser = loadParser(dir)`, `dir` being runtimeDir or the package anchor; then the addon file's
 *    bytes (`parser.file`) are read once, for provenance's sha256. Anything thrown on the way (a
 *    NativeParserLoadError for an unsupported host, a relative or empty folder or a failed load; the
 *    anchor not resolving; the file not readable) is `runtime-unavailable` whose message carries the
 *    thrown message (NativeParserLoadError's names the addon file). It is not memoised (I15): the next
 *    call starts again, and once the cause is fixed the same service parses.
 * 2. The ABI gate (abi.ts createAbiGate) opens when that resolves; its range is `parser.abiRange`. A
 *    range the gate calls unreadable is `abi-unreadable`, not memoised (I13, I15).
 *
 * Each registered language's grammar, loaded once by promise per language (I16), forgotten on failure
 * (I15). After the runtime and the range, `stats().grammarLoads` counts the attempt, then:
 * - `parser.grammar(id)` undefined: `grammar-unavailable`, naming the addon file and the language;
 * - its abiVersion outside the range (checkGrammarAbi): `abi-out-of-range`, the reason after the file;
 * - any of its four facts differing from the registration's `compiled`: `grammar-rejected`, naming the
 *   language, the crate and version, and each differing fact with the expected and reported values;
 * - the service disposed meanwhile: `disposed`.
 * Otherwise it is loaded, and `provenance()` gains its entry, in load order: packageName and
 * packageVersion the registration's crate and crateVersion, wasmFile the addon file's name, origin its
 * absolute path, bytesSha256 the sha256 of its bytes, abiVersion as the addon reports it, abiSupported
 * the range.
 *
 * `parse({ key, text, language })`: `disposed` after dispose; the language is `language`, else the
 * key's extension (registry.languageForPath); none, or one the registry lacks, is
 * `unsupported-language` (I6); a grammar that fails to load is its error with the key added. Then
 * `parser.parse(id, text, parseBudgetMs)`: a NativeParseTimeoutError is `timeout` (BMO-176), its
 * message the error's (`the <language> parse passed its <budgetMs> ms budget`), its key and language
 * the request's, and no handle is made; undefined, or any other throw, is `no-tree` naming the
 * language. A tree is a live handle (I24): `root` the tree's root (HandleReleasedError after release), rootType and hasError the
 * root's, rootTypeMismatch when rootType differs from the registration's rootNodeType, `diagnostics()`
 * counting ERROR and MISSING nodes and the share of characters inside ERROR nodes (HandleReleasedError
 * after release), and an idempotent `release()` that releases the tree. No file is opened while parsing
 * (I19, I20).
 *
 * `dispose()` releases every live handle, reports how many there were, forgets every grammar and the
 * parser, and makes every later call `disposed`. `stats()`: live handles, 0 cached trees, grammarLoads,
 * 0 debug dumps.
 */
export function createParseService({
  registry,
  runtimeDir,
  loadParser = (dir) => loadNativeParser({ dir }),
  parseBudgetMs = PARSE_BUDGET_MS,
}: ParseServiceOptions): ParseService {
  let ready: Promise<StartedRuntime | ParseError> | undefined;
  const grammars = new Map<LanguageId, Promise<LoadedGrammar | ParseError>>();
  const loaded: LoadedGrammar[] = [];
  const live = new Set<ParseHandle>();
  let grammarLoads = 0;
  let disposed = false;

  // A failed start, unreadable range or failed load is forgotten so a fixed cause succeeds next
  // time (I15); a success is shared by promise, so concurrent first use starts and loads once (I16).
  async function startRuntime(): Promise<StartedRuntime | ParseError> {
    let loadedRuntime: { readonly parser: NativeParser; readonly bytesSha256: string } | undefined;
    const abi = createAbiGate({
      async init() {
        const dir =
          runtimeDir ?? join(dirname(require.resolve('@cpg/parse/package.json')), 'native', 'dist');
        const parser = loadParser(dir);
        const bytes = await readFile(parser.file);
        loadedRuntime = {
          parser,
          bytesSha256: createHash('sha256').update(bytes).digest('hex'),
        };
      },
      abiBindings: () =>
        loadedRuntime?.parser.abiRange ?? { minCompatible: undefined, languageVersion: undefined },
    });
    try {
      await abi.init();
      if (loadedRuntime === undefined) throw new Error('native parser runtime did not start');
    } catch (cause) {
      ready = undefined;
      return { code: 'runtime-unavailable', message: errorMessage(cause) };
    }
    // Only through the gate, which opens when init resolves (I13): an unreadable range is not memoised.
    const range = abi.range();
    if (!range.ok) {
      ready = undefined;
      return { code: 'abi-unreadable', message: range.message };
    }
    return { ...loadedRuntime, range: range.range };
  }
  function initRuntime(): Promise<StartedRuntime | ParseError> {
    ready ??= startRuntime();
    return ready;
  }

  async function loadGrammar(
    registration: LanguageRegistration,
  ): Promise<LoadedGrammar | ParseError> {
    const language = registration.id;
    const runtime = await initRuntime();
    if (disposed) {
      ready = undefined;
      return { code: 'disposed', language, message: 'disposed while loading' };
    }
    if ('code' in runtime) {
      return runtime.code === 'abi-unreadable' ? { ...runtime, language } : runtime;
    }
    grammarLoads++;
    const facts = runtime.parser.grammar(language);
    if (facts === undefined) {
      return {
        code: 'grammar-unavailable',
        language,
        message: `${runtime.parser.file}: native addon has no compiled-in grammar for '${language}'`,
      };
    }
    const abiReason = checkGrammarAbi(facts.abiVersion, runtime.range);
    if (abiReason !== undefined) {
      return {
        code: 'abi-out-of-range',
        language,
        message: `${runtime.parser.file} ${abiReason}`,
      };
    }
    const mismatches = factMismatches(registration.compiled, facts);
    if (mismatches.length > 0) {
      return {
        code: 'grammar-rejected',
        language,
        message:
          `${runtime.parser.file}: grammar '${language}' ` +
          `(${registration.compiled.crate} ${registration.compiled.crateVersion}) ` +
          `fact mismatch: ${mismatches.join('; ')}`,
      };
    }
    const provenance: GrammarProvenance = {
      language,
      packageName: registration.compiled.crate,
      packageVersion: registration.compiled.crateVersion,
      wasmFile: basename(runtime.parser.file),
      origin: runtime.parser.file,
      bytesSha256: runtime.bytesSha256,
      abiVersion: facts.abiVersion,
      abiSupported: runtime.range,
    };
    const result: LoadedGrammar = { parser: runtime.parser, registration, provenance };
    loaded.push(result);
    return result;
  }

  function grammarFor(registration: LanguageRegistration): Promise<LoadedGrammar | ParseError> {
    let pending = grammars.get(registration.id);
    if (pending === undefined) {
      pending = loadGrammar(registration).then((result) => {
        if ('code' in result) grammars.delete(registration.id);
        return result;
      });
      grammars.set(registration.id, pending);
    }
    return pending;
  }

  function makeHandle(key: DocumentKey, grammar: LoadedGrammar, tree: NativeTree): ParseHandle {
    let released = false;
    const rootNode = tree.root;
    const handle: ParseHandle = {
      key,
      language: grammar.registration.id,
      get root(): SyntaxNode {
        if (released) throw new HandleReleasedError(key);
        return tree.root;
      },
      rootType: rootNode.type,
      hasError: rootNode.hasError,
      rootTypeMismatch: rootNode.type !== grammar.registration.rootNodeType,
      get released() {
        return released;
      },
      diagnostics() {
        if (released) throw new HandleReleasedError(key);
        return diagnose(tree.root);
      },
      release() {
        if (released) return;
        released = true;
        live.delete(handle);
        tree.release();
      },
    };
    live.add(handle);
    return handle;
  }

  return {
    async ensureReady(ids) {
      if (disposed) return [{ code: 'disposed', message: 'the parse service was disposed' }];
      const errors: ParseError[] = [];
      for (const id of ids) {
        const registration = registry.get(id);
        // oxlint-disable-next-line no-await-in-loop -- load order defines provenance() order
        const result = registration
          ? await grammarFor(registration)
          : { code: 'unsupported-language' as const, language: id, message: `no language ${id}` };
        if ('code' in result) errors.push(result);
      }
      return errors;
    },

    async parse({ key, text, language }): Promise<ParseOutcome> {
      if (disposed)
        return fail({ code: 'disposed', key, message: 'the parse service was disposed' });
      const id = language ?? registry.languageForPath(key);
      const registration = id === undefined ? undefined : registry.get(id);
      if (registration === undefined)
        return fail({
          code: 'unsupported-language',
          key,
          ...(id === undefined ? {} : { language: id }),
          message: `no registered language for ${key}`,
        });
      const grammar = await grammarFor(registration);
      if ('code' in grammar) return fail({ ...grammar, key });
      if (disposed)
        return fail({
          code: 'disposed',
          key,
          language: registration.id,
          message: 'the parse service was disposed',
        });
      let tree: NativeTree | undefined;
      try {
        tree = grammar.parser.parse(registration.id, text, parseBudgetMs);
      } catch (cause) {
        if (cause instanceof NativeParseTimeoutError)
          return fail({
            code: 'timeout',
            key,
            language: registration.id,
            message: cause.message,
          });
        return fail({
          code: 'no-tree',
          key,
          language: registration.id,
          message: `parser threw for '${registration.id}': ${errorMessage(cause)}`,
        });
      }
      if (tree === undefined)
        return fail({
          code: 'no-tree',
          key,
          language: registration.id,
          message: `parser returned no tree for '${registration.id}'`,
        });
      return { ok: true, handle: makeHandle(key, grammar, tree) };
    },

    retain() {
      throw new Error(
        'SEAT: the retained-tree cache (C-PARSE I25/I26) lands with its first caller',
      );
    },
    releaseDocument() {
      throw new Error(
        'SEAT: the retained-tree cache (C-PARSE I25/I26) lands with its first caller',
      );
    },

    provenance: () => loaded.map((g) => g.provenance),

    stats() {
      return { liveHandles: live.size, cachedTrees: 0, grammarLoads, debugDumpsWritten: 0 };
    },

    dispose() {
      const leakedHandles = live.size;
      for (const handle of live) handle.release();
      loaded.length = 0;
      grammars.clear();
      ready = undefined;
      disposed = true;
      return { leakedHandles, cachedTreesReleased: 0 };
    },
  };
}
