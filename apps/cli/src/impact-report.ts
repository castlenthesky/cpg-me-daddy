// `cpg impact`'s text output: a pure function of what changed and what uses it. run.ts writes it.

import type { ChangeSeeds, ImpactReport, ImpactRowView, UseSite } from '@cpg/engine';

export type ImpactBody = Omit<ChangeSeeds, 'changed' | 'removed'> &
  ImpactReport & {
    /** The part of the git work tree that was searched, or null when it was all of it. */
    readonly within: string | null;
  };

/** How many entries each part of the text lists; --format=json lists every one. */
const MAX_ROWS = 40;
const MAX_CHANGED = 20;
const MAX_SITES = 10;
const MAX_FILES = 5;

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const more = (hidden: number, indent = '  '): string[] =>
  hidden > 0 ? [`${indent}... ${hidden} more (--format=json lists them all)`] : [];
const fileList = (paths: readonly string[]): string =>
  paths.length > MAX_FILES
    ? `${paths.slice(0, MAX_FILES).join(', ')} and ${paths.length - MAX_FILES} more`
    : paths.join(', ');

const VERBS = { call: 'calls', import: 'imports', inherits: 'extends' } as const;

function rowText(row: ImpactRowView): string {
  const who = `${row.line}  ${row.name} (${row.kind})`;
  if (row.hops > 1) return `${who}, ${row.hops} hops away${row.certain ? '' : ', possibly'}`;
  const verb = row.certain ? VERBS[row.via] : 'may call';
  return `${who} ${verb} ${row.uses.join(', ')}`;
}

function siteText(site: UseSite): string {
  const what = site.kind === 'import' ? `imports ${site.name}` : `calls ${site.name}`;
  return `${site.file}:${site.line} ${what}${site.inside === null ? '' : ` in ${site.inside}`}`;
}

/**
 * The text format, one string per stdout line: what changed, what was removed and is still used, what
 * could break (nearest first, by file), then everything the answer could be missing, each only when
 * there is some. "at least" is printed exactly when the report is not complete. `asked`: the
 * declarations were named by the user, not changed.
 */
// REAL
export function impactTextLines(body: ImpactBody, asked: boolean): readonly string[] {
  const { changed, removed, files, unlinked } = body;
  const lines: string[] = [];
  if (changed.length > 0) {
    lines.push(`${asked ? 'asked about' : 'changed'}: ${count(changed.length, 'declaration')}`);
    for (const d of changed.slice(0, MAX_CHANGED)) {
      lines.push(`  ${d.file}:${d.line} ${d.name} (${d.kind}), ${count(d.direct, 'direct use')}`);
    }
    lines.push(...more(changed.length - MAX_CHANGED));
  }
  if (removed.length > 0) {
    // The ones something still names come first: they are what is broken now.
    const ordered = removed.toSorted(
      (a, b) => Number(b.sites.length > 0) - Number(a.sites.length > 0),
    );
    lines.push(`removed: ${count(removed.length, 'declaration')}`);
    for (const d of ordered.slice(0, MAX_CHANGED)) {
      const left =
        d.sites.length === 0
          ? 'no use left that the graph can see'
          : `${count(d.sites.length, 'place')} may still use it:`;
      lines.push(`  ${d.file} ${d.name} (${d.kind}), ${left}`);
      for (const site of d.sites.slice(0, MAX_SITES)) lines.push(`    ${siteText(site)}`);
      lines.push(...more(d.sites.length - MAX_SITES, '    '));
    }
    lines.push(...more(removed.length - MAX_CHANGED));
  }
  if (changed.length > 0) {
    const atLeast = body.complete ? '' : 'at least ';
    lines.push(
      body.declarations === 0
        ? `could break: ${body.complete ? 'nothing uses it that the graph can see' : 'no linked use found, but see below'}`
        : `could break: ${atLeast}${count(body.declarations, 'declaration')} in ${count(files.length, 'file')}, ${body.direct} using the change directly`,
    );
    let room = MAX_ROWS;
    for (const group of files) {
      if (room === 0) break;
      lines.push(`  ${group.file}`);
      for (const row of group.rows.slice(0, room)) lines.push(`    ${rowText(row)}`);
      room -= Math.min(room, group.rows.length);
    }
    lines.push(...more(body.declarations - MAX_ROWS));
  }
  if (unlinked.length > 0) {
    lines.push(
      `not linked: ${count(unlinked.length, 'call')} by the same name, target unknown; any could use the change`,
    );
    for (const site of unlinked.slice(0, MAX_SITES)) lines.push(`  ${siteText(site)}`);
    lines.push(...more(unlinked.length - MAX_SITES));
  }
  if (body.unlinkedFurther > 0) {
    lines.push(
      `further out: ${count(body.unlinkedFurther, 'unlinked call')} could use something listed above`,
    );
  }
  const variables = changed.filter((d) => d.kind === 'member').map((d) => d.name);
  if (variables.length > 0) {
    lines.push(
      `variables: the graph records who imports one, not who reads it, so readers of ${fileList(variables)} are not listed`,
    );
  }
  if (body.unreadable > 0) {
    lines.push(
      `unreadable: ${count(body.unreadable, 'file')} did not parse whole and may hide uses`,
    );
  }
  if (body.damaged.length > 0) {
    lines.push(`does not parse: ${fileList(body.damaged)}; anything removed there is not reported`);
  }
  if (body.importsOnly.length > 0) {
    lines.push(
      `imports only: ${fileList(body.importsOnly)}; only calls of a name that now comes from elsewhere are traced`,
    );
  }
  if (body.notIndexed.length > 0) {
    lines.push(`not indexed: ${fileList(body.notIndexed)}`);
  }
  if (body.within !== null) {
    lines.push(
      `searched: only ${body.within} of the git work tree; uses outside it are not listed`,
    );
  }
  if (changed.length > 0 || removed.length > 0) {
    lines.push(
      'seen: calls, imports and subclasses; not a function passed as a value, a JSX component, a property read or a type',
    );
  }
  lines.push('tests: test files are not indexed by default, so affected tests are not listed');
  return lines;
}
