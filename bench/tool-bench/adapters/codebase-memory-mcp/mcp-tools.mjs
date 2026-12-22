#!/usr/bin/env node
// Start the MCP server on stdio, initialize, print tools/list names, exit. Evidence for features.json.
// Usage: CBM_CACHE_DIR=<scratch> mcp-tools.mjs <binary>
import { spawn } from 'node:child_process';
const p = spawn(process.argv[2], [], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
const send = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
p.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === 1) {
      console.log('server', JSON.stringify(m.result?.serverInfo));
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list' });
    } else if (m.id === 2) {
      for (const t of m.result.tools) console.log(t.name);
      p.stdin.end();
      p.kill();
    }
  }
});
send({
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'bench', version: '0' },
  },
});
setTimeout(() => (p.kill(), process.exit(1)), 20000);
