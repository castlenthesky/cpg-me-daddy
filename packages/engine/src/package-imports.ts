/**
 * IMPORTS_PACKAGE for TypeScript and JavaScript (schema version 15, ND-17, U4). Pure.
 *
 * `packageScopeOf(project)`: the first-party packages, read from `project.packageJsons`: each
 * directory whose package.json has a string `name` that makes an npm purl. `declared` maps the name
 * to its purl; `owners` maps the directory (`''` the root) to it.
 *
 * `attachPackageImports(op, scope)` adds, to a code replace-file of a file that is not Python
 * (`.py`, `.pyi`), one IMPORTS_PACKAGE edge per IMPORT row whose package it can stand behind, and one
 * PACKAGE row per purl those edges reach (`{ purl, ecosystem: 'npm', name }`, first reached first,
 * after the op's rows). An IMPORT's package name is its `source_text`'s first segment, or first two
 * for an `@scope/` one; a specifier that is relative (`.`), absolute (`/`), `node:` or whose name
 * makes no purl names none. Then:
 * - first-party: the name is `declared`: its purl, unless that is the importer's own package (the
 *   owner of the nearest directory at or above the file that `owners` holds): no edge;
 * - external: otherwise, only when some entry k of the IMPORT's `resolution_status` is `external`
 *   and entry k of its `resolution_reason` is not `builtin`: `pkg:npm/<name>`.
 * Edges follow the op's own edges, in IMPORT row order; an op with none to add is returned as is.
 */
import { makePackagePurl } from '@cpg/model';
import type { PackageJsonFields, TsConfigUnknown } from '@cpg/resolve';
import type { EdgeRow, NodeRow, WriteOp } from '@cpg/store';

type ReplaceFileOp = WriteOp & { readonly kind: 'replace-file' };

export interface PackageScope {
  readonly declared: ReadonlyMap<string, string>;
  readonly owners: ReadonlyMap<string, string>;
}

/** `name`'s npm purl, or undefined when it makes none. */
function npmPurl(name: string): string | undefined {
  try {
    return makePackagePurl({ ecosystem: 'npm', name });
  } catch {
    return undefined;
  }
}

export function packageScopeOf(project: {
  readonly packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>;
}): PackageScope {
  // REAL
  const declared = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const [dir, fields] of project.packageJsons) {
    if (fields.kind !== 'package' || fields.name === undefined) continue;
    const purl = npmPurl(fields.name);
    if (purl === undefined) continue;
    declared.set(fields.name, purl);
    owners.set(dir, purl);
  }
  return { declared, owners };
}

/** The package name a bare specifier names, or undefined. */
function packageNameOf(specifier: string): string | undefined {
  if (specifier === '' || specifier.startsWith('.') || specifier.startsWith('/')) return undefined;
  if (specifier.startsWith('node:')) return undefined;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** The purl of the nearest owner at or above `file`'s directory. */
function ownerOf(file: string, owners: ReadonlyMap<string, string>): string | undefined {
  let dir = file;
  while (dir !== '') {
    const slash = dir.lastIndexOf('/');
    dir = slash < 0 ? '' : dir.slice(0, slash);
    const owner = owners.get(dir);
    if (owner !== undefined) return owner;
  }
  return undefined;
}

/** Whether some carrier entry k is `external` with a reason other than `builtin`. */
function externalAnswer(properties: Readonly<Record<string, unknown>>): boolean {
  const status = properties['resolution_status'];
  const reason = properties['resolution_reason'];
  if (!Array.isArray(status)) return false;
  return status.some(
    (entry, k) => entry === 'external' && (!Array.isArray(reason) || reason[k] !== 'builtin'),
  );
}

export function attachPackageImports(op: ReplaceFileOp, scope: PackageScope): ReplaceFileOp {
  // REAL
  if (/\.pyi?$/.test(op.file)) return op;
  const own = ownerOf(op.file, scope.owners);
  const packages = new Map<string, NodeRow>();
  const edges: EdgeRow[] = [];
  for (const row of op.nodes) {
    if (row.label !== 'IMPORT') continue;
    const specifier = row.properties['source_text'];
    if (typeof specifier !== 'string') continue;
    const name = packageNameOf(specifier);
    if (name === undefined) continue;
    const purl = npmPurl(name);
    if (purl === undefined) continue;
    const firstParty = scope.declared.get(name);
    let target: string | undefined;
    if (firstParty !== undefined) {
      target = firstParty === own ? undefined : firstParty;
    } else if (externalAnswer(row.properties)) {
      target = purl;
    }
    if (target === undefined) continue;
    if (!packages.has(target)) {
      packages.set(target, {
        label: 'PACKAGE',
        key: target,
        properties: { purl: target, ecosystem: 'npm', name },
      });
    }
    edges.push({
      type: 'IMPORTS_PACKAGE',
      fromLabel: 'IMPORT',
      fromKey: row.key,
      toLabel: 'PACKAGE',
      toKey: target,
      properties: {},
    });
  }
  if (edges.length === 0) return op;
  return { ...op, nodes: [...op.nodes, ...packages.values()], edges: [...op.edges, ...edges] };
}
