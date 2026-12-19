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
 *
 * Python (U5b): `packageScopeOf(project, pyprojects)` also reads each pyproject.toml text
 * (`readPyprojectManifest`; an unknown or unreadable one counts as having no name and no
 * requirement): `pypiDeclared`, the purls the named ones declare; `pypiGovernors`, each one's
 * directory (`''` the root) to its own purl (when named) and the purls it REQUIRES. A Python file's
 * (`.py`, `.pyi`) governor is the nearest at or above its directory. Each IMPORT row whose
 * `source_text` is not relative (`.`) names one module per `,`-separated part; module k's package is
 * the PyPI purl of its first dotted segment (none when it makes none). Per module, in order:
 * - first-party: the purl is in `pypiDeclared`: an edge, unless it is the governor's own purl;
 * - external: otherwise, only when the governor REQUIRES the purl and the module was not found:
 *   the carrier's entry (entry k, or any entry when the row names one module) has
 *   `resolution_status` `unresolved` and `resolution_reason` `module-not-found`.
 * One edge per (IMPORT, purl). PACKAGE rows `{ purl, ecosystem: 'pypi', name }`, name the segment
 * as written, first reached first. No guessed distribution: `import yaml` never reaches PyYAML.
 */
import { makePackagePurl, type WorkspacePath } from '@cpg/model';
import type { PackageJsonFields, TsConfigUnknown } from '@cpg/resolve';
import type { EdgeRow, NodeRow, WriteOp } from '@cpg/store';
import { isPyprojectFile } from './python-versions';
import { readPyprojectManifest } from './pyproject-manifest';

type ReplaceFileOp = WriteOp & { readonly kind: 'replace-file' };

export interface PackageScope {
  readonly declared: ReadonlyMap<string, string>;
  readonly owners: ReadonlyMap<string, string>;
  readonly pypiDeclared: ReadonlySet<string>;
  readonly pypiGovernors: ReadonlyMap<
    string,
    { readonly own?: string; readonly requires: ReadonlySet<string> }
  >;
}

function pypiPurl(name: string): string | undefined {
  try {
    return makePackagePurl({ ecosystem: 'pypi', name });
  } catch {
    return undefined;
  }
}

/** `name`'s npm purl, or undefined when it makes none. */
function npmPurl(name: string): string | undefined {
  try {
    return makePackagePurl({ ecosystem: 'npm', name });
  } catch {
    return undefined;
  }
}

export function packageScopeOf(
  project: { readonly packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown> },
  pyprojects: ReadonlyMap<WorkspacePath, string | undefined> = new Map(),
): PackageScope {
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
  const pypiDeclared = new Set<string>();
  const pypiGovernors = new Map<string, { own?: string; requires: ReadonlySet<string> }>();
  for (const [path, text] of pyprojects) {
    if (!isPyprojectFile(path)) continue;
    const read = text === undefined ? undefined : readPyprojectManifest(text);
    const pyproject = read?.kind === 'project' ? read : undefined;
    const own = pyproject?.name === undefined ? undefined : pypiPurl(pyproject.name);
    if (own !== undefined) pypiDeclared.add(own);
    const requires = new Set<string>();
    for (const { name } of pyproject?.requirements ?? []) {
      const purl = pypiPurl(name);
      if (purl !== undefined) requires.add(purl);
    }
    const slash = path.lastIndexOf('/');
    pypiGovernors.set(slash < 0 ? '' : path.slice(0, slash), {
      ...(own === undefined ? {} : { own }),
      requires,
    });
  }
  return { declared, owners, pypiDeclared, pypiGovernors };
}

/** The package name a bare specifier names, or undefined. */
function packageNameOf(specifier: string): string | undefined {
  if (specifier === '' || specifier.startsWith('.') || specifier.startsWith('/')) return undefined;
  if (specifier.startsWith('node:')) return undefined;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** The entry of the nearest directory at or above `file`'s directory that `owners` holds. */
function ownerOf<T>(file: string, owners: ReadonlyMap<string, T>): T | undefined {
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

/** Whether the module at carrier entry `k` (any entry when `k` is undefined) was not found. */
function notFound(properties: Readonly<Record<string, unknown>>, k: number | undefined): boolean {
  const status = properties['resolution_status'];
  const reason = properties['resolution_reason'];
  if (!Array.isArray(status) || !Array.isArray(reason)) return false;
  return status.some(
    (entry, i) =>
      (k === undefined || i === k) && entry === 'unresolved' && reason[i] === 'module-not-found',
  );
}

/** Python's half of attachPackageImports (U5b). */
function attachPython(op: ReplaceFileOp, scope: PackageScope): ReplaceFileOp {
  const governor = ownerOf(op.file, scope.pypiGovernors);
  const packages = new Map<string, NodeRow>();
  const edges: EdgeRow[] = [];
  for (const row of op.nodes) {
    if (row.label !== 'IMPORT') continue;
    const sourceText = row.properties['source_text'];
    if (typeof sourceText !== 'string' || sourceText.startsWith('.')) continue;
    const modules = sourceText.split(',');
    const reached = new Set<string>();
    for (const [k, module] of modules.entries()) {
      const head = module.trim().split('.')[0] ?? '';
      const purl = pypiPurl(head);
      if (purl === undefined || reached.has(purl)) continue;
      const stands = scope.pypiDeclared.has(purl)
        ? purl !== governor?.own
        : governor?.requires.has(purl) === true &&
          notFound(row.properties, modules.length === 1 ? undefined : k);
      if (!stands) continue;
      reached.add(purl);
      if (!packages.has(purl)) {
        packages.set(purl, {
          label: 'PACKAGE',
          key: purl,
          properties: { purl, ecosystem: 'pypi', name: head },
        });
      }
      edges.push({
        type: 'IMPORTS_PACKAGE',
        fromLabel: 'IMPORT',
        fromKey: row.key,
        toLabel: 'PACKAGE',
        toKey: purl,
        properties: {},
      });
    }
  }
  if (edges.length === 0) return op;
  return { ...op, nodes: [...op.nodes, ...packages.values()], edges: [...op.edges, ...edges] };
}

export function attachPackageImports(op: ReplaceFileOp, scope: PackageScope): ReplaceFileOp {
  // REAL
  if (/\.pyi?$/.test(op.file)) return attachPython(op, scope);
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
