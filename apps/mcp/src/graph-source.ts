// The server's one view of the graph (U10.1.1, C-MCP attach; ND-1): it attaches the store its config
// names through CpgEngine alone, keeps it fresh, and reports its state. It never exits the process:
// every failure is the `error` state, and the tools say so.

import type { CpgEngine, EngineConfig, EngineSession, WatchEvent } from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { loadConfig } from './config';

/** C-MCP GraphState: `error` is final. */
export type GraphState = 'starting' | 'indexing' | 'ready' | 'error';

export interface SourceStatus {
  readonly state: GraphState;
  /** The workspace root, absolute. */
  readonly root: string;
  /** consumers.store once the config resolved, else null. */
  readonly store: 'memory' | 'falkor' | null;
  /** The engine's identity once built, else null. */
  readonly engine: CpgEngine['identity'] | null;
  /** The config file read, else null. */
  readonly configFile: string | null;
  /** The config's warnings. */
  readonly warnings: readonly string[];
  /** Graph changes seen: +1 on ready, +1 per watch batch (memory). Falkor stays at 1. */
  readonly generation: number;
  /** now() when generation last rose, else null. */
  readonly updatedAt: number | null;
  /** Why the state is `error`, else null. */
  readonly error: string | null;
}

export interface GraphSource {
  status(): SourceStatus;
  /**
   * The graph the store holds (`engine.inspect`), or null while no session is open. Memory: one
   * read per generation, shared; falkor: a fresh read per call. A failed read rejects with the
   * engine's error, changes no state, and is not kept.
   */
  read(): Promise<GraphPayload | null>;
  /** Aborts the watch, then closes the session; idempotent. */
  close(): Promise<void>;
}

export interface AttachOptions {
  /** Absolute. */
  readonly workspace: string;
  /** Absolute, or undefined to discover one. */
  readonly configFile: string | undefined;
  /** EngineConfig.version: the server's manifest version. */
  readonly version: string;
  readonly createEngine: (config: EngineConfig) => CpgEngine;
  /** One stderr line, without its newline. */
  readonly log: (line: string) => void;
  readonly now: () => number;
}

/**
 * Starts the C-MCP attach steps and returns at once: loadConfig; createEngine with only the store
 * consumer on; memory: a write session and `engine.watch` (`indexing`, then `ready`); falkor: a
 * read-only session, then `ready`. A failure at any step, a watch `error` event (its error's
 * message), or a `closed` event close() did not cause (`the watch closed: <reason>`), is `error`,
 * and an open session is then closed. A failure's message is the error's (an EngineError's
 * already carries its remedy), or String() of a non-Error. A session that opens after close() is
 * closed at once and nothing more starts. Each state change logs one line naming
 * the state (and the error); each config warning and each watch `warning` event logs one line
 * holding its text.
 */
// SEAT
export function attachGraph(opts: AttachOptions): GraphSource {
  void [loadConfig, opts];
  void (undefined as EngineSession | WatchEvent | undefined);
  throw new Error('SEAT: attachGraph (U10.1.1)');
}
