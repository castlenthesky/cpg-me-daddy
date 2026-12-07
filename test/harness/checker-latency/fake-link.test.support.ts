// BMO-161: a recording fake link for the harness's tests. Never a measured link.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  unresolved,
  type DefinitionLookup,
  type RefSite,
  type Resolution,
  type ResolveBatch,
  type Resolver,
  type ResolverWorkspace,
} from '@cpg/resolve';

export function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

export interface FakeLink extends Resolver {
  /** Every call, as `<method> <args>`, in order. */
  readonly calls: string[];
  /** The workspace of each open, in order. */
  readonly opened: ResolverWorkspace[];
}

/** answer(ref) per site; timedOut per file; reject: resolve() rejects for that file. */
export function fakeLink(
  o: {
    readonly answer?: (ref: RefSite) => Resolution | undefined;
    readonly timedOut?: Readonly<Record<string, number>>;
    readonly reject?: string;
  } = {},
): FakeLink {
  const calls: string[] = [];
  const opened: ResolverWorkspace[] = [];
  return {
    id: 'fake-checker',
    precision: 'checker',
    capabilities: {
      extensions: ['.py'],
      kinds: ['call', 'import', 'base'],
      host: 'headless',
      maxConcurrentFiles: 1,
    },
    calls,
    opened,
    async open(workspace) {
      calls.push(`open ${workspace.rootPath}`);
      opened.push(workspace);
    },
    async fileChanged(filePath, text) {
      calls.push(`fileChanged ${filePath} ${text === null ? 'null' : JSON.stringify(text)}`);
    },
    async resolve(filePath, refs): Promise<ResolveBatch> {
      calls.push(`resolve ${filePath} ${String(refs.length)}`);
      if (o.reject === filePath) throw new Error(`rejected ${filePath}`);
      return {
        resolutions: refs.map(
          (r) => o.answer?.(r) ?? unresolved(r, 'fake-checker', 'no-definition'),
        ),
        diagnostics: {
          resolverId: 'fake-checker',
          filePath,
          siteCount: refs.length,
          backend: 'ready',
          degraded: false,
          elapsedMs: 0,
          timedOutSites: o.timedOut?.[filePath] ?? 0,
        },
      };
    },
    status: () => ({ resolverId: 'fake-checker', state: 'ready', restarts: 0 }),
    async close() {
      calls.push('close');
    },
  };
}

/** A call site of `file`, the n-th. */
export function site(file: string, n: number): RefSite {
  return {
    id: `file:${file}:CALL:$root:${String(n)}`,
    nodeId: `file:${file}:CALL:$root:${String(n)}`,
    filePath: wp(file),
    kind: 'call',
    scope: '$root',
    position: { row: n, column: 0 },
    nameParts: [`f${String(n)}`],
  };
}

/** A lookup whose every member answers from `tag`, so a test can tell two lookups apart. */
export function taggedLookup(tag: string, withOptional = true): DefinitionLookup {
  const base: DefinitionLookup = {
    symbolAt: (p, row, column) => `${tag}:at:${p}:${String(row)}:${String(column)}`,
    symbolNamed: (p, name) => `${tag}:named:${p}:${name}`,
    hasSymbol: (fqn) => fqn.startsWith(tag),
    isIndexed: (p) => p === `${tag}.py`,
    importBindings: (p) => [{ module: `${tag}.mod`, relativeDepth: 0, local: `${tag}:${p}` }],
    dunderAll: () => [tag],
  };
  return withOptional
    ? {
        ...base,
        moduleExports: () => ({ entries: [{ name: tag, local: tag }], complete: true }),
        definerExported: () => tag === 'one',
        symbolsNamed: (p, name) => [`${tag}:all:${p}:${name}`],
        fallbackNamed: (p, name) => `${tag}:fb:${p}:${name}`,
      }
    : base;
}
