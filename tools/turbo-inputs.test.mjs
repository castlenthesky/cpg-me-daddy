// Turbo cache inputs: a config-only edit must change the hash of every gate that reads the config,
// or turbo replays a cached pass (sprint 9T, stop-list 9X). Turbo hashes each file it lists in a
// task's `inputs`, so "the file is listed" is "an edit to it is a cache miss".
//
// The task graph comes from `node tools/check.mjs --dry=json`, the check's own graph, so a task
// missing from it is also a failure: the same run proves `bun run check` runs the gate at all.
// This replaced seven prove-gates cases that each ran the full check twice to show the same thing.

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

// Each config file, and the gates whose result it changes. Expected values come from what each
// tool reads, not from turbo.json: oxlint reads .oxlintrc.json, vitest its config and
// cpg.config.yaml (apps/cli's config and self-index tests), tsc tsconfig.base.json, oxfmt
// .oxfmtrc.json, knip knip.json, schema-doc the outline doc, sparsity and purity cpg.config.yaml.
const READS = [
  { file: '.oxlintrc.json', tasks: ['lint'] },
  { file: 'vitest.config.mts', tasks: ['test:coverage'] },
  { file: 'tsconfig.base.json', tasks: ['typecheck', 'typecheck:tests', 'lint'] },
  { file: '.oxfmtrc.json', tasks: ['format:check'] },
  { file: 'knip.json', tasks: ['knip'] },
  { file: 'docs/outline/04-schema.yaml', tasks: ['check:schema'] },
  { file: 'cpg.config.yaml', tasks: ['test:coverage', 'check:sparsity', 'check:purity'] },
];

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasTaskId = (v) => isRecord(v) && typeof v.taskId === 'string';

function parseDryRun(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (e) {
    return { error: `stdout is not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.tasks))
    return { error: 'turbo dry-run JSON has no tasks array' };
  const tasks = new Map();
  for (const entry of parsed.tasks) {
    if (hasTaskId(entry)) tasks.set(entry.taskId, entry);
  }
  return { tasks };
}

function inputProblems(r) {
  if (r.error) return [`check dry-run failed to spawn: ${r.error.message}`];
  if (r.status !== 0)
    return [`check dry-run exited ${String(r.status)}: ${(r.stderr || r.stdout).trim()}`];
  const parsed = parseDryRun(r.stdout);
  if ('error' in parsed) return [parsed.error];
  const problems = [];
  for (const { file, tasks } of READS) {
    for (const name of tasks) {
      const taskId = `//#${name}`;
      const task = parsed.tasks.get(taskId);
      if (task === undefined) {
        problems.push(`${taskId}: not in the check's task graph (tools/check.mjs GATES)`);
        continue;
      }
      if (!isRecord(task.inputs)) {
        problems.push(`${taskId}: task.inputs is not an object`);
        continue;
      }
      if (!Object.keys(task.inputs).includes(file))
        problems.push(`${name}: ${file} is not in task.inputs (add it to turbo.json inputs)`);
    }
  }
  return problems;
}

describe('turbo cache inputs (decision 346)', () => {
  it('hashes each config file into every gate that reads it', { timeout: 60_000 }, () => {
    const r = spawnSync(process.execPath, ['tools/check.mjs', '--dry=json'], {
      cwd: REPO,
      encoding: 'utf8',
      env: { ...process.env, TURBO_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' },
      timeout: 60_000,
      // The graph lists every input file of every gate: about 1 MiB today, over the 1 MiB default.
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(inputProblems(r)).toEqual([]);
  });
});
