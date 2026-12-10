/**
 * unresolved-import (U6d.1b part 2, BMO-144 acceptance 4; controller decisions 146, 155, 160 (3), 161
 * and 164a).
 */
import { makePackagePurl, type GraphNode, type GraphPayload } from '@cpg/model';
import {
  carrierNames,
  compareFindings,
  fileOf,
  findingAt,
  indexGraph,
  locate,
  uniqueOfType,
} from './graph';
import type { CarrierName, GraphIndex } from './graph';
import type { AnalyzeConfig, Finding, FindingSeverity, RuleOutcome } from './types';

/**
 * The modules no file defines because the runtime makes them (controller decision 161b): `os.path` is
 * the module os.py assigns to `sys.modules['os.path']`. A name whose module as written is an entry, or
 * starts with an entry followed by `.`, is never flagged. Add an entry only on a corpus run's evidence.
 */
// REAL
export const RUNTIME_MODULES: readonly string[] = ['os.path'];

function countKey(counts: Record<string, number>, key: string): void {
  const current = Object.hasOwn(counts, key) ? counts[key] : undefined;
  counts[key] = (current ?? 0) + 1;
}

function isFromImport(imp: GraphNode): boolean {
  const imported = imp.data?.['imported_names'];
  return Array.isArray(imported) && imported.length > 0;
}

function moduleAsWritten(imp: GraphNode, nameIndex: number): string {
  const source = imp.data?.['source_text'];
  if (typeof source !== 'string') return '';
  if (isFromImport(imp)) return source;
  const part = source.split(',')[nameIndex];
  return part === undefined ? source : part;
}

function described(imp: GraphNode, nameIndex: number, module: string): string {
  if (!isFromImport(imp)) return module;
  const imported = imp.data?.['imported_names'];
  const name: unknown = Array.isArray(imported) ? imported[nameIndex] : undefined;
  return `${typeof name === 'string' ? name : ''} from ${module}`;
}

function isRuntimeModule(module: string): boolean {
  for (const entry of RUNTIME_MODULES) {
    if (module === entry || module.startsWith(`${entry}.`)) return true;
  }
  return false;
}

function addTopLevel(names: Set<string>, segments: readonly string[]): void {
  if (segments.length >= 2) {
    const head = segments[0];
    if (head !== undefined) names.add(head);
    return;
  }
  const file = segments[0];
  if (segments.length !== 1 || file === undefined) return;
  if (file.endsWith('.pyi')) names.add(file.slice(0, -'.pyi'.length));
  else if (file.endsWith('.py')) names.add(file.slice(0, -'.py'.length));
}

function topLevelNames(index: GraphIndex): ReadonlySet<string> {
  const names = new Set<string>();
  for (const node of uniqueOfType(index, 'MODULE')) {
    const file = fileOf(node);
    if (file === undefined) continue;
    const segments = file.split('/');
    addTopLevel(names, segments);
    for (const [i, segment] of segments.entries()) {
      if (segment === 'src') addTopLevel(names, segments.slice(i + 1));
    }
  }
  return names;
}

function definesModule(module: string, topLevel: ReadonlySet<string>): boolean {
  if (module.startsWith('.')) return true;
  const head = module.split('.')[0] ?? '';
  return topLevel.has(head);
}

/** The purl of the package `module` names in `file`'s language, or undefined when it names none. */
function packagePurlOf(file: string, module: string): string | undefined {
  if (module.startsWith('.') || module.startsWith('/') || module.startsWith('node:'))
    return undefined;
  const python = /\.pyi?$/.test(file);
  const parts = module.split(python ? '.' : '/');
  const name = !python && module.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? '');
  try {
    return makePackagePurl({ ecosystem: python ? 'pypi' : 'npm', name });
  } catch {
    return undefined;
  }
}

/** Whether `module`'s package is first-party: declared, and the IMPORT's IMPORTS_PACKAGE target. */
function namesFirstParty(
  imp: GraphNode,
  module: string,
  index: GraphIndex,
  firstParty: ReadonlySet<string>,
): boolean {
  const purl = packagePurlOf(fileOf(imp) ?? '', module);
  if (purl === undefined || !firstParty.has(purl)) return false;
  return index.out('IMPORTS_PACKAGE', imp.id).some((edge) => edge.target === purl);
}

interface Workspace {
  readonly index: GraphIndex;
  readonly topLevel: ReadonlySet<string>;
  readonly firstParty: ReadonlySet<string>;
}

function flag(
  imp: GraphNode,
  reason: string,
  module: string,
  nameIndex: number,
  severity: FindingSeverity,
  findings: Finding[],
): void {
  const message = `unresolved import: ${described(imp, nameIndex, module)} (${reason})`;
  const finding = findingAt(imp, { ruleId: 'unresolved-import', severity }, message, []);
  if (finding !== undefined) findings.push(finding);
}

function classify(
  imp: GraphNode,
  name: CarrierName,
  workspace: Workspace,
  severity: FindingSeverity,
  counts: Record<string, number>,
  findings: Finding[],
): void {
  const module = moduleAsWritten(imp, name.index);
  if (isRuntimeModule(module)) {
    countKey(counts, 'runtime-module');
    return;
  }
  if (name.reason === 'module-not-found' && name.targetModule !== '') {
    countKey(counts, 'module-not-found-via-reexport');
    return;
  }
  if (name.reason === 'module-not-found') {
    if (
      definesModule(module, workspace.topLevel) ||
      namesFirstParty(imp, module, workspace.index, workspace.firstParty)
    ) {
      flag(imp, name.reason, module, name.index, severity, findings);
    } else {
      countKey(counts, 'module-not-found');
    }
    return;
  }
  if (name.reason === 'reexport-depth') {
    flag(imp, name.reason, module, name.index, 'info', findings);
    return;
  }
  if (name.reason === 'name-not-exported') {
    flag(imp, name.reason, module, name.index, severity, findings);
    return;
  }
  countKey(counts, name.reason === '' ? name.status : name.reason);
}

function edgeStatus(status: unknown): string {
  return typeof status === 'string' && status !== '' ? status : 'unknown';
}

/**
 * One finding per broken bound name of a module-level IMPORT, read from the resolution carrier.
 *
 * Reads each IMPORT (the first node of each id) whose `data.file` has a MODULE (`index.moduleOf`),
 * that a MODULE DECLARES (`index.declaredBy`: module level, a module-level `if` or `try` included; a
 * function or class body not) and that has a readable location (`locate`), whether or not it is
 * `is_type_only` or `is_main_only` (decisions 152, 164b: a broken one is still broken). Any other
 * IMPORT gives no finding and counts nothing.
 *
 * Its bound names whose answer wrote no edge are `carrierNames(imp)`. A name's module as written is
 * the IMPORT's `data.source_text` for a from-import (one whose `data.imported_names` is a non-empty
 * array); for a whole-module import (`import a.b, c`) it is the name's `index`-th `,`-separated part
 * of `source_text`, or the whole `source_text` when there is no such part; `''` when `source_text` is
 * not a string. Each carrier name, in index order:
 * - its module is in RUNTIME_MODULES or starts with an entry and `.` (decision 161b): not flagged,
 *   counts `runtime-module`, whatever its reason;
 * - reason `module-not-found` (146 (i)) with a `targetModule` (decision 161a): the statement's own
 *   module was found and the name died on a re-export, as `from io import StringIO` does through an
 *   unindexed C module: not flagged, counts `module-not-found-via-reexport`;
 * - reason `module-not-found` with no `targetModule`, when its module starts with `.` (a relative
 *   import) or the first `.`-separated segment T of its module is a top-level name the workspace
 *   defines: some MODULE's `data.file` is, from the workspace root or from below any directory named
 *   `src` (decision 131's source roots), `T.py`, `T.pyi`, or a path under `T/`. A finding at the
 *   config's severity. So too (schema version 15, ND-17) when its module names a first-party package:
 *   the package name (Python, a `.py` or `.pyi` file: the module's first `.`-separated segment; else
 *   the specifier's first `/`-separated segment, two for `@scope/`; none for one starting `.`, `/` or
 *   `node:`) makes a purl (`makePackagePurl`, PyPI or npm) that a DECLARES_PACKAGE edge targets and
 *   that an IMPORTS_PACKAGE edge of the IMPORT targets. Any other `module-not-found` (a third-party
 *   module, or an unindexed stdlib one, as `import numpy` with `.venv` excluded) counts
 *   `module-not-found`;
 * - reason `reexport-depth` (146 (iii), decision 161d): a finding at severity `info`, whatever the
 *   config says;
 * - reason `name-not-exported` (146 (ii), back on by decision 164a once U6c.2d's tuple-target and
 *   `type` alias MEMBERs landed): a finding at the config's severity;
 * - any other reason: not flagged, counts its `reason`, or its `status` when the reason is `''`
 *   (`module-binding`, `wildcard`, `no-definition`, ...).
 * A name that wrote an edge is no carrier name, so it never gives a finding.
 *
 * Message: `unresolved import: <what> (<reason>)`, `<what>` being `<name> from <module>` for a
 * from-import (`<name>` is `imported_names[index]`, `''` when that is not a string) and `<module>` for
 * a whole-module import. Located at the IMPORT (`findingAt`: its range, the whole statement; sprint 50
 * stop-list 4), `nodeIds` `[IMPORT id]`. Findings in `compareFindings` order.
 *
 * Skipped `{ IMPORTS }`, over the IMPORTs read: each of its IMPORTS edges by its `data.status`
 * (`unknown` when that is not a non-empty string), so `resolved` and `external` count too; each carrier
 * name not flagged by the key above; `no-edge` for an IMPORT with no IMPORTS edge and no carrier name.
 * So, over the IMPORTs read, the counts plus the findings are the IMPORTS edges plus the carrier names
 * plus the IMPORTs with neither.
 */
// REAL
export function unresolvedImports(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const firstParty = new Set<string>();
  for (const edge of payload.edges) {
    if (edge.type === 'DECLARES_PACKAGE') firstParty.add(edge.target);
  }
  const workspace: Workspace = { index, topLevel: topLevelNames(index), firstParty };
  const severity = config.rules['unresolved-import'].severity;
  const counts: Record<string, number> = {};
  const findings: Finding[] = [];

  for (const imp of uniqueOfType(index, 'IMPORT')) {
    const file = fileOf(imp);
    if (file === undefined || index.moduleOf(file) === undefined) continue;
    if (index.declaredBy(imp.id)?.type !== 'MODULE') continue;
    if (locate(imp) === undefined) continue;

    const edges = index.out('IMPORTS', imp.id);
    const names = carrierNames(imp);
    if (edges.length === 0 && names.length === 0) countKey(counts, 'no-edge');
    for (const edge of edges) countKey(counts, edgeStatus(edge.data?.['status']));
    for (const name of names) classify(imp, name, workspace, severity, counts, findings);
  }

  return { findings: findings.toSorted(compareFindings), skipped: { IMPORTS: counts } };
}
