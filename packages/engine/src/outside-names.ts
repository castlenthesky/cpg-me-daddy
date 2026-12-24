// What the files that the graph holds no code of say of its functions (loop 14 decisions 665 and 667). Read from
// disk when the workspace is analyzed, and kept nowhere: neither the graph nor a watch knows of them.
//
// Which files. Every JavaScript, TypeScript and Python file, and every file that may hold some beside other text
// (.vue, .svelte, .astro, .mdx, .marko, .html, .htm, .ipynb, .pyx, .pxd), below the root and of any size. Not those
// whose code the graph holds, whole; nor what git ignores; nor NEVER_SOURCE: other people's code, caches and
// built files. The config's `exclude` does not count: a file it leaves out may use a function.
//
// Two groups. `unread`: the graph has a FILE of it but no code, or damaged code. `imported`: the walk leaves it
// out. That is a test, or source in a folder with a name such as `build`.
//
// What is read of one, as text:
// - A JavaScript or TypeScript file of `imported`: each name in its `import .. from` and `export { .. } from`.
//   When it takes a module whole (`* as m`, `import(..)`, `require(..)`, `jest.requireActual(..)`,
//   `vi.importActual(..)`), every word of the file: any may be a member.
// - A Python file of `imported`: what its `from m import ..` binds, every name after a dot (`m.f`), and every
//   string that is a name or a path of names (`setattr(m, "f", ..)`, `patch("pkg.m.f")`). With
//   `from m import *`, every word.
// - Any other: every word.
// - `modules`: each module it may take a function of without writing the function's name.
//   - Its default export: `import run from './run'`, `{ default as run }`; `import type` does not count.
//   - One that a function hands on, as `lazy(() => import('./Page'))` does.
//   - In a file that writes `default` or exports something, each that `import(..)` or `require(..)` takes; and in
//     one that exports something, each it takes as `* as m`: it may give the module to a third file.
//   A relative one is a path from the root. Any other may be a package or an alias, so both are there.
// A comment in an import list does not hide the rest of the list.

import { access } from 'node:fs/promises';
import type { GraphPayload } from '@cpg/model';
import { analyze } from './analyze/analyze';
import { modulesOf } from './analyze/exported-function';
import type {
  AnalyzeConfig,
  AnalyzeResult,
  AnalyzeRuleId,
  FileNames,
  OutsideNames,
} from './analyze/types';
import { decodeSource } from './code-tier';
import { NEVER_SOURCE } from './walker/defaults';
import { trackedIgnored, type AskGit } from './walker/tracked';
import { walkWorkspace } from './walker/walker';

const SCRIPT = /\.[cm]?[jt]sx?$/;
const PYTHON = /\.pyi?$/;
/** Files that hold JavaScript or Python among something else. */
const MIXED = /\.(?:vue|svelte|astro|mdx|marko|html?|ipynb|pyx|pxd)$/;

const wordsIn = (text: string): readonly string[] =>
  text.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu) ?? [];

/** The `import .. from '..'` and `export { .. } from '..'` of a script: the names, and the module. */
const SCRIPT_FROM =
  /\b(?:import\b([^;'"()]*?)|export\s*(?:type\s*)?(\{[^}]*\}|\*\s*as\b[^;'"()]*?)\s*)\bfrom\s*['"]([^'"\n]*)['"]/g;
/** Its names take the default export: `run`, `{ default as run }`; not `type { A }` or `type A`. */
const SCRIPT_DEFAULT = /^\s*(?!type\s+[\p{ID_Start}$_{*])[\p{ID_Start}$_]|\bdefault\b/u;
const SCRIPT_STAR = /^(?!\s*type\b)[^*]*\*/;
const SCRIPT_EXPORTS = /\bexports?\b/;
/** A function that gives a module: `() => import('./Page')`. */
const SCRIPT_LAZY = /(?:=>|\breturn)\s*import\s*\(\s*['"]([^'"\n]*)['"]/g;
/** A script takes a module whole: any member it writes, or destructures, may be one of its functions. */
const SCRIPT_WHOLE = /\*\s*as\b|\b(?:import|require)(?:Actual|Original|Mock)?\s*[(<]/;
const SCRIPT_TAKES = /\b(?:import|require)(?:Actual)?\s*(?:<[^()]*>)?\(\s*['"]([^'"\n]*)['"]/g;
const PYTHON_IMPORT = /^[ \t]*from[ \t]+[\w.]+[ \t]+import\b(\s*\([^)]*\)|(?:[^\n\\]|\\\r?\n)*)/gm;
const PYTHON_MEMBER = /\.\s*([\p{ID_Start}_][\p{ID_Continue}]*)/gu;
/** A string that is a name, or a path of names: `setattr(module, "name", ..)`, `patch("pkg.mod.name")`. */
const PYTHON_NAMED = /["']([\p{ID_Start}_][\p{ID_Continue}.:]*)["']/gu;

const isCode = (path: string): boolean => SCRIPT.test(path) || PYTHON.test(path);

class Names implements FileNames {
  readonly names = new Set<string>();
  readonly modules = new Set<string>();

  addWords(text: string): void {
    for (const word of wordsIn(text)) this.names.add(word);
  }

  /** That `file` may take a function of `module` without its name. */
  private addModule(file: string, module: string): void {
    for (const one of modulesOf(file, module)) this.modules.add(one);
  }

  /** What the import statements of a script write; every word, when it takes a module whole. */
  addScript(file: string, source: string): void {
    // A comment in an import list can hide its end; one that a string only seems to start can hide a list.
    for (const text of [source, source.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ')]) {
      for (const [, imports, exports = '', module = ''] of text.matchAll(SCRIPT_FROM)) {
        const names = imports ?? exports;
        this.addWords(names);
        const isHandedOn = SCRIPT_STAR.test(names) && SCRIPT_EXPORTS.test(source);
        if (isHandedOn || SCRIPT_DEFAULT.test(names)) this.addModule(file, module);
      }
    }
    if (SCRIPT_WHOLE.test(source)) this.addWords(source);
    this.addTaken(file, source);
  }

  private addTaken(file: string, source: string): void {
    for (const [, module = ''] of source.matchAll(SCRIPT_LAZY)) this.addModule(file, module);
    if (!/\bdefault\b/.test(source) && !SCRIPT_EXPORTS.test(source)) return;
    for (const [, module = ''] of source.matchAll(SCRIPT_TAKES)) this.addModule(file, module);
  }

  addPython(source: string): void {
    for (const text of [source, source.replaceAll(/#[^\n]*/g, ' ')]) {
      for (const [, bound = ''] of text.matchAll(PYTHON_IMPORT)) {
        if (/^\s*\(?\s*\*/.test(bound)) this.addWords(source);
        this.addWords(bound);
      }
    }
    for (const [, name = ''] of source.matchAll(PYTHON_MEMBER)) this.names.add(name);
    for (const [, path = ''] of source.matchAll(PYTHON_NAMED)) this.addWords(path);
  }

  /** Every word: which of them name a function is not known. */
  addAll(file: string, source: string): void {
    // In a notebook a line ends in the two characters `\n`, which would stick to the next word.
    this.addWords(file.endsWith('.ipynb') ? source.replaceAll(/\\[nrt]/g, ' ') : source);
    for (const [, imports, exports = '', module = ''] of source.matchAll(SCRIPT_FROM)) {
      if (SCRIPT_DEFAULT.test(imports ?? exports)) this.addModule(file, module);
    }
    this.addTaken(file, source);
  }
}

/**
 * Reads every JavaScript, TypeScript and Python file below `root` whose code `payload` does not hold, and
 * every page or notebook that may hold some, but what git ignores and NEVER_SOURCE lists. One the graph has a
 * FILE of counts as unread, any other as left out. Never rejects: what cannot be read makes it not complete.
 */
// REAL
export async function readOutsideNames(
  payload: GraphPayload,
  root: string,
  askGit: AskGit = trackedIgnored,
): Promise<OutsideNames> {
  const files = new Map(
    payload.nodes.flatMap(({ type, data }) =>
      type === 'FILE' ? [[String(data?.['path']), data] as const] : [],
    ),
  );
  const imported = new Names();
  const unread = new Names();
  try {
    // A walk of a folder that is gone finds nothing, and says no more.
    await access(root);
    const walk = await walkWorkspace({
      root,
      languageOf: () => undefined,
      exclude: NEVER_SOURCE,
      // None is too large: one that is not read may name any function.
      maxFileSizeBytes: Number.MAX_SAFE_INTEGER,
      trackedIgnored: await askGit(root),
      only: (path) => {
        if (!isCode(path)) return MIXED.test(path);
        const file = files.get(path);
        return file?.['status'] !== 'ready' || file['syntax_error'] !== undefined;
      },
      onFile: ({ path }, bytes) => {
        const text = decodeSource(bytes);
        const isLeftOut = !files.has(path);
        const names = isLeftOut ? imported : unread;
        if (isLeftOut && PYTHON.test(path)) names.addPython(text);
        else if (isLeftOut && SCRIPT.test(path)) names.addScript(path, text);
        else names.addAll(path, text);
        return Promise.resolve();
      },
    });
    const isComplete = walk.unreadable.length === 0 && walk.trackedIgnored.failure === undefined;
    const read = walk.files.map((file) => `${file.path} ${file.revision_id}`);
    return { imported, unread, isComplete, revision: [isComplete, ...read].join('\n') };
  } catch {
    return { imported, unread, isComplete: false, revision: '' };
  }
}

const kept = new WeakMap<
  GraphPayload,
  WeakMap<AnalyzeConfig, { readonly revision: string | undefined; readonly result: AnalyzeResult }>
>();

export interface AnalyzeWorkspaceOptions {
  /** How to ask git which ignored files it tracks: the host's, with its own environment. */
  readonly askGit?: AskGit | undefined;
  /** The rules whose findings are asked for: a kept result does when none of them reads the files outside. */
  readonly rules?: ReadonlySet<AnalyzeRuleId>;
}

/**
 * `analyze` over a workspace on disk: what `cpg analyze` and graph_status both run, so that they say the same.
 * With unused-function's `exported` on it reads the files the graph holds no code of, each time, since no watch
 * hears of a change in them. The result is kept while `payload` and `config` live, until one of those files
 * changes.
 */
// REAL
export async function analyzeWorkspace(
  payload: GraphPayload,
  config: AnalyzeConfig,
  root: string,
  { askGit, rules }: AnalyzeWorkspaceOptions = {},
): Promise<AnalyzeResult> {
  const { enabled, exported } = config.rules['unused-function'];
  const byConfig = kept.get(payload) ?? new WeakMap();
  kept.set(payload, byConfig);
  const last = byConfig.get(config);
  if (last !== undefined && rules?.has('unused-function') === false) return last.result;
  const outside = enabled && exported ? await readOutsideNames(payload, root, askGit) : undefined;
  if (last !== undefined && last.revision === outside?.revision) return last.result;
  const result = analyze(payload, config, outside);
  byConfig.set(config, { revision: outside?.revision, result });
  return result;
}
