// REAL (U9.1.2, controller decision 546): C-RESOLVE's TypeScript checker link, a TypeScript
// LanguageService behind a Language Server Protocol subset over stdio (the server is the composition
// root's: packages/engine/src/ts-checker-server.ts). It fills what ts-path leaves open.
import type { WorkspacePath } from '@cpg/model';
import type {
  RefSite,
  Resolution,
  ResolutionReason,
  ResolverCapabilities,
  ResolverWorkspace,
} from './contract';
import { fileURLToPath } from 'node:url';
import { LspCheckerLink, type LspLinkOptions, type OutsideKind } from './lsp/link';
import { oneTarget } from './resolution';

/**
 * Owner request 2026-12-22: what a `file:` location outside the workspace is, by its path: one of
 * TypeScript's own `lib.*.d.ts` files (`node_modules/typescript/lib/`) `builtin`; anything else under
 * a `node_modules/` directory `library`. Anything else, and a URI that is not a file's, is not named.
 */
export function tsOutside(uri: string): OutsideKind | undefined {
  if (!uri.startsWith('file:')) return undefined;
  let path: string;
  try {
    path = fileURLToPath(uri);
  } catch {
    return undefined;
  }
  if (/\/node_modules\/typescript\/lib\/lib\.[^/]*\.d\.ts$/.test(path)) return 'builtin';
  if (path.includes('/node_modules/')) return 'library';
  return undefined;
}

/** The workspace as the index read it (loop 15 decision 770): what the server answers from, not the disk. */
export interface IndexedFiles {
  /** Each directory the walk listed, `.` the root: its names, `name/` for what is no regular file. */
  readonly directories: Readonly<Record<string, readonly string[]>>;
  /** The path of each file the walk read; `readText` gives its text. */
  readonly paths: readonly WorkspacePath[];
}

/** The server's argv and the injected I/O; the server is not a dependency of @cpg/resolve. */
export interface TsCheckerOptions extends LspLinkOptions {
  /** Asked at `open`, once the walk is done; absent, the server reads the disk. */
  readonly indexed?: () => IndexedFiles;
}

const TS_FILE = /\.(?:ts|tsx|mts|cts)$/;
const DECLARATION_FILE = /\.d\.(?:ts|mts|cts)$/;
/** What a TypeScript program may read: its own files, JavaScript, and every configuration. */
const PROGRAM_FILE = /\.(?:[mc]?[jt]s|[jt]sx|json)$/;

/**
 * id `ts-checker`, precision `checker`; capabilities: extensions `['.ts', '.tsx', '.mts', '.cts']`,
 * kinds `['call']`, host `headless`, maxConcurrentFiles 1. Everything
 * LspCheckerLink (lsp/link.ts) does, with these hooks:
 *
 * - reads: a path ending `.ts`, `.tsx`, `.mts` or `.cts` that is not a declaration file (`.d.ts`,
 *   `.d.mts`, `.d.cts`). Any other file's sites are all `unsupported-language`, never asked.
 * - before: a site of any other kind is `no-resolver`, never asked (INV-14 by kind): ts-path owns
 *   `import` and `base`, and a `receiver` or `receiver-type` answer writes no edge until its edge type is
 *   admitted (U8.1.2), so asking it is cost alone (decision 544).
 * - asksCold: true. A file its project does not hold makes the server build a program on the first ask.
 * - settle: an `ambiguous` answer with no `candidates` (every kept location mapped to one fqn: an
 *   overload set's signatures, a merged declaration) is that fqn's `resolved` answer: same target and
 *   definition, confidence 1, no reason. Every other answer is kept as placed.
 * - open: with `indexed`, the server is told what files there are (`cpg/files`) and given the text of each
 *   that a program may read, before the first question and again at each restart (loop 15 decision 770).
 * - close: first `onWarning` of the sites the server left unanswered, if there are any.
 */
export class TsCheckerResolver extends LspCheckerLink {
  readonly id = 'ts-checker';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
    kinds: ['call'],
    host: 'headless',
    maxConcurrentFiles: 1,
  };

  protected override readonly asksCold = true;

  constructor(private readonly ts: TsCheckerOptions) {
    super(ts);
  }

  override async open(workspace: ResolverWorkspace): Promise<void> {
    await super.open(workspace);
    if (this.ts.indexed === undefined) return;
    const { directories, paths } = this.ts.indexed();
    this.tell('cpg/files', { directories });
    const files = paths.filter((filePath) => PROGRAM_FILE.test(filePath));
    const texts = await Promise.all(files.map((filePath) => this.textAt(filePath)));
    for (const [i, filePath] of files.entries()) {
      const text = texts[i];
      if (text !== undefined) this.give(filePath, text);
    }
  }

  /** Says once what the server left unanswered, then ends it. */
  override async close(): Promise<void> {
    this.sayLost('typescript', 'ts-path');
    await super.close();
  }

  protected override outside(uri: string): OutsideKind | undefined {
    return tsOutside(uri);
  }

  protected reads(filePath: WorkspacePath): boolean {
    return TS_FILE.test(filePath) && !DECLARATION_FILE.test(filePath);
  }

  protected override before(ref: RefSite): ResolutionReason | undefined {
    return ref.kind === 'call' ? undefined : 'no-resolver';
  }

  protected override settle(_ref: RefSite, answer: Resolution): Resolution {
    return oneTarget(answer);
  }
}
