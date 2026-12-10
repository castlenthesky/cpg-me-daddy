// Turbo cache inputs for tasks that read cpg.config.yaml: the hash of these tasks must change on a
// yaml-only edit (sprint 9T; stop-list 9X).

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const REQUIRED_TASKS = ['//#test:coverage', '//#check:sparsity', '//#check:purity'];
const REQUIRED_INPUT = 'cpg.config.yaml';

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
  if (r.error) return [`turbo dry-run failed to spawn: ${r.error.message}`];
  if (r.status !== 0)
    return [`turbo dry-run exited ${String(r.status)}: ${(r.stderr || r.stdout).trim()}`];
  const parsed = parseDryRun(r.stdout);
  if ('error' in parsed) return [parsed.error];
  const problems = [];
  for (const taskId of REQUIRED_TASKS) {
    const task = parsed.tasks.get(taskId);
    if (task === undefined) {
      problems.push(`${taskId}: missing from turbo dry-run tasks`);
      continue;
    }
    if (!isRecord(task.inputs)) {
      problems.push(`${taskId}: task.inputs is not an object`);
      continue;
    }
    if (!Object.keys(task.inputs).includes(REQUIRED_INPUT))
      problems.push(`${taskId}: ${REQUIRED_INPUT} is not in task.inputs`);
  }
  return problems;
}

describe('turbo cache inputs (decision 346)', () => {
  it(
    'hashes cpg.config.yaml into //#test:coverage, //#check:sparsity and //#check:purity',
    { timeout: 60_000 },
    () => {
      const r = spawnSync(
        'bun',
        ['run', '--silent', 'turbo', 'run', ...REQUIRED_TASKS, '--dry=json'],
        {
          cwd: REPO,
          encoding: 'utf8',
          env: { ...process.env, TURBO_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' },
          timeout: 60_000,
        },
      );
      expect(inputProblems(r)).toEqual([]);
    },
  );
});
