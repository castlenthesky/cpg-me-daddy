// A file of more rows than FalkorDB takes in one statement (issue 113; `store.falkor.max_rows_per_file`).
// A file's replacement is one statement, whole or not at all (C-STORE INV-3, INV-4), so the engine finds such
// a file before any sink is written: every sink then holds the same graph, and the rest of it is indexed.
//
// - Over the limit without one edge of the resolve pass: it is a file the code tier could not write
//   (decisions 258, 259; C-STORE INV-26), an error FILE with no code, and the pass does not see it, so what
//   names it resolves as beside any error FILE.
// - Over the limit only with the pass's edges: it failed alone (loop 13 decision 562). Other files' edges into
//   it are already made, so its code is written, without its links, and its FILE is stale with the reason.

import type { ExtractedFile } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import { toWriteOp } from '@cpg/store';
import {
  attachSourceFile,
  errorFileOp,
  errorReason,
  type CodeTierResult,
  type ReplaceFileOp,
} from './code-tier';
import { rebuildReplaceFile, sliceMismatch, type FileSlice, type HeldFile } from './held-files';
import { attachPackageImports, type PackageScope } from './package-imports';
import type { AppliedAnswers } from './resolve-pass';

/** The CodeTierResult code of a file over the limit. */
const TOO_MANY_ROWS = 'too-many-rows';

export interface RowLimit {
  /** Why `file` cannot be written whatever the pass says of it, as a code tier failure; else undefined. */
  failureOf(
    file: ExtractedFile,
    scope: PackageScope,
  ): Extract<CodeTierResult, { readonly kind: 'failed' }> | undefined;
  /**
   * ResolvePassOptions.refuses: why a file cannot be written with what the pass answered of it. `scopeOf` is
   * asked for a file that may be over the limit, and for no other.
   */
  refuses(scopeOf: () => PackageScope): (answers: AppliedAnswers) => Promise<string | undefined>;
  /** A manifest's op; over the limit, the error replace-file in its place and the warning that says so. */
  fitManifest(op: ReplaceFileOp): { readonly op: ReplaceFileOp; readonly warning?: string };
}

/** What INV-4 counts. */
const rowsOf = ({ nodes, edges }: ReplaceFileOp): number => nodes.length + edges.length;

/** The rows of a file's replace-file, `op` its toWriteOp. */
const wholeRowsOf = (op: ReplaceFileOp, scope: PackageScope): number =>
  rowsOf(attachPackageImports(attachSourceFile(op).op, scope));

/**
 * At least a file's rows, without building them: beside what it has, FILE, SOURCE_FILE, and a PACKAGE and an
 * IMPORTS_PACKAGE for each module an import names (an IMPORT names one, or has a ref site for each).
 */
const boundOf = (
  { refSites, symbols }: Pick<HeldFile, 'refSites' | 'symbols'>,
  nodes: number,
  edges: number,
): number => nodes + symbols.length + edges + 2 + 2 * (nodes + refSites.length);

function answersBound(answers: AppliedAnswers): number {
  if (answers.kind === 'extracted') {
    const { file, resolved } = answers.resolved;
    return boundOf(file, file.nodes.length, file.edges.length + resolved.length);
  }
  const { held, parts } = answers;
  return boundOf(
    held,
    held.nodeCount + parts.carried.length,
    held.edgeCount + parts.resolved.length,
  );
}

const NO_LIMIT: RowLimit = {
  failureOf: () => undefined,
  refuses: () => () => Promise.resolve(undefined),
  fitManifest: (op) => ({ op }),
};

/**
 * The limit of `maxRows` rows a file; undefined (no FalkorDB takes the writes) is none. `readFile` is the
 * built-in store's, for the slice of a held file, which a pass does not extract.
 */
export function createRowLimit(
  maxRows: number | undefined,
  readFile: (path: WorkspacePath) => Promise<FileSlice>,
): RowLimit {
  if (maxRows === undefined) return NO_LIMIT;
  const over = (rows: number): string =>
    `${String(rows)} rows, and FalkorDB takes at most ${String(maxRows)} for one file ` +
    '(store.falkor.max_rows_per_file in cpg.config.yaml)';

  /** The toWriteOp of what the pass answered; undefined when the store holds another text of a held file. */
  async function opOf(answers: AppliedAnswers): Promise<ReplaceFileOp | undefined> {
    if (answers.kind === 'extracted') {
      return toWriteOp(answers.resolved.file, answers.resolved.resolved, 0, '');
    }
    const { held, parts } = answers;
    const slice = await readFile(held.path);
    // Its rewrite finds the mismatch too, says it and writes nothing.
    if (sliceMismatch(held, slice) !== undefined) return undefined;
    return rebuildReplaceFile(held, slice, parts, 0, '');
  }

  return {
    failureOf(file, scope) {
      if (boundOf(file, file.nodes.length, file.edges.length) <= maxRows) return undefined;
      const rows = wholeRowsOf(toWriteOp(file, [], 0, ''), scope);
      if (rows <= maxRows) return undefined;
      return { kind: 'failed', code: TOO_MANY_ROWS, message: over(rows) };
    },
    refuses: (scopeOf) => async (answers) => {
      if (answersBound(answers) <= maxRows) return undefined;
      const op = await opOf(answers);
      if (op === undefined) return undefined;
      const rows = wholeRowsOf(op, scopeOf());
      return rows > maxRows ? `with its links the file has ${over(rows)}` : undefined;
    },
    fitManifest(op) {
      const rows = rowsOf(op);
      if (rows <= maxRows) return { op };
      const reason = errorReason(TOO_MANY_ROWS, over(rows));
      return {
        op: errorFileOp(op.file, op.revision_id, op.seq, reason, op.build),
        warning: `manifest at the FILE tier only: ${op.file}: ${reason}`,
      };
    },
  };
}
