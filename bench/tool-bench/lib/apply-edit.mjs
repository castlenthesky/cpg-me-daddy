#!/usr/bin/env node
// Apply the benchmark's incremental edit (lib/edits.json) for one repo to a workspace.
// Usage: apply-edit.mjs <repo> <ws>      Prints the edited file's absolute path.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEdits } from './corpus.mjs';

const [repo, ws] = process.argv.slice(2);
const e = loadEdits()[repo];
const f = join(ws, e.file);
const before = readFileSync(f, 'utf8');
if (!before.includes(e.replace[0])) throw new Error(`edit anchor missing in ${f}`);
if (before.includes(e.expect.newDef)) throw new Error(`edit already applied to ${f}`);
writeFileSync(f, before.replace(e.replace[0], e.replace[1]) + e.append);
console.log(f);
