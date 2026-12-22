/**
 * @name tool-bench calls
 * @kind table
 * @id tool-bench/py/calls
 */

import python
import Common
import semmle.python.dataflow.new.internal.DataFlowDispatch as DD

string calleeName(Call c) {
  result = c.getFunc().(Name).getId()
  or
  result = c.getFunc().(Attribute).getName()
  or
  not c.getFunc() instanceof Name and not c.getFunc() instanceof Attribute and result = ""
}

string callerKey(Call c) {
  result = defKey(c.getScope()) and c.getScope().(Function).getName() != "lambda"
  or
  (not c.getScope() instanceof Function or c.getScope().(Function).getName() = "lambda") and
  result = ""
}

from Call c, string file
where file = rel(c.getLocation().getFile())
select file, c.getLocation().getStartLine() as line, calleeName(c) as name, callerKey(c) as caller,
  concat(string k |
    exists(CallNode cn, Function t |
      cn.getNode() = c and DD::resolveCall(cn, t, _) and t.getName() != "lambda" and k = defKey(t)
    )
  |
    k, ";"
  ) as targets
