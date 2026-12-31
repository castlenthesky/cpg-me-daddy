// REAL (U6c.3a and U6c.3c, BMO-58; controller decisions 141 and 159): basedpyright over stdio, out
// of band, driven by @cpg/resolve's createLspConnection, and its build's --version. Processes are
// spawned through a ProcessHost, never here.
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SourceRange, WorkspacePath } from '@cpg/model';
import {
  createLspConnection,
  type LspConnection,
  type ProcessHost,
  type RpcOutcome,
} from '@cpg/resolve';
import type { HarnessSite, RawLocation } from './compare';

/** The version decision 141 pins; the report shows it beside the one the server names. */
export const PINNED_BASEDPYRIGHT = '1.40.2';
export const ORACLE_BINARY = 'basedpyright-langserver';

type TimedOutcome = RpcOutcome | { readonly ok: false; readonly code: 'timeout' };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseServerInfo(result: unknown): string {
  if (!isRecord(result)) return 'unknown';
  const info = result['serverInfo'];
  if (!isRecord(info)) return 'unknown';
  const name = typeof info['name'] === 'string' && info['name'] !== '' ? info['name'] : undefined;
  if (name === undefined) return 'unknown';
  const version =
    typeof info['version'] === 'string' && info['version'] !== '' ? info['version'] : undefined;
  return version === undefined ? name : `${name} ${version}`;
}

function parsePosition(v: unknown): { readonly row: number; readonly column: number } | undefined {
  if (!isRecord(v)) return undefined;
  const { line, character } = v;
  if (typeof line !== 'number' || typeof character !== 'number') return undefined;
  return { row: line, column: character };
}

function parseLspRange(v: unknown): SourceRange | undefined {
  if (!isRecord(v)) return undefined;
  const start = parsePosition(v['start']);
  const end = parsePosition(v['end']);
  if (start === undefined || end === undefined) return undefined;
  return {
    startRow: start.row,
    startColumn: start.column,
    endRow: end.row,
    endColumn: end.column,
  };
}

function parseRawLocation(v: unknown): RawLocation | undefined {
  if (!isRecord(v)) return undefined;
  if (typeof v['targetUri'] === 'string') {
    const range = parseLspRange(v['targetSelectionRange']) ?? parseLspRange(v['targetRange']);
    return range === undefined ? undefined : { uri: v['targetUri'], range };
  }
  if (typeof v['uri'] === 'string') {
    const range = parseLspRange(v['range']);
    return range === undefined ? undefined : { uri: v['uri'], range };
  }
  return undefined;
}

function parseLocations(result: unknown): readonly RawLocation[] {
  if (result === null || result === undefined) return [];
  const items = Array.isArray(result) ? result : [result];
  const out: RawLocation[] = [];
  for (const item of items) {
    const loc = parseRawLocation(item);
    if (loc !== undefined) out.push(loc);
  }
  return out;
}

function withTimeout(promise: Promise<RpcOutcome>, timeoutMs: number): Promise<TimedOutcome> {
  return new Promise<TimedOutcome>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, code: 'timeout' });
    }, timeoutMs);
    void promise.then((outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    });
  });
}

async function startServer(
  options: OracleOptions,
): Promise<{ readonly conn: LspConnection; readonly server: string }> {
  const child = options.host.spawn(options.command, ['--stdio']);
  const conn = createLspConnection(child);
  const rootUri = pathToFileURL(options.root).href;
  const init = await conn.request('initialize', {
    processId: null,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: 'harness' }],
    capabilities: {
      textDocument: {
        definition: { linkSupport: true },
        typeDefinition: { linkSupport: true },
      },
    },
  });
  if (!init.ok) {
    conn.close();
    throw new Error(`oracle initialize failed: ${init.message}`);
  }
  const server = parseServerInfo(init.result);
  try {
    conn.notify('initialized', {});
    for (const file of options.files) {
      const abs = join(options.root, file);
      conn.notify('textDocument/didOpen', {
        textDocument: {
          uri: pathToFileURL(abs).href,
          languageId: 'python',
          version: 1,
          text: options.readText(abs),
        },
      });
    }
  } catch (error: unknown) {
    conn.close();
    throw error;
  }
  return { conn, server };
}

/**
 * Decision 141. With `env.CPG_BASEDPYRIGHT` set (non-empty): that path when `isFile` says so, else
 * undefined (an explicit path that is not there never falls back to PATH). Otherwise the first
 * `<dir>/basedpyright-langserver` that `isFile` accepts, over `env.PATH` split on `:` in order, empty
 * entries skipped; undefined when none.
 */
export function findOracle(
  env: Readonly<Record<string, string | undefined>>,
  isFile: (path: string) => boolean,
): string | undefined {
  const explicit = env['CPG_BASEDPYRIGHT'];
  if (explicit !== undefined && explicit !== '') {
    return isFile(explicit) ? explicit : undefined;
  }
  const pathEnv = env['PATH'];
  if (pathEnv === undefined || pathEnv === '') return undefined;
  for (const dir of pathEnv.split(':')) {
    if (dir === '') continue;
    const candidate = join(dir, ORACLE_BINARY);
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

/** The CLI beside the language server; it, not the server, answers `--version` (decision 159). */
const VERSION_BINARY = 'basedpyright';

/**
 * Decisions 154(5) and 159: the oracle build's own words. Spawns `<dirname(command)>/basedpyright`
 * with `['--version']` through `host` (no options) and collects its stdout. On exit code 0 the
 * answer is that text split on `\r\n` or `\n`, each line trimmed, empty lines dropped, joined with
 * `; ` (`basedpyright 1.40.2; based on pyright 1.1.414`). `unavailable` when that leaves nothing,
 * on any other exit (a failed spawn's null included), when `spawn` throws, or when there is no exit
 * within `timeoutMs` (then the child is killed). Never rejects.
 */
export function oracleVersion(
  host: ProcessHost,
  command: string,
  timeoutMs: number,
): Promise<string> {
  let child: ReturnType<ProcessHost['spawn']>;
  try {
    child = host.spawn(join(dirname(command), VERSION_BINARY), ['--version']);
  } catch {
    return Promise.resolve('unavailable');
  }

  return new Promise((resolve) => {
    const chunks: Uint8Array[] = [];
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (value: string): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => {
      child.kill();
      settle('unavailable');
    }, timeoutMs);

    child.onStdout((chunk) => {
      chunks.push(chunk);
    });
    child.onExit((code) => {
      if (code !== 0) {
        settle('unavailable');
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '');
      settle(lines.length === 0 ? 'unavailable' : lines.join('; '));
    });
  });
}

export type OracleReply =
  | { readonly kind: 'locations'; readonly locations: readonly RawLocation[] }
  | { readonly kind: 'failed'; readonly reason: 'error' | 'timeout' | 'unavailable' };

export interface OracleStats {
  /** Requests that did not settle within `timeoutMs`. */
  readonly timeouts: number;
  /** Servers spawned after the first. */
  readonly restarts: number;
  /** Requests answered with a JSON-RPC error. */
  readonly errors: number;
}

export interface Oracle {
  /** `serverInfo.name` and `.version` from initialize, `<name> <version>`; `unknown` when absent. */
  readonly server: string;
  ask(site: HarnessSite): Promise<OracleReply>;
  /**
   * Decision 151a: one save. Sends `textDocument/didChange` to the current server,
   * `{ textDocument: { uri, version }, contentChanges: [{ text }] }` (the full text, no range), uri
   * as `ask` builds it. version is the file's last one plus one: didOpen is 1, so the first change
   * is 2, and the count carries on across a restart. Never awaits; on a closed server it does
   * nothing (the next ask restarts it).
   */
  change(file: WorkspacePath, text: string): void;
  stats(): OracleStats;
  /** Sends `shutdown` (awaited, at most `timeoutMs`) and `exit`, then closes the connection. */
  close(): Promise<void>;
}

export interface OracleOptions {
  readonly host: ProcessHost;
  readonly command: string;
  /** The workspace root, absolute. Never the process's cwd: the server is spawned without one. */
  readonly root: string;
  /** Opened with didOpen after each initialize, in this order. */
  readonly files: readonly WorkspacePath[];
  readonly readText: (absolutePath: string) => string;
  readonly timeoutMs: number;
  readonly maxRestarts: number;
}

/**
 * Starts the server: `host.spawn(command, ['--stdio'])` (no options), `createLspConnection` over it,
 * `initialize` with `{ processId: null, rootUri, workspaceFolders: [{ uri: rootUri, name: 'harness' }],
 * capabilities: { textDocument: { definition: { linkSupport: true }, typeDefinition: { linkSupport:
 * true } } } }` (rootUri = `pathToFileURL(root).href`), then the `initialized` notification and one
 * `textDocument/didOpen` per file (`{ uri, languageId: 'python', version: 1, text: readText(abs) }`).
 * A failed initialize rejects with an Error whose message starts `oracle initialize failed:`.
 *
 * `ask(site)`: `textDocument/typeDefinition` for a `receiver-type` site, else
 * `textDocument/definition`, with `{ textDocument: { uri }, position: { line: row, character:
 * column } }`. An import site with a dotted name (`import a.b`) is asked at its last part: it names a/b.py
 * (decision 303), and at the first part the server names the package a.
 * - ok: `locations` from the result: null -> []; one object or an array of them; each a LocationLink
 *   (`targetUri`, `targetSelectionRange ?? targetRange`) or a Location (`uri`, `range`), LSP's
 *   `{ line, character }` read as row and column.
 * - a numeric error: `failed` `error`, counted in `errors`.
 * - not settled within `timeoutMs`: `failed` `timeout`, counted in `timeouts` (a late answer is
 *   ignored).
 * - `closed` (the server exited): when `restarts < maxRestarts`, the server is started again exactly
 *   as above (once, however many asks saw that same server close), `restarts` counts it, and the site
 *   is asked once more on the new server, whose outcome is that ask's (a second `closed` is
 *   `failed` `unavailable`). With no restart left, or when the restart itself fails: `failed`
 *   `unavailable`.
 */
export async function openOracle(options: OracleOptions): Promise<Oracle> {
  const initial = await startServer(options);
  let current: { readonly gen: number; readonly conn: LspConnection } = {
    gen: 0,
    conn: initial.conn,
  };
  let restarting:
    | { readonly forGen: number; readonly promise: Promise<LspConnection | undefined> }
    | undefined;
  let timeouts = 0;
  let restarts = 0;
  let errors = 0;
  let isClosed = false;
  const versions = new Map<WorkspacePath, number>();

  function sendAsk(conn: LspConnection, site: HarnessSite): Promise<TimedOutcome> {
    const method =
      site.kind === 'receiver-type' ? 'textDocument/typeDefinition' : 'textDocument/definition';
    const uri = pathToFileURL(join(options.root, site.file)).href;
    const lastPart = site.kind === 'import' ? site.name.lastIndexOf('.') + 1 : 0;
    return withTimeout(
      conn.request(method, {
        textDocument: { uri },
        position: { line: site.row, character: site.column + lastPart },
      }),
      options.timeoutMs,
    );
  }

  function toReply(outcome: TimedOutcome): OracleReply {
    if (outcome.ok) {
      return { kind: 'locations', locations: parseLocations(outcome.result) };
    }
    if (outcome.code === 'timeout') {
      timeouts += 1;
      return { kind: 'failed', reason: 'timeout' };
    }
    if (outcome.code === 'closed') {
      return { kind: 'failed', reason: 'unavailable' };
    }
    errors += 1;
    return { kind: 'failed', reason: 'error' };
  }

  function restartFrom(failedGen: number): Promise<LspConnection | undefined> {
    if (isClosed) return Promise.resolve(undefined);
    if (current.gen > failedGen) return Promise.resolve(current.conn);
    if (restarting !== undefined && restarting.forGen === failedGen) return restarting.promise;
    if (restarts >= options.maxRestarts) return Promise.resolve(undefined);

    restarts += 1;
    const promise = startServer(options)
      .then(
        (next) => {
          if (isClosed) {
            next.conn.close();
            return undefined;
          }
          current = { gen: failedGen + 1, conn: next.conn };
          return next.conn;
        },
        () => undefined,
      )
      .finally(() => {
        if (restarting?.forGen === failedGen) {
          restarting = undefined;
        }
      });
    restarting = { forGen: failedGen, promise };
    return promise;
  }

  return {
    server: initial.server,
    async ask(site: HarnessSite): Promise<OracleReply> {
      const used = current;
      const first = await sendAsk(used.conn, site);
      if (!first.ok && first.code === 'closed') {
        const nextConn = await restartFrom(used.gen);
        if (nextConn === undefined) {
          return { kind: 'failed', reason: 'unavailable' };
        }
        return toReply(await sendAsk(nextConn, site));
      }
      return toReply(first);
    },
    change(file: WorkspacePath, text: string): void {
      if (isClosed || current.conn.closed) return;
      const version = (versions.get(file) ?? 1) + 1;
      versions.set(file, version);
      const uri = pathToFileURL(join(options.root, file)).href;
      current.conn.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    },
    stats(): OracleStats {
      return { timeouts, restarts, errors };
    },
    async close(): Promise<void> {
      if (isClosed) return;
      isClosed = true;
      const { conn } = current;
      if (!conn.closed) {
        await withTimeout(conn.request('shutdown'), options.timeoutMs);
        conn.notify('exit');
        conn.close();
      }
    },
  };
}

/** Asks every site, at most `concurrency` asks in flight; replies in `sites` order. */
export async function askAll(
  oracle: Oracle,
  sites: readonly HarnessSite[],
  concurrency: number,
): Promise<readonly OracleReply[]> {
  if (sites.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, sites.length));
  const byIndex = new Map<number, OracleReply>();
  let next = 0;

  async function worker(): Promise<void> {
    /* oxlint-disable no-await-in-loop */
    while (next < sites.length) {
      const idx = next;
      next += 1;
      const site = sites[idx];
      if (site === undefined) break;
      byIndex.set(idx, await oracle.ask(site));
    }
    /* oxlint-enable no-await-in-loop */
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return sites.map((_, idx) => byIndex.get(idx) ?? { kind: 'failed', reason: 'unavailable' });
}
