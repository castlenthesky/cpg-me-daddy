/**
 * @name tool-bench defs
 * @kind table
 * @id tool-bench/py/defs
 */

import python
import Common

from string kind, string name, string file, int line, int endLine
where
  exists(Function f |
    f.getName() != "lambda" and
    file = rel(f.getLocation().getFile()) and
    (if f.isMethod() then kind = "method" else kind = "function") and
    name = f.getName() and
    line = defLine(f) and
    endLine = max(int l | l = f.getLocation().getEndLine() or l = any(Stmt s | s.getScope().getEnclosingScope*() = f).getLocation().getEndLine())
  )
  or
  exists(Class c |
    file = rel(c.getLocation().getFile()) and
    kind = "class" and
    name = c.getName() and
    line = classLine(c) and
    endLine = max(int l | l = c.getLocation().getEndLine() or l = any(Stmt s | s.getScope().getEnclosingScope*() = c).getLocation().getEndLine())
  )
select kind, name, file, line, endLine
