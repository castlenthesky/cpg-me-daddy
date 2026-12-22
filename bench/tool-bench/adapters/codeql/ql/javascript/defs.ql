/**
 * @name tool-bench defs
 * @kind table
 * @id tool-bench/js/defs
 */

import javascript
import Common

from string kind, string name, string file, int line, int endLine
where
  exists(Function f |
    isDef(f) and
    file = rel(f.getFile()) and
    (if isMethod(f) then kind = "method" else kind = "function") and
    name = f.getName() and
    line = defLine(f) and
    endLine = f.getLocation().getEndLine()
  )
  or
  exists(ClassOrInterface c |
    file = rel(c.getFile()) and
    (if c instanceof InterfaceDefinition then kind = "interface" else kind = "class") and
    name = c.getName() and
    line = min(int l | l = c.getIdentifier().getLocation().getStartLine() or not exists(c.getIdentifier()) and l = c.getLocation().getStartLine()) and
    endLine = c.getLocation().getEndLine()
  )
select kind, name, file, line, endLine
