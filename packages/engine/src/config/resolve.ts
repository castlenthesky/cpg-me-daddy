// resolveConfig (C-CLI): the pure merge of the config layers into one ResolvedConfig, every key with
// its layer and source. Front-door agnostic: it reads no env, argv, cwd or file (U2c.1).

import { isWorkspacePath, WORKSPACE_ROOT } from '@cpg/model';
import { z } from 'zod';
import { ANALYZE_DEFAULTS } from '../analyze/types';
import type {
  ConfigLayer,
  ConfigLayerInput,
  CpgConfigInput,
  Provenanced,
  ResolvedConfig,
} from '../port';
import { releasesOf } from '../python-versions';
import {
  DEFAULT_EXCLUDES,
  DEFAULT_INCLUDES,
  DEFAULT_MAX_FILE_SIZE_BYTES,
} from '../walker/defaults';

/** C-CLI: rank 0 wins. */
export const CONFIG_PRECEDENCE: readonly ConfigLayer[] = [
  'flag',
  'env',
  'file',
  'manifest',
  'default',
];

/** Built-in defaults for every ResolvedConfig key except root (which has no built-in default). */
export const CONFIG_DEFAULTS = {
  include: DEFAULT_INCLUDES,
  exclude: DEFAULT_EXCLUDES,
  maxFileSizeBytes: DEFAULT_MAX_FILE_SIZE_BYTES,
  'tiers.cfg': true,
  'consumers.inspect': false,
  'consumers.store': 'memory',
  'consumers.vscode': false,
  'store.host': '127.0.0.1',
  'store.port': 6382,
  'store.graph': 'cpg',
  'store.mode': 'remote',
  queryTimeoutMs: 30000,
  'resolve.perFileMs': 900, // owner decision 3B (2026-11-29): was 500
  'resolve.perSiteMs': 250,
  // 2026-12-22: a checker runs only in an index pass, where a cap only stops a hung server.
  'resolve.checker.perFileMs': 600_000,
  'resolve.checker.perSiteMs': 30_000,
  'resolve.python.sourceRoots': 'auto',
  'resolve.python.basedpyright': 'fill', // owner decision 2026-12-22: on by default (was 'off')
  'resolve.python.checker': 'off',
  'resolve.typescript.checker': 'off',
  'python.requiresPython': 'auto',
  'watch.trailingMs': 100,
  'watch.ceilingMs': 500,
  'watch.bulkThresholdFiles': 50,
  'watch.rescanIntervalMs': 300000,
  'watch.cascadeBudgetMs': 1000,
  // Decision 157b: one key per AnalyzeConfig leaf, taken from ANALYZE_DEFAULTS.
  'analyze.rules.import-cycle.enabled': ANALYZE_DEFAULTS.rules['import-cycle'].enabled,
  'analyze.rules.import-cycle.severity': ANALYZE_DEFAULTS.rules['import-cycle'].severity,
  'analyze.rules.hub.enabled': ANALYZE_DEFAULTS.rules.hub.enabled,
  'analyze.rules.hub.severity': ANALYZE_DEFAULTS.rules.hub.severity,
  'analyze.rules.hub.top': ANALYZE_DEFAULTS.rules.hub.top,
  'analyze.rules.hub.minCount': ANALYZE_DEFAULTS.rules.hub.minCount,
  'analyze.rules.hub.minResolved': ANALYZE_DEFAULTS.rules.hub.minResolved,
  'analyze.rules.unresolved-import.enabled': ANALYZE_DEFAULTS.rules['unresolved-import'].enabled,
  'analyze.rules.unresolved-import.severity': ANALYZE_DEFAULTS.rules['unresolved-import'].severity,
  'analyze.rules.size.enabled': ANALYZE_DEFAULTS.rules.size.enabled,
  'analyze.rules.size.severity': ANALYZE_DEFAULTS.rules.size.severity,
  'analyze.rules.size.maxParams': ANALYZE_DEFAULTS.rules.size.maxParams,
  'analyze.rules.size.maxClassMembers': ANALYZE_DEFAULTS.rules.size.maxClassMembers,
  'analyze.rules.size.maxModuleDeclarations': ANALYZE_DEFAULTS.rules.size.maxModuleDeclarations,
  'analyze.rules.unreachable-code.enabled': ANALYZE_DEFAULTS.rules['unreachable-code'].enabled,
  'analyze.rules.unreachable-code.severity': ANALYZE_DEFAULTS.rules['unreachable-code'].severity,
  'analyze.rules.constant-condition.enabled': ANALYZE_DEFAULTS.rules['constant-condition'].enabled,
  'analyze.rules.constant-condition.severity':
    ANALYZE_DEFAULTS.rules['constant-condition'].severity,
  'analyze.rules.always-raises.enabled': ANALYZE_DEFAULTS.rules['always-raises'].enabled,
  'analyze.rules.always-raises.severity': ANALYZE_DEFAULTS.rules['always-raises'].severity,
  'analyze.rules.centrality.enabled': ANALYZE_DEFAULTS.rules.centrality.enabled,
  'analyze.rules.centrality.severity': ANALYZE_DEFAULTS.rules.centrality.severity,
  'analyze.rules.centrality.top': ANALYZE_DEFAULTS.rules.centrality.top,
  'analyze.rules.centrality.minResolved': ANALYZE_DEFAULTS.rules.centrality.minResolved,
  'analyze.rules.community.enabled': ANALYZE_DEFAULTS.rules.community.enabled,
  'analyze.rules.community.severity': ANALYZE_DEFAULTS.rules.community.severity,
  'analyze.rules.community.top': ANALYZE_DEFAULTS.rules.community.top,
  'analyze.rules.community.members': ANALYZE_DEFAULTS.rules.community.members,
  'analyze.rules.community.functions': ANALYZE_DEFAULTS.rules.community.functions,
  'analyze.rules.community.foundation': ANALYZE_DEFAULTS.rules.community.foundation,
  'analyze.rules.undeclared-dependency.enabled':
    ANALYZE_DEFAULTS.rules['undeclared-dependency'].enabled,
  'analyze.rules.undeclared-dependency.severity':
    ANALYZE_DEFAULTS.rules['undeclared-dependency'].severity,
  'analyze.rules.unused-dependency.enabled': ANALYZE_DEFAULTS.rules['unused-dependency'].enabled,
  'analyze.rules.unused-dependency.severity': ANALYZE_DEFAULTS.rules['unused-dependency'].severity,
  'analyze.rules.duplicate-definition.enabled':
    ANALYZE_DEFAULTS.rules['duplicate-definition'].enabled,
  'analyze.rules.duplicate-definition.severity':
    ANALYZE_DEFAULTS.rules['duplicate-definition'].severity,
  'analyze.rules.unused-function.enabled': ANALYZE_DEFAULTS.rules['unused-function'].enabled,
  'analyze.rules.unused-function.severity': ANALYZE_DEFAULTS.rules['unused-function'].severity,
  'analyze.rules.unused-function.exported': ANALYZE_DEFAULTS.rules['unused-function'].exported,
  'analyze.rules.complexity.enabled': ANALYZE_DEFAULTS.rules.complexity.enabled,
  'analyze.rules.complexity.severity': ANALYZE_DEFAULTS.rules.complexity.severity,
  'analyze.rules.complexity.maxCognitive': ANALYZE_DEFAULTS.rules.complexity.maxCognitive,
  'analyze.rules.complexity.top': ANALYZE_DEFAULTS.rules.complexity.top,
  'analyze.rules.cd-depth.enabled': ANALYZE_DEFAULTS.rules['cd-depth'].enabled,
  'analyze.rules.cd-depth.severity': ANALYZE_DEFAULTS.rules['cd-depth'].severity,
  'analyze.rules.cd-depth.minHidden': ANALYZE_DEFAULTS.rules['cd-depth'].minHidden,
  'analyze.rules.cd-depth.minBuried': ANALYZE_DEFAULTS.rules['cd-depth'].minBuried,
  'analyze.rules.cd-depth.top': ANALYZE_DEFAULTS.rules['cd-depth'].top,
} as const;

/** A value a layer supplied that is not a valid config value, or a key no layer may set. */
export class ConfigError extends Error {
  constructor(
    /** The key as written in its layer: a ResolvedConfig path, or the file's own key path. */
    readonly key: string,
    readonly layer: ConfigLayer,
    readonly source: string,
    message: string,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

export const NON_EMPTY_STRING = z.string().min(1);
export const POSITIVE_INT = z.number().int().min(1);
export const NON_NEGATIVE_INT = z.number().int().min(0);
/** A share from 0 to 1, both included (loop 14 decision 657). */
export const SHARE = z.number().min(0).max(1);
export const PORT_SCHEMA = z.number().int().min(1).max(65535);
export const GLOB_LIST = z.array(NON_EMPTY_STRING);
export const STORE_MODE = z.enum(['remote', 'docker']);
export const CONSUMER_STORE = z.enum(['memory', 'falkor']);
export const SEVERITY = z.enum(['error', 'warning', 'info']);
export const SOURCE_ROOTS = z.union([
  z.literal('auto'),
  z.array(
    z.string().refine((s) => isWorkspacePath(s) && s !== WORKSPACE_ROOT, {
      message: "a root-relative directory (POSIX, no leading ./ or '..', not '.')",
    }),
  ),
]);

export const CHECKER_SWITCH = z.enum(['off', 'auto', 'fill']);

/** The TypeScript checker's switch (controller decision 542) and ty's (loop 15 decision 676): each fills only. */
export const FILL_SWITCH = z.enum(['off', 'fill']);

/**
 * REAL (BMO-160 1a R1): why `value`, a `python.requires_python` value other than `'auto'`, is no
 * valid override, or `undefined` when it is one. With `range = releasesOf(value)`:
 * - `range.kind === 'unread'`: its `reason` (`specifier not read: <clause>`);
 * - a range with no release: `requires <value>; no release 3.11 to 3.15 satisfies it`;
 * - else (at least one release, `below` or not): `undefined`.
 */
function requiresPythonProblem(value: string): string | undefined {
  const range = releasesOf(value);
  if (range.kind === 'unread') return range.reason;
  if (range.releases.length === 0) {
    return `requires ${value}; no release 3.11 to 3.15 satisfies it`;
  }
  return undefined;
}

/**
 * REAL (BMO-160 1a R1): the value of `python.requires_python`: `'auto'`, or a string that
 * `requiresPythonProblem` passes (the empty string is an unread specifier); its problem is the
 * issue's message, so the ConfigError names the key and the reason as every other key's does.
 */
export const REQUIRES_PYTHON = z.string().superRefine((value, ctx) => {
  if (value === 'auto') return;
  const problem = requiresPythonProblem(value);
  if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem });
});

const KEY_SCHEMAS = {
  root: NON_EMPTY_STRING,
  include: GLOB_LIST,
  exclude: GLOB_LIST,
  maxFileSizeBytes: POSITIVE_INT,
  'tiers.cfg': z.boolean(),
  'consumers.inspect': z.boolean(),
  'consumers.store': CONSUMER_STORE,
  'consumers.vscode': z.boolean(),
  'store.host': NON_EMPTY_STRING,
  'store.port': PORT_SCHEMA,
  'store.graph': NON_EMPTY_STRING,
  'store.mode': STORE_MODE,
  queryTimeoutMs: POSITIVE_INT,
  'resolve.perFileMs': POSITIVE_INT,
  'resolve.perSiteMs': POSITIVE_INT,
  'resolve.checker.perFileMs': POSITIVE_INT,
  'resolve.checker.perSiteMs': POSITIVE_INT,
  'resolve.python.sourceRoots': SOURCE_ROOTS,
  'resolve.python.basedpyright': CHECKER_SWITCH,
  'resolve.python.checker': FILL_SWITCH,
  'resolve.typescript.checker': FILL_SWITCH,
  'python.requiresPython': REQUIRES_PYTHON,
  'watch.trailingMs': POSITIVE_INT,
  'watch.ceilingMs': POSITIVE_INT,
  'watch.bulkThresholdFiles': POSITIVE_INT,
  'watch.rescanIntervalMs': NON_NEGATIVE_INT,
  'watch.cascadeBudgetMs': NON_NEGATIVE_INT,
  'analyze.rules.import-cycle.enabled': z.boolean(),
  'analyze.rules.import-cycle.severity': SEVERITY,
  'analyze.rules.hub.enabled': z.boolean(),
  'analyze.rules.hub.severity': SEVERITY,
  'analyze.rules.hub.top': NON_NEGATIVE_INT,
  'analyze.rules.hub.minCount': NON_NEGATIVE_INT,
  'analyze.rules.hub.minResolved': SHARE,
  'analyze.rules.unresolved-import.enabled': z.boolean(),
  'analyze.rules.unresolved-import.severity': SEVERITY,
  'analyze.rules.size.enabled': z.boolean(),
  'analyze.rules.size.severity': SEVERITY,
  'analyze.rules.size.maxParams': POSITIVE_INT,
  'analyze.rules.size.maxClassMembers': POSITIVE_INT,
  'analyze.rules.size.maxModuleDeclarations': POSITIVE_INT,
  'analyze.rules.unreachable-code.enabled': z.boolean(),
  'analyze.rules.unreachable-code.severity': SEVERITY,
  'analyze.rules.constant-condition.enabled': z.boolean(),
  'analyze.rules.constant-condition.severity': SEVERITY,
  'analyze.rules.always-raises.enabled': z.boolean(),
  'analyze.rules.always-raises.severity': SEVERITY,
  'analyze.rules.centrality.enabled': z.boolean(),
  'analyze.rules.centrality.severity': SEVERITY,
  'analyze.rules.centrality.top': NON_NEGATIVE_INT,
  'analyze.rules.centrality.minResolved': SHARE,
  'analyze.rules.community.enabled': z.boolean(),
  'analyze.rules.community.severity': SEVERITY,
  'analyze.rules.community.top': NON_NEGATIVE_INT,
  'analyze.rules.community.members': POSITIVE_INT,
  'analyze.rules.community.functions': z.boolean(),
  'analyze.rules.community.foundation': NON_NEGATIVE_INT,
  'analyze.rules.undeclared-dependency.enabled': z.boolean(),
  'analyze.rules.undeclared-dependency.severity': SEVERITY,
  'analyze.rules.unused-dependency.enabled': z.boolean(),
  'analyze.rules.unused-dependency.severity': SEVERITY,
  'analyze.rules.duplicate-definition.enabled': z.boolean(),
  'analyze.rules.duplicate-definition.severity': SEVERITY,
  'analyze.rules.unused-function.enabled': z.boolean(),
  'analyze.rules.unused-function.severity': SEVERITY,
  'analyze.rules.unused-function.exported': z.boolean(),
  'analyze.rules.complexity.enabled': z.boolean(),
  'analyze.rules.complexity.severity': SEVERITY,
  'analyze.rules.complexity.maxCognitive': NON_NEGATIVE_INT,
  'analyze.rules.complexity.top': NON_NEGATIVE_INT,
  'analyze.rules.cd-depth.enabled': z.boolean(),
  'analyze.rules.cd-depth.severity': SEVERITY,
  'analyze.rules.cd-depth.minHidden': NON_NEGATIVE_INT,
  'analyze.rules.cd-depth.minBuried': NON_NEGATIVE_INT,
  'analyze.rules.cd-depth.top': NON_NEGATIVE_INT,
} as const;

type ConfigKey = keyof typeof KEY_SCHEMAS;
type KeyValue<K extends ConfigKey> = z.output<(typeof KEY_SCHEMAS)[K]>;

function isConfigKey(key: string): key is ConfigKey {
  return Object.hasOwn(KEY_SCHEMAS, key);
}

const rankOf = (layer: ConfigLayer): number => CONFIG_PRECEDENCE.indexOf(layer);

export function resolveConfig(layers: readonly ConfigLayerInput[]): ResolvedConfig {
  // REAL
  const allLayers: readonly ConfigLayerInput[] = [
    ...layers,
    { layer: 'default', source: 'built-in', values: CONFIG_DEFAULTS },
  ];
  const sorted = allLayers.toSorted((a, b) => rankOf(a.layer) - rankOf(b.layer));

  const winners = new Map<ConfigKey, Provenanced<unknown>>();

  for (const entry of sorted) {
    for (const [key, raw] of Object.entries(entry.values)) {
      if (raw === undefined) continue;
      if (!isConfigKey(key)) {
        throw new ConfigError(
          key,
          entry.layer,
          entry.source,
          `${entry.source}: unknown config key '${key}'`,
        );
      }
      const parsed = KEY_SCHEMAS[key].safeParse(raw);
      if (!parsed.success) {
        const detail = parsed.error.issues.map((i) => i.message).join('; ');
        throw new ConfigError(
          key,
          entry.layer,
          entry.source,
          `${entry.source}: invalid ${key}: ${detail}`,
        );
      }
      if (!winners.has(key)) {
        winners.set(key, {
          value: parsed.data,
          layer: entry.layer,
          source: entry.source,
        });
      }
    }
  }

  function pick<K extends ConfigKey>(
    key: K,
    schema: z.ZodType<KeyValue<K>>,
  ): Provenanced<KeyValue<K>> {
    const hit = winners.get(key);
    if (hit === undefined) {
      throw new ConfigError(
        key,
        'default',
        'built-in',
        `built-in: missing required config key '${key}'`,
      );
    }
    return { value: schema.parse(hit.value), layer: hit.layer, source: hit.source };
  }

  return {
    root: pick('root', KEY_SCHEMAS.root),
    include: pick('include', KEY_SCHEMAS.include),
    exclude: pick('exclude', KEY_SCHEMAS.exclude),
    maxFileSizeBytes: pick('maxFileSizeBytes', KEY_SCHEMAS.maxFileSizeBytes),
    tiers: { cfg: pick('tiers.cfg', KEY_SCHEMAS['tiers.cfg']) },
    consumers: {
      inspect: pick('consumers.inspect', KEY_SCHEMAS['consumers.inspect']),
      store: pick('consumers.store', KEY_SCHEMAS['consumers.store']),
      vscode: pick('consumers.vscode', KEY_SCHEMAS['consumers.vscode']),
    },
    store: {
      host: pick('store.host', KEY_SCHEMAS['store.host']),
      port: pick('store.port', KEY_SCHEMAS['store.port']),
      graph: pick('store.graph', KEY_SCHEMAS['store.graph']),
      mode: pick('store.mode', KEY_SCHEMAS['store.mode']),
    },
    queryTimeoutMs: pick('queryTimeoutMs', KEY_SCHEMAS.queryTimeoutMs),
    resolve: {
      perFileMs: pick('resolve.perFileMs', KEY_SCHEMAS['resolve.perFileMs']),
      perSiteMs: pick('resolve.perSiteMs', KEY_SCHEMAS['resolve.perSiteMs']),
      checker: {
        perFileMs: pick('resolve.checker.perFileMs', KEY_SCHEMAS['resolve.checker.perFileMs']),
        perSiteMs: pick('resolve.checker.perSiteMs', KEY_SCHEMAS['resolve.checker.perSiteMs']),
      },
      python: {
        sourceRoots: pick('resolve.python.sourceRoots', KEY_SCHEMAS['resolve.python.sourceRoots']),
        basedpyright: pick(
          'resolve.python.basedpyright',
          KEY_SCHEMAS['resolve.python.basedpyright'],
        ),
        checker: pick('resolve.python.checker', KEY_SCHEMAS['resolve.python.checker']),
      },
      typescript: {
        checker: pick('resolve.typescript.checker', KEY_SCHEMAS['resolve.typescript.checker']),
      },
    },
    python: {
      requiresPython: pick('python.requiresPython', KEY_SCHEMAS['python.requiresPython']),
    },
    watch: {
      trailingMs: pick('watch.trailingMs', KEY_SCHEMAS['watch.trailingMs']),
      ceilingMs: pick('watch.ceilingMs', KEY_SCHEMAS['watch.ceilingMs']),
      bulkThresholdFiles: pick('watch.bulkThresholdFiles', KEY_SCHEMAS['watch.bulkThresholdFiles']),
      rescanIntervalMs: pick('watch.rescanIntervalMs', KEY_SCHEMAS['watch.rescanIntervalMs']),
      cascadeBudgetMs: pick('watch.cascadeBudgetMs', KEY_SCHEMAS['watch.cascadeBudgetMs']),
    },
    analyze: {
      rules: {
        'import-cycle': {
          enabled: pick(
            'analyze.rules.import-cycle.enabled',
            KEY_SCHEMAS['analyze.rules.import-cycle.enabled'],
          ),
          severity: pick(
            'analyze.rules.import-cycle.severity',
            KEY_SCHEMAS['analyze.rules.import-cycle.severity'],
          ),
        },
        hub: {
          enabled: pick('analyze.rules.hub.enabled', KEY_SCHEMAS['analyze.rules.hub.enabled']),
          severity: pick('analyze.rules.hub.severity', KEY_SCHEMAS['analyze.rules.hub.severity']),
          top: pick('analyze.rules.hub.top', KEY_SCHEMAS['analyze.rules.hub.top']),
          minCount: pick('analyze.rules.hub.minCount', KEY_SCHEMAS['analyze.rules.hub.minCount']),
          minResolved: pick(
            'analyze.rules.hub.minResolved',
            KEY_SCHEMAS['analyze.rules.hub.minResolved'],
          ),
        },
        'unresolved-import': {
          enabled: pick(
            'analyze.rules.unresolved-import.enabled',
            KEY_SCHEMAS['analyze.rules.unresolved-import.enabled'],
          ),
          severity: pick(
            'analyze.rules.unresolved-import.severity',
            KEY_SCHEMAS['analyze.rules.unresolved-import.severity'],
          ),
        },
        size: {
          enabled: pick('analyze.rules.size.enabled', KEY_SCHEMAS['analyze.rules.size.enabled']),
          severity: pick('analyze.rules.size.severity', KEY_SCHEMAS['analyze.rules.size.severity']),
          maxParams: pick(
            'analyze.rules.size.maxParams',
            KEY_SCHEMAS['analyze.rules.size.maxParams'],
          ),
          maxClassMembers: pick(
            'analyze.rules.size.maxClassMembers',
            KEY_SCHEMAS['analyze.rules.size.maxClassMembers'],
          ),
          maxModuleDeclarations: pick(
            'analyze.rules.size.maxModuleDeclarations',
            KEY_SCHEMAS['analyze.rules.size.maxModuleDeclarations'],
          ),
        },
        'unreachable-code': {
          enabled: pick(
            'analyze.rules.unreachable-code.enabled',
            KEY_SCHEMAS['analyze.rules.unreachable-code.enabled'],
          ),
          severity: pick(
            'analyze.rules.unreachable-code.severity',
            KEY_SCHEMAS['analyze.rules.unreachable-code.severity'],
          ),
        },
        'constant-condition': {
          enabled: pick(
            'analyze.rules.constant-condition.enabled',
            KEY_SCHEMAS['analyze.rules.constant-condition.enabled'],
          ),
          severity: pick(
            'analyze.rules.constant-condition.severity',
            KEY_SCHEMAS['analyze.rules.constant-condition.severity'],
          ),
        },
        'always-raises': {
          enabled: pick(
            'analyze.rules.always-raises.enabled',
            KEY_SCHEMAS['analyze.rules.always-raises.enabled'],
          ),
          severity: pick(
            'analyze.rules.always-raises.severity',
            KEY_SCHEMAS['analyze.rules.always-raises.severity'],
          ),
        },
        centrality: {
          enabled: pick(
            'analyze.rules.centrality.enabled',
            KEY_SCHEMAS['analyze.rules.centrality.enabled'],
          ),
          severity: pick(
            'analyze.rules.centrality.severity',
            KEY_SCHEMAS['analyze.rules.centrality.severity'],
          ),
          top: pick('analyze.rules.centrality.top', KEY_SCHEMAS['analyze.rules.centrality.top']),
          minResolved: pick(
            'analyze.rules.centrality.minResolved',
            KEY_SCHEMAS['analyze.rules.centrality.minResolved'],
          ),
        },
        community: {
          enabled: pick(
            'analyze.rules.community.enabled',
            KEY_SCHEMAS['analyze.rules.community.enabled'],
          ),
          severity: pick(
            'analyze.rules.community.severity',
            KEY_SCHEMAS['analyze.rules.community.severity'],
          ),
          top: pick('analyze.rules.community.top', KEY_SCHEMAS['analyze.rules.community.top']),
          members: pick(
            'analyze.rules.community.members',
            KEY_SCHEMAS['analyze.rules.community.members'],
          ),
          functions: pick(
            'analyze.rules.community.functions',
            KEY_SCHEMAS['analyze.rules.community.functions'],
          ),
          foundation: pick(
            'analyze.rules.community.foundation',
            KEY_SCHEMAS['analyze.rules.community.foundation'],
          ),
        },
        'undeclared-dependency': {
          enabled: pick(
            'analyze.rules.undeclared-dependency.enabled',
            KEY_SCHEMAS['analyze.rules.undeclared-dependency.enabled'],
          ),
          severity: pick(
            'analyze.rules.undeclared-dependency.severity',
            KEY_SCHEMAS['analyze.rules.undeclared-dependency.severity'],
          ),
        },
        'unused-dependency': {
          enabled: pick(
            'analyze.rules.unused-dependency.enabled',
            KEY_SCHEMAS['analyze.rules.unused-dependency.enabled'],
          ),
          severity: pick(
            'analyze.rules.unused-dependency.severity',
            KEY_SCHEMAS['analyze.rules.unused-dependency.severity'],
          ),
        },
        'duplicate-definition': {
          enabled: pick(
            'analyze.rules.duplicate-definition.enabled',
            KEY_SCHEMAS['analyze.rules.duplicate-definition.enabled'],
          ),
          severity: pick(
            'analyze.rules.duplicate-definition.severity',
            KEY_SCHEMAS['analyze.rules.duplicate-definition.severity'],
          ),
        },
        'unused-function': {
          enabled: pick(
            'analyze.rules.unused-function.enabled',
            KEY_SCHEMAS['analyze.rules.unused-function.enabled'],
          ),
          severity: pick(
            'analyze.rules.unused-function.severity',
            KEY_SCHEMAS['analyze.rules.unused-function.severity'],
          ),
          exported: pick(
            'analyze.rules.unused-function.exported',
            KEY_SCHEMAS['analyze.rules.unused-function.exported'],
          ),
        },
        complexity: {
          enabled: pick(
            'analyze.rules.complexity.enabled',
            KEY_SCHEMAS['analyze.rules.complexity.enabled'],
          ),
          severity: pick(
            'analyze.rules.complexity.severity',
            KEY_SCHEMAS['analyze.rules.complexity.severity'],
          ),
          maxCognitive: pick(
            'analyze.rules.complexity.maxCognitive',
            KEY_SCHEMAS['analyze.rules.complexity.maxCognitive'],
          ),
          top: pick('analyze.rules.complexity.top', KEY_SCHEMAS['analyze.rules.complexity.top']),
        },
        'cd-depth': {
          enabled: pick(
            'analyze.rules.cd-depth.enabled',
            KEY_SCHEMAS['analyze.rules.cd-depth.enabled'],
          ),
          severity: pick(
            'analyze.rules.cd-depth.severity',
            KEY_SCHEMAS['analyze.rules.cd-depth.severity'],
          ),
          minHidden: pick(
            'analyze.rules.cd-depth.minHidden',
            KEY_SCHEMAS['analyze.rules.cd-depth.minHidden'],
          ),
          minBuried: pick(
            'analyze.rules.cd-depth.minBuried',
            KEY_SCHEMAS['analyze.rules.cd-depth.minBuried'],
          ),
          top: pick('analyze.rules.cd-depth.top', KEY_SCHEMAS['analyze.rules.cd-depth.top']),
        },
      },
    },
  };
}

export function toCpgConfigInput(resolved: ResolvedConfig): CpgConfigInput {
  // REAL
  return {
    root: resolved.root.value,
    include: [...resolved.include.value],
    exclude: [...resolved.exclude.value],
    maxFileSizeBytes: resolved.maxFileSizeBytes.value,
    tiers: { cfg: resolved.tiers.cfg.value },
    consumers: {
      inspect: resolved.consumers.inspect.value,
      store: resolved.consumers.store.value,
      vscode: resolved.consumers.vscode.value,
    },
    store: {
      host: resolved.store.host.value,
      port: resolved.store.port.value,
      graph: resolved.store.graph.value,
      mode: resolved.store.mode.value,
    },
    queryTimeoutMs: resolved.queryTimeoutMs.value,
    resolve: {
      perFileMs: resolved.resolve.perFileMs.value,
      perSiteMs: resolved.resolve.perSiteMs.value,
      checker: {
        perFileMs: resolved.resolve.checker.perFileMs.value,
        perSiteMs: resolved.resolve.checker.perSiteMs.value,
      },
      python: {
        sourceRoots:
          resolved.resolve.python.sourceRoots.value === 'auto'
            ? 'auto'
            : [...resolved.resolve.python.sourceRoots.value],
        // Loop 15 decision 676: with ty on, basedpyright counts only where the user set it.
        basedpyright:
          resolved.resolve.python.checker.value === 'fill' &&
          resolved.resolve.python.basedpyright.layer === 'default'
            ? 'off'
            : resolved.resolve.python.basedpyright.value,
        checker: resolved.resolve.python.checker.value,
      },
      typescript: { checker: resolved.resolve.typescript.checker.value },
    },
    python: { requiresPython: resolved.python.requiresPython.value },
    watch: {
      trailingMs: resolved.watch.trailingMs.value,
      ceilingMs: resolved.watch.ceilingMs.value,
      bulkThresholdFiles: resolved.watch.bulkThresholdFiles.value,
      rescanIntervalMs: resolved.watch.rescanIntervalMs.value,
      cascadeBudgetMs: resolved.watch.cascadeBudgetMs.value,
    },
    analyze: {
      rules: {
        'import-cycle': {
          enabled: resolved.analyze.rules['import-cycle'].enabled.value,
          severity: resolved.analyze.rules['import-cycle'].severity.value,
        },
        hub: {
          enabled: resolved.analyze.rules.hub.enabled.value,
          severity: resolved.analyze.rules.hub.severity.value,
          top: resolved.analyze.rules.hub.top.value,
          minCount: resolved.analyze.rules.hub.minCount.value,
          minResolved: resolved.analyze.rules.hub.minResolved.value,
        },
        'unresolved-import': {
          enabled: resolved.analyze.rules['unresolved-import'].enabled.value,
          severity: resolved.analyze.rules['unresolved-import'].severity.value,
        },
        size: {
          enabled: resolved.analyze.rules.size.enabled.value,
          severity: resolved.analyze.rules.size.severity.value,
          maxParams: resolved.analyze.rules.size.maxParams.value,
          maxClassMembers: resolved.analyze.rules.size.maxClassMembers.value,
          maxModuleDeclarations: resolved.analyze.rules.size.maxModuleDeclarations.value,
        },
        'unreachable-code': {
          enabled: resolved.analyze.rules['unreachable-code'].enabled.value,
          severity: resolved.analyze.rules['unreachable-code'].severity.value,
        },
        'constant-condition': {
          enabled: resolved.analyze.rules['constant-condition'].enabled.value,
          severity: resolved.analyze.rules['constant-condition'].severity.value,
        },
        'always-raises': {
          enabled: resolved.analyze.rules['always-raises'].enabled.value,
          severity: resolved.analyze.rules['always-raises'].severity.value,
        },
        centrality: {
          enabled: resolved.analyze.rules.centrality.enabled.value,
          severity: resolved.analyze.rules.centrality.severity.value,
          top: resolved.analyze.rules.centrality.top.value,
          minResolved: resolved.analyze.rules.centrality.minResolved.value,
        },
        community: {
          enabled: resolved.analyze.rules.community.enabled.value,
          severity: resolved.analyze.rules.community.severity.value,
          top: resolved.analyze.rules.community.top.value,
          members: resolved.analyze.rules.community.members.value,
          functions: resolved.analyze.rules.community.functions.value,
          foundation: resolved.analyze.rules.community.foundation.value,
        },
        'undeclared-dependency': {
          enabled: resolved.analyze.rules['undeclared-dependency'].enabled.value,
          severity: resolved.analyze.rules['undeclared-dependency'].severity.value,
        },
        'unused-dependency': {
          enabled: resolved.analyze.rules['unused-dependency'].enabled.value,
          severity: resolved.analyze.rules['unused-dependency'].severity.value,
        },
        'duplicate-definition': {
          enabled: resolved.analyze.rules['duplicate-definition'].enabled.value,
          severity: resolved.analyze.rules['duplicate-definition'].severity.value,
        },
        'unused-function': {
          enabled: resolved.analyze.rules['unused-function'].enabled.value,
          severity: resolved.analyze.rules['unused-function'].severity.value,
          exported: resolved.analyze.rules['unused-function'].exported.value,
        },
        complexity: {
          enabled: resolved.analyze.rules.complexity.enabled.value,
          severity: resolved.analyze.rules.complexity.severity.value,
          maxCognitive: resolved.analyze.rules.complexity.maxCognitive.value,
          top: resolved.analyze.rules.complexity.top.value,
        },
        'cd-depth': {
          enabled: resolved.analyze.rules['cd-depth'].enabled.value,
          severity: resolved.analyze.rules['cd-depth'].severity.value,
          minHidden: resolved.analyze.rules['cd-depth'].minHidden.value,
          minBuried: resolved.analyze.rules['cd-depth'].minBuried.value,
          top: resolved.analyze.rules['cd-depth'].top.value,
        },
      },
    },
  };
}
