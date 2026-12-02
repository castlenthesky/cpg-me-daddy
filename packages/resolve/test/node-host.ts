// Test support (U8.1.1): a ProcessHost over node:child_process, as a composition root would write it
// (the harness's nodeProcessHost, test/harness/resolver/harness.ts). Every handle is recorded, so a
// test can kill its children from outside (INV-23) and afterEach can kill whatever a failure leaked.
import { spawn } from 'node:child_process';
import type { ProcessHost, SubprocessHandle } from '../src/contract';

export interface RecordingHost extends ProcessHost {
  readonly handles: SubprocessHandle[];
  /** Exit codes, in exit order. */
  readonly exits: (number | null)[];
}

export function nodeHost(): RecordingHost {
  const handles: SubprocessHandle[] = [];
  const exits: (number | null)[] = [];
  return {
    handles,
    exits,
    spawn(command, args) {
      const child = spawn(command, [...args], { stdio: ['pipe', 'pipe', 'ignore'] });
      const listeners: ((code: number | null) => void)[] = [];
      let exited: { code: number | null } | undefined;
      const fire = (code: number | null): void => {
        if (exited !== undefined) return;
        exited = { code };
        exits.push(code);
        for (const listener of listeners) listener(code);
      };
      child.on('close', (code) => fire(code));
      child.on('error', () => fire(null));
      child.stdin.on('error', () => {});
      const handle: SubprocessHandle = {
        write(chunk) {
          if (exited === undefined && !child.stdin.destroyed) child.stdin.write(chunk);
        },
        onStdout(listener) {
          child.stdout.on('data', (chunk: Buffer) => listener(new Uint8Array(chunk)));
        },
        onExit(listener) {
          if (exited === undefined) listeners.push(listener);
          else listener(exited.code);
        },
        kill() {
          if (exited === undefined) child.kill('SIGTERM');
        },
      };
      handles.push(handle);
      return handle;
    },
  };
}
