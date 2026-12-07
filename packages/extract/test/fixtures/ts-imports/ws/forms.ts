import type { Config } from './config';
import { load, save as persist } from './store';
import * as path from 'node:path';
import 'reflect-metadata';
import legacy = require('legacy-lib');
export { Widget, type Props } from './widget';
export * from './helpers';
export * as utils from './utils';
export type { Theme } from './theme';
import { draft as } from './broken';
export type * from './types-only';
namespace Inner {
  import alias = Outer.member;
}

export function run(config: Config): string {
  persist(load(config));
  return path.join(legacy.root, 'out');
}

export function pick(n: number): number {
  try {
    if (n) {
      return 1;
    }
  } catch {
    return 0;
  }
  throw n;
}
