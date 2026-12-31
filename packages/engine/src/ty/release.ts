// The one ty release cpg downloads, and what it must be (sprint 15D). REAL.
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

const pin = (name: string, bytes: number, sha256: string, program: string): TyBuild => ({
  name,
  bytes,
  sha256,
  program,
});

/**
 * The builds by `<platform>-<arch>`, with `-<libc>` on Linux. The archives' sha256 are the release's own
 * `sha256.sum`; the programs' were taken from those archives. The key is TY_VERSION's: a new version does
 * not compile until its pins stand here.
 */
export const TY_PINS: Readonly<
  Record<typeof TY_VERSION, Readonly<Partial<Record<string, TyBuild>>>>
> = {
  '1.5.0': {
    'linux-x64-gnu': pin(
      'x86_64-unknown-linux-gnu.tar.gz',
      17_659_351,
      'de0fbbcdecc1de7c6afc6f27719e342786113836ee1dc493c998b5a311e95e2e',
      '3b95e878f1290122fea3f3eaae03dbc8589cbbcf8dc2dda80b58a4ab891f25eb',
    ),
    'linux-x64-musl': pin(
      'x86_64-unknown-linux-musl.tar.gz',
      15_711_876,
      '5e399a0d6299b2781657aa3fe1602d3ec18d47a39a262dd31f00be56be0a0023',
      '3b1823b5a7df505ab7feba0e9400e5e4e0c39bb0740830d048ac0729d31a3ef7',
    ),
    'linux-arm64-gnu': pin(
      'aarch64-unknown-linux-gnu.tar.gz',
      15_333_801,
      'c36bc9968dcc9dd8788bd220eef0b3d988e9e160cb4326ef43fb2796466eddd2',
      'b6ad807a0fbe55163ae45f4343dcf33bb37d40454a9f1e5919f2f69b6099e5df',
    ),
    'linux-arm64-musl': pin(
      'aarch64-unknown-linux-musl.tar.gz',
      14_515_889,
      'd346323aa67b1d38c0f4479ba7d649058e3affa90287ea03a42788a93dc2e431',
      '642dad42e6ec2d196b3b52efd35636a9ff8e9d8f247e680a704f87c88e5eb093',
    ),
    'darwin-x64': pin(
      'x86_64-apple-darwin.tar.gz',
      15_171_226,
      '64919a4531c11e0af258d966fd0f87cb8e9db60d708885be50be695f2dce80ca',
      'fe4a534240818ea281eca3fb962504cec2f1eced4cd45b2bf938e1ba44991a50',
    ),
    'darwin-arm64': pin(
      'aarch64-apple-darwin.tar.gz',
      14_851_018,
      '96d7d389ffea673a1e5e2c4123a47eb59ea5726af0ffa120f9f7e3925afc2d0b',
      '55dd32abc1c0ae2c7481167e773b83d8864d9c3b424971075a45fa2d38526b05',
    ),
    'win32-x64': pin(
      'x86_64-pc-windows-msvc.zip',
      15_869_431,
      '6178f2e7631fff8021a6cdcb89a0720ea5139c73a90c765988e75d6fbba5da41',
      '134fb89ae313c11d29419e2376c3deebf85a73d48be8808a5af1a04daa3073fc',
    ),
    'win32-arm64': pin(
      'aarch64-pc-windows-msvc.zip',
      14_853_150,
      '2a5545b2275ccaaff7e77967090c321ca4473c6005e1e7eb0f936e36aa7c86d0',
      'f6ff2b618496c1592c95ddc0ab3f74441acd709f1fec56a24cb28b3386ba8719',
    ),
  },
};

/** Astral's releases of ty. The npm package `ty` is another project. */
export const TY_RELEASES = 'https://github.com/astral-sh/ty/releases/download';
