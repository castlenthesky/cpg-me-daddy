// The loner oracle's Python half (owner request 2026-12-22: basedpyright, never a name match, is the
// ground truth for Python). tools/loner-oracle.mjs hands it the Python loners; it asks basedpyright, a type
// checker cpg does not use (loop 15 decision 729: an outside judge), for every reference to each one and
// judges the loner from them.
//
// One basedpyright-langserver over stdio (CPG_BASEDPYRIGHT, else the one on PATH: `uv tool install
// basedpyright==1.40.2`), rooted at the workspace. For each loner, in order: the loner's file is opened
// (didOpen, its text from disk), then `textDocument/references` at its name position (name_range start,
// else range start) with includeDeclaration false. A request that does not settle within REQUEST_MS is
// `timeout`. A request answered `[]` or timed out is asked once more after every other loner,
// when the server has read the workspace (a cold server answers `[]`). Each reference location is read in its file's text:
//   declaration  the token follows `def`, `async def` or `class` (an @overload, a redefinition):
//           left out, as no reference at all;
//   call    the reference's token is followed, past spaces, by `(`: a call or a class construction;
//   use     any other reference (passed, stored, read, imported and re-exported: an import of the name
//           counts, since basedpyright resolves it to the def, and so does an `__all__` string).
// The verdict, the first that holds:
//   timeout        the request did not settle; unmatched: basedpyright answered an error;
//   called         a call reference in a file that is not a test;
//   used           any other reference in a file that is not a test;
//   test-only      references only in test files;
//   dunder         no reference, and its name is `__x__`: the runtime calls it (`__call__`, `__enter__`,
//                  `__iter__`, ...), so no source names it;
//   decorated      no reference, and a decorator line sits directly above its `def`/`class`: whatever
//                  the decorator registers it with calls it (`@app.get`, `@agent.tool`, `@pytest.fixture`);
//   unreferenced   nothing at all.
// called, used, dunder and decorated are live code the graph has no edge for; test-only and
// unreferenced are what a dead-code rule would report.
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REQUEST_MS = 60_000;
const PY_TEST =
  /(^|\/)(test|tests|__tests__)\/|(^|\/)test_[^/]*\.pyi?$|_test\.pyi?$|(^|\/)conftest\.py$/;

/** Whether a workspace path is a Python test file by the walker's own test excludes. */
export function isPythonTest(file) {
  return PY_TEST.test(file);
}

/**
 * `declaration`, `call` or `use` for a reference whose token starts at (row, col) in `lines`, of
 * `name`'s length. A token right after `def`, `async def` or `class` is a declaration (basedpyright
 * names each `@overload` of a function, and a redefinition, among its references).
 */
export function referenceKind(lines, row, col, length) {
  const line = lines[row] ?? '';
  if (/^\s*(async\s+)?(def|class)\s+$/.test(line.slice(0, col))) return 'declaration';
  const after = line.slice(col + length);
  if (/^\s*\(/.test(after)) return 'call';
  return 'use';
}

/** The verdict for one loner from its references (`{ file, call }` each) and its own text. */
export function pythonVerdict(name, refs, lines, defRow) {
  if (refs === 'timeout') return 'timeout';
  if (refs === 'error') return 'unmatched';
  refs = refs.filter((r) => r.declaration !== true);
  const product = refs.filter((r) => !isPythonTest(r.file));
  if (product.some((r) => r.call)) return 'called';
  if (product.length > 0) return 'used';
  if (refs.length > 0) return 'test-only';
  if (/^__\w+__$/.test(name)) return 'dunder';
  // Walk up past blank and comment lines, then through the decorator: a line that closes more
  // brackets than it opens is inside a decorator's arguments, and the line that opens them is the `@`.
  let depth = 0;
  for (let row = defRow - 1; row >= 0 && row >= defRow - 60; row -= 1) {
    const text = lines[row] ?? '';
    if (depth === 0 && /^\s*(#.*)?$/.test(text)) continue;
    const code = text.replace(/#.*$/, '');
    depth += (code.match(/[)\]}]/g) ?? []).length - (code.match(/[([{]/g) ?? []).length;
    if (depth > 0) continue;
    if (/^\s*@/.test(text)) return 'decorated';
    break;
  }
  return 'unreferenced';
}

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/**
 * The path of basedpyright-langserver, as the resolver harness finds its oracle (decision 141): with
 * `env.CPG_BASEDPYRIGHT` set, that file or nothing; else the first on `env.PATH`, empty entries skipped.
 */
export function findBasedpyright(env) {
  const named = env.CPG_BASEDPYRIGHT ?? '';
  if (named !== '') return isFile(named) ? named : undefined;
  return (env.PATH ?? '')
    .split(':')
    .filter((dir) => dir !== '')
    .map((dir) => join(dir, 'basedpyright-langserver'))
    .find(isFile);
}

/** `findBasedpyright`, or an error that says how to get it. */
export function serverCommand(env = process.env) {
  const command = findBasedpyright(env);
  if (command === undefined)
    throw new Error(
      'no basedpyright-langserver: install it with `uv tool install basedpyright==1.40.2`, or set CPG_BASEDPYRIGHT to its path',
    );
  return command;
}

/** A minimal LSP client: Content-Length framing, requests by id, every notification ignored. */
export function lspClient(command, root) {
  const child = spawn(command, ['--stdio'], { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = new Map();
  let nextId = 1;
  let buffer = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const header = buffer.subarray(0, headerEnd).toString('utf8');
      const length = Number(/Content-Length: (\d+)/i.exec(header)?.[1] ?? 'NaN');
      if (buffer.length < headerEnd + 4 + length) return;
      const body = JSON.parse(
        buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString('utf8'),
      );
      buffer = buffer.subarray(headerEnd + 4 + length);
      if (body.id !== undefined && body.method !== undefined) {
        // A request from the server (workspace/configuration, window/workDoneProgress/create): answer it.
        const result =
          body.method === 'workspace/configuration' ? body.params.items.map(() => null) : null;
        write({ jsonrpc: '2.0', id: body.id, result });
      } else if (body.id !== undefined && pending.has(body.id)) {
        pending.get(body.id)(body);
        pending.delete(body.id);
      }
    }
  });
  const write = (message) => {
    const text = JSON.stringify(message);
    child.stdin.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  };
  return {
    request(method, params, ms = REQUEST_MS) {
      const id = nextId++;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ timeout: true });
        }, ms);
        pending.set(id, (body) => {
          clearTimeout(timer);
          resolve(body);
        });
        write({ jsonrpc: '2.0', id, method, params });
      });
    },
    notify(method, params) {
      write({ jsonrpc: '2.0', method, params });
    },
    close() {
      child.kill();
    },
  };
}

/**
 * One verdict per Python loner, by id. `loners` are graph nodes with `data.file`, `data.range` and,
 * when they have one, `data.name_range` (rows 1-based there). `onProgress(done, total)` is optional.
 */
export async function pythonVerdicts(root, loners, onProgress) {
  const client = lspClient(serverCommand(), root);
  const rootUri = pathToFileURL(root).href;
  const init = await client.request('initialize', {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
    capabilities: { textDocument: { references: {} }, workspace: { configuration: true } },
  });
  if (init.timeout || init.error) {
    client.close();
    throw new Error(`basedpyright did not initialize: ${JSON.stringify(init.error ?? 'timeout')}`);
  }
  client.notify('initialized', {});
  const texts = new Map();
  const linesOf = (file) => {
    if (!texts.has(file)) {
      let text = '';
      try {
        text = readFileSync(join(root, file), 'utf8');
      } catch {
        text = '';
      }
      texts.set(file, text.split('\n'));
    }
    return texts.get(file);
  };
  const opened = new Set();
  const out = new Map();
  const retry = new Map();
  let done = 0;
  for (const node of loners) {
    const file = node.data.file;
    const at = node.data.name_range ?? node.data.range;
    const [row1, col] = String(at).split('-')[0].split(':').map(Number);
    const lines = linesOf(file);
    const uri = pathToFileURL(join(root, file)).href;
    if (!opened.has(uri)) {
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'python', version: 1, text: lines.join('\n') },
      });
      opened.add(uri);
    }
    const name =
      String(node.name ?? node.data.name ?? '')
        .split('.')
        .pop() ?? '';
    const params = {
      textDocument: { uri },
      position: { line: row1 - 1, character: col },
      context: { includeDeclaration: false },
    };
    const place = (loc) => {
      const refFile = relative(root, fileURLToPath(loc.uri)).split('\\').join('/');
      const { line, character } = loc.range.start;
      const kind = referenceKind(linesOf(refFile), line, character, name.length);
      return {
        file: refFile,
        call: kind === 'call',
        declaration: kind === 'declaration',
      };
    };
    const answer = await client.request('textDocument/references', params);
    let refs;
    if (answer.timeout) refs = 'timeout';
    else if (answer.error) refs = 'error';
    else refs = (answer.result ?? []).map(place);
    if (refs === 'timeout' || (Array.isArray(refs) && refs.length === 0)) {
      retry.set(node.id, { params, place, name, lines, defRow: row1 - 1 });
    }
    out.set(node.id, pythonVerdict(name, refs, lines, row1 - 1));
    done += 1;
    onProgress?.(done, loners.length);
  }
  // A cold server answers `[]` before it has read the workspace: ask every empty answer again once
  // everything else has been asked, and keep the second answer.
  for (const [id, again] of retry) {
    const answer = await client.request('textDocument/references', again.params);
    if (answer.timeout || answer.error) continue;
    const refs = (answer.result ?? []).map(again.place);
    out.set(id, pythonVerdict(again.name, refs, again.lines, again.defRow));
  }
  await client.request('shutdown', null, 5000);
  client.notify('exit', null);
  client.close();
  return out;
}
