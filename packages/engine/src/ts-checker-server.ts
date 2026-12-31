// REAL (U9.1.2, controller decision 546): the TypeScript checker's server, the process the
// `ts-checker` link (@cpg/resolve TsCheckerResolver) talks to. It runs as `node -e
// TS_CHECKER_SOURCE <typescript>`, so it ships inside whatever bundle holds the engine, as the
// Python validator's worker does (`python -c`). `tsCheckerServer` must stay SELF-CONTAINED: its
// source text is all the child process gets, so it may reference nothing outside its own body
// (only `require` and `process`, which `node -e` provides). The type imports below are erased.
import type * as Fs from 'node:fs';
import type * as Path from 'node:path';
import type * as Url from 'node:url';
import type * as Ts from 'typescript';
/**
 * Decision 546. `tsPath` is the `typescript` module's path (its package directory or its
 * `lib/typescript.js`); `require(tsPath)` failing exits with code 3 before reading anything.
 *
 * Transport: Language Server Protocol base framing (`Content-Length: <n>\r\n\r\n` then n UTF-8
 * bytes of JSON-RPC 2.0) on stdin and stdout; stdout carries nothing else.
 *
 * Requests:
 * - `initialize`: answered at once `{ capabilities: { textDocumentSync: 1, definitionProvider:
 *   true, typeDefinitionProvider: true } }`; the root is `params.rootUri`'s path. Just BEFORE the
 *   answer the server sends `$/progress` `{ token: 'cpg-ts-load', value: { kind: 'begin', title:
 *   'loading TypeScript projects' } }`, so the client's LanguageServer counts the token while the
 *   life is still starting and moves it to warming, never ready, on the answer (sent after the
 *   answer, it reached a client that had already let asks through: they queued behind the load
 *   and timed out; measured on private-ts, decision 542).
 * - On the `initialized` notification, on a later turn of the event loop (so `begin` is written
 *   first): every `tsconfig.json` at or under the root, in no directory named `node_modules` and in
 *   no directory whose name starts with `.`, is a PROJECT: its compiler options, file names and
 *   project references as `ts.getParsedCommandLineOfConfigFile` reads them (one it cannot read is
 *   no project). Each project's LanguageService builds its Program once (`getProgram()`) and its type checker (`getTypeChecker()`, so no
 *   first ask pays for binding the program), with
 *   `useSourceOfProjectReferenceRedirect` true (tsserver's rule: a referenced project's sources,
 *   never its built declarations). Then `$/progress` `{ token: 'cpg-ts-load', value: { kind: 'end'
 *   } }`, sent whether or not a project failed.
 * - A file's project is the PROJECT whose `tsconfig.json` is nearest at or above the file's directory;
 *   with none, one INFERRED project (options `{ target: ES2022, module: ESNext,
 *   moduleResolution: Bundler, strict: true, allowJs: false }`). A file asked about that is not
 *   among its project's file names is added to them.
 * - `textDocument/definition` and `textDocument/typeDefinition` (`{ textDocument: { uri },
 *   position: { line, character } }`, 0-based UTF-16 offsets): the project's
 *   `getDefinitionAtPosition` or `getTypeDefinitionAtPosition` at that point of the file's text,
 *   answered as an array of LSP Locations (`{ uri: file URL of fileName, range: textSpan's start
 *   and end as { line, character } }`), in the order the service gives; `[]` when it gives none, the
 *   file is not in the program, or the point is past the file's text. For `definition` only: when any of its definitions has kind
 *   `class`, the ones with kind `constructor` are dropped (a `new X()` links the class, as ts-path
 *   does).
 * - `shutdown`: answered `null`. Any other request: error `-32601`. A request whose handler throws:
 *   error `-32603` with the thrown message.
 *
 * Paths: every file path, the root's included, is spelled by its realpath (a file that does not
 * exist: its directory's realpath and its own name), so a symlinked root (macOS's `/var`) and the
 * paths TypeScript resolves agree.
 *
 * Each project's host gives a project version that moves when any text the client set changes or the
 * project gains a file, so the program is checked again only then (tsserver's rule).
 *
 * Notifications: `textDocument/didOpen` (`textDocument.text`) and `textDocument/didChange` (full
 * sync: the last `contentChanges` entry's `text`) set the file's text, which every project then
 * reads in place of the disk's and treats as a new version (a text equal to the one the projects were
 * last given changes nothing, so opening a file costs no new Program; the disk's text of the moment is
 * never asked, for it may be a later one); `textDocument/didClose` drops it (the
 * disk's text again). `exit`, and stdin closing, end the process with code 0. Any other notification is ignored.
 *
 * `cpg/files` (loop 15 decision 770): `{ directories: { '<path under the root, or .>': [<name>, ...] } }`, each
 * folder cpg listed with its names, `<name>/` for what is no regular file. From then on what is in those
 * folders is what the list says, whatever the disk has: whether a file or a folder is there, what `include`
 * finds, which `tsconfig.json` there are. The disk still says what a folder with no list of its own holds
 * (`node_modules`, an ignored one) and what a name that is no regular file leads to. When a name came or went
 * since the projects were loaded, or a `.json` they read has another text, they are loaded again, once,
 * at the next request for a definition, between a `begin` and an `end` as the first time.
 */
function tsCheckerServer(tsPath: string): void {
  // REAL. Self-contained: see the file's header.
  /* oxlint-disable typescript/no-require-imports, typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion -- the child process's only way in */
  let ts: typeof Ts;
  try {
    ts = require(tsPath) as typeof Ts;
  } catch {
    process.exit(3);
    return;
  }
  const fs = require('node:fs') as typeof Fs;
  const path = require('node:path') as typeof Path;
  const url = require('node:url') as typeof Url;
  /* oxlint-enable typescript/no-require-imports, typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion */

  type Json = Record<string, unknown>;
  interface Project {
    readonly dir: string;
    readonly names: Set<string>;
    readonly service: Ts.LanguageService;
  }
  const TOKEN = 'cpg-ts-load';
  const BEGIN = { kind: 'begin', title: 'loading TypeScript projects' };
  const INFERRED: Ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    allowJs: false,
  };
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the child gets this body only
  const isObject = (v: unknown): v is Json =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

  const send = (message: Json): void => {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    process.stdout.write(
      Buffer.concat([Buffer.from(`Content-Length: ${String(body.length)}\r\n\r\n`, 'ascii'), body]),
    );
  };

  /** A path spelled by its realpath, or by that of the nearest directory above it that exists. */
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      const dir = path.dirname(p);
      return dir === p ? p : path.join(real(dir), path.basename(p));
    }
  };

  let root = '';
  const texts = new Map<string, string>();
  const versions = new Map<string, string>();
  let edits = 0;
  /** Each folder cpg listed, by its absolute path, with its names. */
  const given = new Map<string, ReadonlySet<string>>();
  /** What the projects were given of each file of the root: its text, null when not there, undefined when only asked for. */
  const held = new Map<string, string | null | undefined>();
  /** The names the projects were given of each folder. */
  const seen = new Map<string, ReadonlySet<string>>();
  let isStale = false;

  /** What cpg's list says `p` is; `disk` when it says nothing, or that it is no regular file. */
  function kindOf(p: string): 'file' | 'folder' | 'none' | 'disk' {
    for (let at = p; at !== root && at !== path.dirname(at); at = path.dirname(at)) {
      const names = given.get(path.dirname(at));
      if (names === undefined) continue;
      const name = path.basename(at);
      if (names.has(`${name}/`)) return at === p && given.has(p) ? 'folder' : 'disk';
      return at === p && names.has(name) ? 'file' : 'none';
    }
    return given.has(p) ? 'folder' : 'disk';
  }
  const isOurs = (f: string): boolean =>
    f.startsWith(root + path.sep) && !f.includes(`${path.sep}node_modules${path.sep}`);

  function fileExists(f: string): boolean {
    const kind = kindOf(f);
    const is = kind === 'file' || (kind === 'disk' && (texts.has(f) || ts.sys.fileExists(f)));
    if (isOurs(f) && !held.has(f)) held.set(f, is ? undefined : null);
    return is;
  }
  function readFile(f: string, encoding?: string): string | undefined {
    const text = texts.get(f) ?? (kindOf(f) === 'none' ? undefined : ts.sys.readFile(f, encoding));
    if (isOurs(f)) held.set(f, text ?? null);
    return text;
  }
  function directoryExists(d: string): boolean {
    const kind = kindOf(d);
    return kind === 'folder' || (kind === 'disk' && ts.sys.directoryExists(d));
  }
  /** The names in a folder, `<name>/` for what is no regular file; none when it cannot be listed. */
  function namesIn(dir: string): ReadonlySet<string> {
    let names = given.get(dir);
    if (names === undefined) {
      let entries: Fs.Dirent[] = [];
      try {
        entries = kindOf(dir) === 'none' ? [] : fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        // as an empty one
      }
      names = new Set(entries.map((entry) => (entry.isFile() ? entry.name : `${entry.name}/`)));
    }
    if (isOurs(path.join(dir, 'x'))) seen.set(dir, names);
    return names;
  }
  function entriesIn(folder: string): { files: string[]; directories: string[] } {
    const files: string[] = [];
    const directories: string[] = [];
    const dir = path.resolve(folder);
    for (const entry of [...namesIn(dir)].toSorted()) {
      const name = entry.replace(/\/$/, '');
      const at = path.join(dir, name);
      if (name === entry || ts.sys.fileExists(at)) files.push(name);
      else if (directoryExists(at)) directories.push(name);
    }
    return { files, directories };
  }
  type MatchFiles = (
    dir: string,
    extensions: readonly string[] | undefined,
    excludes: readonly string[] | undefined,
    includes: readonly string[] | undefined,
    isCaseSensitive: boolean,
    cwd: string,
    depth: number | undefined,
    entries: typeof entriesIn,
    realpath: typeof real,
  ) => string[];
  // `sys.readDirectory`'s own matcher, over other entries (internal to TypeScript's typings).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked where it is called
  const { matchFiles } = ts as unknown as { matchFiles?: MatchFiles };
  const readDirectory: typeof ts.sys.readDirectory = (dir, extensions, excludes, includes, depth) =>
    matchFiles === undefined
      ? ts.sys.readDirectory(dir, extensions, excludes, includes, depth).filter(fileExists)
      : matchFiles(
          dir,
          extensions,
          excludes,
          includes,
          ts.sys.useCaseSensitiveFileNames,
          process.cwd(),
          depth,
          entriesIn,
          real,
        );
  const projects = new Map<string, Project>();
  let inferred: Project | undefined;
  // One registry for every project, as tsserver keeps: a file two projects read is parsed and held
  // once (cpg's 16 projects held 1.7 GB with one registry each).
  const registry = ts.createDocumentRegistry();

  function makeProject(
    dir: string,
    names: readonly string[],
    options: Ts.CompilerOptions,
    references: readonly Ts.ProjectReference[] | undefined,
  ): Project {
    const fileNames = new Set(names);
    // tsserver's own host hook (internal to TypeScript's typings): a referenced project's sources.
    const host: Ts.LanguageServiceHost & { useSourceOfProjectReferenceRedirect: () => boolean } = {
      // tsserver's rule: the program is checked again only when this moves (any client text, or a
      // file this project gains); without it, every request re-read each referenced project's
      // tsconfig and directories (cpg: about 10 ms an ask, almost all of it readdir).
      getProjectVersion: () => `${String(edits)}:${String(fileNames.size)}`,
      getScriptFileNames: () => [...fileNames],
      getScriptVersion: (f) => versions.get(f) ?? '0',
      getScriptSnapshot: (f) => {
        const text = readFile(f);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => dir,
      getCompilationSettings: () => options,
      getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
      getProjectReferences: () => references,
      useSourceOfProjectReferenceRedirect: () => true,
      fileExists,
      readFile,
      readDirectory,
      directoryExists,
      getDirectories: (d) => entriesIn(d).directories,
      realpath: (f) => real(f),
    };
    return {
      dir,
      names: fileNames,
      service: ts.createLanguageService(host, registry),
    };
  }

  /** Every tsconfig.json at or under `dir`, past node_modules and dot directories. */
  function configs(dir: string, found: string[]): string[] {
    const names = namesIn(dir);
    if (names.has('tsconfig.json')) found.push(path.join(dir, 'tsconfig.json'));
    for (const entry of names) {
      const at = path.join(dir, entry);
      const isPast = entry === 'node_modules/' || entry.startsWith('.');
      if (entry.endsWith('/') && !isPast && isFolder(at.slice(0, -1)))
        configs(at.slice(0, -1), found);
    }
    return found;
  }

  /** Whether `d` is a folder itself, no symlink to one: those may lead back up. */
  function isFolder(d: string): boolean {
    try {
      return given.has(d) || fs.lstatSync(d).isDirectory();
    } catch {
      return false;
    }
  }

  const progress = (value: Json): void =>
    send({ jsonrpc: '2.0', method: '$/progress', params: { token: TOKEN, value } });

  /** Loads every project, in place of those there were; the client counts it as open until its `end`. */
  function load(): void {
    const old = [...projects.values(), ...(inferred === undefined ? [] : [inferred])];
    projects.clear();
    inferred = undefined;
    isStale = false;
    held.clear();
    seen.clear();
    try {
      loadProjects();
    } finally {
      // Last: what they hold in the registry was there for the new ones.
      for (const { service } of old) service.dispose();
      progress({ kind: 'end' });
    }
  }

  function loadProjects(): void {
    for (const config of configs(root, [])) {
      try {
        const parsed = ts.getParsedCommandLineOfConfigFile(
          config,
          {},
          {
            ...ts.sys,
            fileExists,
            readFile,
            readDirectory,
            onUnRecoverableConfigFileDiagnostic: () => {},
          },
        );
        if (parsed === undefined) continue;
        const dir = path.dirname(config);
        const project = makeProject(
          dir,
          parsed.fileNames.map(real),
          parsed.options,
          parsed.projectReferences,
        );
        projects.set(dir, project);
        project.service.getProgram()?.getTypeChecker();
      } catch {
        // a project that cannot be read or built is no project
      }
    }
  }

  function projectOf(file: string): Project {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      const project = projects.get(dir);
      if (project !== undefined) return project;
      if (dir === root || dir === path.dirname(dir) || !dir.startsWith(root)) break;
    }
    inferred ??= makeProject(root, [], INFERRED, undefined);
    return inferred;
  }

  const fileOf = (params: Json): string => {
    const doc = params['textDocument'];
    if (!isObject(doc) || typeof doc['uri'] !== 'string') throw new Error('no textDocument.uri');
    return real(url.fileURLToPath(doc['uri']));
  };

  function locate(params: Json, type: boolean): Json[] {
    const file = fileOf(params);
    const at = params['position'];
    if (!isObject(at) || typeof at['line'] !== 'number' || typeof at['character'] !== 'number')
      throw new Error('no position');
    if (isStale) {
      progress(BEGIN);
      load();
    }
    const project = projectOf(file);
    project.names.add(file);
    const program = project.service.getProgram();
    const source = program?.getSourceFile(file);
    if (program === undefined || source === undefined) return [];
    const starts = source.getLineStarts();
    const lineStart = starts[at['line']];
    if (lineStart === undefined) return [];
    const position = lineStart + at['character'];
    if (position > source.getEnd()) return [];
    let found =
      (type
        ? project.service.getTypeDefinitionAtPosition(file, position)
        : project.service.getDefinitionAtPosition(file, position)) ?? [];
    if (!type && found.some((d) => d.kind === ts.ScriptElementKind.classElement))
      found = found.filter((d) => d.kind !== ts.ScriptElementKind.constructorImplementationElement);
    const out: Json[] = [];
    for (const d of found) {
      const target = project.service.getProgram()?.getSourceFile(d.fileName);
      if (target === undefined) continue;
      const start = target.getLineAndCharacterOfPosition(d.textSpan.start);
      const end = target.getLineAndCharacterOfPosition(d.textSpan.start + d.textSpan.length);
      out.push({
        uri: url.pathToFileURL(d.fileName).href,
        range: {
          start: { line: start.line, character: start.character },
          end: { line: end.line, character: end.character },
        },
      });
    }
    return out;
  }

  function setText(params: Json, text: string | undefined): void {
    const file = fileOf(params);
    if (text === undefined) texts.delete(file);
    else texts.set(file, text);
    const was = held.get(file);
    // No project has read it.
    if (was === undefined) return;
    const now = text ?? ts.sys.readFile(file) ?? null;
    if (now === was) return;
    held.set(file, now);
    edits += 1;
    versions.set(file, String(edits));
    isStale ||= file.endsWith('.json');
  }

  /** Takes cpg's list, and says whether the projects were loaded from another. */
  function setFiles(directories: unknown): void {
    given.clear();
    for (const [dir, names] of Object.entries(isObject(directories) ? directories : {}))
      if (Array.isArray(names)) given.set(path.join(root, dir), new Set(names.map(String)));
    for (const [dir, was] of seen) {
      const is = given.get(dir);
      if (is === undefined) continue;
      // Of what came or went only code, a `.json` and a folder are read by a project.
      const other = [...was, ...is].filter((name) => was.has(name) !== is.has(name));
      if (other.some((name) => /\.(?:[mc]?[jt]s|[jt]sx|json)$|\/$/.test(name))) isStale = true;
    }
    for (const [file, was] of held) if ((was !== null) !== fileExists(file)) isStale = true;
  }

  function request(method: string, params: Json): unknown {
    switch (method) {
      case 'initialize': {
        const rootUri = params['rootUri'];
        root = typeof rootUri === 'string' ? real(url.fileURLToPath(rootUri)) : real(process.cwd());
        return {
          capabilities: {
            textDocumentSync: 1,
            definitionProvider: true,
            typeDefinitionProvider: true,
          },
        };
      }
      case 'textDocument/definition':
        return locate(params, false);
      case 'textDocument/typeDefinition':
        return locate(params, true);
      case 'shutdown':
        return null;
      default:
        throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
    }
  }

  function notify(method: string, params: Json): void {
    if (method === 'initialized') {
      setImmediate(load);
    } else if (method === 'cpg/files') {
      setFiles(params['directories']);
    } else if (method === 'textDocument/didOpen') {
      const doc = params['textDocument'];
      setText(params, isObject(doc) && typeof doc['text'] === 'string' ? doc['text'] : '');
    } else if (method === 'textDocument/didChange') {
      const changes = params['contentChanges'];
      const last: unknown = Array.isArray(changes) ? changes.at(-1) : undefined;
      if (isObject(last) && typeof last['text'] === 'string') setText(params, last['text']);
    } else if (method === 'textDocument/didClose') {
      setText(params, undefined);
    } else if (method === 'exit') {
      process.exit(0);
    }
  }

  function dispatch(message: unknown): void {
    if (!isObject(message) || typeof message['method'] !== 'string') return;
    const method = message['method'];
    const params = isObject(message['params']) ? message['params'] : {};
    if (!('id' in message)) {
      try {
        notify(method, params);
      } catch {
        // a notification has no answer to carry its failure
      }
      return;
    }
    const id = message['id'];
    try {
      const result = request(method, params);
      if (method === 'initialize') progress(BEGIN);
      send({ jsonrpc: '2.0', id, result });
    } catch (error: unknown) {
      const code = isObject(error) && error['code'] === -32601 ? -32601 : -32603;
      send({
        jsonrpc: '2.0',
        id,
        error: { code, message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  let buffer = Buffer.alloc(0);
  process.stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const split = buffer.indexOf('\r\n\r\n');
      if (split < 0) return;
      const header = buffer.subarray(0, split).toString('ascii');
      const length = /Content-Length: *(\d+)/i.exec(header)?.[1];
      if (length === undefined) {
        buffer = buffer.subarray(split + 4);
        continue;
      }
      const end = split + 4 + Number(length);
      if (buffer.length < end) return;
      const body = buffer.subarray(split + 4, end).toString('utf8');
      buffer = buffer.subarray(end);
      let message: unknown;
      try {
        message = JSON.parse(body);
      } catch {
        continue;
      }
      dispatch(message);
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

/** The `-e` program: the server, called with the first argument after it. */
export const TS_CHECKER_SOURCE = `(${tsCheckerServer.toString()})(process.argv[1]);`;
