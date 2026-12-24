// The three facts of exported functions (schema version 28, loop 14 decision 665) over saves, shared by the memory
// store (src/watch-unused-function.test.ts) and FalkorDB (src/watch-export-facts.integration.test.ts). Each save
// turns one fact on, off or to another value and leaves the others. A fact is absent when it says nothing, and the
// labels that hold them are deleted and created again on a write (MANIFEST, IMPORT, METHOD), so a value that no
// longer holds has to be gone: a store that merged the new row into the old node would keep it (decisions 667, 668).
// Expected values by hand, from the schema's docs of the three.

/** `null` for a property the node does not have. */
export interface ExportFacts {
  /** MANIFEST.entries of package.json. */
  readonly npm: readonly string[] | null;
  /** MANIFEST.entries of pyproject.toml. */
  readonly pypi: readonly string[] | null;
  /** IMPORT.is_reexport of b.ts's one IMPORT. */
  readonly reexport: boolean | null;
  /** METHOD.name_unread of a.ts's f, an exported function throughout. */
  readonly unread: boolean | null;
}

const PROJECT = '[project]\nname = "q"\n';
const WITH_SCRIPT = `${PROJECT}[project.scripts]\nq = "q.cli:main"\n`;

export const EXPORT_FACT_FILES = {
  'package.json': '{"name":"p","main":"./a.js"}',
  'pyproject.toml': WITH_SCRIPT,
  'a.ts': 'export function f() {}\n',
  'b.ts': "export { f } from './a';\n",
} as const;

export const FIRST_EXPORT_FACTS: ExportFacts = {
  npm: ['./a.js'],
  pypi: ['q.cli:main'],
  reexport: true,
  unread: true,
};

/** Each save in order: the file, its new text, and the fact that differs from the save before. */
export const EXPORT_FACT_SAVES: readonly (readonly [
  what: string,
  file: keyof typeof EXPORT_FACT_FILES,
  text: string,
  change: Partial<ExportFacts>,
])[] = [
  ['a re-export becomes an import', 'b.ts', "import { f } from './a';\n", { reexport: null }],
  ['and one of every name', 'b.ts', "export * from './a';\n", { reexport: true }],
  [
    'code beside the export list reads the name',
    'a.ts',
    'function f() {}\nexport { f };\nf();\n',
    { unread: null },
  ],
  [
    'the export list is all that names it',
    'a.ts',
    'function f() {}\nexport { f };\n',
    { unread: true },
  ],
  [
    'package.json names two entries',
    'package.json',
    '{"name":"p","exports":{".":"./a.ts"},"bin":"./cli.js"}',
    { npm: ['./a.ts', './cli.js'] },
  ],
  [
    'one of them goes',
    'package.json',
    '{"name":"p","exports":{".":"./a.ts"}}',
    { npm: ['./a.ts'] },
  ],
  ['package.json no longer parses', 'package.json', '{"name":', { npm: null }],
  ['it parses, and names none', 'package.json', '{"name":"p"}', { npm: ['index.js'] }],
  ['the one script goes', 'pyproject.toml', PROJECT, { pypi: null }],
  ['it comes back', 'pyproject.toml', WITH_SCRIPT, { pypi: ['q.cli:main'] }],
];
