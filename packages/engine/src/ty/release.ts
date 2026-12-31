// The one ty release cpg downloads, and what it must be (sprint 15D). SEAT: the pins and the address are the implementation's.
import type { TY_VERSION } from '@cpg/resolve';

/** One build of the release: its archive `ty-<name>`, and the one program in it. */
export interface TyBuild {
  /** `<target>.tar.gz` or `<target>.zip`, `<target>` being Rust's name of the platform. */
  readonly name: string;
  /** The archive's exact size. */
  readonly bytes: number;
  readonly sha256: string;
  /** The sha256 of the unpacked program, which is checked each time before it runs. */
  readonly program: string;
}

/**
 * The builds by `<platform>-<arch>`, with `-<libc>` on Linux. The archives' sha256 are the release's own
 * `sha256.sum`; the programs' were taken from those archives. The key is TY_VERSION's: a new version does
 * not compile until its pins stand here.
 */
export const TY_PINS: Readonly<
  Record<typeof TY_VERSION, Readonly<Partial<Record<string, TyBuild>>>>
> = { '1.5.0': {} };

/** Astral's releases of ty. The npm package `ty` is another project. */
export const TY_RELEASES = '';
