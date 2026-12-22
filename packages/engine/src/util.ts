/** Small pure helpers several engine modules share. */
import { makePackagePurl } from '@cpg/model';

/** `value` when it is a string, else null. */
export function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** `value` when it is a number, else null. */
export function num(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

/** The directory of `path` ('' for the workspace root). */
export function dirOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), 0));
}

/** `name`'s npm purl, or undefined when it makes none (makePackagePurl refuses it). */
export function npmPurl(name: string): string | undefined {
  try {
    return makePackagePurl({ ecosystem: 'npm', name });
  } catch {
    return undefined;
  }
}

/** `name`'s PyPI purl, or undefined when it makes none (makePackagePurl refuses it). */
export function pypiPurl(name: string): string | undefined {
  try {
    return makePackagePurl({ ecosystem: 'pypi', name });
  } catch {
    return undefined;
  }
}

/** The package name a bare specifier names, or undefined. */
export function packageNameOf(specifier: string): string | undefined {
  if (specifier === '' || specifier.startsWith('.') || specifier.startsWith('/')) return undefined;
  if (specifier.startsWith('node:')) return undefined;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}
