/**
 * Package URLs: a PACKAGE's key and id (schema version 15). The single implementation; mint a purl only
 * with `makePackagePurl`, never by hand.
 *
 *   purl := "pkg:" type "/" [ enc(namespace) "/" ] enc(name)
 *
 * (github.com/package-url/purl-spec). `enc` keeps `A-Z a-z 0-9 . _ ~ -` and writes every other byte of
 * the segment's UTF-8 as `%` and two uppercase hex digits, so the rendering is injective.
 * - npm: a scoped name `@scope/name` is namespace `@scope` (its `@` encoded `%40`) and name `name`;
 *   both lowercased (purl's npm type). One `/` only in a scoped name, never in an unscoped one.
 * - pypi: the PEP 503 normalized name (lowercase, each run of `-`, `_` and `.` one `-`), which must
 *   then be a PEP 508 name (start and end with a letter or digit), so names pip treats as one project
 *   are one purl.
 * Throws `Error('invalid package purl parts: <reason>')` on invalid parts (a producer bug).
 */
import type { PACKAGE_ECOSYSTEM } from './enums';

export type PackageEcosystem = (typeof PACKAGE_ECOSYSTEM)[number];

export interface PackagePurlParts {
  readonly ecosystem: PackageEcosystem;
  /** As the manifest or the specifier writes it: `@cpg/engine`, `yaml`, `Acme_Core`. */
  readonly name: string;
}

const KEEP = /^[A-Za-z0-9._~-]$/;
const PEP508 = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function fail(reason: string): never {
  throw new Error(`invalid package purl parts: ${reason}`);
}

function enc(segment: string): string {
  let out = '';
  for (const char of segment) {
    if (KEEP.test(char)) {
      out += char;
      continue;
    }
    for (const byte of new TextEncoder().encode(char)) {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

function npmPath(name: string): string {
  const lower = name.toLowerCase();
  const parts = lower.split('/');
  if (lower.startsWith('@')) {
    const [scope = '', bare = ''] = parts;
    if (parts.length !== 2 || scope.length < 2 || bare.length === 0) {
      fail(`bad scoped npm name ${JSON.stringify(name)}`);
    }
    return `${enc(scope)}/${enc(bare)}`;
  }
  if (parts.length !== 1) fail(`bad npm name ${JSON.stringify(name)}`);
  return enc(lower);
}

/** Renders `parts` per the grammar above. Pure; throws on invalid parts. */
export function makePackagePurl(parts: PackagePurlParts): string {
  // REAL
  if (parts === null || typeof parts !== 'object') fail('parts is not an object');
  const { ecosystem, name } = parts;
  if (typeof name !== 'string' || name.length === 0 || name.includes('\u0000')) {
    fail(`bad name ${JSON.stringify(name)}`);
  }
  if (ecosystem === 'npm') return `pkg:npm/${npmPath(name)}`;
  if (ecosystem === 'pypi') {
    const normalized = name.toLowerCase().replaceAll(/[-_.]+/g, '-');
    if (!PEP508.test(normalized)) fail(`bad pypi name ${JSON.stringify(name)}`);
    return `pkg:pypi/${normalized}`;
  }
  return fail(`unknown ecosystem ${JSON.stringify(ecosystem)}`);
}
