// REAL (BMO-161 RED, controller decision 323): the EMULATED SESSION SERVER of configurations G and
// B+G. One checker link (the real BasedpyrightResolver in a run) lives for the whole watch session
// instead of one per pass. This is the harness's stand-in for 91b, never a product: it leaves out a
// server's start and restart inside a session, a crash, and what a long session does to its memory.
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionLookup, Resolver } from '@cpg/resolve';

export interface SessionChecker {
  /** The link every pass's chain holds. */
  readonly link: Resolver;
  /** How many times `link.open` was called (one per pass). */
  readonly opens: number;
  /** Closes the inner link once, if it was ever opened; a second call does nothing. */
  dispose(): Promise<void>;
}

/**
 * `inner` kept open across passes:
 * - `link.id`, `precision`, `capabilities`: inner's. `link.status()`: inner's. `link.close()`:
 *   resolves and does nothing (dispose closes).
 * - `link.open(ws)`: makes `ws.definitions` the current lookup. The first call opens inner with
 *   `{ rootPath: ws.rootPath, definitions: L }`, L a lookup whose every member (the optional ones
 *   too) answers what the current lookup's member answers at call time (undefined for an optional
 *   member the current lookup lacks). A later call never opens inner again: it reads every path in
 *   the `sent` record (below), in the order first recorded; for each that reads null it awaits
 *   `inner.fileChanged(path, null)` and forgets it.
 * - `link.resolve(file, refs, ctx)`: reads the file. When the text is not null: if `sent` holds the
 *   file with other text, awaits `inner.fileChanged(file, text)`; then records the text (a file
 *   resolved for the first time is not sent: the server reads it itself). Returns inner's batch.
 * - `link.fileChanged(file, text)`: passes it to inner; then records the text, or forgets the file
 *   when it is null.
 */
export function sessionChecker(
  inner: Resolver,
  readText: (file: WorkspacePath) => Promise<string | null>,
): SessionChecker {
  let current: DefinitionLookup | undefined;
  let opened = false;
  let closed = false;
  let opens = 0;
  const sent = new Map<WorkspacePath, string>();
  const lookup = (): DefinitionLookup => {
    if (current === undefined) throw new Error('sessionChecker: lookup used before open');
    return current;
  };
  const forwarding: DefinitionLookup = {
    symbolAt: (f, row, col) => lookup().symbolAt(f, row, col),
    symbolNamed: (f, name) => lookup().symbolNamed(f, name),
    hasSymbol: (fqn) => lookup().hasSymbol(fqn),
    isIndexed: (f) => lookup().isIndexed(f),
    importBindings: (f) => lookup().importBindings(f),
    dunderAll: (f) => lookup().dunderAll(f),
    moduleExports: (f) => lookup().moduleExports?.(f),
    definerExported: (f, name) => lookup().definerExported?.(f, name),
    // An absent optional member answers undefined, which the member's own type cannot say.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    symbolsNamed: (f, name) => lookup().symbolsNamed?.(f, name) as readonly string[],
    fallbackNamed: (f, name) => lookup().fallbackNamed?.(f, name),
  };
  const link: Resolver = {
    id: inner.id,
    precision: inner.precision,
    capabilities: inner.capabilities,
    status: () => inner.status(),
    close: () => Promise.resolve(),
    async open(ws) {
      current = ws.definitions;
      opens += 1;
      if (!opened) {
        opened = true;
        await inner.open({ rootPath: ws.rootPath, definitions: forwarding });
        return;
      }
      for (const path of sent.keys()) {
        if ((await readText(path)) === null) {
          await inner.fileChanged(path, null);
          sent.delete(path);
        }
      }
    },
    async resolve(file, refs, ctx) {
      const text = await readText(file);
      if (text !== null) {
        const before = sent.get(file);
        if (before !== undefined && before !== text) await inner.fileChanged(file, text);
        sent.delete(file);
        sent.set(file, text);
      }
      return inner.resolve(file, refs, ctx);
    },
    async fileChanged(file, text) {
      await inner.fileChanged(file, text);
      sent.delete(file);
      if (text !== null) sent.set(file, text);
    },
  };
  return {
    link,
    get opens() {
      return opens;
    },
    async dispose() {
      if (closed || !opened) return;
      closed = true;
      await inner.close();
    },
  };
}
