// REAL. The `bun run harness:resolve` process (U6c.3a, BMO-58): real fs, env and processes around
// runHarness. Exit 0 clean, 1 a disagreement or golden problem, 2 the harness could not measure.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { nodeProcessHost, parseArgs, runHarness, type HarnessIo } from './harness';
import { oracleVersion } from './oracle';

/** U6c.3c: how long `basedpyright --version` may take. */
const VERSION_TIMEOUT_MS = 10_000;

const isDir = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();
const host = nodeProcessHost();

const io: HarnessIo = {
  env: process.env,
  host,
  oracleVersion: (command) => oracleVersion(host, command, VERSION_TIMEOUT_MS),
  isFile: (path) => existsSync(path) && statSync(path).isFile(),
  readText: (path) => readFileSync(path, 'utf8'),
  writeText: (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  },
  listDirs: (path) =>
    isDir(path)
      ? readdirSync(path)
          .filter((name) => isDir(join(path, name)))
          .toSorted()
      : [],
  log: (line) => console.log(line),
};

Promise.resolve()
  .then(() => runHarness(parseArgs(process.argv.slice(2)), io, resolve(__dirname, '../../..')))
  .then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(2);
    },
  );
