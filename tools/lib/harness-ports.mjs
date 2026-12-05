// The test harness's closed port allowlist (sprint 89h, owner decision 268: "spin up extras for
// testing", one FalkorDB test server per lane). Plain node, no workspace import: tools/falkordb-
// instance.mjs reads it. packages/store holds the same list as TEST_HARNESS_PORTS (openCpgStore
// refuses each port) and its test support reads the same variable; tools/lib/harness-ports.test.mjs
// pins the two lists equal.
//
// CPG_TEST_FALKORDB_PORT picks the port. Unset, it is 6381: CI's port, and every record and name it
// had before this list existed. Any value other than the exact digits of a listed port is refused,
// never mapped to a default: an empty expansion of a lane's variable must not land on 6381.

/** The variable that selects the harness port. */
export const HARNESS_PORT_ENV = 'CPG_TEST_FALKORDB_PORT';

/** The port a run uses with CPG_TEST_FALKORDB_PORT unset: CI's. */
export const DEFAULT_HARNESS_PORT = 6381;

/**
 * Every harness port, the default first. Never 6379 (the owner's FalkorDB) or 6382 (cpg-dev).
 */
export const HARNESS_PORTS = [6381, 6383, 6384, 6385];

/**
 * Reads CPG_TEST_FALKORDB_PORT from `env`. Unset (absent or undefined): `{ port: 6381 }`. A value
 * that is exactly the decimal digits of a port in HARNESS_PORTS: `{ port }`. Anything else (the
 * empty string, surrounding whitespace, a sign, leading zeros, another notation, 6379, 6382) is
 * `{ error }`, with the value shown as JSON.stringify gives it:
 *   CPG_TEST_FALKORDB_PORT="<value>" is not a harness port: unset it for 6381 (the default), or set 6383, 6384 or 6385
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {{ port: number } | { error: string }}
 */
export function harnessPortFrom(env) {
  // REAL
  const value = env[HARNESS_PORT_ENV];
  if (value === undefined) return { port: DEFAULT_HARNESS_PORT };
  if (HARNESS_PORTS.map(String).includes(value)) return { port: Number(value) };
  return {
    error: `${HARNESS_PORT_ENV}=${JSON.stringify(value)} is not a harness port: unset it for 6381 (the default), or set 6383, 6384 or 6385`,
  };
}

const HARNESS_INSTANCES = {
  6381: {
    project: 'cpg-test',
    uiPort: 3033,
    recordFile: 'node_modules/.cache/cpg/falkordb-test.json',
  },
  6383: {
    project: 'cpg-test-6383',
    uiPort: 3035,
    recordFile: 'node_modules/.cache/cpg/falkordb-test-6383.json',
  },
  6384: {
    project: 'cpg-test-6384',
    uiPort: 3036,
    recordFile: 'node_modules/.cache/cpg/falkordb-test-6384.json',
  },
  6385: {
    project: 'cpg-test-6385',
    uiPort: 3037,
    recordFile: 'node_modules/.cache/cpg/falkordb-test-6385.json',
  },
};

/**
 * The instance harness port `port` runs as: its compose project, the host port of its FalkorDB
 * Browser, and its instance record relative to the repo root.
 *   6381: cpg-test,      3033, node_modules/.cache/cpg/falkordb-test.json (unchanged since U5.1.3)
 *   6383: cpg-test-6383, 3035, node_modules/.cache/cpg/falkordb-test-6383.json
 *   6384: cpg-test-6384, 3036, node_modules/.cache/cpg/falkordb-test-6384.json
 *   6385: cpg-test-6385, 3037, node_modules/.cache/cpg/falkordb-test-6385.json
 * (3034 is cpg-dev's Browser.) Throws `<port> is not a harness port (6381, 6383, 6384, 6385)` for
 * any other port.
 * @param {number} port
 * @returns {{ project: string, uiPort: number, recordFile: string }}
 */
export function harnessInstance(port) {
  // REAL
  const inst = HARNESS_INSTANCES[port];
  if (inst === undefined || !HARNESS_PORTS.includes(port)) {
    throw new Error(`${port} is not a harness port (6381, 6383, 6384, 6385)`);
  }
  return { ...inst };
}
