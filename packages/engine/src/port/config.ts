// The CpgEngine port (C-CLI), configuration: the resolved config with each value's provenance, and the
// plain object a front door hands the engine. What resolves it is ../config/. Types only; see
// ../port.ts.

import type { AnalyzeConfig } from '../analyze/types';

/** C-CLI: the five config layers. The index in CONFIG_PRECEDENCE is the rank (0 wins). */
export type ConfigLayer = 'flag' | 'env' | 'file' | 'manifest' | 'default';

/** One resolved value with the layer and source it came from (C-CLI I-25). */
export interface Provenanced<T> {
  readonly value: T;
  readonly layer: ConfigLayer;
  /** The flag as typed (`--host`), the env var name, the file's absolute path, `cwd` or `built-in`. */
  readonly source: string;
}

/**
 * One provenance per leaf of `T` (controller decision 157b). A nested object maps through; a
 * string, number or boolean is a `Provenanced`. AnalyzeConfig's leaves are its switches, severities
 * and thresholds, so a partial override merges per leaf.
 */
type ProvenancedLeaves<T> = {
  readonly [K in keyof T]: T[K] extends string | number | boolean
    ? Provenanced<T[K]>
    : ProvenancedLeaves<T[K]>;
};

/** One input to resolveConfig. `values` is keyed by ResolvedConfig key path (`store.port`). */
export interface ConfigLayerInput {
  readonly layer: ConfigLayer;
  readonly source: string;
  /** An undefined value is unset: the key falls through to the next layer. */
  readonly values: Readonly<Record<string, unknown>>;
}

export interface ConsumerSwitches {
  readonly inspect: boolean;
  readonly store: 'memory' | 'falkor';
  readonly vscode: boolean;
}

/** C-CLI ResolvedConfig: every key carries its value, layer and source. */
export interface ResolvedConfig {
  readonly root: Provenanced<string>;
  readonly include: Provenanced<readonly string[]>;
  readonly exclude: Provenanced<readonly string[]>;
  readonly maxFileSizeBytes: Provenanced<number>;
  /**
   * The optional extraction tiers (controller decisions 231 and 256): `cfg` is the statement tier,
   * cpg.config.yaml's `tiers.cfg`, default true. Off, every file is the tiers-on file minus the tier.
   */
  readonly tiers: { readonly cfg: Provenanced<boolean> };
  /** One provenance per switch (owner decision 1A): `--inspect` over a file's `store` keeps both. */
  readonly consumers: {
    readonly inspect: Provenanced<boolean>;
    readonly store: Provenanced<'memory' | 'falkor'>;
    readonly vscode: Provenanced<boolean>;
  };
  readonly store: {
    readonly host: Provenanced<string>;
    readonly port: Provenanced<number>;
    readonly graph: Provenanced<string>;
    readonly mode: Provenanced<'remote' | 'docker'>;
  };
  readonly queryTimeoutMs: Provenanced<number>;
  readonly resolve: {
    /**
     * The resolver's per-file budget in ms, default 900 (owner decision 3B); the resolve pass that
     * ships reads none of the budgets yet (U8).
     */
    readonly perFileMs: Provenanced<number>;
    readonly perSiteMs: Provenanced<number>;
    /**
     * 2026-12-22: the checkers' budget (basedpyright, the TypeScript checker). A checker is asked only
     * in an index pass, never on a save, so its caps only stop a hung server: per file 600000 ms, per
     * site 30000 ms. `perFileMs` and `perSiteMs` above stay the shipped links' per-save budget.
     */
    readonly checker: {
      readonly perFileMs: Provenanced<number>;
      readonly perSiteMs: Provenanced<number>;
    };
    readonly python: {
      /**
       * Python-path's extra roots for absolute imports (controller decision 131): `'auto'` (every
       * directory named `src` outside excluded dirs that directly holds a package or module), or a
       * list of root-relative directories in search order.
       */
      readonly sourceRoots: Provenanced<'auto' | readonly string[]>;
      /**
       * The basedpyright checker (sprint 91a, controller decision 301): `'off'` or `'auto'`,
       * first in an index pass's chain when the server is found; `'fill'` (BMO-161, decision 323),
       * last in that chain, asked only for the sites the shipped links leave open. Default `'off'`
       * (loop 15 decision 696), and not used while `checker` is `'fill'`.
       */
      readonly basedpyright: Provenanced<'off' | 'auto' | 'fill'>;
      /**
       * ty (loop 15 decisions 676 and 696): `'fill'` (default), last in an index pass's chain, asked only
       * for the sites the shipped links leave open, or `'off'`. While it is `'fill'`, basedpyright is
       * neither looked for nor started, whatever `basedpyright` says.
       */
      readonly checker: Provenanced<'off' | 'fill'>;
    };
    readonly typescript: {
      /**
       * The TypeScript checker (U9.1.3, controller decision 542): `'off'` (default) or `'fill'`, last
       * in an index pass's chain when a TypeScript is found, asked only for the sites the shipped
       * links leave open in .ts, .tsx, .mts and .cts files.
       */
      readonly checker: Provenanced<'off' | 'fill'>;
    };
  };
  /**
   * BMO-160 1a R1: cpg.config.yaml's `python.requires_python`. `'auto'` (default): each Python file's
   * range comes from its governing pyproject.toml. Any other value is a `requires-python` specifier
   * that `releasesOf` reads as a range with at least one release; it overrides every pyproject.
   */
  readonly python: { readonly requiresPython: Provenanced<string> };
  readonly watch: {
    readonly trailingMs: Provenanced<number>;
    readonly ceilingMs: Provenanced<number>;
    readonly bulkThresholdFiles: Provenanced<number>;
    /** The drift crawl's interval (controller decision 78): default 300000; 0 turns it off. */
    readonly rescanIntervalMs: Provenanced<number>;
    /** The per-save cascade budget in ms: default 1000; 0 marks every cascade file stale (decision 264). */
    readonly cascadeBudgetMs: Provenanced<number>;
  };
  /**
   * `cpg analyze`'s rules (controller decision 157b). Each leaf carries its own provenance, so a
   * layer's partial override merges onto the defaults per switch and threshold.
   */
  readonly analyze: ProvenancedLeaves<AnalyzeConfig>;
}

type Unprovenanced<T> =
  T extends Provenanced<infer V> ? V : { readonly [K in keyof T]: Unprovenanced<T[K]> };

/** ResolvedConfig without provenance: the one object a front door hands the engine (U2c.1). */
export type CpgConfigInput = Unprovenanced<ResolvedConfig>;
