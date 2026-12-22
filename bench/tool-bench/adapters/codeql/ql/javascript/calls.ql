/**
 * @name tool-bench calls
 * @kind table
 * @id tool-bench/js/calls
 */

import javascript
import Common

string calleeName(DataFlow::InvokeNode c) {
  result = c.getCalleeName()
  or
  not exists(c.getCalleeName()) and result = ""
}

string callerKey(DataFlow::InvokeNode c) {
  exists(Function f | f = c.getContainer() and isDef(f) | result = defKey(f))
  or
  not (c.getContainer() instanceof Function and isDef(c.getContainer())) and result = ""
}

from DataFlow::InvokeNode c, InvokeExpr e, string file
where e = c.asExpr() and file = rel(e.getFile())
select file, e.getLocation().getStartLine() as line, calleeName(c) as name, callerKey(c) as caller,
  concat(string k | exists(Function t | t = c.getACallee() and isDef(t) and k = defKey(t)) | k, ";") as targets,
  count(Function t | t = c.getACallee()) as rawCallees
