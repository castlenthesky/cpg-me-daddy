// elementDigest, which only tests call (loop 15 decision 817), ExtractedFile's interfaceHash and the
// sealed set (controller decision 94; C-EXTRACT I18, Q7, ND-9).
// Pure and synchronous. `node:crypto`'s createHash is in-memory hashing, not I/O: the I2 trap
// (src/purity.test.ts) allows exactly that one builtin, which goes beyond the contract's text.

import { createHash } from 'node:crypto';
import { compareCodeUnits } from '@cpg/model';
import type { WorkspacePath } from '@cpg/model';
import type { BuiltElements } from './builder';
import type {
  ExtractedFile,
  ExtractedFileSet,
  ModuleExports,
  NodeElement,
  RefSite,
  SealExtractedFiles,
} from './contract';

/** A module-level import binding that is part of the file's exported surface (decision 94). */
export type ReExport = NonNullable<RefSite['importBinding']>;

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonical(item))).join(',')}]`;
  }
  const entries = Object.entries(value)
    .filter(([, entryValue]) => entryValue !== undefined)
    .toSorted(([a], [b]) => compareCodeUnits(a, b))
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${canonical(entryValue)}`);
  return `{${entries.join(',')}}`;
}

/** Thrown by sortedCopy for a value native JSON would spell otherwise than `canonical`. */
const NOT_PLAIN: unique symbol = Symbol('not-plain');

/**
 * A copy of `value` whose every object has its keys inserted in UTF-16 code unit order, so that
 * `JSON.stringify` of it is `canonical(value)` (the per-element cost of elementDigest; 2026-12-13
 * performance research R4). Throws NOT_PLAIN for anything native JSON spells otherwise: an object
 * that is neither a plain object nor an array (a `toJSON` would run), a function, a symbol, a bigint,
 * or a key that starts with a digit (V8 enumerates integer-like keys numerically, not by code unit).
 * Arrays need no care: native JSON writes an undefined, function or symbol item as `null`, which is
 * what `canonical` writes for undefined, and the others throw here first.
 */
function sortedCopy(value: unknown, skip?: string): unknown {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'string' || kind === 'number' || kind === 'boolean' || kind === 'undefined') {
    return value;
  }
  if (kind !== 'object') throw NOT_PLAIN;
  if (Array.isArray(value)) {
    return value.map((item: unknown) => sortedCopy(item));
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw NOT_PLAIN;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a plain object, checked above.
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).toSorted();
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (key === skip) continue;
    const first = key.charCodeAt(0);
    if (first >= 48 && first <= 57) throw NOT_PLAIN;
    out[key] = sortedCopy(record[key]);
  }
  return out;
}

/** canonical(value without its `skip` key), through native JSON when sortedCopy allows it. */
function canonicalFast(value: object, skip?: string): string {
  let copy: unknown;
  try {
    copy = sortedCopy(value, skip);
  } catch (error: unknown) {
    if (error !== NOT_PLAIN) throw error;
    if (skip === undefined) return canonical(value);
    return canonical(Object.fromEntries(Object.entries(value).filter(([key]) => key !== skip)));
  }
  return JSON.stringify(copy);
}

/** FNV-1a 32 over the UTF-16 code units of `lines.join('\n')`, without building the joined text. */
function fnv1a32Lines(lines: readonly string[]): string {
  let hash = 2166136261;
  for (let l = 0; l < lines.length; l += 1) {
    if (l > 0) {
      hash ^= 10;
      hash = Math.imul(hash, 16777619);
    }
    const line = lines[l] ?? '';
    for (let i = 0; i < line.length; i += 1) {
      hash ^= line.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return `fnv1a32:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * `fnv1a32:<8 lowercase hex>`, the content anchor of the tests: they call it on an ExtractedFile, of
 * which it reads the four arrays and no other key. No program code calls it, and a file does not carry
 * it (loop 15 decision 817). A pure function of the four arrays that ignores `revision_id` (I18) and
 * the order inside each array (decision 94: a sorted projection):
 * - each element becomes one line: `N:` + canonical(node without its `revision_id` field), `S:` +
 *   canonical(symbol), `E:` + canonical(edge), `R:` + canonical(ref site);
 * - canonical(v) is JSON with no whitespace, every object's keys sorted by UTF-16 code unit, arrays
 *   in their own order;
 * - the lines are sorted by UTF-16 code unit and joined with `\n`;
 * - FNV-1a 32-bit over the UTF-16 code units of that text (offset 2166136261, prime 16777619), the
 *   spelling `@cpg/model`'s graphDigest uses. Four empty arrays give `fnv1a32:811c9dc5`.
 */
export function elementDigest(elements: BuiltElements): string {
  const lines: string[] = [];
  for (const node of elements.nodes) {
    lines.push(`N:${canonicalFast(node, 'revision_id')}`);
  }
  for (const symbol of elements.symbols) {
    lines.push(`S:${canonicalFast(symbol)}`);
  }
  for (const edge of elements.edges) {
    lines.push(`E:${canonicalFast(edge)}`);
  }
  for (const site of elements.refSites) {
    lines.push(`R:${canonicalFast(site)}`);
  }
  // The default sort orders strings by UTF-16 code unit, as compareCodeUnits does, natively.
  return fnv1a32Lines(lines.toSorted());
}

/**
 * `sha256:<64 lowercase hex>` of the exported surface (ND-9; decision 94), which U7 compares to gate
 * the cascade:
 * - the surface is every node whose `properties.exported` is `true`, as the entry
 *   `[id, kind, signature]`, where kind and signature are those string properties or `null`;
 * - the id stands for decision 94's name: it is the qualified name (two classes' same-named methods
 *   stay apart) and carries the label (a MEMBER has no kind). `exported` is the filter;
 * - the entries are sorted by their JSON text (UTF-16 code unit) and the hash is sha256 over the UTF-8
 *   of `JSON.stringify(sortedEntries)`. No exported node gives sha256 of `[]`.
 * Ranges, docstrings and revision_id do not enter: moving a function down the file changes nothing.
 * Python's `__all__` is a documented gap.
 *
 * Each re-export (a module-level import binding Pass B found exported) is one more entry, sorted with
 * the rest: `[local, 'reexport', source]`, where source is `.` repeated relativeDepth times, then
 * module, then `:` and imported when imported is present (`from .core import Engine` gives
 * `["Engine","reexport",".core:Engine"]`, `import os` gives `["os","reexport","os"]`). No id enters,
 * so reordering the imports changes nothing.
 *
 * Controller decision 206.1: with `exports` (a TypeScript file's own export table,
 * `ExtractedFile.exports`), the sha256 is instead over the UTF-8 of
 * `JSON.stringify({ surface: sortedEntries, exports: sortedExports, complete })`: sortedExports is
 * each of its entries as `[name, local]` (`local` `null` when absent), one with `fqn` or `module` (a
 * CommonJS file's, decision 518) as `[name, local, fqn, module, imported]`, one with `typeOnlyNamespace`
 * (loop 13 decision 642) as `[name, local, 'type-only-namespace']`, sorted by their JSON text
 * (UTF-16 code unit), repeats kept; `complete` is the table's. So an exported name, its local and
 * the table's completeness enter, and the statements' order does not. Without `exports` (Python)
 * the input is exactly the one above.
 */
export function interfaceHash(
  nodes: readonly NodeElement[],
  reexports: readonly ReExport[] = [],
  exports?: ModuleExports,
): string {
  const entries: (readonly [string, string | null, string | null])[] = [];
  for (const node of nodes) {
    if (node.properties['exported'] !== true) continue;
    const kind = node.properties['kind'];
    const signature = node.properties['signature'];
    entries.push([
      node.id,
      typeof kind === 'string' ? kind : null,
      typeof signature === 'string' ? signature : null,
    ]);
  }
  for (const reexport of reexports) {
    const prefix = `${'.'.repeat(reexport.relativeDepth)}${reexport.module}`;
    const source = reexport.imported !== undefined ? `${prefix}:${reexport.imported}` : prefix;
    entries.push([reexport.local, 'reexport', source]);
  }
  const sortedEntries = entries
    .map((entry) => ({ entry, text: JSON.stringify(entry) }))
    .toSorted((a, b) => compareCodeUnits(a.text, b.text))
    .map((item) => item.entry);
  const payload =
    exports === undefined
      ? JSON.stringify(sortedEntries)
      : JSON.stringify({
          surface: sortedEntries,
          exports: exports.entries
            .map((entry): readonly (string | null)[] => {
              const { name, local, fqn, module, imported, typeOnlyNamespace } = entry;
              const pair = [name, local ?? null];
              if (typeOnlyNamespace === true) return [...pair, 'type-only-namespace'];
              return fqn === undefined && module === undefined
                ? pair
                : [...pair, fqn ?? null, module ?? null, imported ?? null];
            })
            .map((pair) => ({ pair, text: JSON.stringify(pair) }))
            .toSorted((a, b) => compareCodeUnits(a.text, b.text))
            .map((item) => item.pair),
          complete: exports.complete,
        });
  const digest = createHash('sha256').update(payload, 'utf8').digest('hex');
  return `sha256:${digest}`;
}

/**
 * The only way to mint an ExtractedFileSet (L-20, L-44: resolution runs after every file is extracted).
 * - Two files with one path: `failed`, `duplicatePaths` = each repeated path once, sorted by UTF-16
 *   code unit.
 * - Otherwise `ok`: `files` maps each path to its file, inserted in path order (UTF-16 code unit);
 *   `refSites` is every file's ref sites, sorted by (the file's path, site id), both by code unit.
 */
export const sealExtractedFiles: SealExtractedFiles = (input) => {
  const list = [...input];
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const file of list) {
    if (seen.has(file.path)) {
      duplicates.add(file.path);
    } else {
      seen.add(file.path);
    }
  }
  if (duplicates.size > 0) {
    return { kind: 'failed', duplicatePaths: [...duplicates].toSorted(compareCodeUnits) };
  }

  const sortedFiles = list.toSorted((a, b) => compareCodeUnits(a.path, b.path));
  const fileMap = new Map<WorkspacePath, ExtractedFile>();
  const collectedSites: RefSite[] = [];
  for (const file of sortedFiles) {
    fileMap.set(file.path, file);
    for (const site of file.refSites.toSorted((a, b) => compareCodeUnits(a.id, b.id))) {
      collectedSites.push(site);
    }
  }

  const files: ReadonlyMap<WorkspacePath, ExtractedFile> = fileMap;
  const refSites: readonly RefSite[] = collectedSites;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- decision 88: only sealExtractedFiles mints the brand.
  const set = { files, refSites } as ExtractedFileSet;
  return { kind: 'ok', set };
};
