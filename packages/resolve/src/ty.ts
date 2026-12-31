// SEAT (loop 15 decisions 676 to 699, sprint 15A): the ty link. It starts no server and answers nothing.
import type {
  RefSite,
  ResolveBatch,
  Resolver,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';
import type { LspLinkOptions, OutsideKind } from './lsp/link';
import { unresolved } from './resolution';
import type { TySearch } from './ty-search';

/** The release every rule here was read off; another one runs, and the user is told (loop 15 decision 677). */
export const TY_VERSION = '1.5.0';

export interface TyOptions extends LspLinkOptions {
  /** Where ty searches beside its own folders, absolute, and what it would misread there (`tySearch`). */
  readonly search: TySearch;
  /** Each thing the user must hear of, once: a refused server or setting, another version. */
  readonly onWarning: (message: string) => void;
}

/** SEAT: names no place. */
export function tyOutside(_uri: string): OutsideKind | undefined {
  return undefined;
}

/** SEAT: every site is `backend-unavailable`. */
export class TyResolver implements Resolver {
  readonly id = 'ty';
  readonly precision = 'checker';
  readonly capabilities = {
    extensions: ['.py', '.pyi'],
    kinds: ['call', 'import', 'base', 'reference', 'type'],
    host: 'headless',
    maxConcurrentFiles: 1,
  } as const;

  constructor(private readonly options: TyOptions) {}

  async open(_workspace: ResolverWorkspace): Promise<void> {}
  async fileChanged(): Promise<void> {}
  async resolve(filePath: ResolveBatch['diagnostics']['filePath'], refs: readonly RefSite[]) {
    return {
      resolutions: refs.map((ref) => unresolved(ref, this.id, 'backend-unavailable')),
      diagnostics: {
        resolverId: this.id,
        filePath,
        siteCount: refs.length,
        backend: 'stopped',
        degraded: this.options.command.length === 0,
        elapsedMs: 0,
        timedOutSites: 0,
      },
    } as const;
  }
  status(): ResolverStatus {
    return { resolverId: this.id, state: 'stopped', restarts: 0 };
  }
  async close(): Promise<void> {}
}
