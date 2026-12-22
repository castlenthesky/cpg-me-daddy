// The CpgEngine port (C-CLI), `doctor`: its checks and report, and what a front door passes it. What
// runs it is ../doctor.ts. Types only; see ../port.ts.

import type { CpgConfigInput } from './config';

/**
 * cpg doctor's checks (U5.2.1), in report order. `parser` (sprint 82, controller decision 199c) was
 * `grammar-dir`, which looked for a grammar .wasm nothing loads since the native addon (BMO-154).
 */
export type DoctorCheckId =
  | 'node-version'
  | 'docker'
  | 'store-reachable'
  | 'graph-key'
  | 'schema-version'
  | 'parser';

export interface DoctorCheck {
  readonly id: DoctorCheckId;
  /** `unavailable`: the check could not run (a check before it failed, or nothing to probe). */
  readonly state: 'pass' | 'fail' | 'unavailable';
  readonly detail: string;
  /** Present on every `fail`: what an INSTALLED user runs or sets (never a repo-local script). */
  readonly remedy?: string;
}

/** C-CLI cpg.doctor.report: all six checks, once each, in DoctorCheckId order. */
export interface DoctorReport {
  readonly checks: readonly DoctorCheck[];
}

/** What only the front door can read (the engine reads no env): passed to doctor. */
export interface DoctorEnv {
  /** `process.versions.node`; undefined when the front door does not say (the check is unavailable). */
  readonly nodeVersion: string | undefined;
}

/** The part of CpgConfigInput cpg doctor reads; a front door passes its CpgConfigInput. */
export interface DoctorConfig {
  readonly store: CpgConfigInput['store'];
  readonly queryTimeoutMs: number;
}
