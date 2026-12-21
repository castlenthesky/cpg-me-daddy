const { join } = require('node:path');
const REPO = process.argv[2], root = process.argv[3], out = process.argv[4];
(async () => {
  const { createEngine } = require(join(REPO, 'packages/engine/dist/index.js'));
  const engine = createEngine({ version: '0.0.0-spike', consumers: { inspect: false, store: 'memory', vscode: false } });
  const session = await engine.connect({ host: '127.0.0.1', port: 1, graph: 'spike' }, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, new AbortController().signal);
  const p = await engine.inspect(session, { root });
  require('node:fs').writeFileSync(out, JSON.stringify(p));
  await session.close();
})();
