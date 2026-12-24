/**
 * The pyproject.toml half of the manifest pass (schema version 15, ND-17, U5a). Pure.
 *
 * `readPyprojectManifest(text)` reads a TOML subset, never guessing:
 * - `[project]`: `name` and `version` when each is one single-line string (basic `"..."` with `\"`
 *   and `\\` escapes, or literal `'...'`); `dependencies` when it is an array of such strings, on
 *   one line or many, with comments and a trailing comma.
 * - `[project.optional-dependencies]`: each `<extra> = [ ... ]` array, as `dependencies` is read.
 * - `[tool.uv.sources]`: each `<name> = { ... }` inline table on one line; `workspace = true` in it
 *   makes the name a workspace source, anything else a source of another kind.
 * - Comments and blank lines anywhere; every other key and table is skipped (an array of strings
 *   whole, anything else line by line). A `dependencies` or extra array that never closes, or that
 *   holds anything but such strings, makes the whole text `unknown`.
 * Each requirement string's name is its leading PEP 508 name (`[A-Za-z0-9]` then `[A-Za-z0-9._-]*`
 * ending alphanumeric); a string with none is skipped. `group` is `dependencies` or
 * `optional-dependencies.<extra>`.
 *
 * `pypiManifestOp(path, revision_id, text, seq, build)` is the replace-file, as npmManifestOp's but
 * with ecosystem `pypi` (no `private`): status `error` (only SOURCE_FILE) when the text is
 * undefined or unknown; `entries`, when there is one (schema version 28, loop 14 decision 665): the object
 * reference of each entry point (`pkg.cli:main`), trimmed, each once, by code unit: every string of the
 * tables project.scripts, project.gui-scripts, project.entry-points.<group>, tool.poetry.scripts and
 * tool.poetry.plugins.<group>, and the `reference` or `callable` of a script Poetry writes as a table,
 * however TOML writes them (toml.ts; none from the few texts it does not read, such as one with a bare
 * date); `private_names`, when there is one, the words of the whole text that start with
 * `_`, but `_` and dunders (loop 13 decision 625: a script or a tool's setting may name a function); DECLARES_PACKAGE to `name`'s purl when it makes one; one REQUIRES
 * `{ group, spec, link }` per requirement whose name makes a purl, in reading order (dependencies,
 * then each extra in file order), spec the string trimmed. link: `workspace` when the name
 * (normalized) is a workspace source; `unread` when it has a source of another kind or the spec is
 * a direct reference (holds `@`); else `remote`. PACKAGE rows as npm's: one per purl, first reached
 * first, named as first written.
 */
import { MODULE_SCOPE, makeNodeId, type WorkspacePath } from '@cpg/model';
import type { EdgeRow, NodeRow, WriteOp } from '@cpg/store';
import { readToml, type TomlValue } from './toml';
import { pypiPurl } from './util';

export type PyprojectManifest =
  | {
      readonly kind: 'project';
      readonly name?: string;
      readonly version?: string;
      readonly requirements: readonly {
        readonly group: string;
        readonly name: string;
        readonly spec: string;
      }[];
      /** Normalized names with a `[tool.uv.sources]` entry: true when `workspace = true`. */
      readonly sources: ReadonlyMap<string, boolean>;
    }
  | { readonly kind: 'unknown' };

type Requirement = { readonly group: string; readonly name: string; readonly spec: string };

const PEP508_NAME = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)/;
const KEY = /^([A-Za-z0-9_-]+|"[^"\\\n]*"|'[^'\n]*')[ \t]*=[ \t]*/;

/** One single-line string at `text[at]`, basic or literal; undefined when none is there. */
function readString(text: string, at: number): { value: string; end: number } | undefined {
  const quote = text[at];
  if (quote !== '"' && quote !== "'") return undefined;
  if (text.startsWith(quote.repeat(3), at)) return undefined;
  let value = '';
  for (let i = at + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n') return undefined;
    if (ch === quote) return { value, end: i + 1 };
    if (quote === '"' && ch === '\\') {
      const next = text[i + 1];
      if (next !== '"' && next !== '\\') return undefined;
      value += next;
      i += 1;
    } else {
      value += ch;
    }
  }
  return undefined;
}

/** Steps over spaces, newlines and comments from `at`. */
function skip(text: string, at: number): number {
  let i = at;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
    } else if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else {
      break;
    }
  }
  return i;
}

/** A string array at `text[at]` (its `[`): its strings, or undefined when it is no such array. */
function readArray(text: string, at: number): { values: string[]; end: number } | undefined {
  const values: string[] = [];
  let i = skip(text, at + 1);
  while (i < text.length) {
    if (text[i] === ']') return { values, end: i + 1 };
    const str = readString(text, i);
    if (str === undefined) return undefined;
    values.push(str.value);
    i = skip(text, str.end);
    if (text[i] === ',') i = skip(text, i + 1);
    else if (text[i] !== ']') return undefined;
  }
  return undefined;
}

function normalized(name: string): string {
  return name.toLowerCase().replaceAll(/[-_.]+/g, '-');
}

function requirementsOf(group: string, values: readonly string[]): Requirement[] {
  return values.flatMap((value) => {
    const name = PEP508_NAME.exec(value)?.[1];
    return name === undefined ? [] : [{ group, name, spec: value.trim() }];
  });
}

export function readPyprojectManifest(source: string): PyprojectManifest {
  // REAL
  const text = source.replaceAll('\r\n', '\n');
  let table = '';
  let name: string | undefined;
  let version: string | undefined;
  const dependencies: Requirement[] = [];
  const extras: Requirement[] = [];
  const sources = new Map<string, boolean>();
  let i = 0;
  while (i < text.length) {
    i = skip(text, i);
    if (i >= text.length) break;
    const newline = text.indexOf('\n', i);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(i, lineEnd);
    if (line.startsWith('[')) {
      const header = /^\[([^[\]]*)\][ \t]*(?:#.*)?$/.exec(line);
      table = header?.[1] === undefined ? '' : header[1].trim();
      i = lineEnd;
      continue;
    }
    const key = KEY.exec(line);
    const rawKey = key?.[1];
    if (key === null || rawKey === undefined) {
      i = lineEnd;
      continue;
    }
    const keyName = /^["']/.test(rawKey) ? rawKey.slice(1, -1) : rawKey;
    const at = i + key[0].length;
    if (table === 'tool.uv.sources') {
      const inline = /^\{([^}\n]*)\}/.exec(text.slice(at, lineEnd));
      if (inline?.[1] !== undefined) {
        sources.set(normalized(keyName), /(?:^|[\s,])workspace[ \t]*=[ \t]*true\b/.test(inline[1]));
      }
      i = lineEnd;
      continue;
    }
    if (table === 'project' && (keyName === 'name' || keyName === 'version')) {
      const str = readString(text, at);
      if (str !== undefined && keyName === 'name') name = str.value;
      if (str !== undefined && keyName === 'version') version = str.value;
      i = lineEnd;
      continue;
    }
    const read =
      (table === 'project' && keyName === 'dependencies') ||
      table === 'project.optional-dependencies';
    if (text[at] !== '[') {
      i = lineEnd;
      continue;
    }
    const array = readArray(text, at);
    if (array === undefined) {
      if (read) return { kind: 'unknown' };
      i = lineEnd;
      continue;
    }
    if (read && table === 'project')
      dependencies.push(...requirementsOf('dependencies', array.values));
    else if (read) extras.push(...requirementsOf(`optional-dependencies.${keyName}`, array.values));
    i = array.end;
  }
  return {
    kind: 'project',
    ...(name === undefined ? {} : { name }),
    ...(version === undefined ? {} : { version }),
    requirements: [...dependencies, ...extras],
    sources,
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

/** The values of the table at `path` below `from`; none when there is no table there. */
function valuesAt(from: TomlValue | undefined, path: readonly string[]): readonly TomlValue[] {
  let at = from;
  for (const key of path) at = at instanceof Map ? at.get(key) : undefined;
  return at instanceof Map ? [...at.values()] : [];
}

/** MANIFEST.entries of a pyproject.toml. */
function entriesOf(text: string): readonly string[] {
  const toml = readToml(text);
  const groups = [
    ...valuesAt(toml, ['project', 'entry-points']),
    ...valuesAt(toml, ['tool', 'poetry', 'plugins']),
  ];
  const points = [
    ...valuesAt(toml, ['project', 'scripts']),
    ...valuesAt(toml, ['project', 'gui-scripts']),
    ...valuesAt(toml, ['tool', 'poetry', 'scripts']),
    ...groups.flatMap((group) => valuesAt(group, [])),
  ];
  const references = points
    .flatMap((point) =>
      point instanceof Map ? [point.get('reference'), point.get('callable')] : [point],
    )
    .flatMap((point) => (typeof point === 'string' ? [point.trim()] : []));
  return [...new Set(references)].filter((reference) => reference !== '').toSorted();
}

function privateNamesOf(text: string): readonly string[] {
  const words = new Set(text.match(/(?<!\p{ID_Continue})_\p{ID_Continue}+/gu));
  return [...words].filter((word) => !/^__.+__$/.test(word)).toSorted();
}

export function pypiManifestOp(
  path: WorkspacePath,
  revisionId: string,
  text: string | undefined,
  seq: number,
  build: string,
): WriteOp & { readonly kind: 'replace-file' } {
  // REAL
  const id = makeNodeId({ form: 'scoped', path, kind: 'MANIFEST', scope: [MODULE_SCOPE] });
  const read = text === undefined ? undefined : readPyprojectManifest(text);
  const project = read?.kind === 'project' ? read : undefined;
  const slash = path.lastIndexOf('/');
  const manifest: Record<string, string | readonly string[]> = {
    file: path,
    revision_id: revisionId,
    ecosystem: 'pypi',
    root: slash < 0 ? '.' : path.slice(0, slash),
    status: project === undefined ? 'error' : 'ready',
  };
  const edges: EdgeRow[] = [edge('SOURCE_FILE', id, 'FILE', path, {})];
  const packages = new Map<string, NodeRow>();
  const reach = (purl: string, name: string): void => {
    if (!packages.has(purl)) {
      packages.set(purl, {
        label: 'PACKAGE',
        key: purl,
        properties: { purl, ecosystem: 'pypi', name },
      });
    }
  };
  if (project !== undefined) {
    if (project.name !== undefined) manifest['name'] = project.name;
    if (project.version !== undefined) manifest['version'] = project.version;
    const entries = entriesOf(text ?? '');
    if (entries.length > 0) manifest['entries'] = entries;
    const privateNames = privateNamesOf(text ?? '');
    if (privateNames.length > 0) manifest['private_names'] = privateNames;
    const declared = project.name === undefined ? undefined : pypiPurl(project.name);
    if (declared !== undefined && project.name !== undefined) {
      reach(declared, project.name);
      edges.push(edge('DECLARES_PACKAGE', id, 'PACKAGE', declared, {}));
    }
    for (const { group, name, spec } of project.requirements) {
      const purl = pypiPurl(name);
      if (purl === undefined) continue;
      reach(purl, name);
      const source = project.sources.get(normalized(name));
      const link =
        source === true
          ? 'workspace'
          : source === false || spec.includes('@')
            ? 'unread'
            : 'remote';
      edges.push(edge('REQUIRES', id, 'PACKAGE', purl, { group, spec, link }));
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
