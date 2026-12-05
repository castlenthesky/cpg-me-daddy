// The four-step "prove this is our container" handshake (U5.1.3, harness module), shared by the
// test harness (6381 by default; 6383, 6384 and 6385 since sprint 89h) and cpg-dev (6382) instances. Ported from 27361a3 tools/lib/compose-instance.ts.
// Plain node: it speaks RESP over node:net itself (a .mjs tool cannot import the TS FalkorClient)
// and imports no workspace package.
//
// REAL: every export. Docker, the network and the filesystem arrive as `deps`, so the unit tests
// (tools/falkordb-instance.test.mjs) run with all three faked; the defaults are the real ones.
//
// Why a handshake: `docker compose up -d` can fail with "port is already allocated" while PING on
// that port still answers, from a *different* container. So "something answered" proves nothing.
// The nonce is written INSIDE the container (docker exec redis-cli, over the container's own
// loopback) and read back over the published TCP port: equal means the port reaches the container
// just started. Nothing else can fake it. Do not add a "skip the nonce if..." branch.
//
// Each spec field is required; there are no defaults for target, nonceKey or instanceFile, so no
// instance can inherit another's identity by omission. NEVER targets port 6379 (the owner's).
// A spec may carry `composeEnv` (sprint 89h): variables every `docker compose` call of that spec
// gets on top of this process's environment. docker/falkordb.yml requires three of them, so the
// file cannot be brought up or down except through a spec that names its port.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname } from 'node:path';

/** The owner's FalkorDB. No spec may name it. */
export const FORBIDDEN_PORT = 6379;
const DEFAULT_READY_TIMEOUT_MS = 30_000;
/** The port FalkorDB listens on inside the container. */
const CONTAINER_PORT = '6379';
const UI_CONTAINER_PORT = '3000';
const RETRY_MS = 250;
const COMMAND_TIMEOUT_MS = 2_000;

export class ComposeInstanceError extends Error {
  /** @param {string} label @param {string} message */
  constructor(label, message) {
    super(`FalkorDB ${label} did not start.\n${message}`);
    this.name = 'ComposeInstanceError';
  }
}

/** A `-ERR ...` RESP reply. */
export class RespError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'RespError';
  }
}

/**
 * A command as a RESP array of bulk strings. Lengths are UTF-8 byte lengths.
 * @param {readonly string[]} args
 * @returns {string}
 */
export function encodeCommand(args) {
  // REAL
  let out = `*${args.length}\r\n`;
  for (const arg of args) out += `$${Buffer.byteLength(arg, 'utf8')}\r\n${arg}\r\n`;
  return out;
}

/**
 * Parses one RESP2 reply from `buf` at `offset`. Returns undefined when `buf` holds less than a
 * whole reply. Simple strings and bulk strings become strings, integers numbers, a null bulk or
 * null array null, arrays arrays, and an error reply a RespError value (returned, not thrown).
 * An unknown type byte throws RespError.
 * @param {Buffer} buf
 * @param {number} [offset]
 * @returns {{ value: unknown, end: number } | undefined}
 */
export function parseReply(buf, offset = 0) {
  // REAL
  const lineEnd = buf.indexOf('\r\n', offset);
  if (lineEnd === -1) return undefined;
  const type = String.fromCharCode(buf[offset]);
  const line = buf.toString('utf8', offset + 1, lineEnd);
  const next = lineEnd + 2;
  switch (type) {
    case '+':
      return { value: line, end: next };
    case '-':
      return { value: new RespError(line), end: next };
    case ':':
      return { value: Number(line), end: next };
    case '$': {
      const len = Number(line);
      if (len < 0) return { value: null, end: next };
      if (buf.length < next + len + 2) return undefined;
      return { value: buf.toString('utf8', next, next + len), end: next + len + 2 };
    }
    case '*': {
      const count = Number(line);
      if (count < 0) return { value: null, end: next };
      const items = [];
      let at = next;
      for (let i = 0; i < count; i++) {
        const item = parseReply(buf, at);
        if (item === undefined) return undefined;
        items.push(item.value);
        at = item.end;
      }
      return { value: items, end: at };
    }
    default:
      throw new RespError(`unexpected RESP type byte '${type}'`);
  }
}

/** @param {number} port @param {string} where */
function assertNotForbidden(port, where) {
  if (port === FORBIDDEN_PORT) {
    throw new Error(`${where}: port ${FORBIDDEN_PORT} belongs to the owner's FalkorDB; refusing`);
  }
}

/**
 * Sends one command over a fresh TCP connection and resolves its reply. AUTH goes first when the
 * target has a password. A RESP error reply rejects with RespError; a connection error, or no
 * whole reply within `timeoutMs`, rejects. Refuses port 6379 before dialling.
 * @param {{ host: string, port: number, password?: string }} target
 * @param {readonly string[]} args
 * @param {number} [timeoutMs]
 * @returns {Promise<unknown>}
 */
export function sendRespCommand(target, args, timeoutMs = COMMAND_TIMEOUT_MS) {
  // REAL
  assertNotForbidden(target.port, 'sendRespCommand');
  return new Promise((resolve, reject) => {
    const socket = connect({ host: target.host, port: target.port });
    const commands = target.password ? [['AUTH', target.password], args] : [args];
    const replies = [];
    let buf = Buffer.alloc(0);
    const finish = (error, value) => {
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    socket.setTimeout(timeoutMs, () =>
      finish(new Error(`no reply from ${target.host}:${target.port} in ${timeoutMs} ms`)),
    );
    socket.on('error', (error) => finish(error));
    socket.on('connect', () => socket.write(commands.map(encodeCommand).join('')));
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const parsed = parseReply(buf);
        if (parsed === undefined) return;
        replies.push(parsed.value);
        buf = buf.subarray(parsed.end);
        if (replies.length === commands.length) {
          finish(
            replies.find((r) => r instanceof RespError),
            replies.at(-1),
          );
          return;
        }
      }
    });
  });
}

/**
 * The host port in `docker compose port` output ("127.0.0.1:6381", "[::]:6381", "0.0.0.0:6381"),
 * from its first line, or undefined when that line names none.
 * @param {string} output
 * @returns {number | undefined}
 */
export function publishedPort(output) {
  // REAL
  const first = output.trim().split('\n')[0].trim();
  const match = /:(\d+)$/.exec(first);
  return match ? Number(match[1]) : undefined;
}

/**
 * `docker` arguments for a compose subcommand of this spec's file and pinned project.
 * @param {{ composeFile: string, project: string }} spec
 * @param {...string} args
 * @returns {string[]}
 */
export function composeArgs(spec, ...args) {
  // REAL
  return ['compose', '-f', spec.composeFile, '-p', spec.project, ...args];
}

const REQUIRED_STRINGS = [
  'label',
  'composeFile',
  'project',
  'service',
  'nonceKey',
  'instanceFile',
  'upFailureRemedy',
  'portMismatchRemedy',
];

/**
 * Throws unless `spec` names every required field and a target port other than 6379. `composeEnv`
 * is optional; when present it must be a plain object (not null, not an array) whose every value is
 * a string, else `compose instance spec: 'composeEnv' must map names to strings`.
 * @param {any} spec
 */
export function assertSpec(spec) {
  // REAL
  for (const key of REQUIRED_STRINGS) {
    if (typeof spec?.[key] !== 'string' || spec[key] === '') {
      throw new Error(`compose instance spec: '${key}' is required`);
    }
  }
  const port = spec.target?.port;
  if (typeof spec.target?.host !== 'string' || !Number.isInteger(port) || port <= 0) {
    throw new Error('compose instance spec: target { host, port } is required');
  }
  assertNotForbidden(port, `compose instance spec '${spec.label}'`);
  if (spec.composeEnv !== undefined) {
    const env = spec.composeEnv;
    if (
      env === null ||
      typeof env !== 'object' ||
      Array.isArray(env) ||
      !Object.values(env).every((v) => typeof v === 'string')
    ) {
      throw new Error("compose instance spec: 'composeEnv' must map names to strings");
    }
  }
}

/**
 * The instance record db:test:up / db:dev:up write, and the test support reads.
 * @returns {{ nonce: string, host: string, port: number, containerId: string, image: string, startedAt: string }}
 */
export function instanceRecord({ nonce, target, containerId, image, startedAt }) {
  // REAL
  return { nonce, host: target.host, port: target.port, containerId, image, startedAt };
}

/**
 * The real docker, network, filesystem and clock. `run` and `runInherit` take `env`, variables
 * added on top of process.env for that one command (a spec's composeEnv).
 */
export const defaultDeps = {
  /** @param {string} cmd @param {readonly string[]} args @param {Record<string, string>} [env] */
  run(cmd, args, env = {}) {
    const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...env } });
    if (r.error) throw new Error(`could not run \`${cmd}\`: ${r.error.message}`);
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  },
  /** `docker compose down` inherits the terminal so its progress shows. */
  runInherit(cmd, args, env = {}) {
    return spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } }).status ?? 1;
  },
  command: sendRespCommand,
  nonce: () => randomBytes(16).toString('hex'),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  writeRecord(path, record) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  },
  removeRecord(path) {
    rmSync(path, { force: true });
  },
  log: (line) => process.stdout.write(`${line}\n`),
};

/**
 * Waits for PING over the published port, then requires GET <nonceKey> to equal `nonce`. A
 * connection error is retried until the deadline; a nonce mismatch is fatal at once (another
 * process owns the port).
 */
async function awaitProvenance(spec, nonce, deps) {
  const { target, label, nonceKey } = spec;
  const readyTimeoutMs = spec.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const deadline = deps.now() + readyTimeoutMs;
  for (;;) {
    let seen;
    try {
      // oxlint-disable-next-line no-await-in-loop -- a bounded retry loop is sequential by nature
      await deps.command(target, ['PING']);
      // oxlint-disable-next-line no-await-in-loop
      seen = await deps.command(target, ['GET', nonceKey]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (deps.now() > deadline) {
        throw new ComposeInstanceError(
          label,
          `gave up waiting for ${target.host}:${target.port} after ${readyTimeoutMs}ms: ${message}`,
        );
      }
      // oxlint-disable-next-line no-await-in-loop
      await deps.sleep(RETRY_MS);
      continue;
    }
    if (seen !== nonce) {
      throw new ComposeInstanceError(
        label,
        `the server answering ${target.host}:${target.port} is NOT the container just started.\n` +
          `  ${nonceKey} read back as ${seen === null ? 'unset' : `"${String(seen)}"`}, expected "${nonce}".\n` +
          '  Another process owns that port. Stop it before running against this instance.',
      );
    }
    return;
  }
}

/**
 * Brings up `spec.composeFile`'s `spec.service` under project `spec.project`, proves the published
 * port reaches that container, and writes and returns the instance record. Every `docker compose`
 * call (up, ps, port) passes `spec.composeEnv` (or `{}`) as deps.run's third argument; the plain
 * docker calls (inspect, exec, logs) need none.
 *
 *   1. `docker compose -f <file> -p <project> up -d`; a non-zero exit is fatal (upFailureRemedy).
 *      The container must then be running.
 *   2. The published port of <service>:6379 equals target.port (else portMismatchRemedy).
 *   3. PING over the published port until ready (readyTimeoutMs, default 30000).
 *   4. SET <nonceKey> <random nonce> inside the container (docker exec redis-cli), GET it back over
 *      the published port, and write { nonce, host, port, containerId, image, startedAt } to
 *      instanceFile (an absolute path).
 *
 * Throws ComposeInstanceError (its message ends with the remedy) on any failure.
 * @param {any} spec
 * @param {Partial<typeof defaultDeps>} [overrides]
 */
export async function bringUpComposeInstance(spec, overrides = {}) {
  // REAL
  assertSpec(spec);
  const deps = { ...defaultDeps, ...overrides };
  const { label, service, target } = spec;
  const compose = (...args) =>
    deps.run('docker', composeArgs(spec, ...args), spec.composeEnv ?? {});

  // 1. up, and the container must actually be running.
  const up = compose('up', '-d');
  if (up.code !== 0) {
    throw new ComposeInstanceError(
      label,
      `\`docker ${composeArgs(spec, 'up', '-d').join(' ')}\` exited ${up.code}.\n${up.stderr}${spec.upFailureRemedy}`,
    );
  }
  const ps = compose('ps', '-q', service);
  const containerId = ps.stdout.trim().split('\n')[0];
  if (ps.code !== 0 || containerId === '') {
    throw new ComposeInstanceError(
      label,
      `compose reports no container for service "${service}".\n${ps.stderr}`,
    );
  }
  const state = deps
    .run('docker', ['inspect', '-f', '{{.State.Status}}', containerId])
    .stdout.trim();
  if (state !== 'running') {
    const logs = deps.run('docker', ['logs', '--tail', '30', containerId]);
    throw new ComposeInstanceError(
      label,
      `container ${containerId.slice(0, 12)} is "${state}", not "running".\n${logs.stderr}${logs.stdout}`,
    );
  }

  // 2. the published port must be the one this instance will be dialed on.
  const published = compose('port', service, CONTAINER_PORT).stdout.trim();
  if (publishedPort(published) !== target.port) {
    throw new ComposeInstanceError(
      label,
      `compose published ${service}:${CONTAINER_PORT} on "${published}" but the target port is ${target.port}.\n` +
        spec.portMismatchRemedy,
    );
  }

  // 4a. stamp the nonce inside the container, over its own loopback.
  const nonce = deps.nonce();
  const stamp = deps.run('docker', ['exec', containerId, 'redis-cli', 'SET', spec.nonceKey, nonce]);
  if (stamp.code !== 0 || !stamp.stdout.includes('OK')) {
    throw new ComposeInstanceError(
      label,
      `could not stamp the provenance nonce inside the container.\n${stamp.stderr}${stamp.stdout}`,
    );
  }

  // 3 + 4b. PING until ready, then read the nonce back over TCP.
  await awaitProvenance(spec, nonce, deps);

  const image = deps
    .run('docker', ['inspect', '-f', '{{.Config.Image}}', containerId])
    .stdout.trim();
  const record = instanceRecord({
    nonce,
    target,
    containerId,
    image,
    startedAt: new Date(deps.now()).toISOString(),
  });
  deps.writeRecord(spec.instanceFile, record);
  deps.log(
    `FalkorDB ${label} ready: ${image} on ${target.host}:${target.port} ` +
      `(container ${containerId.slice(0, 12)}, compose project ${spec.project}, provenance verified).`,
  );

  // The Browser is a nice-to-have, not part of the provenance guarantee: report what compose
  // published, and never fail the script over it.
  if (spec.uiLabel) {
    const uiPort = publishedPort(compose('port', service, UI_CONTAINER_PORT).stdout);
    if (uiPort !== undefined) {
      deps.log(`FalkorDB Browser (${spec.uiLabel}): http://${target.host}:${uiPort}`);
    }
  }
  return record;
}

/**
 * `docker compose -f <file> -p <project> down` (with `-v` when `destroy`; never
 * `--remove-orphans`), with `spec.composeEnv` (or `{}`) as deps.runInherit's third argument, then
 * removes the instance record so a later run cannot match a nonce from an instance that is gone.
 * Returns the compose exit status. The pinned project is the whole blast radius: another harness
 * port's project is never named.
 * @param {any} spec
 * @param {{ destroy: boolean }} options
 * @param {Partial<typeof defaultDeps>} [overrides]
 * @returns {number}
 */
export function takeDownComposeInstance(spec, options, overrides = {}) {
  // REAL
  assertSpec(spec);
  const deps = { ...defaultDeps, ...overrides };
  const status = deps.runInherit(
    'docker',
    composeArgs(spec, 'down', ...(options.destroy ? ['-v'] : [])),
    spec.composeEnv ?? {},
  );
  deps.removeRecord(spec.instanceFile);
  return status;
}
