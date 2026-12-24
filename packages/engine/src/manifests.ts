/**
 * The manifest pass (schema version 15, ND-17): one replace-file per package.json the walk admitted,
 * built from its text and the links `buildTsProject` computed for it. Pure: no I/O, no clock.
 *
 * npmManifestOp(path, revision_id, text, fields, seq, build) is the op:
 * - nodes: the MANIFEST (`file:<path>:MANIFEST:$root`; file, revision_id, ecosystem `npm`, root: the
 *   manifest's directory, `.` for the workspace root; status `ready`, or `error` when the text is
 *   unreadable or is no JSON object; name, version when strings; private when a boolean; entries), then
 *   one PACKAGE row per distinct purl the edges reach, in the order first reached.
 * - entries (schema version 28, loop 14 decision 665): the files its package is entered by, each once,
 *   as written, by code unit. Every string but the empty one, at any depth of an object or an array, of
 *   `main`, `exports`, `module`, `browser`, `types`, `typings`, `bin`, `source`, `react-native` and
 *   `svelte`, at the top of the file and in `publishConfig`, which replaces them when pnpm publishes. A
 *   key is none (`"./sub"` is what a user writes, not a file), nor is `directories.bin`, a directory. With
 *   no such string in `main` or `exports` at the top of the file, `index.js` too: what Node loads then in
 *   the workspace, whatever `publishConfig` says.
 * - edges: SOURCE_FILE to the manifest's FILE; DECLARES_PACKAGE to `name`'s PACKAGE when the name
 *   makes a purl; one REQUIRES per (dependency list, name) whose spec is a string and whose name
 *   makes a purl, in the lists' order (dependencies, devDependencies, peerDependencies,
 *   optionalDependencies) and each list's own order: `{ group, spec, link }`, link the kind of
 *   `fields.links`' entry for the name, `unread` when there is none (fields unknown, or no entry).
 * - an `error` MANIFEST has only its SOURCE_FILE edge, so a manifest that stops parsing retracts its
 *   packages.
 */
import { isRecord, MODULE_SCOPE, makeNodeId, type WorkspacePath } from '@cpg/model';
import type { PackageJsonFields, TsConfigUnknown } from '@cpg/resolve';
import type { EdgeRow, NodeRow, WriteOp } from '@cpg/store';
import { parseJsonc } from './ts-project';
import { npmPurl } from './util';

export type ManifestOp = WriteOp & { readonly kind: 'replace-file' };

const DEPENDENCY_GROUPS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

/** The fields of a package.json that name files its package is entered by. */
const ENTRY_FIELDS = [
  'main',
  'exports',
  'module',
  'browser',
  'types',
  'typings',
  'bin',
  'source',
  'react-native',
  'svelte',
] as const;

/** Every string in `value` but the empty one, at any depth. */
function stringsIn(value: unknown): readonly string[] {
  if (typeof value === 'string') return value === '' ? [] : [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(stringsIn) : [];
}

/** MANIFEST.entries of a package.json. */
function entriesOf(json: Readonly<Record<string, unknown>>): readonly string[] {
  const published = isRecord(json['publishConfig']) ? json['publishConfig'] : {};
  const named = [json, published].flatMap((from) =>
    ENTRY_FIELDS.flatMap((f) => stringsIn(from[f])),
  );
  const isNamed = stringsIn([json['main'], json['exports']]).length > 0;
  return [...new Set(isNamed ? named : [...named, 'index.js'])].toSorted();
}

function dirOf(path: WorkspacePath): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '.' : path.slice(0, slash);
}

export function npmManifestOp(
  path: WorkspacePath,
  revisionId: string,
  text: string | undefined,
  fields: PackageJsonFields | TsConfigUnknown | undefined,
  seq: number,
  build: string,
): ManifestOp {
  // REAL
  const id = makeNodeId({ form: 'scoped', path, kind: 'MANIFEST', scope: [MODULE_SCOPE] });
  const raw = text === undefined ? undefined : parseJsonc(text);
  const json = isRecord(raw) ? raw : undefined;
  const manifest: Record<string, string | boolean | readonly string[]> = {
    file: path,
    revision_id: revisionId,
    ecosystem: 'npm',
    root: dirOf(path),
    status: json === undefined ? 'error' : 'ready',
  };
  const edges: EdgeRow[] = [edge('SOURCE_FILE', id, 'FILE', path, {})];
  const packages = new Map<string, NodeRow>();
  const reach = (purl: string, name: string): void => {
    if (!packages.has(purl)) {
      packages.set(purl, {
        label: 'PACKAGE',
        key: purl,
        properties: { purl, ecosystem: 'npm', name },
      });
    }
  };
  if (json !== undefined) {
    const { name, version } = json;
    if (typeof name === 'string') manifest['name'] = name;
    if (typeof version === 'string') manifest['version'] = version;
    if (typeof json['private'] === 'boolean') manifest['private'] = json['private'];
    manifest['entries'] = entriesOf(json);
    const declared = typeof name === 'string' ? npmPurl(name) : undefined;
    if (declared !== undefined && typeof name === 'string') {
      reach(declared, name);
      edges.push(edge('DECLARES_PACKAGE', id, 'PACKAGE', declared, {}));
    }
    const links = fields?.kind === 'package' ? fields.links : undefined;
    for (const group of DEPENDENCY_GROUPS) {
      const list = json[group];
      if (!isRecord(list)) continue;
      for (const [dep, spec] of Object.entries(list)) {
        if (typeof spec !== 'string') continue;
        const purl = npmPurl(dep);
        if (purl === undefined) continue;
        reach(purl, dep);
        const link = links?.get(dep)?.kind ?? 'unread';
        edges.push(edge('REQUIRES', id, 'PACKAGE', purl, { group, spec, link }));
      }
    }
  }
  return {
    kind: 'replace-file',
    file: path,
    seq,
    revision_id: revisionId,
    build,
    nodes: [{ label: 'MANIFEST', key: id, properties: manifest }, ...packages.values()],
    edges,
  };
}

function edge(
  type: 'SOURCE_FILE' | 'DECLARES_PACKAGE' | 'REQUIRES',
  manifestId: string,
  toLabel: 'FILE' | 'PACKAGE',
  toKey: string,
  properties: Readonly<Record<string, string>>,
): EdgeRow {
  return { type, fromLabel: 'MANIFEST', fromKey: manifestId, toLabel, toKey, properties };
}

/** Whether `path` is a manifest the manifest pass reads: a package.json at any depth. */
export function isNpmManifest(path: WorkspacePath): boolean {
  // REAL
  return path === 'package.json' || path.endsWith('/package.json');
}
