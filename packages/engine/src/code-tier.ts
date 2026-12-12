// The code tier of an index (U6a.3-2; controller decisions 96, 100, 101): the walker's bytes in, one
// ExtractedFile per adapter file out, through ONE ParseService per engine. The engine reads the
// bytes once (03-architecture §4: the walker's read is that read) and hands PARSE text, never a path
// (C-PARSE I19); the walker's revision_id travels through and nothing re-hashes (C-WATCH INV-26).
// attachSourceFile is ported from f18ee71:packages/engine/src/indexer/source-file.ts (C-EXTRACT Q8),
// and lineCountOf from f18ee71:packages/engine/src/indexer/index-workspace.ts:204.

import { createHash } from 'node:crypto';
import type { ExtractedFile, ExtractOutcome, Extractor, FileAugmentation } from '@cpg/extract';
import type { LanguageRegistry, ParseService, ParseServiceOptions } from '@cpg/parse';
import { NATIVE_ADDONS } from '@cpg/parse';
import type { WorkspacePath } from '@cpg/model';
import type { EdgeRow, WriteOp } from '@cpg/store';
import { grammarLines } from './build-stamp';
import type { WalkedFile } from './walker/walker';

/** The replace-file arm of WriteOp. */
export type ReplaceFileOp = Extract<WriteOp, { readonly kind: 'replace-file' }>;

const UTF8_DECODER = new TextDecoder('utf-8');

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The text PARSE is handed: `new TextDecoder('utf-8')` over the raw bytes, so a UTF-8 BOM is
 * stripped (column 0 of line 1 is the first character after it) and an invalid sequence becomes
 * U+FFFD. Never throws.
 */
export function decodeSource(bytes: Uint8Array): string {
  // REAL
  return UTF8_DECODER.decode(bytes);
}

/** The file's line count (ExtractRequest.lineCount, FILE.loc): 0 for empty text, else `text.split('\n').length`. */
export function lineCountOf(text: string): number {
  // REAL
  return text.length === 0 ? 0 : text.split('\n').length;
}

/**
 * Appends the one `SOURCE_FILE` edge row from the op's MODULE row to its FILE (C-EXTRACT Q8):
 * `{ type: 'SOURCE_FILE', fromLabel: 'MODULE', fromKey: <the first MODULE row's key>, toLabel:
 * 'FILE', toKey: op.file, properties: {} }`, after the op's own edges. Pure: a new op, the input
 * untouched. With no MODULE row it returns the same op and `attached: false`: the caller warns.
 */
export function attachSourceFile(op: ReplaceFileOp): {
  readonly op: ReplaceFileOp;
  readonly attached: boolean;
} {
  // REAL
  const moduleRow = op.nodes.find((row) => row.label === 'MODULE');
  if (moduleRow === undefined) {
    return { op, attached: false };
  }
  const sourceFileEdge: EdgeRow = {
    type: 'SOURCE_FILE',
    fromLabel: 'MODULE',
    fromKey: moduleRow.key,
    toLabel: 'FILE',
    toKey: op.file,
    properties: {},
  };
  return {
    op: { ...op, edges: [...op.edges, sourceFileEdge] },
    attached: true,
  };
}

/**
 * One file the code tier could not write (decision 100: a warning; decision 258: its FILE is written
 * with status error, through errorFileOp).
 */
export interface CodeTierFailure {
  readonly path: WorkspacePath;
  readonly language: string;
  /** The CodeTierResult code, or `read-failed` for a live read that rejected (decision 102). */
  readonly code: string;
  readonly message: string;
}

interface FailureGroup {
  readonly language: string;
  readonly code: string;
  readonly firstPath: WorkspacePath;
  readonly firstMessage: string;
  count: number;
}

/**
 * The code tier's failure warnings (decision 100; one text for index() and the watch): one per
 * (language, code) group of `failures` whose key is not yet in `reported`, in the order each group
 * first fails, `code tier: <n> <language> file<s> at the FILE tier only (<code>): <first path>:
 * <first message>` (`file` when n is 1, else `files`; the first path and message are that group's
 * first failure). A group whose code `isParserLoadFailure` accepts ends with `; remedy:
 * <PARSER_REMEDY>` (decision 258.3). Adds each warned group's key to `reported`, so a group is said
 * once per set. The key is opaque to callers: they keep the set, never build one.
 */
export function failureWarnings(
  failures: readonly CodeTierFailure[],
  reported: Set<string>,
): readonly string[] {
  // REAL
  const groups = new Map<string, FailureGroup>();
  for (const failure of failures) {
    const key = JSON.stringify([failure.language, failure.code]);
    if (reported.has(key)) continue;
    const existing = groups.get(key);
    if (existing !== undefined) {
      existing.count += 1;
    } else {
      groups.set(key, {
        language: failure.language,
        code: failure.code,
        firstPath: failure.path,
        firstMessage: failure.message,
        count: 1,
      });
    }
  }
  const out: string[] = [];
  for (const [key, group] of groups) {
    reported.add(key);
    const remedy = isParserLoadFailure(group.code) ? `; remedy: ${PARSER_REMEDY}` : '';
    out.push(
      `code tier: ${String(group.count)} ${group.language} file${group.count === 1 ? '' : 's'} at the FILE tier only (${group.code}): ${group.firstPath}: ${group.firstMessage}${remedy}`,
    );
  }
  return out;
}

export interface CodeTierOptions {
  /** The engine's frozen registry, the one its walker routes with. */
  readonly registry: LanguageRegistry;
  readonly extractor: Extractor;
  /** Called at most once, on the first `run` (decision 100). */
  readonly createParseService: (options: ParseServiceOptions) => ParseService;
  /**
   * The front door's folder holding the native addon, handed to `createParseService` as
   * ParseServiceOptions.runtimeDir (stop-list 192; BMO-154 unit 2). Absent: not passed, so
   * ParseService loads from the package anchor beside `@cpg/parse`.
   */
  readonly runtimeDir?: string;
  /**
   * EngineConfig.tiers (controller decision 256). `cfg: false` adds `tiers: { cfg: false }` to every
   * extract request; `cfg: true` or absent leaves the request without `tiers` (C-EXTRACT: absent is
   * the tier on), exactly as before L2d.
   */
  readonly tiers?: { readonly cfg: boolean };
}

/** One file's code tier. `code` is the ParseError or ExtractOutcome code, or `truncated`/`internal`. */
export type CodeTierResult =
  | { readonly kind: 'extracted'; readonly file: ExtractedFile }
  | { readonly kind: 'failed'; readonly code: string; readonly message: string };

export interface CodeTier {
  /** True iff `language` is one of `extractor.grammars` (decision 96: the code tier runs only there). */
  covers(language: string | null): boolean;
  /**
   * BMO-186 (decisions 347a, 347b): the extraction build's grammar lines, build-stamp's
   * `grammarLines(service, extractor.grammars)` over the code tier's one ParseService, made here
   * (as `run` makes it) when no call has made it yet. A rejection from it passes through.
   */
  grammarLines(): Promise<readonly string[]>;
  /**
   * One walked file of a covered language, from the walker's bytes. Never throws. In order:
   * 1. On the first call only: `createParseService({ registry, runtimeDir })` (`runtimeDir` omitted
   *    when `runtimeDir` is). Every later call reuses that service.
   * 2. `text = decodeSource(bytes)`, then `parse({ key: file.path, text, language: file.language })`.
   *    `ok: false` is `failed` with the ParseError's code and message.
   * 3. `extract({ path: file.path, grammarId: file.language, root: handle.root, revision_id:
   *    file.revision_id, lineCount: lineCountOf(text) })`, plus `tiers: { cfg: false }` only when
   *    `tiers.cfg` is false (CodeTierOptions.tiers), no budget. The handle is
   *    released in a `finally`, before `run` resolves, so no two trees are ever live.
   * 4. `ok` is `extracted` with its file; `truncated` is `failed` `truncated` (its limit in the
   *    message); `failed` is `failed` with its code and message; a throw from parse or extract is
   *    `failed` `internal` with the thrown message.
   */
  run(file: WalkedFile & { readonly language: string }, bytes: Uint8Array): Promise<CodeTierResult>;
  /**
   * REAL (BMO-237, decision 428): the augmentation channel of an AMBIENT declaration file (a source
   * `.d.ts` the walker excludes only by its default exclude), from its bytes alone: `parse` with
   * `language: 'typescript'` through the tier's own ParseService, then the tier's own extractor over
   * the tree (as `run` calls it); the ExtractedFile is discarded and its `augmentation` returned
   * (an `ok` or `truncated` result alike), the handle released in a `finally`. A module `.d.ts` with
   * no block gives `undefined`. A parse or extract failure, or a throw, gives the damaged channel
   * `{ names: [], carries: true, merges: true }` (decision 346, fail safe). Never throws.
   */
  augment(path: WorkspacePath, bytes: Uint8Array): Promise<FileAugmentation | undefined>;
}

export function createCodeTier(options: CodeTierOptions): CodeTier {
  // REAL
  const { registry, extractor, createParseService, runtimeDir } = options;
  const covered = new Set<string>(extractor.grammars);
  const tiers = options.tiers?.cfg === false ? { tiers: { cfg: false } } : {};
  let service: ParseService | undefined;

  function getService(): ParseService {
    if (service === undefined) {
      service = createParseService({
        registry,
        ...(runtimeDir !== undefined ? { runtimeDir } : {}),
      });
    }
    return service;
  }

  return {
    covers(language: string | null): boolean {
      return language !== null && covered.has(language);
    },

    async grammarLines(): Promise<readonly string[]> {
      return grammarLines(getService(), extractor.grammars);
    },

    async run(
      file: WalkedFile & { readonly language: string },
      bytes: Uint8Array,
    ): Promise<CodeTierResult> {
      try {
        const parseService = getService();
        const text = decodeSource(bytes);
        const parsed = await parseService.parse({
          key: file.path,
          text,
          language: file.language,
        });
        if (!parsed.ok) {
          return { kind: 'failed', code: parsed.error.code, message: parsed.error.message };
        }

        let extracted: ExtractOutcome;
        try {
          extracted = extractor.extract({
            path: file.path,
            grammarId: file.language,
            root: parsed.handle.root,
            revision_id: file.revision_id,
            lineCount: lineCountOf(text),
            ...tiers,
          });
        } finally {
          parsed.handle.release();
        }

        if (extracted.kind === 'ok') {
          return { kind: 'extracted', file: extracted.file };
        }
        if (extracted.kind === 'truncated') {
          return {
            kind: 'failed',
            code: 'truncated',
            message: `extraction truncated at ${extracted.truncation.limit} (${String(extracted.truncation.limitValue)})`,
          };
        }
        return { kind: 'failed', code: extracted.error.code, message: extracted.error.message };
      } catch (error) {
        return { kind: 'failed', code: 'internal', message: errorMessage(error) };
      }
    },

    async augment(path: WorkspacePath, bytes: Uint8Array): Promise<FileAugmentation | undefined> {
      const damaged = { names: [], carries: true, merges: true };
      try {
        const text = decodeSource(bytes);
        const parsed = await getService().parse({ key: path, text, language: 'typescript' });
        if (!parsed.ok) return damaged;
        let extracted: ExtractOutcome;
        try {
          extracted = extractor.extract({
            path,
            grammarId: 'typescript',
            root: parsed.handle.root,
            revision_id: createHash('sha256').update(bytes).digest('hex'),
            lineCount: lineCountOf(text),
            ...tiers,
          });
        } finally {
          parsed.handle.release();
        }
        // The ExtractedFile is discarded; only its augmentation channel is kept.
        if (extracted.kind === 'failed') return damaged;
        return extracted.file.augmentation;
      } catch {
        return damaged;
      }
    },
  };
}

/**
 * cpg doctor's parser remedy (decision 199c), and the remedy a load failure's warning and
 * error_reason name (decision 258): reinstall cpg, naming the platforms its native parser ships for
 * (NATIVE_ADDONS' keys, joined with ' and ').
 */
export const PARSER_REMEDY = `reinstall cpg: its native parser ships for ${Object.keys(NATIVE_ADDONS).join(' and ')} only`;

const PARSER_LOAD_FAILURES: ReadonlySet<string> = new Set([
  'runtime-unavailable',
  'grammar-unavailable',
  'grammar-rejected',
  'abi-unreadable',
  'abi-out-of-range',
]);

/**
 * Whether `code` says the parser itself could not load (decision 258.3): exactly
 * runtime-unavailable, grammar-unavailable, grammar-rejected, abi-unreadable and abi-out-of-range.
 * Every other code is false: a per-file ParseErrorCode (no-tree, unsupported-language, disposed), an
 * extractor's code, `truncated`, `internal` and the watch's `read-failed`.
 */
export function isParserLoadFailure(code: string): boolean {
  // REAL
  return PARSER_LOAD_FAILURES.has(code);
}

/**
 * The error_reason of a covered file the code tier did not extract (decision 258): `<code>:
 * <message>`, followed by `; remedy: <PARSER_REMEDY>` when `isParserLoadFailure(code)`.
 */
export function errorReason(code: string, message: string): string {
  // REAL
  const base = `${code}: ${message}`;
  return isParserLoadFailure(code) ? `${base}; remedy: ${PARSER_REMEDY}` : base;
}

/**
 * The error replace-file for a covered file the code tier did not extract (decisions 258, 259;
 * C-STORE INV-26): `{ kind: 'replace-file', file, seq, revision_id, build, nodes: [{ label: 'FILE',
 * key: file, properties: { status: 'error', error_reason } }], edges: [] }`, fresh arrays and objects
 * on every call; `build` as given (BMO-186, C-STORE INV-30). The store removes the file's code and
 * the FILE's other code-owned properties.
 */
export function errorFileOp(
  file: WorkspacePath,
  revision_id: string,
  seq: number,
  error_reason: string,
  build: string,
): ReplaceFileOp {
  // REAL
  return {
    kind: 'replace-file',
    file,
    seq,
    revision_id,
    build,
    nodes: [{ label: 'FILE', key: file, properties: { status: 'error', error_reason } }],
    edges: [],
  };
}
