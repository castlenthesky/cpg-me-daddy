/**
 * The dependency rules (schema version 15, ND-17, U7): `undeclared-dependency` and `unused-dependency`,
 * read from MANIFEST, PACKAGE, REQUIRES and IMPORTS_PACKAGE. Expected values come from this doc
 * comment, never from this code.
 *
 * **Governor.** A file's ecosystem is `pypi` when its path ends in `.py` or `.pyi`, else `npm`. Its
 * governor is the MANIFEST (the first node of each id) whose `data.ecosystem` is that ecosystem and whose
 * `data.root` is the longest directory the file is under (`.` is above every file; `D` when the file
 * starts with `D + '/'`; the first in payload order when two of one ecosystem share a root); none when
 * no MANIFEST of its ecosystem is above it. Its chain is every MANIFEST
 * of its ecosystem whose root it is under, the governor first: a dependency an ancestor declares is
 * installed for its members too (Node's resolution walks up `node_modules`; a workspace root's
 * dependencies serve every member).
 *
 * A MANIFEST's name for a finding is its `data.file` (a string; else its id). A PACKAGE's name is its
 * `data.name` (a string; else its id).
 */
import { compareCodeUnits, isWorkspacePath, type GraphNode, type GraphPayload } from '@cpg/model';
import { packageNameOf } from '../util';
import { compareFindings, fileOf, findingAt, indexGraph, locate, uniqueOfType } from './graph';
import type { GraphIndex } from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome } from './types';

function count(counts: Record<string, number>, key: string): void {
  counts[key] = (Object.hasOwn(counts, key) ? (counts[key] ?? 0) : 0) + 1;
}

function text(node: GraphNode | undefined, key: string): string | undefined {
  const value = node?.data?.[key];
  return typeof value === 'string' ? value : undefined;
}

/** Each ecosystem's MANIFESTs, root to node (the first node of each id). */
export function manifestsOf(index: GraphIndex): Map<string, Map<string, GraphNode>> {
  const byEcosystem = new Map<string, Map<string, GraphNode>>();
  for (const node of uniqueOfType(index, 'MANIFEST')) {
    const ecosystem = text(node, 'ecosystem');
    const root = text(node, 'root');
    if (ecosystem === undefined || root === undefined) continue;
    const roots = byEcosystem.get(ecosystem) ?? new Map<string, GraphNode>();
    if (!roots.has(root)) roots.set(root, node);
    byEcosystem.set(ecosystem, roots);
  }
  return byEcosystem;
}

/** The file's chain: each MANIFEST of its ecosystem whose root it is under, the governor first. */
export function chainOf(
  file: string,
  manifests: ReadonlyMap<string, ReadonlyMap<string, GraphNode>>,
): GraphNode[] {
  const roots = manifests.get(/\.pyi?$/.test(file) ? 'pypi' : 'npm');
  if (roots === undefined) return [];
  const chain: GraphNode[] = [];
  for (let cut = file.lastIndexOf('/'); cut > 0; cut = file.lastIndexOf('/', cut - 1)) {
    const found = roots.get(file.slice(0, cut));
    if (found !== undefined) chain.push(found);
  }
  const top = roots.get('.');
  if (top !== undefined) chain.push(top);
  return chain;
}

/** `@types/<n>` for P's name: a scoped `@s/x` is `s__x`. */
function typesNameOf(name: string): string {
  return `@types/${name.startsWith('@') ? name.slice(1).replace('/', '__') : name}`;
}

const manifestName = (node: GraphNode): string => text(node, 'file') ?? node.id;
const packageName = (index: GraphIndex, id: string): string => text(index.node(id), 'name') ?? id;

function compareImports(a: GraphNode, b: GraphNode): number {
  const la = locate(a);
  const lb = locate(b);
  if (la === undefined || lb === undefined) return compareCodeUnits(a.id, b.id);
  return (
    compareCodeUnits(la.file, lb.file) ||
    la.range.startRow - lb.range.startRow ||
    la.range.startColumn - lb.range.startColumn ||
    compareCodeUnits(a.id, b.id)
  );
}

/**
 * undeclared-dependency: an import of a package its governing manifest does not require.
 *
 * Reads each IMPORT (the first node of each id) with a `data.file` and a location (`locate`), at any
 * depth, and each distinct target P of its IMPORTS_PACKAGE edges, in edge order:
 * - the file has no governor: counts `no-manifest`;
 * - its governor's `data.status` is not `ready`: counts `manifest-error`;
 * - the governor has a DECLARES_PACKAGE edge to P, or some MANIFEST of the file's chain has a REQUIRES
 *   edge (any `group`) to P or to a PACKAGE named `@types/<n>`, where `<n>` is P's name, a scoped
 *   `@s/x` written `s__x` (a types package declares a module the runtime provides, as the VS Code host
 *   provides `vscode`): nothing;
 * - else the pair (governor, P) is undeclared.
 * One finding per undeclared pair, at the config's severity, located at its first IMPORT (`findingAt`) in
 * `compareFindings` order of those IMPORTs' locations (file, start row, start column; then id), its
 * `nodeIds` that IMPORT, then the pair's other IMPORTs in that order. Message:
 * `undeclared dependency: <manifest> does not require <package> (<n> import)`, `imports` when `<n>`,
 * the number of the pair's IMPORTs, is not 1.
 * Findings in `compareFindings` order. Skipped `{ IMPORTS_PACKAGE: counts }`.
 */
// REAL
export function undeclaredDependencies(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const manifests = manifestsOf(index);
  const counts: Record<string, number> = {};
  const pairs = new Map<string, { governor: GraphNode; target: string; imports: GraphNode[] }>();
  for (const imp of uniqueOfType(index, 'IMPORT')) {
    const file = fileOf(imp);
    if (file === undefined || locate(imp) === undefined) continue;
    const targets = new Set(index.out('IMPORTS_PACKAGE', imp.id).map((edge) => edge.target));
    const chain = chainOf(file, manifests);
    const governor = chain[0];
    for (const target of targets) {
      if (governor === undefined) {
        count(counts, 'no-manifest');
        continue;
      }
      if (text(governor, 'status') !== 'ready') {
        count(counts, 'manifest-error');
        continue;
      }
      const types = typesNameOf(packageName(index, target));
      const declared =
        index.out('DECLARES_PACKAGE', governor.id).some((edge) => edge.target === target) ||
        chain.some((manifest) =>
          index
            .out('REQUIRES', manifest.id)
            .some((edge) => edge.target === target || packageName(index, edge.target) === types),
        );
      if (declared) continue;
      const key = `${governor.id}\n${target}`;
      const pair = pairs.get(key) ?? { governor, target, imports: [] };
      pair.imports.push(imp);
      pairs.set(key, pair);
    }
  }
  const findings: Finding[] = [];
  const { severity } = config.rules['undeclared-dependency'];
  for (const { governor, target, imports } of pairs.values()) {
    const [first, ...rest] = imports.toSorted(compareImports);
    if (first === undefined) continue;
    const n = imports.length;
    const message =
      `undeclared dependency: ${manifestName(governor)} does not require ` +
      `${packageName(index, target)} (${String(n)} ${n === 1 ? 'import' : 'imports'})`;
    const finding = findingAt(
      first,
      { ruleId: 'undeclared-dependency', severity },
      message,
      rest.map((node) => node.id),
    );
    if (finding !== undefined) findings.push(finding);
  }
  return { findings: findings.toSorted(compareFindings), skipped: { IMPORTS_PACKAGE: counts } };
}

/**
 * unused-dependency: an npm runtime dependency no import of its package, and no resolve call, uses.
 *
 * Reads each MANIFEST (the first node of each id) whose `data.status` is `ready`, and each of its
 * REQUIRES edges to a PACKAGE P, in edge order:
 * - out of scope, never a finding and never counted (they are not unknowns, so the frontier stays
 *   empty for them): a MANIFEST whose `data.ecosystem` is not `npm` (an import name need not be the
 *   distribution's name), an edge whose `data.group` is not `dependencies` (scripts and tools use the
 *   others without an import), and a P whose name starts with `@types/`;
 * - some IMPORT whose file is of the MANIFEST's ecosystem and under its root (its chain holds the
 *   MANIFEST) has an IMPORTS_PACKAGE edge to P: nothing;
 * - some CALL of such a file has a `data.resolves_module` (`require.resolve('<pkg>/x')`,
 *   `import.meta.resolve('<pkg>')`; loop 13 decision 587) that names P by P's `data.name`: its first
 *   `/` segment, or its first two when it starts with `@`; one that is empty or starts with `.`, `/` or
 *   `node:` names no package: nothing;
 * - else a finding, at the config's severity: file the MANIFEST's `data.file`, range `0:0-0:0` (a
 *   MANIFEST has no range: the start of its file), `nodeIds` [MANIFEST id, P's id]. A MANIFEST with no
 *   string `data.file` gives none and counts `unlocated`. Message:
 *   `unused dependency: <manifest> requires <package> in dependencies, and no import of it uses it`.
 * Findings in `compareFindings` order. Skipped `{ REQUIRES: counts }`.
 */
// REAL
export function unusedDependencies(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const manifests = manifestsOf(index);
  const used = new Set<string>();
  for (const imp of uniqueOfType(index, 'IMPORT')) {
    const file = fileOf(imp);
    if (file === undefined) continue;
    for (const manifest of chainOf(file, manifests)) {
      for (const edge of index.out('IMPORTS_PACKAGE', imp.id)) {
        used.add(`${manifest.id}\n${edge.target}`);
      }
    }
  }
  const resolved = new Set<string>();
  for (const call of uniqueOfType(index, 'CALL')) {
    const name = packageNameOf(text(call, 'resolves_module') ?? '');
    const file = name === undefined ? undefined : fileOf(call);
    if (file === undefined) continue;
    for (const manifest of chainOf(file, manifests)) resolved.add(`${manifest.id}\n${name}`);
  }
  const counts: Record<string, number> = {};
  const findings: Finding[] = [];
  const { severity } = config.rules['unused-dependency'];
  for (const manifest of uniqueOfType(index, 'MANIFEST')) {
    if (text(manifest, 'status') !== 'ready' || text(manifest, 'ecosystem') !== 'npm') continue;
    for (const edge of index.out('REQUIRES', manifest.id)) {
      if (edge.data?.['group'] !== 'dependencies') continue;
      const name = packageName(index, edge.target);
      if (name.startsWith('@types/') || used.has(`${manifest.id}\n${edge.target}`)) continue;
      if (resolved.has(`${manifest.id}\n${name}`)) continue;
      const file = text(manifest, 'file');
      if (file === undefined || !isWorkspacePath(file)) {
        count(counts, 'unlocated');
        continue;
      }
      findings.push({
        ruleId: 'unused-dependency',
        severity,
        message: `unused dependency: ${file} requires ${name} in dependencies, and no import of it uses it`,
        file,
        range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 },
        nodeIds: [manifest.id, edge.target],
      });
    }
  }
  return { findings: findings.toSorted(compareFindings), skipped: { REQUIRES: counts } };
}
