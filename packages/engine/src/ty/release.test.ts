// Sprint 15D (loop 15 decision 696): the pins stand beside the version they are of. Their values are held
// against the release's own sha256.sum in download-real.test.ts, which CI runs once on Linux.
import { TY_VERSION } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { TY_PINS, TY_RELEASES } from './release';

describe('TY_PINS', () => {
  it('has the pins of TY_VERSION and of no other version', () => {
    expect(Object.keys(TY_PINS)).toEqual([TY_VERSION]);
  });

  it('has a build for x64 and arm64 of Linux on glibc and on musl, macOS and Windows', () => {
    const names = Object.entries(TY_PINS[TY_VERSION]).map(([on, build]) => [on, build?.name]);
    expect(Object.fromEntries(names)).toEqual({
      'linux-x64-gnu': 'x86_64-unknown-linux-gnu.tar.gz',
      'linux-x64-musl': 'x86_64-unknown-linux-musl.tar.gz',
      'linux-arm64-gnu': 'aarch64-unknown-linux-gnu.tar.gz',
      'linux-arm64-musl': 'aarch64-unknown-linux-musl.tar.gz',
      'darwin-x64': 'x86_64-apple-darwin.tar.gz',
      'darwin-arm64': 'aarch64-apple-darwin.tar.gz',
      'win32-x64': 'x86_64-pc-windows-msvc.zip',
      'win32-arm64': 'aarch64-pc-windows-msvc.zip',
    });
  });

  it('pins each archive and each program with a sha256 of its own, and a size', () => {
    const builds = Object.values(TY_PINS[TY_VERSION]).filter((build) => build !== undefined);
    const sums = builds.flatMap(({ sha256, program }) => [sha256, program]);
    for (const sum of sums) expect(sum).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(sums).size).toBe(16);
    for (const { bytes } of builds) expect(bytes).toBeGreaterThan(10_000_000);
  });

  it("comes from the project's own releases, never from npm", () => {
    expect(TY_RELEASES).toBe('https://github.com/astral-sh/ty/releases/download');
  });
});
