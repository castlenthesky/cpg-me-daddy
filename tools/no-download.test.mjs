// tools/no-download.mjs, vitest's globalSetup (loop 15, sprint 15E): the guard itself, set up and torn down here.
// That the run of the whole suite has it, and fails by it, is a case of tools/prove-gates.mjs.
import { Agent, get } from 'node:https';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import setup from './no-download.mjs';

const TOUCHED = ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'CPG_TY_DOWNLOAD'];
/** Never answered on the internet either (RFC 2606), should the guard let it through. */
const HOST = 'ty.invalid';
const teardowns = [];

beforeEach(() => {
  for (const name of TOUCHED) vi.stubEnv(name, undefined);
  vi.stubEnv('CPG_TY_DOWNLOAD_TEST', undefined);
});
afterEach(async () => {
  await Promise.allSettled(teardowns.splice(0).map((teardown) => teardown()));
  vi.unstubAllEnvs();
});

async function guard() {
  const teardown = await setup();
  let done;
  const once = () => (done ??= teardown());
  teardowns.push(once);
  return once;
}

/** Asks HOST for something the way cpg downloads ty: over the proxy that `env` names. */
const ask = (env = process.env) =>
  new Promise((resolve) => {
    const agent = new Agent({ proxyEnv: { ...env } });
    get(`https://${HOST}/ty`, { agent }, () => resolve('answered')).on('error', ({ message }) =>
      resolve(message),
    );
  });

describe('the guard against a download by accident', () => {
  it('nothing asked: the run is told not to download ty, and its end says nothing', async () => {
    const teardown = await guard();
    expect(process.env.CPG_TY_DOWNLOAD).toBe('off');
    await expect(teardown()).resolves.toBeUndefined();
  });

  it('a request is refused, and the end of the run fails naming each host and what to give', async () => {
    const teardown = await guard();
    expect(await ask()).toContain('403');
    expect(await ask()).toContain('403');
    const asked = `CONNECT ${HOST}:443 HTTP/1.1`;
    await expect(teardown()).rejects.toThrow(
      `a test asked the internet for something: ${asked}, ${asked}. Give its host CPG_TY, CPG_TY_DOWNLOAD=off or a proxy of the test`,
    );
  });

  it("the machine's own proxy and its exceptions do not lead past it", async () => {
    vi.stubEnv('https_proxy', 'http://127.0.0.1:1');
    vi.stubEnv('NO_PROXY', HOST);
    vi.stubEnv('no_proxy', '*');
    const teardown = await guard();
    await ask();
    await expect(teardown()).rejects.toThrow(`CONNECT ${HOST}:443`);
  });

  it('CPG_TY_DOWNLOAD_TEST=1, the one job that means to download: nothing is changed', async () => {
    vi.stubEnv('CPG_TY_DOWNLOAD_TEST', '1');
    for (const name of TOUCHED) vi.stubEnv(name, `the machine's ${name}`);
    expect(await setup()).toBeUndefined();
    expect(TOUCHED.map((name) => process.env[name])).toEqual(
      TOUCHED.map((name) => `the machine's ${name}`),
    );
  });
});
