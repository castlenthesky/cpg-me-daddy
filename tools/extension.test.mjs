// U3.1.1 part 4 (controller decision 39): the extension VS Code loads, driven with a stand-in for the
// `vscode` module. The manifest's `main` is required as VS Code requires it, so this covers extension.ts
// and the three adapters, which vitest cannot import. Expected values: BMO-52, C-EXT, controller decisions
// 27, 31, 32, 35, 37 and 38, and the manifest.

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, posix, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

// Real paths (review d1): require.resolve and the module cache answer with them.
const REPO = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'));
const manifest = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
const MAIN = join(REPO, manifest.main);
const PAGE_DIRECTORY = join(REPO, 'apps', 'inspector', 'dist', 'page');
const READY = { type: 'ready', protocol: 1 };
// Controller decision 112: `bun run compile` copies the parser into this folder of the install, and the
// extension names it as the parse service's runtimeDir (stop-list 192), never node_modules. Since
// BMO-154 unit 2 (decision 180c) that is the host's native addon, every grammar compiled in.
const GRAMMARS = join('apps', 'vscode', 'dist', 'grammars');
const requireHere = createRequire(import.meta.url);
const ADDON = requireHere('@cpg/parse').NATIVE_ADDONS[`${process.platform}-${process.arch}`] ?? '';
/** Where `bun run build:native` writes it, beside @cpg/parse's package.json. */
const NATIVE_DIST = join(dirname(requireHere.resolve('@cpg/parse/package.json')), 'native', 'dist');
// BMO-155 (sprint 71c, controller decisions 177b and 179): the engine runs in a worker_thread. This is
// the module object the built extension reads its Worker from, so a test can wrap that constructor.
const threads = createRequire(import.meta.url)('node:worker_threads');
const ENGINE_WORKER = join(REPO, 'apps', 'vscode', 'dist', 'engine-worker.js');
// C-WATCH INV-3: packages/watch may not read the file system, so the composition root gives the parcel
// backend node's realpath. This is the module object the built extension reads it from.
const fsPromises = createRequire(import.meta.url)('node:fs/promises');

class Uri {
  constructor(path) {
    this.path = path;
  }
  get fsPath() {
    return this.path;
  }
  static file(path) {
    return new Uri(path);
  }
  static joinPath(base, ...parts) {
    return new Uri(posix.join(base.path, ...parts));
  }
  toString() {
    return `file://${this.path}`;
  }
}
function Position(line, character) {
  Object.assign(this, { line, character });
}
function Range(a, b, c, d) {
  const [start, end] = a instanceof Position ? [a, b] : [new Position(a, b), new Position(c, d)];
  Object.assign(this, { start, end });
}
/** Round two (review 2a): a message the stand-in's Diagnostic refuses, so an update can throw. */
let refused = '';
function Diagnostic(range, message, severity = 0) {
  if (refused !== '' && message.includes(refused)) throw new Error(`refused: ${message}`);
  Object.assign(this, { range, message, severity });
}
const disposable = (dispose = () => {}) => ({ dispose });
const at = (line, character) => ({ line, character });

/** What the extension did to the editor, and the events the editor sends it. */
function standIn(root) {
  const seen = {
    commands: new Map(),
    serializers: new Map(),
    /** ND-15: graph views VS Code resolved (cpg.graph), in order: the one graph surface. */
    panels: [],
    /** Editor-area WebviewPanels: ND-15 retired the graph's, so none should appear. */
    editorPanels: [],
    /** ND-15: registerWebviewViewProvider's calls, by view id. */
    viewProviders: new Map(),
    /** The live (not disposed) view of each view id. */
    views: new Map(),
    /** The view ids `<id>.focus` was executed for. */
    focused: [],
    /** P109: views this VS Code shows but never resolves (a resolve that does not come). */
    unresolved: new Set(),
    statusBars: [],
    diagnostics: new Map(),
    collections: [],
    errors: [],
    errorButtons: [],
    warnings: [],
    channels: [],
    opened: [],
    framed: [],
    themeListeners: [],
    windowListeners: [],
    openFails: false,
    fsCalls: [],
    disposed: [],
  };
  const panel = (viewType, options) => {
    const made = {
      viewType,
      options,
      closed: false,
      revealed: 0,
      posted: [],
      listeners: [],
      disposeListeners: [],
      /** WebviewView.visible: a view VS Code resolves is shown (R10). */
      visible: true,
      visibilityListeners: [],
      onDidChangeVisibility: (listener) => {
        made.visibilityListeners.push(listener);
        return disposable(() =>
          made.visibilityListeners.splice(made.visibilityListeners.indexOf(listener), 1),
        );
      },
      /** As VS Code when the user hides or shows the panel the view is in. */
      setVisible: (visible) => {
        made.visible = visible;
        for (const listener of made.visibilityListeners) listener();
      },
      webview: {
        options: {},
        html: '',
        cspSource: 'https://csp.example',
        asWebviewUri: (uri) => new Uri(`/webview${uri.path}`),
        onDidReceiveMessage: (listener) => {
          made.listeners.push(listener);
          return disposable(() => made.listeners.splice(made.listeners.indexOf(listener), 1));
        },
        postMessage: (message) => {
          if (made.postFails) return Promise.reject(new Error('Webview is disposed'));
          made.posted.push(structuredClone(message));
          return Promise.resolve(true);
        },
      },
      onDidDispose: (listener) => {
        made.disposeListeners.push(listener);
        return disposable();
      },
      reveal: () => {
        made.revealed += 1;
      },
      /** WebviewView.show: what a view has where a WebviewPanel has reveal. */
      show: () => {
        made.revealed += 1;
      },
      dispose: () => {
        made.closed = true;
        for (const listener of made.disposeListeners.splice(0)) listener();
      },
      send: (message) => {
        for (const listener of made.listeners) listener(message);
      },
    };
    return made;
  };
  seen.panel = panel;
  seen.setFocused = (focused) => {
    vscode.window.state = { focused };
    for (const listener of seen.windowListeners) listener({ focused });
  };
  /**
   * As VS Code: a view is resolved when it is first shown, by its provider, with the webview options the
   * provider was registered with. A view the user closes is disposed; showing it again resolves a new one.
   */
  // `state`: the view state VS Code hands a view it restores after a reload (P109 round two).
  seen.resolveView = async (viewId, state) => {
    const registered = seen.viewProviders.get(viewId);
    if (registered === undefined) throw new Error(`no provider for ${viewId}`);
    const made = panel(viewId, registered.options?.webviewOptions ?? {});
    if (seen.resolveHidden === true) made.visible = false;
    made.disposeListeners.push(() => {
      if (seen.views.get(viewId) === made) seen.views.delete(viewId);
    });
    seen.views.set(viewId, made);
    if (viewId === 'cpg.graph') seen.panels.push(made);
    await registered.provider.resolveWebviewView(made, { state }, {});
    return made;
  };
  const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
  const vscode = {
    version: '1.148.0',
    Uri,
    Position,
    Range,
    Diagnostic,
    FileType,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
    TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
    commands: {
      registerCommand: (id, run) => {
        seen.commands.set(id, run);
        return disposable(() => seen.commands.delete(id));
      },
      // Only what the extension executes: a view's `<id>.focus`, which VS Code adds for each view. As VS Code
      // (P109): focusing a view shows its container, which resolves every view in it not resolved yet, in
      // the manifest's order; a view resolved already is only shown, never resolved again.
      executeCommand: async (id) => {
        if (!id.endsWith('.focus')) throw new Error(`stand-in: command ${id} not found`);
        const viewId = id.slice(0, -'.focus'.length);
        seen.focused.push(viewId);
        const live = seen.views.get(viewId);
        const container = Object.values(manifest.contributes.views).find((views) =>
          views.some((view) => view.id === viewId),
        );
        for (const { id: each } of container ?? []) {
          if (seen.views.has(each) || seen.unresolved.has(each)) continue;
          await seen.resolveView(each); // oxlint-disable-line no-await-in-loop -- VS Code resolves them in turn
        }
        live?.show();
      },
    },
    languages: {
      createDiagnosticCollection: (name) => {
        seen.collections.push(name);
        return {
          clear: () => seen.diagnostics.clear(),
          set: (first, second) => {
            const entries = Array.isArray(first) ? first : [[first, second]];
            // Documented: a call replaces what a file had, and merges one file's own tuples.
            const merged = new Map();
            for (const [uri, list] of entries) {
              merged.set(uri.path, [...(merged.get(uri.path) ?? []), ...list]);
            }
            for (const [path, list] of merged) seen.diagnostics.set(path, list);
          },
          dispose: () => {
            seen.disposed.push('diagnostics');
            seen.diagnostics.clear();
          },
        };
      },
    },
    window: {
      activeColorTheme: { kind: 1 },
      /** R10: WindowState; `seen.setFocused` changes it as VS Code does when the window gains or loses focus. */
      state: { focused: true },
      onDidChangeWindowState: (listener) => {
        seen.windowListeners.push(listener);
        return disposable(() => seen.windowListeners.splice(0));
      },
      createStatusBarItem: (...args) => {
        const item = {
          args,
          shown: false,
          show: () => (item.shown = true),
          dispose: () => seen.disposed.push('status bar'),
        };
        seen.statusBars.push(item);
        return item;
      },
      createWebviewPanel: (viewType, title, showOptions, options) => {
        const made = panel(viewType, options);
        Object.assign(made, { title, showOptions });
        made.webview.options = { ...options };
        seen.editorPanels.push(made);
        return made;
      },
      registerWebviewViewProvider: (viewId, provider, options) => {
        seen.viewProviders.set(viewId, { provider, options });
        return disposable(() => seen.viewProviders.delete(viewId));
      },
      registerWebviewPanelSerializer: (viewType, serializer) => {
        seen.serializers.set(viewType, serializer);
        return disposable(() => seen.serializers.delete(viewType));
      },
      onDidChangeActiveColorTheme: (listener) => {
        seen.themeListeners.push(listener);
        return disposable(() => seen.themeListeners.splice(0));
      },
      showErrorMessage: async (text, ...buttons) => {
        seen.errors.push(text);
        seen.errorButtons.push(buttons);
        return undefined;
      },
      createOutputChannel: (name, options) => {
        const channel = { name, options, lines: [], shown: 0 };
        for (const level of ['trace', 'debug', 'info', 'warn', 'error']) {
          channel[level] = (message, ...args) => channel.lines.push([level, message, ...args]);
        }
        channel.show = () => (channel.shown += 1);
        channel.dispose = () => seen.disposed.push('log');
        seen.channels.push(channel);
        return channel;
      },
      showWarningMessage: async (text) => void seen.warnings.push(text),
      showTextDocument: async (uri, options) => {
        if (seen.openFails) throw new Error('cannot open');
        seen.opened.push([uri.path, options]);
        return { revealRange: (range, type) => seen.framed.push([range, type]) };
      },
    },
    workspace: {
      workspaceFolders:
        root === undefined ? undefined : [{ uri: new Uri(root), name: 'w', index: 0 }],
      fs: {
        readDirectory: async (uri) => {
          seen.fsCalls.push(`readDirectory ${uri.path}`);
          const entries = await readdir(uri.path, { withFileTypes: true });
          return Promise.all(
            entries.map(async (entry) => {
              const target = entry.isSymbolicLink()
                ? await stat(join(uri.path, entry.name))
                : entry;
              const type = target.isDirectory() ? FileType.Directory : FileType.File;
              return [entry.name, type + (entry.isSymbolicLink() ? FileType.SymbolicLink : 0)];
            }),
          );
        },
        stat: async (uri) => {
          seen.fsCalls.push(`stat ${uri.path}`);
          return { type: FileType.File, size: (await lstat(uri.path)).size };
        },
        readFile: async (uri) => {
          seen.fsCalls.push(`readFile ${uri.path}`);
          return new Uint8Array(await readFile(uri.path));
        },
      },
    },
  };
  return { seen, vscode };
}

// One stub for the whole file: Node caches where a directory's `vscode` resolved to.
let stubs = '';
let install = '';
let bare = '';
let hooks;
beforeAll(() => {
  stubs = realpathSync(mkdtempSync(join(tmpdir(), 'extension-vscode-')));
  // An install as compile leaves it (the native addon), and one without the addon.
  install = join(stubs, 'install');
  bare = join(stubs, 'bare');
  for (const home of [install, bare]) mkdirSync(join(home, GRAMMARS), { recursive: true });
  copyFileSync(join(NATIVE_DIST, ADDON), join(install, GRAMMARS, ADDON));
  const stub = join(stubs, 'vscode.cjs');
  writeFileSync(stub, 'module.exports = globalThis.vscodeStandIn;\n');
  hooks = registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'vscode'
        ? { url: pathToFileURL(stub).href, format: 'commonjs', shortCircuit: true }
        : next(specifier, context),
  });
});
afterAll(() => {
  hooks?.deregister();
  delete globalThis.vscodeStandIn;
  if (stubs) rmSync(stubs, { recursive: true, force: true });
});

let temp = '';
let root = '';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'extension-')));
  root = join(temp, 'workspace');
  mkdirSync(join(root, '.git'), { recursive: true });
  writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
  // U6a.2-3: a comment only, so b.py's code tier stays one MODULE (Pass A would add a MEMBER)
  writeFileSync(join(root, 'b.py'), '# b = 1\n');
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'sub', 'c.ts'), '');
  symlinkSync(join(root, 'a.ts'), join(root, 'link.ts'));
});
/** Each extension a test activated: deactivated after it, so no watch outlives its test (U4.2.2). */
const active = [];
afterEach(() => {
  refused = '';
  for (const deactivate of active.splice(0)) deactivate();
  vi.useRealTimers();
  rmSync(temp, { recursive: true, force: true });
});

/**
 * Loads the built extension afresh on the stand-in and activates it, installed at `home`. `cold` (stop-list
 * 192) reloads the workspace packages and web-tree-sitter too: web-tree-sitter's first successful init
 * otherwise holds for the whole process, so an earlier test's install would decide where it loads from.
 */
// R10: `unfocused`, the window has no focus at activation; `hidden`, each view resolves not visible.
function activate(
  folder = root,
  home = install,
  { cold = false, unfocused = false, hidden = false } = {},
) {
  const { seen, vscode } = standIn(folder ?? undefined);
  if (unfocused) vscode.window.state = { focused: false };
  seen.resolveHidden = hidden;
  globalThis.vscodeStandIn = vscode;
  const require = createRequire(MAIN);
  const apps = join(REPO, 'apps', 'vscode', 'dist');
  const reloaded = [join(REPO, 'apps'), join(REPO, 'packages')];
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(apps) || key.startsWith(stubs)) delete require.cache[key];
    else if (cold && reloaded.some((dir) => key.startsWith(dir + sep))) delete require.cache[key];
  }
  const extension = require(MAIN);
  const subscriptions = [];
  const context = {
    subscriptions,
    extension: { packageJSON: manifest },
    extensionUri: new Uri(home),
  };
  extension.activate(context);
  const run = (id) => seen.commands.get(id)();
  const deactivate = () => {
    extension.deactivate?.();
    for (const subscription of subscriptions.splice(0)) subscription.dispose();
  };
  active.push(deactivate);
  return { seen, vscode, run, deactivate };
}

const tick = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });
async function until(done) {
  const deadline = performance.now() + 5000;
  while (!done()) {
    if (performance.now() > deadline) throw new Error('it never happened');
    await tick(); // oxlint-disable-line no-await-in-loop -- real I/O, one tick at a time
  }
}
/** C-EXT OQ-5 as amended by R10: an automatic verify waits 30 s after the last change. */
const VERIFY_IDLE_MS = 30_000;
const ofType = (panel, type) => panel.posted.filter((message) => message.type === type);
/**
 * Hides @cpg/parse's own native/dist addon, as an install without node_modules would: loading a .node
 * from there throws, as a missing file would. Records every cpg_parse addon loaded. Returns the
 * record and the restore.
 */
function hideBuiltAddon() {
  const loaded = [];
  const real = process.dlopen.bind(process);
  const spy = vi.spyOn(process, 'dlopen').mockImplementation((module, file, ...rest) => {
    const path = file;
    if (path.includes('cpg_parse.')) loaded.push(path);
    if (path.startsWith(NATIVE_DIST + sep)) throw new Error(`Cannot find module '${path}'`);
    return real(module, file, ...rest);
  });
  return { loaded, restore: () => spy.mockRestore() };
}
/**
 * Until `restore()`, each Worker made runs `preload` (CommonJS source, written to the test's temp
 * folder) before its own entry, and is recorded in `made`: its file, the options it was given, the
 * worker, and its exit code once it has exited. `restore` terminates the ones still running.
 */
function workersWith(preload) {
  const file = join(temp, `preload-${String(workerPreloads++)}.cjs`);
  writeFileSync(file, preload);
  const RealWorker = threads.Worker;
  const made = [];
  threads.Worker = class extends RealWorker {
    constructor(filename, options = {}) {
      const execArgv = [...(options.execArgv ?? process.execArgv), '--require', file];
      super(filename, { ...options, execArgv });
      const record = { filename: String(filename), options, worker: this, exited: undefined };
      this.once('exit', (code) => {
        record.exited = code;
      });
      made.push(record);
    }
  };
  const restore = () => {
    threads.Worker = RealWorker;
    for (const { worker, exited } of made) if (exited === undefined) void worker.terminate();
  };
  return { made, restore };
}
let workerPreloads = 0;
/**
 * hideBuiltAddon inside each engine worker (controller decision 179 (3)): the engine parses there, so
 * a spy on this thread proves nothing about it. The preload makes the worker's own process.dlopen
 * refuse a .node under NATIVE_DIST, as a missing file would, and appends to `report` one line per load
 * the worker attempts: `addon <file>` for a cpg_parse addon, `wasm <specifier>` for a web-tree-sitter
 * or tree-sitter-wasm resolve, and `wasm <file>` for a .wasm read.
 */
function hideBuiltAddonInWorkers() {
  const report = join(temp, 'loaded-in-worker.txt');
  writeFileSync(report, '');
  const preload = `
const fs = require('node:fs');
const { registerHooks, syncBuiltinESMExports } = require('node:module');
const { fileURLToPath } = require('node:url');
const note = (line) => fs.appendFileSync(${JSON.stringify(report)}, line + '\\n');
const hidden = ${JSON.stringify(NATIVE_DIST + sep)};
const dlopen = process.dlopen;
process.dlopen = function (module, file, ...rest) {
  if (String(file).includes('cpg_parse.')) note('addon ' + file);
  if (String(file).startsWith(hidden)) throw new Error("Cannot find module '" + file + "'");
  return dlopen.call(this, module, file, ...rest);
};
registerHooks({
  resolve(specifier, context, next) {
    if (/web-tree-sitter|tree-sitter-wasm/.test(specifier)) note('wasm ' + specifier);
    return next(specifier, context);
  },
});
const named = (file) => (file instanceof URL ? fileURLToPath(file) : String(file));
const noting = (real) =>
  function (file, ...rest) {
    if (named(file).endsWith('.wasm')) note('wasm ' + named(file));
    return real.call(this, file, ...rest);
  };
fs.readFileSync = noting(fs.readFileSync);
fs.readFile = noting(fs.readFile);
fs.promises.readFile = noting(fs.promises.readFile);
syncBuiltinESMExports();
`;
  return { ...workersWith(preload), report };
}
/** What a page holds (sprint 26): its latest graph's node ids with each delta after it applied. */
function picture(panel) {
  const graph = ofType(panel, 'graph').at(-1);
  const ids = new Set(graph.payload.nodes.map(({ id }) => id));
  let { seq } = graph;
  for (const message of panel.posted.slice(panel.posted.indexOf(graph) + 1)) {
    if (message.type !== 'graph-delta') continue;
    for (const id of message.delta.removedNodeIds) ids.delete(id);
    for (const { id } of message.delta.addedNodes) ids.add(id);
    seq = message.seq;
  }
  return { epoch: graph.epoch, seq, ids };
}
function draw(panel, over = {}) {
  const { epoch, seq, ids } = picture(panel);
  const count = ids.size;
  const report = {
    payloadNodeCount: count,
    renderedNodeCount: count,
    renderedEdgeCount: 0,
    duplicateEdges: 0,
    droppedNodeIds: [],
    frameMs: 1,
    ...over,
  };
  panel.send({ type: 'render-report', epoch, seq, report });
}
/** openGraph, then a page that has drawn the graph. */
async function opened(folder) {
  const ext = activate(folder);
  await ext.run('cpg.openGraph');
  const [panel] = ext.seen.panels;
  panel.send(READY);
  draw(panel);
  return { ...ext, panel };
}

describe('the manifest', () => {
  // Sprint 25 (controller decision 79): cpg.rescan, "CPG: Rescan Workspace".
  // ND-15: the CPG container in the bottom panel holds the three views; the graph is the cpg.graph view, so
  // nothing serializes an editor panel and the activation events are the three views.
  it('names the four commands and the CPG container of three views, and nothing that activates on startup', () => {
    expect(manifest.contributes.commands).toEqual([
      { command: 'cpg.openGraph', title: 'CPG: Open Graph' },
      { command: 'cpg.verify', title: 'CPG: Verify' },
      { command: 'cpg.showLog', title: 'CPG: Show Log' },
      { command: 'cpg.rescan', title: 'CPG: Rescan Workspace' },
    ]);
    expect(manifest.activationEvents).toEqual([
      'onView:cpg.log',
      'onView:cpg.graph',
      'onView:cpg.reserved',
    ]);
    expect(manifest.contributes.viewsContainers.panel.map(({ id, title }) => [id, title])).toEqual([
      ['cpg', 'CPG'],
    ]);
    const [{ icon }] = manifest.contributes.viewsContainers.panel;
    expect(readFileSync(join(REPO, icon), 'utf8')).toContain('<svg');
    expect(manifest.contributes.views.cpg).toEqual([
      { type: 'webview', id: 'cpg.log', name: 'Engine Log' },
      { type: 'webview', id: 'cpg.graph', name: 'Graph' },
      { type: 'webview', id: 'cpg.reserved', name: 'Reserved' },
    ]);
    const { seen } = activate();
    expect(new Set(seen.commands.keys())).toEqual(
      new Set(['cpg.openGraph', 'cpg.verify', 'cpg.showLog', 'cpg.rescan']),
    );
    expect(new Set(seen.viewProviders.keys())).toEqual(
      new Set(['cpg.log', 'cpg.graph', 'cpg.reserved']),
    );
    // Decision 31's retainContextWhenHidden, now on the view.
    expect(
      seen.viewProviders.get('cpg.graph').options?.webviewOptions?.retainContextWhenHidden,
    ).toBe(true);
    expect([[...seen.serializers.keys()], seen.panels, seen.editorPanels]).toEqual([[], [], []]);
  });

  it('ships every package the extension loads (vsce ships only these)', () => {
    const host = JSON.parse(readFileSync(join(REPO, 'apps/vscode/package.json'), 'utf8'));
    expect(Object.keys(manifest.dependencies)).toEqual(
      expect.arrayContaining(Object.keys(host.dependencies)),
    );
  });
});

/**
 * BMO-186: the extract_build an engine loaded as the worker loads it (@cpg/engine required from the
 * built worker, the install's addon as runtimeDir) writes on a.py of a fresh tree, in this process.
 */
async function workerEngineBuild() {
  const tree = realpathSync(mkdtempSync(join(tmpdir(), 'extension-stamp-')));
  try {
    writeFileSync(join(tree, 'a.py'), 'x = 1\n');
    const { createEngine } = createRequire(ENGINE_WORKER)('@cpg/engine');
    const engine = createEngine(
      {
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
        runtimeDir: join(install, GRAMMARS),
      },
      {},
    );
    const session = await engine.connect(
      { host: 'localhost', port: 6382, graph: 'cpg' },
      { readOnly: false },
    );
    try {
      await engine.index(
        { config: { root: tree }, session, resumeFrom: null },
        () => {},
        new AbortController().signal,
      );
      const payload = await engine.inspect(session, { root: tree });
      return payload.nodes.find(({ id }) => id === 'file:a.py')?.data.extract_build;
    } finally {
      await session.close();
    }
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

/** The FILE paths of a graph message. */
const filePaths = (graph) =>
  graph.payload.nodes.filter(({ type }) => type === 'FILE').map(({ data }) => data.path);

describe('cpg.rescan (decision 79)', () => {
  // Round two (R2): a file grown past the cap is dropped by the live path (decision 48), so only a crawl
  // takes it out of the graph.
  it('during a live watch it crawls now: what no event reported reaches the panel, and nothing is said', async () => {
    writeFileSync(join(root, 'cpg.config.yaml'), 'version: 1\nmax_file_size_bytes: 60\n');
    // Sprint 84: TS now extracts, so the shared workspace's a.ts and sub/c.ts bring no warning. J1
    // (BMO-170 part 1, decision 338): w.js is extracted now too. Round two (reviews A 9, B D6): an
    // unreadable tsconfig.json keeps a warning in the index's report (ts-project.ts: `ts config:
    // <reason>`), so the crawl is still seen saying nothing new; the crawl changes no configuration.
    writeFileSync(join(root, 'w.js'), 'w\n');
    writeFileSync(join(root, 'tsconfig.json'), '{');
    vi.stubEnv('CPG_TY', '/nowhere/ty');
    onTestFinished(() => vi.unstubAllEnvs());
    const { seen, run, panel } = await opened();
    // Post-implementation: the first graph brings the index's own warning; the crawl adds none.
    const said = [...seen.warnings];
    writeFileSync(join(root, 'b.py'), '#'.repeat(61));
    await run('cpg.rescan');
    // Sprint 26 (decision 83): the crawl's batch reaches the page as its deltas, not a second graph.
    // U6a.3-3 (decision 102): b.py held a MODULE, so its delete-file's code delta follows its own.
    await until(() => ofType(panel, 'graph-delta').length === 2);
    const [graph] = ofType(panel, 'graph');
    const [delta, code] = ofType(panel, 'graph-delta');
    expect([filePaths(graph).includes('b.py'), ofType(panel, 'graph').length]).toEqual([true, 1]);
    expect([delta.epoch, delta.seq, delta.delta.file, delta.delta.removedNodeIds]).toEqual([
      graph.epoch,
      graph.seq + 1,
      'b.py',
      ['file:b.py'],
    ]);
    expect([code.epoch, code.seq, code.delta.producer, code.delta.removedNodeIds]).toEqual([
      graph.epoch,
      graph.seq + 2,
      'code',
      ['file:b.py:MODULE:$root'],
    ]);
    // Loop 15 decision 696: b.py is Python, and the ty named is not there.
    expect(said).toEqual([
      'CPG: ts config: tsconfig.json: not valid JSON; ty unavailable: CPG_TY is /nowhere/ty, which is not a file; Python resolves with python-path. Install it with `uv tool install ty==1.5.0`, or set CPG_TY to its path',
    ]);
    expect([seen.warnings, seen.errors]).toEqual([said, []]);
  });

  it('with no graph being watched it only says so', async () => {
    const { seen, run } = activate();
    await run('cpg.rescan');
    expect([seen.warnings, seen.errors, seen.panels]).toEqual([
      ['CPG: no graph is being watched'],
      [],
      [],
    ]);
  });
});

describe('cpg.openGraph', () => {
  // ND-15: it focuses the cpg.graph view, which VS Code then resolves; the second call only shows it.
  it('resolves one cpg.graph view whose only local root is the page bundle', async () => {
    const { seen, run } = activate();
    await run('cpg.openGraph');
    await run('cpg.openGraph');
    expect([seen.panels.length, seen.editorPanels.length, seen.focused]).toEqual([
      1,
      0,
      ['cpg.graph'],
    ]);
    const [panel] = seen.panels;
    expect([panel.viewType, panel.options.retainContextWhenHidden]).toEqual(['cpg.graph', true]);
    expect(panel.webview.options.enableScripts).toBe(true);
    expect(panel.webview.options.localResourceRoots.map((uri) => uri.path)).toEqual([
      PAGE_DIRECTORY,
    ]);
    // Either the shell on the bundle or, when it is not built, the page naming it (sabotage).
    expect(panel.webview.html).toContain("default-src 'none'");
    expect(panel.webview.html).toContain(join(PAGE_DIRECTORY, 'graph.js'));
    expect(panel.revealed).toBe(1);
    expect(seen.errors).toEqual([]);
  });

  it('sends the theme, then the whole graph, when the page is ready', async () => {
    const { seen, run } = activate();
    await run('cpg.openGraph');
    const [panel] = seen.panels;
    expect(panel.posted).toEqual([]);
    panel.send(READY);
    expect(panel.posted.map(({ type }) => type)).toEqual(['theme', 'graph']);
    expect(panel.posted[0].theme.kind).toBe('light');
    const ids = panel.posted[1].payload.nodes.map(({ id }) => id);
    // U6a.3-3 (decision 110 reversed): the watch's index runs the code tier, so b.py's MODULE and
    // its module SYMBOL are in the first graph too. Sprint 84: TS now extracts, so are a.ts's (MODULE,
    // MEMBER a, their SYMBOLs) and the empty sub/c.ts's (MODULE, its SYMBOL).
    expect(new Set(ids)).toEqual(
      new Set([
        'dir:.',
        'dir:sub',
        'file:a.ts',
        'file:b.py',
        'file:sub/c.ts',
        'file:b.py:MODULE:$root',
        '`b.py`/',
        'file:a.ts:MODULE:$root',
        'file:a.ts:MEMBER:a',
        '`a.ts`/',
        '`a.ts`/a.',
        'file:sub/c.ts:MODULE:$root',
        '`sub/c.ts`/',
      ]),
    );
  });

  it('a panel the user closes is made again, and one that rejects a post fails nothing', async () => {
    const { seen, run, panel } = await opened();
    panel.dispose();
    await run('cpg.openGraph');
    expect(seen.panels).toHaveLength(2);
    const [, second] = seen.panels;
    second.postFails = true;
    second.send(READY);
    await tick();
    expect(seen.errors).toEqual([]);
  });

  it('with no folder: an error message and no panel', async () => {
    const { seen, run } = activate(null);
    await run('cpg.openGraph');
    expect([seen.errors, seen.panels]).toEqual([['CPG: open a folder first'], []]);
  });
});

// Loop 15 decision 753 (the controller's C1): the refusal is a message on the screen, not only a line of the log.
describe('a cpg.config.yaml that names basedpyright', () => {
  it('one error message says what to write instead, with the log a click away; the log has it too', async () => {
    writeFileSync(
      join(root, 'cpg.config.yaml'),
      'version: 1\nresolve: { python: { basedpyright: auto } }\n',
    );
    const { seen, run } = activate();
    const opening = run('cpg.openGraph');
    await until(() => seen.errors.length > 0);
    expect(seen.errors).toHaveLength(1);
    const [said] = seen.errors;
    expect(said.startsWith('CPG: cannot read the configuration: ')).toBe(true);
    for (const part of [
      `${join(root, 'cpg.config.yaml')}: resolve.python.basedpyright: `,
      'ty replaced basedpyright',
      'resolve.python.checker: fill',
      'resolve.python.checker: off',
      'nothing has to be installed',
    ])
      expect(said).toContain(part);
    expect(seen.errorButtons).toEqual([['Show Log']]);
    expect(lines(seen, 'error').map(([, message]) => message)).toEqual([said]);
    void opening;
  });
});

// The log: one LogOutputChannel named CPG, which VS Code timestamps and filters by the user's log level.
const lines = (seen, level) =>
  seen.channels[0].lines.filter(([recorded]) => level === undefined || recorded === level);

// Controller decision 112 (C-PARSE Q1): the code tier's parser comes from the extension's install, so
// a VSIX finds it beside its own build. Without it there the engine says so once and keeps the FILE
// tier (decision 100); it never falls back to the copy beside @cpg/parse. Since BMO-154 unit 2 the parser
// is the native addon (decision 180c), and its failure to load is runtime-unavailable (decision 180b).
describe('the code tier parser', () => {
  it('is read from the install: without it there, one warning and the FILE tier only', async () => {
    const { seen, run } = activate(root, bare);
    await run('cpg.openGraph');
    const [panel] = seen.panels;
    panel.send(READY);
    const ids = ofType(panel, 'graph')[0].payload.nodes.map(({ id }) => id);
    expect(new Set(ids)).toEqual(
      new Set(['dir:.', 'dir:sub', 'file:a.ts', 'file:b.py', 'file:sub/c.ts']),
    );
    await until(() => seen.warnings.length > 0);
    const [said, ...more] = seen.warnings;
    const failure = 'code tier: 1 python file at the FILE tier only (runtime-unavailable): b.py: ';
    const file = join(bare, GRAMMARS, ADDON);
    expect([said.split(failure).length, said.includes(file), more]).toEqual([2, true, []]);
    expect(seen.errors).toEqual([]);
  });

  it('is in the folder the activation line names', () => {
    const { seen } = activate();
    const named = `; grammars ${join(install, GRAMMARS)}`;
    const [first] = lines(seen, 'info');
    expect(first[1].slice(-named.length)).toBe(named);
  });

  // BMO-155 (decision 179 (3), sprint 77): the engine parses in its worker, so the addon is hidden and
  // recorded there too. The worker loads the install's addon once, and never web-tree-sitter or a .wasm
  // (decision 180c); this thread, which no longer runs the engine, loads no addon at all.
  it("parses with @cpg/parse's own addon hidden: the install's copy is the one loaded", async () => {
    const { loaded, restore } = hideBuiltAddon();
    const inWorker = hideBuiltAddonInWorkers();
    try {
      const { seen, run } = activate(root, install, { cold: true });
      await run('cpg.openGraph');
      const [panel] = seen.panels;
      panel.send(READY);
      const ids = ofType(panel, 'graph')[0].payload.nodes.map(({ id }) => id);
      // Sprint 84: TS now extracts, so the install's parser gives a.ts's and sub/c.ts's code tier too.
      expect(new Set(ids)).toEqual(
        new Set([
          'dir:.',
          'dir:sub',
          'file:a.ts',
          'file:b.py',
          'file:sub/c.ts',
          'file:b.py:MODULE:$root',
          '`b.py`/',
          'file:a.ts:MODULE:$root',
          'file:a.ts:MEMBER:a',
          '`a.ts`/',
          '`a.ts`/a.',
          'file:sub/c.ts:MODULE:$root',
          '`sub/c.ts`/',
        ]),
      );
      expect([seen.errors, loaded]).toEqual([[], []]);
      expect(inWorker.made.map(({ filename }) => filename)).toEqual([ENGINE_WORKER]);
      const said = readFileSync(inWorker.report, 'utf8');
      expect(said).toBe(`addon ${join(install, GRAMMARS, ADDON)}\n`);
    } finally {
      inWorker.restore();
      restore();
    }
  });
});

describe('the log', () => {
  it('is one log channel named CPG, opened by cpg.showLog, that starts with the activation line', async () => {
    const { seen, run } = activate();
    expect(seen.channels.map(({ name, options }) => [name, options])).toEqual([
      ['CPG', { log: true }],
    ]);
    expect(lines(seen, 'info')[0][1]).toMatch(
      /^activated: cpg \S+ in VS Code 1\.148\.0; workspace /,
    );
    await run('cpg.showLog');
    expect(seen.channels[0].shown).toBe(1);
  });

  it('records each command, the index and the verdict', async () => {
    const { seen, run } = activate();
    await run('cpg.verify');
    const info = lines(seen, 'info').map(([, message]) => message);
    expect(info).toContain('cpg.verify');
    expect(
      info.some((message) => /^indexed \d+ files: \d+ nodes, \d+ edges in \d+ ms/.test(message)),
    ).toBe(true);
    expect(
      info.some((message) => /^verify at seq -?\d+: (pass|fail|stale|unavailable)/.test(message)),
    ).toBe(true);
  });

  it('records an error it shows, and the error offers the log', async () => {
    const { seen, run } = activate(null);
    await run('cpg.openGraph');
    expect(lines(seen, 'error').map(([, message]) => message)).toEqual([
      'CPG: open a folder first',
    ]);
    expect(seen.errorButtons).toEqual([['Show Log']]);
  });
});

describe('verify in the editor', () => {
  it('cpg.verify and the debounce reach the status bar, the diagnostics and the page', async () => {
    // Sprint 84 (controller ruling): the file whose bytes go stale is a plain a.txt, not the shared a.ts,
    // which now extracts: a saved .ts brings a FILE delta and a code delta, a .txt its FILE delta alone.
    writeFileSync(join(root, 'a.txt'), 'a = 1\n');
    const { seen, run, panel } = await opened();
    expect(seen.statusBars).toHaveLength(1);
    const [status] = seen.statusBars;
    expect([status.shown, status.command]).toEqual([false, 'cpg.verify']);
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => status.shown);
    expect([status.text, status.tooltip.split('\n')[0]]).toEqual([
      '$(question) CPG',
      // Round two (R1): the first graph is ready's, at seq 0 (decision 70).
      'CPG verify at seq 0: unavailable',
    ]);
    await until(() => ofType(panel, 'verification').length === 1);
    writeFileSync(join(root, 'a.txt'), 'a = 2\n');
    draw(panel, { renderedNodeCount: 4, droppedNodeIds: ['file:a.txt'] });
    await run('cpg.verify');
    await until(() => status.text.startsWith('$(error)'));
    expect(status.text).toBe('$(error) CPG 2');
    expect(seen.collections).toEqual(['cpg']);
    expect([...seen.diagnostics.keys()]).toEqual([join(root, 'a.txt')]);
    // Round two (review a3): two checks name one file, and both entries stay.
    const entries = seen.diagnostics.get(join(root, 'a.txt'));
    expect(entries.map(({ code }) => code)).toEqual([
      'render-reconciliation',
      'revision-reconciliation',
    ]);
    for (const entry of entries) {
      expect(entry).toMatchObject({ severity: 0, source: 'cpg', range: { start: at(0, 0) } });
      expect(entry.message.startsWith(`${entry.code}: `)).toBe(true);
    }
    // Round two (review b1): closing the panel leaves the verdict where it is.
    panel.dispose();
    expect([status.text, seen.diagnostics.size]).toEqual(['$(error) CPG 2', 1]);
    // U4.2.2: the watch is live, so cpg.openGraph only shows a new panel, sent the graph held. The watch
    // sees the write once its debounce (the faked timers) fires, and its delta follows (sprint 26).
    await run('cpg.openGraph');
    const [, again] = seen.panels;
    again.send(READY);
    expect(ofType(again, 'graph').map(({ epoch, seq }) => [epoch, seq])).toEqual([[1, 0]]);
    await until(() => {
      vi.advanceTimersByTime(100);
      return ofType(again, 'graph-delta').length === 1;
    });
    const [saved] = ofType(again, 'graph-delta');
    expect([saved.epoch, saved.seq, saved.delta.file, ofType(again, 'graph').length]).toEqual([
      1,
      1,
      'a.txt',
      1,
    ]);
    draw(again);
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => !status.text.startsWith('$(error)'));
    expect([status.text, seen.diagnostics.size]).toEqual(['$(question) CPG', 0]);
  });

  // R10 (bet 2 of the 2026-12-13 performance research).
  it('automatic verify pauses while the graph view is hidden or the window is unfocused', async () => {
    const { seen, panel, run } = await opened();
    const [status] = seen.statusBars;
    // A verify run starts by listing the workspace root through vscode.workspace.fs, before its first await.
    const runs = () => seen.fsCalls.filter((call) => call === `readDirectory ${root}`).length;
    panel.setVisible(false);
    vi.advanceTimersByTime(3 * VERIFY_IDLE_MS);
    expect([runs(), status.shown]).toEqual([0, false]);
    panel.setVisible(true);
    vi.advanceTimersByTime(VERIFY_IDLE_MS - 1);
    expect(runs()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(runs()).toBe(1);
    await until(() => status.shown);
    expect(status.text).toBe('$(question) CPG');
    seen.setFocused(false);
    draw(panel, { renderedNodeCount: 1 });
    vi.advanceTimersByTime(3 * VERIFY_IDLE_MS);
    expect([runs(), status.text]).toEqual([1, '$(question) CPG']);
    seen.setFocused(true);
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    expect(runs()).toBe(2);
    await until(() => status.text.startsWith('$(error)'));
    // Closing the view pauses too, for a change the watch delivers after it; cpg.verify still runs at once.
    panel.dispose();
    const batches = () =>
      seen.channels[0].lines.filter(([, text]) => String(text).startsWith('changes at seq')).length;
    const before = batches();
    writeFileSync(join(root, 'a.ts'), 'export const a = 3;\n');
    await until(() => {
      vi.advanceTimersByTime(100);
      return batches() > before;
    });
    vi.advanceTimersByTime(3 * VERIFY_IDLE_MS);
    expect(runs()).toBe(2);
    // The closed view's listener is gone: what that view does no longer resumes anything.
    panel.setVisible(true);
    vi.advanceTimersByTime(3 * VERIFY_IDLE_MS);
    expect(runs()).toBe(2);
    await run('cpg.verify');
    expect(runs()).toBe(3);
  });

  it.each([
    ['the window has no focus at activation', { unfocused: true }],
    ['the graph view resolves hidden', { hidden: true }],
  ])('automatic verify starts paused when %s', async (_what, options) => {
    const ext = activate(root, install, options);
    await ext.run('cpg.openGraph');
    const [panel] = ext.seen.panels;
    panel.send(READY);
    draw(panel);
    const runs = () => ext.seen.fsCalls.filter((call) => call === `readDirectory ${root}`).length;
    vi.advanceTimersByTime(3 * VERIFY_IDLE_MS);
    expect(runs()).toBe(0);
    if (options.unfocused === true) ext.seen.setFocused(true);
    else panel.setVisible(true);
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    expect(runs()).toBe(1);
  });

  // Controller decision 40: the one thing a host test reads.
  it('cpg.verify resolves with the finished report, or undefined with nothing to judge', async () => {
    const { seen, run } = await opened();
    writeFileSync(join(root, 'a.ts'), 'export const a = 2;\n');
    const report = await run('cpg.verify');
    expect(report.checks.map(({ id, state }) => `${id} ${state}`)).toEqual([
      'filesystem-reconciliation pass',
      // U6d.2b (decision 162e): computed on the panel's payload.
      'identity-invariants pass',
      'id-uniqueness pass',
      'render-reconciliation pass',
      'revision-reconciliation fail',
      'resolution-health unavailable',
    ]);
    // The editor already shows it.
    expect([...seen.diagnostics.keys()]).toEqual([join(root, 'a.ts')]);
    const nothing = activate(null);
    expect(await nothing.run('cpg.verify')).toBeUndefined();
  });

  it('walks what the walker walks: the same files, through vscode.workspace.fs', async () => {
    // Round two (review a1): a file over the cap is only left out by the editor's own stat.
    writeFileSync(
      join(root, 'cpg.config.yaml'),
      'version: 1\nexclude: [sub, .git]\nmax_file_size_bytes: 60\n',
    );
    writeFileSync(join(root, 'big.py'), '#'.repeat(61));
    const { seen, run, panel } = await opened();
    await run('cpg.verify');
    await until(() => seen.statusBars[0].shown);
    const checks = ofType(panel, 'verification').at(-1).report.checks;
    expect(checks.map(({ state }) => state)).toEqual([
      'pass',
      'pass',
      'pass',
      'pass',
      'pass',
      'unavailable',
    ]);
    const [graph] = ofType(panel, 'graph');
    const files = graph.payload.nodes.filter(({ type }) => type === 'FILE');
    expect(files.map(({ data }) => data.path).toSorted()).toEqual([
      'a.ts',
      'b.py',
      'cpg.config.yaml',
    ]);
    expect(files.find(({ id }) => id === 'file:b.py').data.revision_id).toBe(
      createHash('sha256').update('# b = 1\n').digest('hex'),
    );
    // BMO-186 (controller decision 347b, addition A): the worker wrote the extraction build on each
    // FILE its code tier wrote: the one an engine loaded as the worker loads it writes, which
    // tools/build-stamp-hosts.test.mjs proves is the spec's stamp.
    const build = await workerEngineBuild();
    expect(build).toMatch(/^[0-9a-f]{64}$/);
    expect(files.map(({ data }) => `${data.path} ${data.extract_build ?? '-'}`).toSorted()).toEqual(
      [`a.ts ${build}`, `b.py ${build}`, 'cpg.config.yaml -'],
    );
    expect(seen.fsCalls.filter((call) => call.endsWith('.py') || call.endsWith('/sub'))).toEqual([
      `stat ${join(root, 'b.py')}`,
      `stat ${join(root, 'big.py')}`,
      `readFile ${join(root, 'b.py')}`,
    ]);
    expect(seen.fsCalls).toContain(`readDirectory ${root}`);
  });
});

// U6d.2b (BMO-145 acceptance 3; controller decision 162): `cpg analyze`'s findings in the one `cpg`
// collection, beside verify's. Expected values: decision 162 and the rules' doc comments. A finding is at
// its node's `nameRange ?? range`: an IMPORT spans its statement (ladder rung 06), a METHOD has its name's
// (decision 113); rows from 0.
const P_PY = 'import q\n';
const Q_PY = 'import p\n\n\ndef wide(a, b, c, d, e, f, g, h):\n    return a\n';
/** Q_PY without its import, the rows kept. */
const Q_FIXED = '# no import\n\n\ndef wide(a, b, c, d, e, f, g, h):\n    return a\n';
const CYCLE_ROW = 'p.py import-cycle 1 0:0-0:8 import cycle: p.py -> q.py -> p.py';
const SIZE_ROW = 'q.py size 2 3:4-3:8 long parameter list: wide has 8 parameters (more than 7)';
/**
 * The diagnostics as `<file> <code> <severity> <range> <message>`, every one checked to be cpg's; only
 * verify's checks and the two rules this fixture plants (no assertion reads another rule).
 */
function rows(seen) {
  const shown = [];
  for (const [path, list] of seen.diagnostics) {
    for (const { source, code, severity, range, message } of list) {
      expect(source).toBe('cpg');
      // G1a (BMO-215): centrality ranks p.py and q.py under the defaults; G1b (BMO-216): community
      // lists them as one community. No assertion here reads either.
      if (
        code === 'hub' ||
        code === 'unresolved-import' ||
        code === 'centrality' ||
        code === 'community' ||
        code === 'undeclared-dependency' ||
        code === 'unused-dependency' ||
        code === 'duplicate-definition' ||
        code === 'unused-function' ||
        code === 'complexity' ||
        code === 'cd-depth'
      ) {
        continue;
      }
      const { start, end } = range;
      const where = `${start.line}:${start.character}-${end.line}:${end.character}`;
      shown.push(`${posix.relative(root, path)} ${code} ${severity} ${where} ${message}`);
    }
  }
  return shown.toSorted();
}
const codes = (seen) => rows(seen).map((line) => line.split(' ').slice(0, 2).join(' '));

describe('cpg analyze in the editor (U6d.2b)', () => {
  beforeEach(() => {
    writeFileSync(join(root, 'p.py'), P_PY);
    writeFileSync(join(root, 'q.py'), Q_PY);
  });

  it('shows each finding in the cpg collection: source cpg, code the rule id, its severity and range', async () => {
    const { seen } = await opened();
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => seen.diagnostics.size === 2);
    expect(seen.collections).toEqual(['cpg']);
    expect(rows(seen)).toEqual([CYCLE_ROW, SIZE_ROW]);
  });

  it("a verify update keeps the analysis entries, and an analysis update keeps verify's; a fixed cycle goes", async () => {
    const { seen, panel } = await opened();
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => seen.diagnostics.size === 2);
    // The same graph judged again: the page dropped q.py's FILE.
    const dropped = () =>
      draw(panel, {
        renderedNodeCount: picture(panel).ids.size - 1,
        droppedNodeIds: ['file:q.py'],
      });
    dropped();
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => codes(seen).includes('q.py render-reconciliation'));
    expect(codes(seen)).toEqual(['p.py import-cycle', 'q.py render-reconciliation', 'q.py size']);
    // A new graph: the cycle fixed on disk, and the page drops q.py's FILE of it too.
    writeFileSync(join(root, 'q.py'), Q_FIXED);
    await until(() => {
      vi.advanceTimersByTime(100);
      return ofType(panel, 'graph-delta').length > 0;
    });
    await until(() => !picture(panel).ids.has('file:q.py:IMPORT:$root:0'));
    dropped();
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => !codes(seen).includes('p.py import-cycle'));
    expect(rows(seen)).toEqual([
      expect.stringMatching(/^q\.py render-reconciliation 0 0:0-0:0 render-reconciliation: /),
      SIZE_ROW,
    ]);
  });

  // Round two (review 2a): the previous analysis is cleared, not left, and the verdict stays.
  it("an analysis update that throws clears the analysis entries and keeps verify's; it is logged, not shown", async () => {
    const { seen, panel } = await opened();
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => seen.diagnostics.size === 2);
    refused = 'long parameter list';
    writeFileSync(join(root, 'r.py'), 'r = 1\n');
    await until(() => {
      vi.advanceTimersByTime(100);
      return ofType(panel, 'graph-delta').length > 0;
    });
    await until(() => picture(panel).ids.has('file:r.py:MODULE:$root'));
    draw(panel, { renderedNodeCount: picture(panel).ids.size - 1, droppedNodeIds: ['file:q.py'] });
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => !codes(seen).includes('p.py import-cycle'));
    expect(codes(seen)).toEqual(['q.py render-reconciliation']);
    const failed = seen.channels[0].lines.filter(([level]) => level === 'error');
    expect(failed.map(([, text, cause]) => [text, cause instanceof Error])).toEqual([
      [`CPG: analyze failed: refused: ${SIZE_ROW.split(' 3:4-3:8 ')[1]}`, true],
    ]);
    expect(seen.errors).toEqual([]);
  });

  it('every rule off in cpg.config.yaml: no entry, and nothing is said (decision 162g)', async () => {
    // L5a: and the three flow rules, so every rule is off.
    const rules = [
      'import-cycle',
      'hub',
      'unresolved-import',
      'size',
      'unreachable-code',
      'constant-condition',
      'always-raises',
      // G1a (BMO-215, decision 355d Q6): on by default, so it is switched off too.
      'centrality',
      // G1b (BMO-216, decision 355f): on by default too.
      'community',
      // ND-17 (U7): and the dependency rules.
      'undeclared-dependency',
      'unused-dependency',
      // BMO-226 (U-b): and duplicate-definition.
      'duplicate-definition',
      // Loop 13 decision 625: and unused-function.
      'unused-function',
      // Loop 14 decision 647: and complexity.
      'complexity',
      // Loop 14 decision 651: and cd-depth.
      'cd-depth',
    ];
    const off = rules.map((rule) => `    ${rule}: { enabled: false }\n`).join('');
    writeFileSync(join(root, 'cpg.config.yaml'), `version: 1\nanalyze:\n  rules:\n${off}`);
    const { seen } = await opened();
    vi.advanceTimersByTime(VERIFY_IDLE_MS);
    await until(() => seen.statusBars[0].shown);
    expect([seen.diagnostics.size, seen.errors]).toEqual([0, []]);
    // The rules ran, and found nothing.
    const said = seen.channels[0].lines
      .filter(([level]) => level === 'info')
      .map(([, text]) => text);
    expect(said.filter((text) => text.startsWith('analyze '))).toEqual([
      expect.stringMatching(/^analyze at seq 0: 0 findings in \d+\.\d ms$/),
    ]);
  });
});

describe('click to source', () => {
  // Controller decision 108: the code tier writes `file` and the schema's `range`, never data.location.
  it('opens a MODULE at its range, rows from 0 where the schema counts lines from 1', async () => {
    const { seen, panel } = await opened();
    panel.send({ type: 'reveal', nodeId: 'file:b.py:MODULE:$root' });
    await until(() => seen.opened.length === 1);
    // b.py is one line and its newline: by the ladder (rung 07), its MODULE's range is 1:0-2:0.
    const whole = { start: at(0, 0), end: at(1, 0) };
    expect(seen.opened).toMatchObject([[join(root, 'b.py'), { preview: true, selection: whole }]]);
    expect(seen.framed).toMatchObject([[whole, 2]]);
  });

  // ND-15: the graph is a view in the bottom panel, in no editor column, so the old check that it sat
  // Beside (-2) is gone; source still opens as a preview in the first column.
  it('opens a FILE whole, as a preview, in the first editor column', async () => {
    const { seen, panel } = await opened();
    panel.send({ type: 'reveal', nodeId: 'file:sub/c.ts' });
    await until(() => seen.opened.length === 1);
    expect(seen.opened).toEqual([[join(root, 'sub', 'c.ts'), { preview: true, viewColumn: 1 }]]);
    expect(seen.framed).toEqual([]);
  });

  it('puts the selection on the request and frames the extent', async () => {
    const { seen, panel, vscode } = await opened();
    const { createSourceOpener } = createRequire(MAIN)('./adapters/source-opener.js');
    const opener = createSourceOpener((path) => vscode.Uri.file(join(root, path)));
    await opener.open({
      filePath: 'a.ts',
      selection: { startRow: 1, startColumn: 2, endRow: 3, endColumn: 4 },
      frame: { startRow: 5, startColumn: 6, endRow: 7, endColumn: 8 },
    });
    expect(seen.opened).toMatchObject([
      [join(root, 'a.ts'), { preview: true, selection: { start: at(1, 2), end: at(3, 4) } }],
    ]);
    expect(seen.framed).toMatchObject([[{ start: at(5, 6), end: at(7, 8) }, 2]]);
    seen.openFails = true;
    panel.send({ type: 'reveal', nodeId: 'file:a.ts' });
    await until(() => seen.warnings.some((text) => text.includes('cannot open a.ts')));
  });
});

describe('a panel surface', () => {
  // Round two (review a2): the page's own URIs and CSP source come from the webview, built bundle or not.
  // ND-15: the surface is made from a WebviewView; a view cannot be closed by the extension. P109 (controller
  // decision 202a): the graph page and the idle page each run under their own options.
  it("gives the page the webview's own URIs and CSP source; each page sets its own options; it cannot close", () => {
    const { seen } = activate();
    const { viewSurface } = createRequire(MAIN)('./adapters/webview-transport.js');
    const view = seen.panel('cpg.graph', {});
    const surface = viewSurface(view, PAGE_DIRECTORY);
    expect(view.webview.html).toBe('');
    expect(surface.asUri('/x/graph.js')).toBe('file:///webview/x/graph.js');
    expect(surface.transport.cspSource).toBe('https://csp.example');
    surface.idle();
    expect(view.webview.options).toEqual(IDLE_OPTIONS);
    expect(view.webview.html).toContain('href="command:cpg.openGraph"');
    surface.setHtml('<p>graph</p>');
    expect(graphOptions(view)).toEqual([true, undefined, [PAGE_DIRECTORY]]);
    expect(view.webview.html).toBe('<p>graph</p>');
    surface.reveal();
    expect([view.revealed, view.closed, 'dispose' in surface]).toEqual([1, false, false]);
  });
});

/** Decision 202a: the idle page runs no script, loads nothing, and may run one command: cpg.openGraph. */
const IDLE_OPTIONS = {
  enableScripts: false,
  enableCommandUris: ['cpg.openGraph'],
  localResourceRoots: [],
};
/** A view's options as `[enableScripts, enableCommandUris, localResourceRoots' paths]`. */
const graphOptions = ({ webview: { options } }) => [
  options.enableScripts,
  options.enableCommandUris,
  options.localResourceRoots?.map((uri) => uri.path),
];
/** The channel's lines that say a watch or an index began. */
const engineLines = (seen) =>
  lines(seen).filter(([, text]) => /^watch \d+: starting|^indexed \d+ files/.test(text));

// P109 (controller decision 202): showing the CPG container resolves the graph view too. Unasked, it is idle
// and starts nothing (no engine worker, no watch) until an explicit request takes it. Expected values:
// decision 202a and 202b, and the stand-in's rule, VS Code's: a container shown resolves every view in it,
// and a view resolved already is only shown.
describe('the CPG panel shown (controller decision 202)', () => {
  let made = [];
  let restore;
  beforeEach(() => {
    ({ made, restore } = workersWith(''));
  });
  afterEach(() => restore?.());

  it('focusing the Engine Log resolves the graph view idle: no engine worker, no watch, nothing said', async () => {
    const { seen, vscode, run } = activate();
    await vscode.commands.executeCommand('cpg.log.focus');
    expect([...seen.views.keys()]).toEqual(['cpg.log', 'cpg.graph', 'cpg.reserved']);
    const [graph] = seen.panels;
    expect(graph.webview.options).toEqual(IDLE_OPTIONS);
    expect(graph.webview.html).toContain("default-src 'none'");
    expect(graph.webview.html).toContain('href="command:cpg.openGraph"');
    expect(graph.webview.html).not.toContain('<script');
    await run('cpg.rescan');
    expect([seen.warnings, seen.errors, engineLines(seen), made.length]).toEqual([
      ['CPG: no graph is being watched'],
      [],
      [],
      0,
    ]);
  });

  // Round two (review 2a): after a reload the view comes up idle, whatever it held before (decision 202a:
  // no memento, no view state).
  it('a reload: the graph view VS Code restores, with the state it held, is idle and starts nothing', async () => {
    const { seen, run } = activate();
    const restored = await seen.resolveView('cpg.graph', { graph: true, seq: 7 });
    expect(restored.webview.options).toEqual(IDLE_OPTIONS);
    expect(restored.webview.html).toContain('href="command:cpg.openGraph"');
    await tick();
    await run('cpg.rescan');
    expect([seen.warnings, seen.errors, engineLines(seen), made.length]).toEqual([
      ['CPG: no graph is being watched'],
      [],
      [],
      0,
    ]);
  });

  it('cpg.openGraph then takes that same view, asking no focus: the graph page, and the graph on ready', async () => {
    const { seen, vscode, run } = activate();
    await vscode.commands.executeCommand('cpg.log.focus');
    const [graph] = seen.panels;
    await run('cpg.openGraph');
    expect([seen.panels.length, seen.focused, graph.revealed, made.length]).toEqual([
      1,
      ['cpg.log'],
      1,
      1,
    ]);
    expect(graphOptions(graph)).toEqual([true, undefined, [PAGE_DIRECTORY]]);
    expect(graph.webview.html).toContain(join(PAGE_DIRECTORY, 'graph.js'));
    graph.send(READY);
    expect(graph.posted.map(({ type }) => type)).toEqual(['theme', 'graph']);
    expect(engineLines(seen).map(([, text]) => text.split(':')[0])).toEqual([
      'watch 1',
      expect.stringMatching(/^indexed /),
    ]);
  });

  it('a graph view resolved again while the graph is watched (the view moved) takes the graph at once', async () => {
    const { seen, panel } = await opened();
    panel.dispose();
    const moved = await seen.resolveView('cpg.graph');
    expect(graphOptions(moved)).toEqual([true, undefined, [PAGE_DIRECTORY]]);
    moved.send(READY);
    expect(moved.posted.map(({ type }) => type)).toEqual(['theme', 'graph']);
    expect([seen.panels.length, made.length, engineLines(seen).length]).toEqual([2, 1, 2]);
  });

  // Decision 202b's bound, GRAPH_VIEW_RESOLVE_MS: 15 s, reached on the extension's faked setTimeout (this
  // file's beforeEach), never waited out. cpg.openGraph never rejects; it resolves once the watch's first
  // graph is in, the failed show said by then.
  it('cpg.openGraph that VS Code never answers: an error naming the view at 15 s, and the next one asks again', async () => {
    const { seen, run } = activate();
    seen.unresolved.add('cpg.graph');
    let settled = false;
    const opening = run('cpg.openGraph').finally(() => {
      settled = true;
    });
    vi.advanceTimersByTime(14_999);
    // Round two (review 1e): with the first graph in, openGraph still waits for its show.
    await until(() => engineLines(seen).length === 2);
    await tick();
    expect([settled, seen.errors]).toEqual([false, []]);
    vi.advanceTimersByTime(1);
    await opening;
    expect(seen.errors).toEqual([
      'CPG: cannot show the graph view: VS Code did not resolve the cpg.graph view within 15000 ms',
    ]);
    seen.unresolved.delete('cpg.graph');
    await run('cpg.openGraph');
    const [graph] = seen.panels;
    expect([seen.panels.length, seen.focused, made.length]).toEqual([
      1,
      ['cpg.graph', 'cpg.graph'],
      1,
    ]);
    graph.send(READY);
    expect(graph.posted.map(({ type }) => type)).toEqual(['theme', 'graph']);
  });
});

describe('the Engine Log view (ND-15 part 3)', () => {
  it('runs a script, loads no local file, and shows the log so far on ready, then each line', async () => {
    const { seen, run } = activate();
    const view = await seen.resolveView('cpg.log');
    expect(view.webview.options.enableScripts).toBe(true);
    expect(view.webview.options.localResourceRoots).toEqual([]);
    expect(view.webview.html).toContain("default-src 'none'");
    expect(view.posted).toEqual([]);
    view.send(READY);
    const [snapshot] = view.posted;
    expect(snapshot.type).toBe('log-snapshot');
    // The activation line, the same one the channel got.
    const [channel] = seen.channels;
    const [first] = snapshot.entries;
    expect([first.level, first.text]).toEqual(['info', channel.lines[0][1]]);
    expect(first.text).toMatch(/^activated: cpg /);
    await run('cpg.rescan');
    expect(view.posted.at(-1)).toMatchObject({
      type: 'log-line',
      entry: { level: 'warn', text: 'CPG: no graph is being watched' },
    });
    expect(channel.lines.at(-1)).toEqual(['warn', 'CPG: no graph is being watched']);
  });
});

describe('the Reserved view (ND-15 part 4, SEAT)', () => {
  it('is a script-free page', async () => {
    const { seen } = activate();
    const view = await seen.resolveView('cpg.reserved');
    expect(view.webview.options.enableScripts).toBe(false);
    expect(view.webview.html).toContain("default-src 'none'");
    expect(view.webview.html).not.toContain('<script');
  });
});

describe('the theme', () => {
  it('is sent again when the editor changes it', async () => {
    const { seen, panel, vscode } = await opened();
    vscode.window.activeColorTheme = { kind: 4 };
    for (const listener of seen.themeListeners) listener({ kind: 4 });
    expect(ofType(panel, 'theme').map(({ theme }) => theme.kind)).toEqual([
      'light',
      'high-contrast-light',
    ]);
  });
});

describe('deactivation', () => {
  it('unregisters everything and leaves the panel for VS Code to restore', async () => {
    const { seen, run, panel, deactivate } = await opened();
    // Round two (m3): a diagnostic from the page, not the disk: a write would start the watch's own
    // debounce timers, and the count below is the verify scheduler's.
    draw(panel, { renderedNodeCount: 4, droppedNodeIds: ['file:a.ts'] });
    await run('cpg.verify');
    await until(() => seen.diagnostics.size === 1);
    // Round two (review a9): a run is pending, and the editor's own items are released.
    draw(panel);
    // Round two (R1): the verify run. BMO-155 (decision 177b): the watch's rescan interval (decision
    // 78's 300000) runs in the engine worker now, on its own timers; 'the engine worker' below ends it.
    await until(() => vi.getTimerCount() === 1);
    const before = panel.posted.length;
    deactivate();
    expect(vi.getTimerCount()).toBe(0);
    expect(new Set(seen.disposed)).toEqual(new Set(['diagnostics', 'status bar', 'log']));
    expect([seen.commands.size, seen.serializers.size, seen.themeListeners.length]).toEqual([
      0, 0, 0,
    ]);
    expect(panel.closed).toBe(false);
    expect(panel.listeners).toEqual([]);
    panel.send(READY);
    vi.advanceTimersByTime(5000);
    await tick();
    expect(panel.posted).toHaveLength(before);
  });
});

// BMO-155 (sprint 71c, controller decisions 177b and 179): the engine runs in a worker_thread whose
// young generation is capped at 12 MB (spike 68 Q3/Q4), and the native watcher stays on this thread.
// Expected values: decisions 177b and 179, createWorkerEngine's doc comment, and graph-session's
// messages. Each Worker the extension makes is a real one, recorded, with a preload that appends each
// `@cpg/engine` or `@parcel/watcher*` specifier the worker resolves to a report.
describe('the engine worker (BMO-155)', () => {
  let made = [];
  let report = '';
  let restore;
  beforeEach(() => {
    report = join(temp, 'resolved-in-worker.txt');
    writeFileSync(report, '');
    ({ made, restore } = workersWith(`
const { appendFileSync } = require('node:fs');
const { registerHooks } = require('node:module');
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@cpg/engine' || specifier.startsWith('@parcel/watcher')) {
      appendFileSync(${JSON.stringify(report)}, specifier + '\\n');
    }
    return next(specifier, context);
  },
});
`));
  });
  afterEach(() => restore?.());

  it('runs the engine from the built entry beside extension.js, with a 12 MB young generation', async () => {
    const { panel } = await opened();
    expect(made.map(({ filename }) => filename)).toEqual([ENGINE_WORKER]);
    expect(made[0].options.resourceLimits).toStrictEqual({ maxYoungGenerationSizeMb: 12 });
    expect(ofType(panel, 'graph')).toHaveLength(1);
    // It ships in the VSIX: no .vscodeignore pattern drops it.
    const patterns = readFileSync(join(REPO, '.vscodeignore'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('#'));
    const shipped = posix.relative(REPO, ENGINE_WORKER);
    expect(patterns.filter((pattern) => posix.matchesGlob(shipped, pattern))).toEqual([]);
  });

  it('watches with the native watcher on this thread: the worker never resolves @parcel/watcher (decision 179)', async () => {
    const { panel } = await opened();
    writeFileSync(join(root, 'd.py'), '');
    await until(() => ofType(panel, 'graph-delta').some(({ delta }) => delta.file === 'd.py'));
    const parcel = `${sep}node_modules${sep}@parcel${sep}watcher${sep}`;
    const loaded = Object.keys(createRequire(MAIN).cache).filter((key) => key.includes(parcel));
    expect(loaded.length).toBeGreaterThan(0);
    const resolved = readFileSync(report, 'utf8')
      .split('\n')
      .filter((line) => line !== '');
    expect(new Set(resolved)).toEqual(new Set(['@cpg/engine']));
  });

  // Sprint 77, after the implementation (sabotage #45). macOS FSEvents reports real paths
  // (/private/var/... for a root at /var/...), and the parcel backend maps them back onto the root
  // only when it is given a realpath. Linux reports the root as given, so the case asks the backend's
  // one realpath call for the watched root rather than a macOS event.
  it("gives the watcher on this thread node's realpath, asked once for the watched root (C-WATCH INV-3)", async () => {
    const realpath = vi.spyOn(fsPromises, 'realpath');
    onTestFinished(() => realpath.mockRestore());
    const { panel } = await opened();
    writeFileSync(join(root, 'e.py'), '');
    await until(() => ofType(panel, 'graph-delta').some(({ delta }) => delta.file === 'e.py'));
    expect(realpath.mock.calls.filter(([path]) => String(path).startsWith(temp))).toEqual([[root]]);
  });

  // Sprint 15D: each watch has a worker of its own, so the host holds what the first one learned.
  it('ty that cannot be downloaded: the log says so once, and the next worker does not try again', async () => {
    const asked = [];
    const proxy = createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', (data) => {
        asked.push(String(data).split('\r\n')[0]);
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      });
    });
    await new Promise((resolve) => {
      proxy.listen(0, '127.0.0.1', resolve);
    });
    onTestFinished(
      () =>
        new Promise((resolve) => {
          proxy.close(resolve);
        }),
    );
    const env = {
      PATH: '/usr/bin:/bin',
      XDG_CACHE_HOME: join(temp, 'cache'),
      HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}`,
      https_proxy: undefined,
      NO_PROXY: undefined,
      no_proxy: undefined,
      CPG_TY: undefined,
      CPG_TY_DOWNLOAD: undefined,
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    onTestFinished(() => vi.unstubAllEnvs());
    const { seen, run, panel } = await opened();
    const logged = () => lines(seen, 'info').filter(([, line]) => line.includes('downloading ty'));
    expect([asked, logged().length]).toEqual([['CONNECT github.com:443 HTTP/1.1'], 1]);
    // The user is shown it, once, and not only the log.
    const shown = seen.warnings.filter((message) => message.includes('ty unavailable'));
    expect(shown).toEqual([expect.stringMatching(/github\.com.*Python resolves with python-path/)]);
    await made[0].worker.terminate();
    await until(() => seen.errors.length > 0);
    await run('cpg.openGraph');
    await until(() => ofType(panel, 'graph').length === 2);
    expect([made.length, asked.length, logged().length]).toEqual([2, 1, 1]);
  });

  it('ends when the extension is deactivated', async () => {
    const { deactivate } = await opened();
    expect([made.length, made[0].exited]).toEqual([1, undefined]);
    deactivate();
    await until(() => made[0].exited !== undefined);
  });

  it('a worker that dies is said once, and cpg.openGraph starts a new one', async () => {
    const { seen, run, panel } = await opened();
    await made[0].worker.terminate();
    await until(() => seen.errors.length > 0);
    expect(seen.errors).toEqual(['CPG: the watch stopped: the engine worker exited with code 1']);
    await run('cpg.openGraph');
    expect(made).toHaveLength(2);
    await until(() => ofType(panel, 'graph').length === 2);
    expect(ofType(panel, 'graph').map(({ epoch }) => epoch)).toEqual([1, 2]);
    expect(seen.errors).toHaveLength(1);
  });
});
