// The default walk scope (ported from 27361a3:packages/engine/src/workspace/defaults.ts). Generic on
// purpose: these apply to any workspace `cpg index` points at. A bare `src/` is never excluded.

// Tests are left out of the graph. `spec/`, `testing/`, `fixtures/` and stories are not listed: they
// often hold something else.
const TEST_EXCLUDES: readonly string[] = [
  '**/test/**',
  '**/tests/**',
  '**/e2e/**',
  // Any directory whose name ends in -tests: host-tests/, integration-tests/ (BMO-223, decision 370).
  '**/*-tests/**',
  '**/__tests__/**',
  '**/__mocks__/**',
  '**/__snapshots__/**',
  // JavaScript and TypeScript: a.test.ts, a.spec.tsx, a.test-d.ts.
  ...['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts'].flatMap((extension) => [
    `**/*.test.${extension}`,
    `**/*.spec.${extension}`,
  ]),
  '**/*.test-d.ts',
  // Spike files, in every language: a.spike.ts, a.spike.py (BMO-223, decision 370).
  '**/*.spike.*',
  // Python, as pytest finds them.
  '**/test_*.py',
  '**/*_test.py',
  '**/conftest.py',
  // C#: a test project's folder, named after what it tests, in any case: Acme.Data.Tests/, xunit.v3.core.tests/
  // (loop 13 decisions 636 and 637).
  ...['Tests', 'Test', 'UnitTests', 'IntegrationTests', 'FunctionalTests'].map(
    (suffix) => `(?i)**/?*.${suffix}/**`,
  ),
];

/** Everything; the real filtering is DEFAULT_EXCLUDES. */
export const DEFAULT_INCLUDES: readonly string[] = ['**/*'];

/** What is no source of the workspace wherever it lies: other people's code, caches and what a build writes. */
export const NEVER_SOURCE: readonly string[] = [
  // Dependency and version-control trees.
  '**/node_modules/**',
  '**/.git/**',
  '**/.hg/**',
  '**/.svn/**',
  // Python virtualenvs and caches.
  '**/.venv/**',
  '**/venv/**',
  '**/__pycache__/**',
  '**/.mypy_cache/**',
  '**/.pytest_cache/**',
  '**/.ruff_cache/**',
  '**/.tox/**',
  '**/site-packages/**',
  // Build output and tool caches, wherever they occur.
  '**/dist/**',
  '**/out/**',
  '**/coverage/**',
  '**/.next/**',
  '**/.cache/**',
  '**/.tmp/**',
  '**/.turbo/**',
  '**/.vscode-test/**',
  // Sibling git worktrees (each a full duplicate checkout).
  '**/.claude/worktrees/**',
  // cpg's own generated state (03-architecture section 9; BMO-91).
  '**/.cpg/**',
  '**/*.min.js',
];

export const DEFAULT_EXCLUDES: readonly string[] = [
  ...NEVER_SOURCE,
  // Mostly build output, but some keep source there (trpc's www/build/).
  '**/build/**',
  // Declaration-only files: a .d.ts would yield a near-empty MODULE.
  '**/*.d.ts',
  ...TEST_EXCLUDES,
];

/** Files larger than this are skipped and counted in `WalkStats.filesTooLarge`. */
export const DEFAULT_MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024;
