// REAL (ND-15 part 3): the Engine Log view's source. A bounded buffer of the extension's log lines, filled by a
// tee Logger that also writes to VS Code's "CPG" channel. It only displays: nothing reads a line as an event.

import type { Disposable } from './contract';
import type { Logger } from './log';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  /** From 1, one more per line appended to this buffer. */
  readonly seq: number;
  /** When it was appended, by the buffer's clock. */
  readonly atMs: number;
  readonly level: LogLevel;
  /** The message and its arguments as one line of text (logText). */
  readonly text: string;
}

/** The default number of lines a LogBuffer keeps. */
export const LOG_CAPACITY = 2000;

/**
 * The last `capacity` lines, oldest first. A listener is called with each line as it is appended; one that
 * throws stops neither the append nor the other listeners.
 */
export class LogBuffer {
  private readonly capacity: number;
  private readonly now: () => number;
  private readonly held: LogEntry[] = [];
  private readonly listeners = new Set<(entry: LogEntry) => void>();
  private seq = 0;

  constructor(capacity: number = LOG_CAPACITY, now: () => number = Date.now) {
    this.capacity = capacity;
    this.now = now;
  }

  append(level: LogLevel, text: string): LogEntry {
    this.seq += 1;
    const entry: LogEntry = { seq: this.seq, atMs: this.now(), level, text };
    this.held.push(entry);
    if (this.held.length > this.capacity) this.held.splice(0, this.held.length - this.capacity);
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // A broken view must not break the log for the rest.
      }
    }
    return entry;
  }

  /** A copy: what the buffer holds now, oldest first. */
  entries(): readonly LogEntry[] {
    return [...this.held];
  }

  subscribe(listener: (entry: LogEntry) => void): Disposable {
    // A wrapper, so one listener subscribed twice is two subscriptions.
    const each = (entry: LogEntry): void => listener(entry);
    this.listeners.add(each);
    return { dispose: () => this.listeners.delete(each) };
  }
}

function errorText(error: Error): string {
  return error.stack ?? `${error.name}: ${error.message}`;
}

function argText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return errorText(value);
  try {
    const json = JSON.stringify(value);
    if (json !== undefined) return json;
  } catch {
    // A cycle or a bigint: JSON cannot say it.
  }
  return String(value);
}

/**
 * One line of text for a log call: the message (an Error as its stack, or `name: message` without one), then
 * each argument, space separated: a string as is, an Error as the message is, anything else as JSON, or as
 * String(value) when JSON cannot say it.
 */
export function logText(message: string | Error, args: readonly unknown[]): string {
  const head = typeof message === 'string' ? message : errorText(message);
  return [head, ...args.map(argText)].join(' ');
}

/** A Logger that writes each call to `target` unchanged, then appends it to `buffer`. */
export function teeLogger(target: Logger, buffer: LogBuffer): Logger {
  return {
    trace(message, ...args) {
      target.trace(message, ...args);
      buffer.append('trace', logText(message, args));
    },
    debug(message, ...args) {
      target.debug(message, ...args);
      buffer.append('debug', logText(message, args));
    },
    info(message, ...args) {
      target.info(message, ...args);
      buffer.append('info', logText(message, args));
    },
    warn(message, ...args) {
      target.warn(message, ...args);
      buffer.append('warn', logText(message, args));
    },
    error(error, ...args) {
      target.error(error, ...args);
      buffer.append('error', logText(error, args));
    },
  };
}
