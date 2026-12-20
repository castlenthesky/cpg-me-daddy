# 02: The VS Code extension's process model and footprint

Part of [the 2026-12-13 performance research](README.md).

**Scope:** how `apps/vscode` launches and runs the engine, what the webview receives, what runs on a save, whether anything pauses, and what multiple windows cost. Method: static reading at `74cea92`; nothing was launched. The central claim (verify re-hashes the workspace) was then checked by hand.

## How it works today

**Activation is lazy.**
- The manifest activates only on `onView:cpg.log|graph|reserved` (root `package.json`).
- A view that VS Code resolves on its own starts nothing (`graph-session.ts:241-262`, decision 202).
- Only `cpg.openGraph` and `cpg.verify` start a watch (`graph-session.ts:233, 264`).

**One engine per window, in a worker thread inside the extension host process.**
- `createWorkerEngine` creates `new Worker(engine-worker.js, { resourceLimits: { maxYoungGenerationSizeMb: 12 } })` (`engine-client.ts:24, 92`). The old generation has no cap.
- The native `@parcel/watcher` runs on the host's main thread and is proxied to the worker (`extension.ts:87`, `engine-watch-host.ts`).
- Every VS Code window has its own extension host, so N windows on the same repo run N engines, N stores and N watchers.
- A detached daemon is excluded by design (`03-architecture.md:197`, ND-1).

**Resolver subprocesses: effectively none.**
- TypeScript resolution is in-house (`ts-path`); there is no tsserver.
- basedpyright defaults to `'off'` (`port.ts:105`).
- Even with `auto`, `engine-worker.ts:13-18` passes no `locateChecker`, so the engine's default `hostDoesNotLook` (`engine.ts:581`) reports the checker unavailable.
- The only children are the short-lived CPython validity workers, one per index pass, and they are disposed (`engine.ts:611, 948`).

**The webview.**
- It renders with cosmos.gl (a WebGL GPU force simulation; `apps/inspector/package.json`).
- The view is registered with `retainContextWhenHidden: true` (`extension.ts:152-153`).
- The first update and every resync send the **whole graph**: the `graph` message carries `currentPayload` (`graph-host.ts:300-309`). Live changes after that go as deltas (`graph-host.ts:121-135`).

## Top waste

**1. Every graph change re-walks the workspace and SHA-256s every file, on the extension host's main thread.**
- Each delta or render report calls `onChange`. 500 ms later `verifyPayload` runs `fs.listFiles()` and then `digestAll` over every file, 32 at a time, through `vscode.workspace.fs.readFile` (`verify-payload.ts:58-70, 132-133`; `filesystem-probe.ts:20`; `workspace-probe.ts:100-103`).
- Then `analyze(host.snapshot())` runs over the full graph on the same thread (`graph-session.ts:636-648`).
- So every save costs O(repo bytes) of I/O and hashing, and competes with the editor's own extension host.
- *Verified by hand:* `verify-payload.ts:132-133` lists the files and calls `digestAll`; `graph-session.ts:647` runs analyze on `this.host.snapshot()`.

**2. The whole graph is held 3-4 times.**
- The worker's MemoryStore holds one copy.
- `inspect` returns `memory.readAll()` (`engine.ts:1464-1473`), which is structured-cloned to the main thread.
- The main thread keeps `currentPayload` (`graph-host.ts:98`).
- The webview keeps its own copy plus GPU buffers, and FalkorDB holds another when it is enabled.
- `applyGraphDelta` rebuilds the node array on every delta (`packages/model/src/delta.ts:69`), so each delta costs O(N) on the main thread.

**3. Nothing pauses.**
- Once a watch starts, it runs until the window closes. Nothing stops it when the panel is hidden or disposed, and there is no `onDidChangeVisibility` handler (`graph-session.ts:298`).
- A full rescan runs every 5 minutes (`config/resolve.ts:52`), and verify and analyze run on every change, panel hidden or not.
- The retained webview keeps its WebGL context and simulation alive, and the page has no `visibilitychange` pause.

**4. Multiple windows multiply all of the above.** Nothing is shared between them.

**Cleanup on deactivate is sound.**
- `session.dispose` aborts the watch.
- The worker is terminated once its session closes (`engine-client.ts:120-124`).
- The watch host closes its subscriptions.
- No leaked timers or processes were found.

## Options, ranked

| # | option | gain | effort | accuracy risk |
|---|---|---|---|---|
| 1 | **Move verify off the save path.** Run verify and analyze only on `cpg.verify`, or after a long idle debounce. Reuse the engine's revision ids instead of re-digesting, or digest only the changed paths. Move what remains into the worker. | Removes O(repo) I/O and hashing per save, likely the dominant CPU cost here; frees the main thread | S-M | None if a full verify stays available on demand; the checks are diagnostics, not graph content |
| 2 | **Pause while hidden or unfocused.** Stop or suspend the watch (or just verify and analyze) when the view is hidden or disposed or the window loses focus, then catch up with a rescan on return (`rescan` and the snapshot catch-up already exist). Pause cosmos on `visibilitychange`, or drop `retainContextWhenHidden` and re-send the graph on `ready`, which the host already does. | Near-zero CPU when idle. Dropping the retained context frees the renderer's RAM and GPU memory, likely 100-300 MB | S-M | None. The catch-up crawl gives the same graph, only later |
| 3 | **Stop duplicating the graph on the main thread.** Keep the payload only in the worker. Compute deltas and verify there. Send the webview a bounded neighbourhood or level-of-detail view. Make `applyGraphDelta` incremental. | About 1-2× the graph's size in RAM, plus no O(N) work per delta | M (dedupe), L (viewport virtualization) | None for the store; virtualization only limits what is drawn |
| 4 | **One shared engine per repo** (daemon or socket) for windows, the CLI and MCP. | (N-1) × the engine's footprint; spike 68 measured the watch's steady state at about 261-301 MB per window | L | None in principle. Reverses ND-1, and brings lifecycle, crash and version-skew risk. Only after 1-3 |
| 5 | **A utilityProcess or child process instead of a worker thread.** | Isolation, and the RAM is counted outside the extension host. The total does not shrink | M | None. Low value on its own |
| 6 | **Reuse the editor's language servers.** | No gain today: there is no duplicate pyright. The 0.5-2 GB duplicate cost of the headless-primary decision (DQ-09) appears only once the worker gets a real `locateChecker` with `basedpyright: auto`, at which point it is one extra pyright per window during each index pass. Plan the VS Code-API accelerator or a shared checker before turning that on | M-L | Medium: the editor's server config can differ from the headless one |

## Key files

`apps/vscode/src/extension.ts`, `graph-session.ts`, `graph-host.ts`, `verify-payload.ts`, `workspace-probe.ts`, `engine-client.ts`, `engine-worker.ts`; `packages/engine/src/engine.ts`.

A profile of one save on a large repo inside a real extension host would confirm the order of options 1-3.
