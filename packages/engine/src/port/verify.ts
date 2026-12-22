// The CpgEngine port (C-CLI), `verify`: its scope and report, and the check vocabulary. What runs it
// is ../verify.ts. Types only; see ../port.ts.

import type { CheckResult, CheckState } from '@cpg/model';
import type { IndexConfig } from './index-run';

// The check vocabulary lives in @cpg/model, shared with C-EXT's VerificationReport (controller
// decision 13); re-exported so C-CLI's types stay on this surface (Q1).
export type { CheckResult, CheckState, VerifyCheckId } from '@cpg/model';

export interface VerifyReport {
  /** The worst state of `checks`. */
  readonly state: CheckState;
  /** All six, once each, in enum order. */
  readonly checks: readonly CheckResult[];
  /** The store this run read (P-A). */
  readonly consumers: readonly string[];
  readonly durationMs: number;
}

/** The walk scope verify reconciles against, plus `--strict`. */
export interface VerifyConfig extends IndexConfig {
  /** Promote every `unavailable` check to `fail`. */
  readonly strict?: boolean;
}
