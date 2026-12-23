// The resolve stage: the chain's links with whichever checkers the run found, one resolve pass over
// every extracted file, and the pass's warnings.

import type { ExtractedFile } from '@cpg/extract';
import type { Resolver } from '@cpg/resolve';
import { CHECKER_PER_FILE_MS, CHECKER_PER_SITE_MS } from '../checker';
import { fillAdapter } from '../fill-adapter';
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

/**
 * `base` with basedpyright, first (`auto`) or filling what the others left (`fill`), if it is there.
 * Since basedpyright is on by default (owner decision 2026-12-22), it is looked for only when the
 * pass extracted a `.py` or `.pyi` file: a workspace with no Python neither starts it nor warns.
 */
function withPythonChecker(
  deps: IndexDeps,
  ctx: IndexContext,
  base: CreateLinks,
  extractedFiles: readonly ExtractedFile[],
): CreateLinks {
  const { resolve } = ctx.req.config;
  const checkerSwitch = resolve?.python?.basedpyright;
  if (checkerSwitch !== 'auto' && checkerSwitch !== 'fill') return base;
  if (!extractedFiles.some((file) => /\.pyi?$/.test(file.path))) return base;
  const location = deps.locateChecker();
  if (location.kind === 'unavailable') {
    deps.recordChecker('python', { state: 'unavailable', reason: location.reason });
    ctx.warnings.push(
      `basedpyright unavailable: ${location.reason}; Python resolves with python-path`,
    );
    return base;
  }
  deps.recordChecker('python', { state: 'on', withoutChecker: [] });
  const budget = {
    perSiteMs: resolve?.checker?.perSiteMs ?? CHECKER_PER_SITE_MS,
    perFileMs: resolve?.checker?.perFileMs ?? CHECKER_PER_FILE_MS,
    warmupMs: 4000,
  };
  const createChecker = (): Resolver =>
    deps.createChecker({
      command: location.command,
      host: deps.processHost,
      budget,
      outsideExternal: checkerSwitch === 'fill',
    });
  return checkerSwitch === 'fill'
    ? (options) => [...base(options), fillAdapter(createChecker())]
    : (options) => [createChecker(), ...base(options)];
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
  const createLinks = withTsChecker(
    deps,
    ctx,
    ts,
    withPythonChecker(deps, ctx, deps.createLinks, extractedFiles),
  );
  const pass = await runResolvePass(extractedFiles, {
    rootPath: config.root,
    sourceRoots,
    projects: { now: ctx.pyprojectTexts },
    tsProject: configuration.tsProject,
    createLinks,
    ambient: configuration.ambient,
  });
  ctx.warnings.push(...passWarnings(pass));
  return pass;
}
