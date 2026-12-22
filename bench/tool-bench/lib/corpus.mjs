// The corpus: repos.tsv and lib/edits.json (public), plus repos.local.tsv and lib/edits.local.json
// (git-ignored) for private repositories. A repo from the local file is private: the adapters whose
// licenses do not cover private code refuse it.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BENCH = resolve(import.meta.dirname, '..');

function readRepos(file, isPrivate) {
  const path = join(BENCH, file);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => {
      const [name, , , , lang] = l.split('\t');
      if (lang !== 'ts' && lang !== 'py') throw new Error(`${file}: ${name} needs a lang (ts|py)`);
      return { name, lang, private: isPrivate };
    });
}

/** name -> { name, lang, private }. A name in the local file is private even if repos.tsv has it. */
export function loadRepos() {
  const all = [...readRepos('repos.tsv', false), ...readRepos('repos.local.tsv', true)];
  return new Map(all.map((r) => [r.name, r]));
}

function readEdits(file) {
  const path = join(BENCH, 'lib', file);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

/** repo name -> the incremental edit for it. */
export function loadEdits() {
  return { ...readEdits('edits.json'), ...readEdits('edits.local.json') };
}
