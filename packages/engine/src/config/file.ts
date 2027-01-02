// cpg.config.yaml (03-architecture §9): the file's own shape, its parser and writer, and the file
// layer it contributes to resolveConfig. Pure: the front door finds the file (`discoverConfigFile`)
// and reads it (U2c.1).

import { parseDocument, stringify } from 'yaml';
import { z } from 'zod';
import type { ConfigLayerInput } from '../port';
import { DEFAULT_EXCLUDES } from '../walker/defaults';
import {
  CONSUMER_STORE,
  ConfigError,
  FILL_SWITCH,
  GLOB_LIST,
  NON_EMPTY_STRING,
  NON_NEGATIVE_INT,
  PORT_SCHEMA,
  POSITIVE_INT,
  REQUIRES_PYTHON,
  SEVERITY,
  SHARE,
  SOURCE_ROOTS,
  STORE_MODE,
} from './resolve';

export const CONFIG_FILE_NAME = 'cpg.config.yaml';

/** What a file from before loop 15 decision 696 is told: read as nothing, its `off` would bring ty. */
const TY_REPLACED =
  'ty replaced basedpyright as the Python checker. Remove this key; for ty (the default) write `resolve.python.checker: fill`, for no checker `resolve.python.checker: off`; nothing has to be installed';

// `analyze` (decision 157b): snake_case thresholds, every object strict, every key optional. hub's
// `top` and `min_count`, centrality's `top` (G1a) and community's `top` (G1b) and `foundation`
// (BMO-225) are integers >= 0; size's three thresholds and community's `members` are positive
// integers; community's `functions` is a boolean; hub's and centrality's `min_resolved` (loop 14 decision 657)
// is a share from 0 to 1.
const ANALYZE_RULE_FILE = z.strictObject({
  enabled: z.boolean().exactOptional(),
  severity: SEVERITY.exactOptional(),
});
const ANALYZE_UNUSED_FUNCTION_FILE = ANALYZE_RULE_FILE.extend({
  exported: z.boolean().exactOptional(),
});
const ANALYZE_HUB_FILE = z.strictObject({
  enabled: z.boolean().exactOptional(),
  severity: SEVERITY.exactOptional(),
  top: NON_NEGATIVE_INT.exactOptional(),
  min_count: NON_NEGATIVE_INT.exactOptional(),
  min_resolved: SHARE.exactOptional(),
});
const ANALYZE_CENTRALITY_FILE = z.strictObject({
  enabled: z.boolean().exactOptional(),
  severity: SEVERITY.exactOptional(),
  top: NON_NEGATIVE_INT.exactOptional(),
  min_resolved: SHARE.exactOptional(),
});
const ANALYZE_CD_DEPTH_FILE = z.strictObject({
  enabled: z.boolean().exactOptional(),
  severity: SEVERITY.exactOptional(),
  min_hidden: NON_NEGATIVE_INT.exactOptional(),
  min_buried: NON_NEGATIVE_INT.exactOptional(),
  top: NON_NEGATIVE_INT.exactOptional(),
});
const ANALYZE_COMPLEXITY_FILE = z.strictObject({
  enabled: z.boolean().exactOptional(),
  severity: SEVERITY.exactOptional(),
  max_cognitive: NON_NEGATIVE_INT.exactOptional(),
  top: NON_NEGATIVE_INT.exactOptional(),
});
const ANALYZE_COMMUNITY_FILE = z.strictObject({
  enabled: z.boolean().exactOptional(),
  severity: SEVERITY.exactOptional(),
  top: NON_NEGATIVE_INT.exactOptional(),
  members: POSITIVE_INT.exactOptional(),
  functions: z.boolean().exactOptional(),
  foundation: NON_NEGATIVE_INT.exactOptional(),
});
const ANALYZE_SIZE_FILE = z.strictObject({
  enabled: z.boolean().exactOptional(),
  severity: SEVERITY.exactOptional(),
  max_params: POSITIVE_INT.exactOptional(),
  max_class_members: POSITIVE_INT.exactOptional(),
  max_module_declarations: POSITIVE_INT.exactOptional(),
});

// The file as written: the sketch's snake_case keys and nesting, every object strict. `languages` is
// validated but not applied (ResolvedConfig has no languages key); the file can never set root.
const CONFIG_FILE_SCHEMA = z.strictObject({
  version: z.literal(1),
  include: GLOB_LIST.exactOptional(),
  exclude: GLOB_LIST.exactOptional(),
  max_file_size_bytes: POSITIVE_INT.exactOptional(),
  languages: z.record(z.string(), z.boolean()).exactOptional(),
  tiers: z.strictObject({ cfg: z.boolean().exactOptional() }).exactOptional(),
  watch: z
    .strictObject({
      debounce_ms: POSITIVE_INT.exactOptional(),
      ceiling_ms: POSITIVE_INT.exactOptional(),
      bulk_threshold_files: POSITIVE_INT.exactOptional(),
      rescan_interval_ms: NON_NEGATIVE_INT.exactOptional(),
      cascade_budget_ms: NON_NEGATIVE_INT.exactOptional(),
    })
    .exactOptional(),
  consumers: z
    .strictObject({
      inspect: z.boolean().exactOptional(),
      store: CONSUMER_STORE.exactOptional(),
      vscode: z.union([z.boolean(), z.literal('auto')]).exactOptional(),
    })
    .exactOptional(),
  store: z
    .strictObject({
      falkor: z
        .strictObject({
          mode: STORE_MODE.exactOptional(),
          host: NON_EMPTY_STRING.exactOptional(),
          port: PORT_SCHEMA.exactOptional(),
          graph: NON_EMPTY_STRING.exactOptional(),
          // Issue 113: a file of more rows is an error FILE.
          max_rows_per_file: POSITIVE_INT.exactOptional(),
        })
        .exactOptional(),
    })
    .exactOptional(),
  resolve: z
    .strictObject({
      per_file_ms: POSITIVE_INT.exactOptional(),
      per_site_ms: POSITIVE_INT.exactOptional(),
      // 2026-12-22: the checkers' own budget in an index pass.
      checker: z
        .strictObject({
          per_file_ms: POSITIVE_INT.exactOptional(),
          per_site_ms: POSITIVE_INT.exactOptional(),
        })
        .exactOptional(),
      python: z
        .strictObject({
          source_roots: SOURCE_ROOTS.exactOptional(),
          basedpyright: z.never({ error: TY_REPLACED }).exactOptional(),
          checker: FILL_SWITCH.exactOptional(),
        })
        .exactOptional(),
      // U9.1.3 (decision 542): `typescript: { checker: off | fill }`.
      typescript: z.strictObject({ checker: FILL_SWITCH.exactOptional() }).exactOptional(),
    })
    .exactOptional(),
  // BMO-160 1a R1: `python: { requires_python: auto | <specifier> }`.
  python: z.strictObject({ requires_python: REQUIRES_PYTHON.exactOptional() }).exactOptional(),
  analyze: z
    .strictObject({
      rules: z
        .strictObject({
          'import-cycle': ANALYZE_RULE_FILE.exactOptional(),
          hub: ANALYZE_HUB_FILE.exactOptional(),
          'unresolved-import': ANALYZE_RULE_FILE.exactOptional(),
          size: ANALYZE_SIZE_FILE.exactOptional(),
          'unreachable-code': ANALYZE_RULE_FILE.exactOptional(),
          'constant-condition': ANALYZE_RULE_FILE.exactOptional(),
          'always-raises': ANALYZE_RULE_FILE.exactOptional(),
          centrality: ANALYZE_CENTRALITY_FILE.exactOptional(),
          community: ANALYZE_COMMUNITY_FILE.exactOptional(),
          'undeclared-dependency': ANALYZE_RULE_FILE.exactOptional(),
          'unused-dependency': ANALYZE_RULE_FILE.exactOptional(),
          'duplicate-definition': ANALYZE_RULE_FILE.exactOptional(),
          'unused-function': ANALYZE_UNUSED_FUNCTION_FILE.exactOptional(),
          complexity: ANALYZE_COMPLEXITY_FILE.exactOptional(),
          'cd-depth': ANALYZE_CD_DEPTH_FILE.exactOptional(),
        })
        .exactOptional(),
    })
    .exactOptional(),
});

/** The file as written (snake_case, the sketch's nesting). */
export type CpgConfigFile = z.output<typeof CONFIG_FILE_SCHEMA>;

function keyOf(issue: z.core.$ZodIssue): string {
  const parts = issue.path.map(String);
  if (issue.code === 'unrecognized_keys' && issue.keys[0] !== undefined) {
    parts.push(issue.keys[0]);
  }
  return parts.join('.');
}

/** Parses and validates the file's text. Throws ConfigError (layer 'file', source `source`). */
export function parseConfigFile(text: string, source: string): CpgConfigFile {
  // REAL
  let raw: unknown;
  try {
    const doc = parseDocument(text, { logLevel: 'silent' });
    const problem = doc.errors[0] ?? doc.warnings[0];
    if (problem !== undefined) {
      throw problem;
    }
    raw = doc.toJS();
  } catch (e: unknown) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new ConfigError('', 'file', source, `${source}: ${detail}`);
  }

  const parsed = CONFIG_FILE_SCHEMA.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const firstKey = first !== undefined ? keyOf(first) : '';
    const detail = parsed.error.issues
      .map((issue) => `${keyOf(issue)}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(firstKey, 'file', source, `${source}: ${detail}`);
  }

  return parsed.data;
}

export function stringifyConfigFile(doc: CpgConfigFile): string {
  // REAL
  return stringify(doc);
}

/**
 * The file layer: the file's keys mapped to ResolvedConfig paths. `vscodeHost` says whether the
 * front door is the VS Code host, which is what `consumers.vscode: auto` resolves against.
 * BMO-91 (decision 383): a file's exclude is added to the built-in excludes, each pattern once.
 */
export function configFileLayer(
  doc: CpgConfigFile,
  source: string,
  opts: { readonly vscodeHost: boolean },
): { readonly layer: ConfigLayerInput; readonly warnings: readonly string[] } {
  // REAL
  const { consumers, watch, resolve, analyze } = doc;
  const falkor = doc.store?.falkor;
  const cycle = analyze?.rules?.['import-cycle'];
  const hub = analyze?.rules?.hub;
  const unresolved = analyze?.rules?.['unresolved-import'];
  const size = analyze?.rules?.size;
  const unreachable = analyze?.rules?.['unreachable-code'];
  const constant = analyze?.rules?.['constant-condition'];
  const raises = analyze?.rules?.['always-raises'];
  const centrality = analyze?.rules?.centrality;
  const community = analyze?.rules?.community;
  const undeclared = analyze?.rules?.['undeclared-dependency'];
  const unused = analyze?.rules?.['unused-dependency'];
  const duplicate = analyze?.rules?.['duplicate-definition'];
  const unusedFunction = analyze?.rules?.['unused-function'];
  const complexity = analyze?.rules?.complexity;
  const cdDepth = analyze?.rules?.['cd-depth'];
  const values = {
    include: doc.include,
    // BMO-91 (decision 383): a file's exclude is added to the built-in excludes, each pattern once.
    exclude:
      doc.exclude === undefined ? undefined : [...new Set([...DEFAULT_EXCLUDES, ...doc.exclude])],
    maxFileSizeBytes: doc.max_file_size_bytes,
    'tiers.cfg': doc.tiers?.cfg,
    'consumers.inspect': consumers?.inspect,
    'consumers.store': consumers?.store,
    'consumers.vscode': consumers?.vscode === 'auto' ? opts.vscodeHost : consumers?.vscode,
    'store.host': falkor?.host,
    'store.port': falkor?.port,
    'store.graph': falkor?.graph,
    'store.mode': falkor?.mode,
    'store.maxRowsPerFile': falkor?.max_rows_per_file,
    'resolve.perFileMs': resolve?.per_file_ms,
    'resolve.perSiteMs': resolve?.per_site_ms,
    'resolve.checker.perFileMs': resolve?.checker?.per_file_ms,
    'resolve.checker.perSiteMs': resolve?.checker?.per_site_ms,
    'resolve.python.sourceRoots': resolve?.python?.source_roots,
    'resolve.python.checker': resolve?.python?.checker,
    'resolve.typescript.checker': resolve?.typescript?.checker,
    'python.requiresPython': doc.python?.requires_python,
    'watch.trailingMs': watch?.debounce_ms,
    'watch.ceilingMs': watch?.ceiling_ms,
    'watch.bulkThresholdFiles': watch?.bulk_threshold_files,
    'watch.rescanIntervalMs': watch?.rescan_interval_ms,
    'watch.cascadeBudgetMs': watch?.cascade_budget_ms,
    'analyze.rules.import-cycle.enabled': cycle?.enabled,
    'analyze.rules.import-cycle.severity': cycle?.severity,
    'analyze.rules.hub.enabled': hub?.enabled,
    'analyze.rules.hub.severity': hub?.severity,
    'analyze.rules.hub.top': hub?.top,
    'analyze.rules.hub.minCount': hub?.min_count,
    'analyze.rules.hub.minResolved': hub?.min_resolved,
    'analyze.rules.unresolved-import.enabled': unresolved?.enabled,
    'analyze.rules.unresolved-import.severity': unresolved?.severity,
    'analyze.rules.size.enabled': size?.enabled,
    'analyze.rules.size.severity': size?.severity,
    'analyze.rules.size.maxParams': size?.max_params,
    'analyze.rules.size.maxClassMembers': size?.max_class_members,
    'analyze.rules.size.maxModuleDeclarations': size?.max_module_declarations,
    'analyze.rules.unreachable-code.enabled': unreachable?.enabled,
    'analyze.rules.unreachable-code.severity': unreachable?.severity,
    'analyze.rules.constant-condition.enabled': constant?.enabled,
    'analyze.rules.constant-condition.severity': constant?.severity,
    'analyze.rules.always-raises.enabled': raises?.enabled,
    'analyze.rules.always-raises.severity': raises?.severity,
    'analyze.rules.centrality.enabled': centrality?.enabled,
    'analyze.rules.centrality.severity': centrality?.severity,
    'analyze.rules.centrality.top': centrality?.top,
    'analyze.rules.centrality.minResolved': centrality?.min_resolved,
    'analyze.rules.community.enabled': community?.enabled,
    'analyze.rules.community.severity': community?.severity,
    'analyze.rules.community.top': community?.top,
    'analyze.rules.community.members': community?.members,
    'analyze.rules.community.functions': community?.functions,
    'analyze.rules.community.foundation': community?.foundation,
    'analyze.rules.undeclared-dependency.enabled': undeclared?.enabled,
    'analyze.rules.undeclared-dependency.severity': undeclared?.severity,
    'analyze.rules.unused-dependency.enabled': unused?.enabled,
    'analyze.rules.unused-dependency.severity': unused?.severity,
    'analyze.rules.duplicate-definition.enabled': duplicate?.enabled,
    'analyze.rules.duplicate-definition.severity': duplicate?.severity,
    'analyze.rules.unused-function.enabled': unusedFunction?.enabled,
    'analyze.rules.unused-function.severity': unusedFunction?.severity,
    'analyze.rules.unused-function.exported': unusedFunction?.exported,
    'analyze.rules.complexity.enabled': complexity?.enabled,
    'analyze.rules.complexity.severity': complexity?.severity,
    'analyze.rules.complexity.maxCognitive': complexity?.max_cognitive,
    'analyze.rules.complexity.top': complexity?.top,
    'analyze.rules.cd-depth.enabled': cdDepth?.enabled,
    'analyze.rules.cd-depth.severity': cdDepth?.severity,
    'analyze.rules.cd-depth.minHidden': cdDepth?.min_hidden,
    'analyze.rules.cd-depth.minBuried': cdDepth?.min_buried,
    'analyze.rules.cd-depth.top': cdDepth?.top,
  };

  const warnings: string[] =
    doc.languages !== undefined
      ? [`${source}: 'languages' is parsed but not applied (ResolvedConfig has no languages key)`]
      : [];

  return {
    layer: { layer: 'file', source, values },
    warnings,
  };
}
