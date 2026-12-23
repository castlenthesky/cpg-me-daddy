// Start `cpg watch`, wait for `ready`, run $BENCH_EDIT_CMD, report edit -> batch latency.
import { execSync, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [ws] = process.argv.slice(2);
const repo = resolve(import.meta.dirname, '../../../..');
const child = spawn(
  'node',
  [
    '--max-old-space-size=16000',
    join(repo, 'apps/cli/dist/main.js'),
    'watch',
    ws,
    '--quiet',
    '--store',
    'memory',
    // CPG_BENCH_CONFIG (optional): a cpg.config.yaml outside the workspace.
    ...(process.env.CPG_BENCH_CONFIG ? ['--config', process.env.CPG_BENCH_CONFIG] : []),
  ],
  { stdio: ['ignore', 'pipe', 'inherit'] },
);
const rl = createInterface({ input: child.stdout });
let editAt = 0;
const t0 = Date.now();
const timer = setTimeout(() => {
  console.log('BENCH_PICKED_UP=false');
  child.kill('SIGKILL');
  process.exit(1);
}, 30 * 60_000);
rl.on('line', (l) => {
  let e;
  try {
    e = JSON.parse(l);
  } catch {
    return;
  }
  if (e.kind === 'ready' && editAt === 0) {
    console.log(`ready after ${Date.now() - t0} ms`);
    setTimeout(() => {
      editAt = Date.now();
      execSync(process.env.BENCH_EDIT_CMD);
    }, 1000);
  } else if (
    e.kind === 'batch' &&
    editAt > 0 &&
    e.changes?.some((c) => String(c.path).endsWith(process.env.BENCH_EDIT_FILE))
  ) {
    console.log(`BENCH_INCR_MS=${Date.now() - editAt}`);
    console.log('BENCH_INCR_MODE=watch');
    console.log('BENCH_PICKED_UP=true');
    console.log(JSON.stringify(e).slice(0, 2000));
    clearTimeout(timer);
    child.kill('SIGTERM');
    setTimeout(() => process.exit(0), 500);
  }
});
