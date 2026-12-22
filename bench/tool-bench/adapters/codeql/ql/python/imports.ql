/**
 * @name tool-bench imports
 * @kind table
 * @id tool-bench/py/imports
 */

import python
import Common

string written(ImportExpr ie) {
  exists(string dots |
    (if ie.getLevel() > 0 then dots = concat(int i | i in [1 .. ie.getLevel()] | ".") else dots = "") and
    (if exists(ie.getName()) then result = dots + ie.getName() else result = dots)
  )
}

string target(ImportExpr ie) {
  result = min(string f | exists(Module m | m.getName() = ie.getImportedModuleName() and f = rel(m.getFile())))
  or
  not exists(Module m | m.getName() = ie.getImportedModuleName() and exists(rel(m.getFile()))) and
  result = ""
}

from ImportExpr ie, string file
where file = rel(ie.getLocation().getFile())
select file, ie.getLocation().getStartLine() as line, written(ie) as spec, target(ie) as resolved
