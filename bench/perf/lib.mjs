// Helpers the perf bench's scripts share.

import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** This checkout's root. */
export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** git in this checkout: its stdout, trimmed. */
export const git = (...a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim();

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The middle value; the upper of the two middles when the count is even. */
export const med = (xs) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];
