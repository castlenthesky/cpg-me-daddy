import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
      'tools/**/*.test.mjs',
      'test/**/*.test.ts',
    ],
    environment: 'node',
    // Fails the run when a test asks the internet for something, such as a download of ty.
    globalSetup: 'tools/no-download.mjs',
    // Explicit (it is also the default): a glob that matches nothing must FAIL,
    // so a moved/renamed test dir can never turn the suite silently green.
    passWithNoTests: false,
    // Type-level tests (*.test-d.ts) and type errors in *.test.ts are checked by
    // `bun run typecheck:tests` (tsc), so vitest's typecheck mode is
    // left off (its default; it would check the same files twice). *.test-d.ts is not in `include`, so
    // it is never collected as a runtime test.
    coverage: {
      provider: 'v8',
      // Only shipped source; `all` behaviour means an untested new file counts as 0%.
      include: ['packages/*/src/**', 'apps/*/src/**'],
      // apps/cli/src/main.ts is the process wrapper: tools/check-cli-bin.mjs spawns it, vitest cannot.
      // apps/vscode/src/extension.ts and the three adapters import vscode, which vitest cannot load:
      // tools/extension.test.mjs drives the built ones on a stand-in.
      // apps/vscode/src/engine-worker.ts is the engine worker's entry: a real Worker runs it, driven by
      // tools/engine-worker.test.mjs; engine-server.ts, which it calls, is unit-tested.
      // apps/inspector/src/graph-page.ts is the page bundle's entry: it needs a browser and WebGL.
      // apps/inspector/src/main.ts is the inspector's process wrapper: bin.test.ts spawns it.
      // apps/mcp/src/main.ts is the MCP server's process wrapper: its bin.test.ts spawns it.
      // packages/engine/src/ts-checker-server.ts is a child's program (`node -e`, decision 546): its
      // ts-checker-server.test.ts spawns it for real, where v8 coverage cannot see.
      exclude: [
        '**/*.test.ts',
        '**/*.test-d.ts',
        'apps/cli/src/main.ts',
        'apps/vscode/src/extension.ts',
        'apps/vscode/src/adapters/**',
        'apps/vscode/src/engine-worker.ts',
        'apps/inspector/src/graph-page.ts',
        'apps/inspector/src/main.ts',
        'apps/mcp/src/main.ts',
        'packages/engine/src/ts-checker-server.ts',
      ],
      reporter: ['text-summary', 'lcov', 'json-summary'],
      // Thresholds ONLY RATCHET UP. Set to measured coverage rounded down to the
      // nearest 5 (lines/statements 95.65, branches 96.42, functions 100).
      // Raise them when coverage rises; never lower them to make a change pass.
      thresholds: { lines: 95, functions: 100, branches: 95, statements: 95 },
    },
  },
});
