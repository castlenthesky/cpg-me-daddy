#!/usr/bin/env node
// Start `gitnexus mcp` (stdio), list its tools, call a sequence of tools, print one JSON object.
// Usage: mcp-call.mjs <cwd> '[{"name":"check","arguments":{}} , ...]'
// The server is a child of this process and is closed before exit (no daemon outlives the step).
import { createRequire } from 'node:module';
import { join } from 'node:path';

const [cwd, callsJson = '[]'] = process.argv.slice(2);
const TOOL = process.env.GITNEXUS_TOOL_DIR;
const req = createRequire(join(TOOL, 'package.json'));
const { Client } = await import(req.resolve('@modelcontextprotocol/sdk/client/index.js'));
const { StdioClientTransport } = await import(
  req.resolve('@modelcontextprotocol/sdk/client/stdio.js')
);

const transport = new StdioClientTransport({
  command: join(TOOL, 'node_modules/.bin/gitnexus'),
  args: ['mcp'],
  cwd,
  env: process.env,
  stderr: 'ignore',
});
const client = new Client({ name: 'tool-bench', version: '0' });
await client.connect(transport);
const out = { tools: (await client.listTools()).tools.map((t) => t.name), results: {} };
for (const c of JSON.parse(callsJson)) {
  try {
    const r = await client.callTool(c, undefined, { timeout: 600000 });
    const text = r.content?.map((x) => x.text ?? '').join('');
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    out.results[c.name] = { isError: !!r.isError, value: parsed };
  } catch (e) {
    out.results[c.name] = { isError: true, value: String(e) };
  }
}
await client.close();
process.stdout.write(JSON.stringify(out));
