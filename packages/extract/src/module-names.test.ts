// The modules a text names where no ref site does (loop 15 decision 773, C-WATCH INV-36). Expected values by hand,
// from the grammar of an import in each language.
import { describe, expect, it } from 'vitest';
import type { GrammarId } from './contract';
import { moduleNamesOf } from './module-names';

describe('what a call names', () => {
  it.each<readonly [GrammarId, string, readonly string[] | undefined]>([
    ['python', 'import importlib\nimportlib.import_module("a.b")\n', ['a.b']],
    ['python', "from importlib import import_module\nimport_module( '.low', 'pkg')\n", ['.low']],
    ['python', 'm = __import__("lib")\n__import__(\n    "lib")\n', ['lib']],
    ['python', 'import_module(name)\nmy_import_module("a")\n', undefined],
    // Its import statements have ref sites of their own.
    ['python', 'import a\nfrom b import c\n', undefined],
    ['typescript', "export declare const m: () => import('./low').Z;\n", ['./low']],
    ['tsx', 'const p = import( "./b" );\nconst q = import("./a");\n', ['./a', './b']],
    ['javascript', "import('./a');\n", ['./a']],
    ['typescript', "import { a } from './a';\nexport * from './b';\nimport(name);\n", undefined],
  ])('%s, %j', (grammar, text, names) => {
    expect(moduleNamesOf(text, grammar, false)).toEqual(names);
  });
});

describe('what every import of a text names', () => {
  it.each<readonly [string, readonly string[] | undefined]>([
    ['import a.b as c, d\n', ['a.b', 'd']],
    ['from a import b as c, d\n', ['a', 'a.b', 'a.d']],
    ['from . import a\nfrom ..up import b\n', ['.', '..up', '..up.b', '.a']],
    ['from a import (\n    b,  # (not) this, x\n    c,\n)\n', ['a', 'a.b', 'a.c']],
    ['from a import b, \\\n    c\nfrom a \\\r\n    import d\n', ['a', 'a.b', 'a.c', 'a.d']],
    ['from a import *\n', ['a']],
    ['try: import a\nexcept ImportError: import b; import c\n', ['a', 'b', 'c']],
    ['if x:\n\timport a  # b, c\n', ['a']],
    ['import a\nimport_module("b")\nimport a\n', ['a', 'b']],
    ['# import a\nimported = 1\nx.important\n', undefined],
  ])('Python, %j', (text, names) => {
    expect(moduleNamesOf(text, 'python', true)).toEqual(names);
  });

  it.each<readonly [string, readonly string[] | undefined]>([
    ["import type { A } from './a';\nimport './b';\n", ['./a', './b']],
    ['export * from \'./a\';\nexport { b } from "./b";\n', ['./a', './b']],
    ["import a = require('./a');\nconst b = require( './b' );\n", ['./a', './b']],
    ["import {\n  a,\n} from './a';\ntype B = import('./b').B;\n", ['./a', './b']],
    [
      "import { a } from './b';\nimport { c } from './a';\nimport { d } from './b';\n",
      ['./a', './b'],
    ],
    ["declare const from: 'x';\nexport {};\n", undefined],
  ])('TypeScript, %j', (text, names) => {
    expect(moduleNamesOf(text, 'typescript', true)).toEqual(names);
  });

  it('a language with no such calls: nothing', () => {
    expect(moduleNamesOf("import('a')\nimport a\n", 'csharp', true)).toBeUndefined();
  });
});
