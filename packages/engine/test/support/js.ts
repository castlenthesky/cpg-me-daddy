// What an index, or a watch over edits, says of the calls and imports of a small JavaScript workspace.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type GraphEdge, type GraphNode, readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import type { createEngine } from '../../src/engine';
import type { StoreTarget, WatchEvent } from '../../src/port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

/** The text of each file, by its path in the workspace. */
export type Files = Readonly<Record<string, string>>;
export interface Graph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

const roots: string[] = [];
const watches: { readonly stop: AbortController; readonly done: Promise<void> }[] = [];

/** Stops every watch and removes every workspace made here. */
export async function removeRoots(): Promise<void> {
  for (const { stop } of watches) stop.abort();
  await Promise.all(watches.splice(0).map(({ done }) => done));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

async function put(root: string, files: Files): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      const at = join(root, path);
      await mkdir(dirname(at), { recursive: true });
      await writeFile(at, text);
    }),
  );
}

async function workspaceOf(files: Files): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-js-'));
  roots.push(root);
  await put(root, files);
  return root;
}

/** `` `tool.js`/Tool#make(). `` as `tool.js/Tool#make`. */
const shown = (fqn: string): string => fqn.replaceAll('`', '').replace(/(?:\(\))?[.#/]$/, '');

interface Row {
  readonly at: readonly [number, number];
  readonly text: string;
}

const inOrder = (rows: readonly Row[]): readonly string[] =>
  rows
    .toSorted((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1])
    .map(({ at, text }) => `${String(at[0] + 1)} ${text}`);

/** Each node of `type` in `file`, with its place. */
function placed(
  { nodes }: Graph,
  file: string,
  type: string,
): readonly (Pick<Row, 'at'> & { node: GraphNode })[] {
  return nodes.flatMap((node) => {
    const loc = readNodeLocation(node);
    if (node.type !== type || loc.state !== 'present' || loc.value.filePath !== file) return [];
    return [{ node, at: [loc.value.range.startRow, loc.value.range.startColumn] as const }];
  });
}

/**
 * `<line> <callee> -> <functions>` of each call in `file`, by place, the outer of two that start together first;
 * ` ~` after a function the link is not certain of; `? <reason>` for none.
 */
export function callRows(graph: Graph, file: string): readonly string[] {
  return inOrder(
    placed(graph, file, 'CALL').map(({ node: { id, data }, at }) => {
      const runs = graph.edges
        .filter(({ type, source }) => type === 'CALLS' && source === id)
        .map(
          ({ target, data: link }) => shown(target) + (link?.['status'] === 'resolved' ? '' : ' ~'),
        )
        .toSorted();
      const reason = `? ${String(data?.['resolution_reason'] ?? data?.['resolution_status'])}`;
      return { at, text: `${String(data?.['callee_name'])} -> ${runs.join(' | ') || reason}` };
    }),
  );
}

/** `<line> <module>[ late] -> <file>` of each import in `file`, by place; `? <reason>` where no file is known. */
export function importRows(graph: Graph, file: string): readonly string[] {
  return inOrder(
    placed(graph, file, 'IMPORT').map(({ node: { id, data }, at }) => {
      const files = graph.edges
        .filter(({ type, source }) => (type === 'LOADS' || type === 'IMPORTS') && source === id)
        .map(({ target }) => shown(target).replace(/(\.[cm]?[jt]sx?).*$/, '$1'));
      const reasons = [data?.['resolution_reason']].flat().filter((reason) => reason !== '');
      const to = [...new Set(files)].join(' | ') || `? ${reasons.join(',')}`;
      const late = data?.['is_deferred'] === true ? ' late' : '';
      return { at, text: `${String(data?.['source_text'])}${late} -> ${to}` };
    }),
  );
}

async function until(isDone: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!isDone()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const CAPABILITIES = {
  id: 'fake',
  directoryEvents: 'all',
  moveEvents: 'none',
  reportsErrors: true,
  reportsOverflow: true,
  honoursIgnore: 'none',
  pathCase: 'sensitive',
} as const;

export interface Watching {
  /** Writes `path`, and waits until the watch has read it. */
  write(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** `callRows` of the watched graph; throws when a fresh index of the same files says otherwise. */
  calls(file: string): Promise<readonly string[]>;
  /** `importRows`, by the same rule. */
  imports(file: string): Promise<readonly string[]>;
}

/** What a test asks of an engine that `create` makes; `createEngine` is the test file's to call. */
export function jsWorkspaces(create: typeof createEngine) {
  async function indexOf(root: string): Promise<Graph> {
    const memory = createMemoryStore();
    const engine = create({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const { warnings } = await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    if (warnings.length > 0) throw new Error(warnings.join('\n'));
    return memory.readAll();
  }

  const graphOf = async (files: Files): Promise<Graph> => indexOf(await workspaceOf(files));
  const callsIn = async (files: Files, file: string): Promise<readonly string[]> =>
    callRows(await graphOf(files), file);

  const importsIn = async (files: Files, file: string): Promise<readonly string[]> =>
    importRows(await graphOf(files), file);

  /** A watch over `files`, its file events given by hand. */
  async function watching(files: Files): Promise<Watching> {
    const root = await workspaceOf(files);
    let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
    const watchBackend: WatchBackend = {
      capabilities: CAPABILITIES,
      subscribe: async (_root, events) => {
        onEvents = events;
        return { capabilities: CAPABILITIES, close: async () => {} };
      },
    };
    const memory = createMemoryStore();
    const engine = create(
      { version: '0', consumers: HEADLESS },
      { memoryStore: memory, watchBackend },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const seen: WatchEvent[] = [];
    const stop = new AbortController();
    const done = engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 }, session },
      (event) => seen.push(event),
      stop.signal,
    );
    watches.push({ stop, done });
    await until(() => seen.some(({ kind }) => kind === 'ready'), 'ready');
    const fire = async (kind: RawWatchEvent['kind'], path: string): Promise<void> => {
      const before = seen.length;
      onEvents?.([{ kind, path: join(root, path), entry: 'file', observedAt: Date.now() }]);
      await until(
        () => seen.slice(before).some((e) => e.kind === 'batch' && e.cause !== 'cascade'),
        `the batch of ${path}`,
      );
    };
    const agreed = async (
      rows: (graph: Graph, file: string) => readonly string[],
      file: string,
    ): Promise<readonly string[]> => {
      const fresh = rows(await indexOf(root), file);
      const read = async (): Promise<readonly string[]> => rows(await memory.readAll(), file);
      let now = await read();
      // The batch has landed; what it changes in other files follows it.
      const deadline = Date.now() + 10_000;
      while (now.join('\n') !== fresh.join('\n')) {
        if (Date.now() > deadline) {
          throw new Error(`the watch says ${now.join('; ')}\na fresh index ${fresh.join('; ')}`);
        }
        // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
        await new Promise((resolve) => setTimeout(resolve, 5));
        // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
        now = await read();
      }
      return now;
    };
    const written = new Set(Object.keys(files));
    return {
      write: async (path, text) => {
        await put(root, { [path]: text });
        const kind = written.has(path) ? 'changed' : 'created';
        written.add(path);
        await fire(kind, path);
      },
      remove: async (path) => {
        await rm(join(root, path));
        written.delete(path);
        await fire('deleted', path);
      },
      calls: (file) => agreed(callRows, file),
      imports: (file) => agreed(importRows, file),
    };
  }
  return { graphOf, callsIn, importsIn, watching };
}
