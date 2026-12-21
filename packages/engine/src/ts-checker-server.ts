// REAL (U9.1.2, controller decision 541): the TypeScript checker's server, the process the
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
 * Decision 541. `tsPath` is the `typescript` module's path (its package directory or its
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
 *   and timed out; measured on jobnimbus-mcp, decision 542).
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
 * reads in place of the disk's and treats as a new version (a text equal to the one the file has,
 * the client's else the disk's, changes nothing, so opening a file costs no new Program); `textDocument/didClose` drops it (the
 * disk's text again). `exit`, and stdin closing, end the process with code 0. Any other notification is ignored.
 */
export function tsCheckerServer(tsPath: string): void {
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

  /** A path spelled by its realpath, or its directory's when it does not exist. */
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      try {
        return path.join(fs.realpathSync(path.dirname(p)), path.basename(p));
      } catch {
        return p;
      }
    }
  };

  let root = '';
  const texts = new Map<string, string>();
  const versions = new Map<string, string>();
  let edits = 0;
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
        const text = texts.get(f) ?? ts.sys.readFile(f);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => dir,
      getCompilationSettings: () => options,
      getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
      getProjectReferences: () => references,
      useSourceOfProjectReferenceRedirect: () => true,
      fileExists: (f) => texts.has(f) || ts.sys.fileExists(f),
      readFile: (f, encoding) => texts.get(f) ?? ts.sys.readFile(f, encoding),
      readDirectory: (...args) => ts.sys.readDirectory(...args),
      directoryExists: (d) => ts.sys.directoryExists(d),
      getDirectories: (d) => ts.sys.getDirectories(d),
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
    let entries: Fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return found;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name === 'tsconfig.json') found.push(path.join(dir, entry.name));
    }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
        configs(path.join(dir, entry.name), found);
    }
    return found;
  }

  function load(): void {
    for (const config of configs(root, [])) {
      try {
        const parsed = ts.getParsedCommandLineOfConfigFile(
          config,
          {},
          {
            ...ts.sys,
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
    const now = texts.get(file) ?? ts.sys.readFile(file);
    const next = text ?? ts.sys.readFile(file);
    if (text === undefined) texts.delete(file);
    else texts.set(file, text);
    if (next === now) return;
    edits += 1;
    versions.set(file, String(edits));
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
      setImmediate(() => {
        try {
          load();
        } finally {
          send({
            jsonrpc: '2.0',
            method: '$/progress',
            params: { token: TOKEN, value: { kind: 'end' } },
          });
        }
      });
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
      if (method === 'initialize')
        send({
          jsonrpc: '2.0',
          method: '$/progress',
          params: { token: TOKEN, value: { kind: 'begin', title: 'loading TypeScript projects' } },
        });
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
