// SEAT (ND-14 part 3): the Engine Log view's source. A bounded buffer of the extension's log lines, filled by a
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
  constructor(_capacity: number = LOG_CAPACITY, _now: () => number = Date.now) {
    throw new Error('SEAT: LogBuffer (ND-14)');
  }

  append(_level: LogLevel, _text: string): LogEntry {
    throw new Error('SEAT: LogBuffer.append (ND-14)');
  }

  /** A copy: what the buffer holds now, oldest first. */
  entries(): readonly LogEntry[] {
    throw new Error('SEAT: LogBuffer.entries (ND-14)');
  }

  subscribe(_listener: (entry: LogEntry) => void): Disposable {
    throw new Error('SEAT: LogBuffer.subscribe (ND-14)');
  }
}

/**
 * One line of text for a log call: the message (an Error as its stack, or `name: message` without one), then
 * each argument, space separated: a string as is, an Error as the message is, anything else as JSON, or as
 * String(value) when JSON cannot say it.
 */
export function logText(_message: string | Error, _args: readonly unknown[]): string {
  throw new Error('SEAT: logText (ND-14)');
}

/** A Logger that writes each call to `target` unchanged, then appends it to `buffer`. */
export function teeLogger(_target: Logger, _buffer: LogBuffer): Logger {
  throw new Error('SEAT: teeLogger (ND-14)');
}
