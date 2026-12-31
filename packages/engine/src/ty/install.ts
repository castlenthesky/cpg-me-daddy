// Downloads one pinned build of ty and puts it in place, whole or not at all (sprint 15D). REAL.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, open, rename, rm } from 'node:fs/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { basename, dirname, join } from 'node:path';
import { fileInArchive } from './archive';
import type { TyBuild } from './release';

/** How long a download may take, in ms. */
export interface TyLimits {
  /** To the answer that has the file: name lookup, connects and redirects included. */
  readonly answerMs: number;
  /** To the last byte. */
  readonly wholeMs: number;
}
export const TY_LIMITS: TyLimits = { answerMs: 10_000, wholeMs: 120_000 };
const MAX_REDIRECTS = 5;

/** An error's code, else its message. */
export function whyOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return 'code' in error && typeof error.code === 'string' ? error.code : error.message;
}

export const sha256Of = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

/** Where a redirect goes. It keeps the scheme, so what begins on https is never followed off it. */
export function redirected(from: URL, location: string | undefined): URL {
  if (location === undefined || !URL.canParse(location, from.href))
    throw new Error(`${from.host} redirects to nowhere`);
  const to = new URL(location, from);
  if (to.protocol !== from.protocol)
    throw new Error(`${from.host} redirects to ${to.protocol}//, which is not followed`);
  return to;
}

export interface TyRequest {
  readonly url: string;
  /** The host's environment: HTTPS_PROXY and NO_PROXY are honoured, in either case. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly signal: AbortSignal;
  readonly limits?: TyLimits;
}

/**
 * The answer to one GET. It says that cpg asks, and nothing of the user or the workspace. `signal` ends it
 * at any point. Node's own abort does not reach a proxy's tunnel that is still being made: neither the
 * request hears of it nor does its socket close, so both are done here.
 */
function answerOf(url: URL, { env }: TyRequest, signal: AbortSignal): Promise<IncomingMessage> {
  signal.throwIfAborted();
  const { Agent, get } = url.protocol === 'https:' ? https : http;
  const agent = new Agent({ proxyEnv: env });
  const connect = agent.createConnection.bind(agent);
  agent.createConnection = (options, made) => {
    const socket = connect(options, made);
    signal.addEventListener('abort', () => socket?.destroy(), { once: true });
    return socket;
  };
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    const headers = { 'user-agent': 'cpg' };
    get(url, { agent, headers, signal }, resolve).on('error', reject);
  });
}

/** What `request.url` sends after its redirects, at most `bytes` of it. */
async function fetched(request: TyRequest, bytes: number): Promise<Buffer> {
  const { answerMs, wholeMs } = request.limits ?? TY_LIMITS;
  let url = new URL(request.url);
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, request.signal]);
  const stopAfter = (ms: number, what: string): NodeJS.Timeout =>
    setTimeout(() => stop.abort(new Error(`${url.host} ${what} in ${String(ms / 1000)} s`)), ms);
  const answering = stopAfter(answerMs, 'did not answer');
  const sending = stopAfter(wholeMs, 'did not send it all');
  try {
    let answer = await answerOf(url, request, signal);
    /* oxlint-disable no-await-in-loop -- one redirect after the other */
    for (let hop = 1; [301, 302, 303, 307, 308].includes(answer.statusCode ?? 0); hop += 1) {
      answer.destroy();
      if (hop > MAX_REDIRECTS)
        throw new Error(`${url.host} redirects more than ${String(MAX_REDIRECTS)} times`);
      url = redirected(url, answer.headers.location);
      answer = await answerOf(url, request, signal);
    }
    /* oxlint-enable no-await-in-loop */
    clearTimeout(answering);
    if (answer.statusCode !== 200)
      throw new Error(`${url.host} answered ${String(answer.statusCode)}`);
    const chunks: Uint8Array[] = [];
    let got = 0;
    for await (const chunk of answer as AsyncIterable<Uint8Array>) {
      got += chunk.length;
      if (got > bytes) throw new Error(`${url.host} sent more than ${String(bytes)} bytes`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch (error: unknown) {
    if (signal.aborted) throw signal.reason;
    throw error instanceof Error && 'code' in error
      ? new Error(`${url.host} could not be reached (${whyOf(error)})`, { cause: error })
      : error;
  } finally {
    clearTimeout(answering);
    clearTimeout(sending);
    // Ends whatever is still open, which would hold the process.
    stop.abort();
  }
}

/** `to` is `bytes`, or what it was: written beside it under a name of its own, synced, and renamed. */
async function writeWhole(to: string, bytes: Uint8Array): Promise<void> {
  const part = join(dirname(to), `.${basename(to)}.${randomUUID()}.part`);
  try {
    const handle = await open(part, 'wx', 0o755);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(part, to);
  } catch (error: unknown) {
    await rm(part, { force: true }).catch(() => undefined);
    throw new Error(`${to} could not be written (${whyOf(error)})`, { cause: error });
  }
}

/**
 * Puts `build`'s program at `to`, whose folder is made. In order: the folder can be written; the download;
 * its sha256; the one file taken out of it, whatever else the archive names; that file's sha256; the write.
 * So `to` is never there in part: not after a kill, not on a full disk, not with two processes at once.
 * Rejects with an Error whose message says what failed.
 */
export async function installTy(build: TyBuild, to: string, request: TyRequest): Promise<void> {
  const folder = dirname(to);
  try {
    await mkdir(folder, { recursive: true });
    await access(folder, constants.W_OK);
  } catch (error: unknown) {
    throw new Error(`${folder} cannot be written (${whyOf(error)})`, { cause: error });
  }
  const archive = await fetched(request, build.bytes);
  const sha256 = sha256Of(archive);
  if (sha256 !== build.sha256)
    throw new Error(
      `what came is not the release: ${String(archive.length)} bytes with sha256 ${sha256}, not ${build.sha256}`,
    );
  const program = await fileInArchive(archive, build.name);
  if (program === undefined || sha256Of(program) !== build.program)
    throw new Error("the release's archive does not hold the ty it should");
  await writeWhole(to, program);
}
