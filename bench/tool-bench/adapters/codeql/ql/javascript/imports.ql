/**
 * @name tool-bench imports
 * @kind table
 * @id tool-bench/js/imports
 */

import javascript
import Common

from string kind, string file, int line, string spec, string resolved
where
  exists(Import i |
    kind = "import" and
    file = rel(i.getFile()) and
    line = i.getLocation().getStartLine() and
    spec = i.getImportedPathString() and
    (
      resolved = min(string f | f = rel(i.getImportedModule().getFile()))
      or
      not exists(rel(i.getImportedModule().getFile())) and resolved = ""
    )
  )
  or
  exists(ReExportDeclaration r |
    kind = "reexport" and
    file = rel(r.getFile()) and
    line = r.getLocation().getStartLine() and
    spec = r.getImportedPath().getStringValue() and
    (
      resolved = min(string f | f = rel(r.getReExportedModule().getFile()))
      or
      not exists(rel(r.getReExportedModule().getFile())) and resolved = ""
    )
  )
select kind, file, line, spec, resolved
