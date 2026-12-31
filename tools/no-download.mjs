// vitest's globalSetup: no test may download ty by accident (loop 15, sprint 15E). A host that indexes a Python file
// gets ty by itself, so a test that starts one would. The whole run is told not to (CPG_TY_DOWNLOAD=off), and its
// only way out is a proxy that refuses and counts: a test that drops the first and asks anyway fails the run.
// A test that means to ask names a proxy of its own. download-real.test.ts alone reaches the internet.
import { createServer } from 'node:net';

const PROXIES = ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'];

/** @returns {Promise<(() => Promise<void>) | undefined>} the teardown, which throws what was asked for */
export default async function setup() {
  if (process.env.CPG_TY_DOWNLOAD_TEST === '1') return undefined;
  /** @type {string[]} */
  const asked = [];
  const proxy = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', (data) => {
      asked.push(String(data).split('\r\n')[0]);
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
  });
  await new Promise((resolve) => {
    proxy.listen(0, '127.0.0.1', resolve);
  });
  for (const name of PROXIES) delete process.env[name];
  process.env.HTTPS_PROXY = `http://127.0.0.1:${proxy.address().port}`;
  process.env.CPG_TY_DOWNLOAD = 'off';
  return async () => {
    await new Promise((resolve) => {
      proxy.close(resolve);
    });
    if (asked.length > 0)
      throw new Error(
        `a test asked the internet for something: ${asked.join(', ')}. Give its host CPG_TY, CPG_TY_DOWNLOAD=off or a proxy of the test`,
      );
  };
}
