// The resolve stage: the chain's links with whichever checkers the run found, one resolve pass over
// every extracted file, and the pass's warnings.

import type { ExtractedFile } from '@cpg/extract';
import { join } from 'node:path';
import {
  tySearch,
  TY_VERSION,
  type PythonFiles,
  type PythonImports,
  type Resolver,
} from '@cpg/resolve';
import { CHECKER_PER_FILE_MS, CHECKER_PER_SITE_MS } from '../checker';
import { fillAdapter } from '../fill-adapter';
import { createTyInputs, type TyInputs } from '../ty-inputs';
import {
  failedFileWarnings,
  passFailure,
  runResolvePass,
  type ResolvePassOutcome,
  type ResolverOptions,
  type SourceRootsSetting,
} from '../resolve-pass';
import type { ProjectConfiguration } from './configuration';
import type { IndexContext, IndexDeps, TsPass } from './context';

type CreateLinks = (options: ResolverOptions) => readonly Resolver[];

/** A checker's budget in an index pass. */
const budgetOf = ({ req }: IndexContext) => ({
  perSiteMs: req.config.resolve?.checker?.perSiteMs ?? CHECKER_PER_SITE_MS,
  perFileMs: req.config.resolve?.checker?.perFileMs ?? CHECKER_PER_FILE_MS,
  warmupMs: 4000,
});

/** What each Python file of the pass imports. */
const pythonImports = (files: readonly ExtractedFile[]): PythonImports =>
  new Map(
    files.flatMap(({ path, refSites }) =>
      path.endsWith('.py')
        ? [[path, refSites.flatMap(({ importBinding }) => importBinding ?? [])] as const]
        : [],
    ),
  );

/** The Python files of the pass, as ty's link reads them. */
const pythonFiles = (files: readonly ExtractedFile[]): PythonFiles =>
  new Map(files.flatMap((file) => (/\.pyi?$/.test(file.path) ? [[file.path, file] as const] : [])));

/** Every part of every module and name that an import of the pass says. */
const namesSaid = (files: readonly ExtractedFile[]): ReadonlySet<string> =>
  new Set(
    files.flatMap(({ refSites }) =>
      refSites.flatMap(({ importBinding: said }) =>
        said === undefined ? [] : [...said.module.split('.'), said.imported ?? ''],
      ),
    ),
  );

/**
 * `base` with ty filling what the others left, if it is there (loop 15 decisions 676 to 678). It is on by
 * default (decision 696), so it is looked for only when the pass extracted a `.py` or `.pyi` file: a workspace
 * with no Python neither starts it nor warns.
 */
async function withTy(
  deps: IndexDeps,
  ctx: IndexContext,
  base: CreateLinks,
  files: readonly ExtractedFile[],
): Promise<{ readonly links: CreateLinks; readonly inputs?: TyInputs }> {
  const { root, resolve } = ctx.req.config;
  if (resolve?.python?.checker !== 'fill') return { links: base };
  if (!files.some(({ path }) => /\.pyi?$/.test(path))) return { links: base };
  const location = await deps.locateTy({
    signal: ctx.signal,
    download: ctx.req.download !== false,
  });
  if (location.kind === 'unavailable') {
    deps.recordChecker('python', { state: 'unavailable', reason: location.reason });
    ctx.warnings.push(
      `ty unavailable: ${location.reason}; Python resolves with python-path. Install it with \`uv tool install ty==${TY_VERSION}\`, or set CPG_TY to its path`,
    );
    return { links: base };
  }
  const { command, how, note } = location;
  if (note !== undefined) ctx.warnings.push(note);
  const at = how === undefined ? {} : { at: `${command} (${how})` };
  deps.recordChecker('python', { state: 'on', withoutChecker: [], ...at });
  const { texts } = ctx;
  const inputs =
    texts &&
    createTyInputs({
      root,
      directories: texts.indexed().directories,
      revisions: texts.revisions(),
      names: namesSaid(files),
      outside: await deps.outsideOfTy(root),
    });
  const links: CreateLinks = (options) => {
    const { extraPaths, misread } = tySearch(root, options, pythonImports(files));
    const link = deps.createTy({
      command,
      host: deps.processHost,
      budget: budgetOf(ctx),
      outsideExternal: true,
      search: { extraPaths: extraPaths.map((path) => join(root, path)), misread },
      files: pythonFiles(files),
      ...(texts === undefined ? {} : { readText: texts.readText, indexed: texts.indexed }),
      ...(inputs === undefined ? {} : { surroundings: inputs }),
      onWarning: (message) => ctx.warnings.push(message),
    });
    return [...base(options), fillAdapter(link)];
  };
  return { links, ...(inputs === undefined ? {} : { inputs }) };
}

/** `base` with the run's TypeScript checker filling what the others left, if there is one. */
function withTsChecker(
  deps: IndexDeps,
  ctx: IndexContext,
  ts: TsPass | undefined,
  base: CreateLinks,
): CreateLinks {
  if (ts === undefined) return base;
  if (ts.kind === 'unavailable') {
    deps.recordChecker('typescript', { state: 'unavailable', reason: ts.reason });
    ctx.warnings.push(`typescript unavailable: ${ts.reason}; TypeScript resolves with ts-path`);
    return base;
  }
  deps.recordChecker('typescript', { state: 'on', withoutChecker: [] });
  return (options) => [...base(options), fillAdapter(ts.link)];
}

function passWarnings(pass: ResolvePassOutcome): string[] {
  if (pass.kind === 'failed') return [passFailure(pass.message)];
  const warnings = [...failedFileWarnings(pass.failedFiles)];
  if (pass.summary.report.degradedBatches > 0 || pass.summary.timedOutSites > 0) {
    warnings.push(
      `resolve: ${String(pass.summary.report.degradedBatches)} degraded batch(es), ${String(pass.summary.timedOutSites)} timed-out site(s)` +
        (pass.summary.report.degradedBatches > 0
          ? '; resolution-health fails until an index resolves them in budget'
          : ''),
    );
  }
  return warnings;
}

export async function resolveFiles(
  deps: IndexDeps,
  ctx: IndexContext,
  configuration: ProjectConfiguration,
  extractedFiles: readonly ExtractedFile[],
  ts: TsPass | undefined,
): Promise<ResolvePassOutcome> {
  const { config } = ctx.req;
  const sourceRoots: SourceRootsSetting = config.resolve?.python?.sourceRoots ?? 'auto';
  deps.resetCheckers();
  const { inputs, links } = await withTy(deps, ctx, deps.createLinks, extractedFiles);
  const createLinks = withTsChecker(deps, ctx, ts, links);
  const pass = await runResolvePass(extractedFiles, {
    rootPath: config.root,
    sourceRoots,
    projects: { now: ctx.pyprojectTexts },
    tsProject: configuration.tsProject,
    createLinks,
    ambient: configuration.ambient,
    refuses: deps.rowLimit.refuses(() => configuration.packageScope),
  }).finally(() => inputs?.close());
  ctx.warnings.push(...passWarnings(pass));
  return pass;
}
