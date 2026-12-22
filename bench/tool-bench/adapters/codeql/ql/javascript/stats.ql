/**
 * @name tool-bench native counts
 * @kind table
 * @id tool-bench/js/stats
 */

import javascript

from string kind, int n
where
  kind = "node:AstNode" and n = count(AstNode a)
  or
  kind = "node:ControlFlowNode" and n = count(ControlFlowNode a)
  or
  kind = "node:DataFlow::Node" and n = count(DataFlow::Node a)
  or
  kind = "node:Function" and n = count(Function a)
  or
  kind = "node:ClassOrInterface" and n = count(ClassOrInterface a)
  or
  kind = "node:Module" and n = count(Module a)
  or
  kind = "node:File" and n = count(File a)
  or
  kind = "node:InvokeExpr" and n = count(InvokeExpr a)
  or
  kind = "edge:CFG_SUCCESSOR" and n = count(ControlFlowNode a, ControlFlowNode b | b = a.getASuccessor())
  or
  kind = "edge:CALL_RESOLVED" and n = count(DataFlow::InvokeNode a, Function b | b = a.getACallee())
  or
  kind = "edge:DATAFLOW_LOCAL_STEP" and n = count(DataFlow::Node a, DataFlow::Node b | a.getASuccessor() = b)
  or
  kind = "edge:IMPORT_RESOLVED" and n = count(Import a, Module b | b = a.getImportedModule())
select kind, n
