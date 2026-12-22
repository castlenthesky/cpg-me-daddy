// ── The process seam (C-RESOLVE INV-18): a resolver spawns nothing except through it ──
//
// C-RESOLVE. Types only; see ../contract.ts.

/** The composition root implements this with node:child_process; tests script it in memory. */
export interface ProcessHost {
  spawn(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string },
  ): SubprocessHandle;
}

/** One running child: bytes in on stdin, bytes out on stdout, one exit. */
export interface SubprocessHandle {
  write(chunk: Uint8Array): void;
  onStdout(listener: (chunk: Uint8Array) => void): void;
  /** Called once. `code` is null when a signal ended the process. */
  onExit(listener: (code: number | null) => void): void;
  kill(): void;
}
