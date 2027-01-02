// What the stages of one index run share. IndexDeps is what createEngine gives every stage, the same
// for each run; IndexContext is one run's request and what the stages gather, made by `startIndex`.
// A stage's own result is a value the next stages take. The rules the stages follow are those of
// `runIndexWith`'s doc comment (`../engine`).

import type { ExtractedFile } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { ProcessHost, Resolver } from '@cpg/resolve';
import type { MemoryStore } from '@cpg/sink';
import type { FileState, WriteOp, WriteReceipt } from '@cpg/store';
import type { CheckerLocation, TyAsk, TyLinkOptions, WarmResolver } from '../checker';
import type { CodeTier, CodeTierResult } from '../code-tier';
import type { EngineSession, IndexProgress, IndexRequest, StoreTarget } from '../port';
import type { LocatePython, PythonValidator } from '../python-validity';
import type { ResolvePassOutcome, ResolverOptions } from '../resolve-pass';
import type { RowLimit } from '../row-limit';
import type { CheckerRecord } from '../verify';
import type { AskGit } from '../walker/tracked';
import { textsFor, type WalkedTexts } from './texts';
import type { WalkedFile } from '../walker/walker';

/** One index run's TypeScript checker: its link, or why there is none. */
export type TsPass =
  | { readonly kind: 'started'; readonly link: WarmResolver }
  | Extract<CheckerLocation, { readonly kind: 'unavailable' }>;

/** What the FalkorDB of the open write session holds, a failed read classified as a store failure. */
interface StoredGraph {
  readonly fileStates: () => Promise<readonly FileState[]>;
  readonly directories: () => Promise<readonly string[]>;
}

/** What createEngine gives each stage. */
export interface IndexDeps {
  readonly memory: Pick<MemoryStore, 'nextWriteSeq' | 'readAll'>;
  /** The registry's language for a path. */
  readonly languageOf: (path: string) => string | undefined;
  readonly codeTier: CodeTier;
  /** What one file may have in the store the run writes. */
  readonly rowLimit: RowLimit;
  readonly askGit: AskGit;
  /** EngineDeps.locatePython: absent, no file is judged. */
  readonly locatePython: LocatePython | undefined;
  /** The caller disposes the validator. */
  readonly createValidator: (locate: LocatePython) => PythonValidator;
  readonly createLinks: (options: ResolverOptions) => readonly Resolver[];
  readonly processHost: ProcessHost;
  readonly locateTy: (ask: TyAsk) => CheckerLocation | Promise<CheckerLocation>;
  readonly createTy: (options: TyLinkOptions) => Resolver;
  readonly outsideOfTy: (root: string) => Promise<readonly string[]>;
  /** Forgets both checkers' records of the last run, and the files a watch resolved without them. */
  readonly resetCheckers: () => void;
  readonly recordChecker: (checker: 'python' | 'typescript', record: CheckerRecord) => void;
  /** The extraction build; a rejection is an EngineError. */
  readonly runExtractBuild: () => Promise<string>;
  /** Every sink in order, one after another; resolves with the memory store's receipt. */
  readonly writeAll: (op: WriteOp) => Promise<WriteReceipt>;
  /** Asked once per run with a session; undefined when the session opened no FalkorDB. */
  readonly storedGraph: () => StoredGraph | undefined;
  /** `lastCodeSeq` undefined: the run wrote no code, so the last record's seq stands (none: -1). */
  readonly recordPass: (outcome: ResolvePassOutcome, lastCodeSeq: number | undefined) => void;
  /** The FalkorDB endpoint the session dialled; null when it dialled none. */
  readonly targetOf: (session: EngineSession) => StoreTarget | null;
  /** The ids of the sinks a write session writes, in write order. */
  readonly writtenIds: () => readonly string[];
}

export interface CodeTierEntry {
  readonly file: WalkedFile & { readonly language: string };
  readonly result: CodeTierResult;
}

/** One run's request and what its stages gather. */
export interface IndexContext {
  readonly req: IndexRequest;
  readonly onProgress: (progress: IndexProgress) => void;
  readonly signal: AbortSignal;
  /** `performance.now()` when the run began. */
  readonly start: number;
  /** The report's warnings, in the order the stages say them. */
  readonly warnings: string[];
  /** Each covered file's code tier result, in walk order; the row limit stage and the judging replace some. */
  readonly codeResults: CodeTierEntry[];
  readonly configTexts: Map<WorkspacePath, string | undefined>;
  readonly pyprojectTexts: Map<WorkspacePath, string | undefined>;
  /** The bytes of each extracted Python file, held only to be judged (PV1a). */
  readonly pythonBytes: Map<WorkspacePath, Uint8Array>;
  /** What the run's checkers read, if it has any. */
  readonly texts: WalkedTexts | undefined;
}

export function startIndex(
  req: IndexRequest,
  onProgress: (progress: IndexProgress) => void,
  signal: AbortSignal,
): IndexContext {
  return {
    req,
    onProgress,
    signal,
    start: performance.now(),
    warnings: [],
    codeResults: [],
    configTexts: new Map(),
    pyprojectTexts: new Map(),
    pythonBytes: new Map(),
    texts: textsFor(req.config),
  };
}

/** The extracted files of `codeResults`, in its order. */
export function extractedOf(codeResults: readonly CodeTierEntry[]): ExtractedFile[] {
  const extractedFiles: ExtractedFile[] = [];
  for (const entry of codeResults) {
    if (entry.result.kind === 'extracted') {
      extractedFiles.push(entry.result.file);
    }
  }
  return extractedFiles;
}
