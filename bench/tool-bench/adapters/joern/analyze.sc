// tool-bench Joern adapter: findings, taint flows and cyclomatic complexity from an existing cpg.bin.
//
// Usage: joern --script analyze.sc --param cpgFile=<cpg.bin> --param outDir=<dir> --param lang=<ts|py>
//
// 1. Default query bundle (what `joern-scan <src>` runs): the installed querydb's queries with the
//    `default` tag, call depth 2 (JoernScan defaults), run on the already-built CPG instead of
//    re-parsing. -> joern-findings.jsonl
// 2. CUSTOM taint pass (not shipped with Joern; the report notes it as custom): fixed sources and sinks
//    below, joined with Joern's OSS dataflow engine (`sinks.reachableByFlows(sources)`, maxCallDepth 2).
//    -> joern-flows.jsonl
// 3. Cyclomatic complexity per internal method, McCabe decision points counted on Joern's AST:
//    1 + IF/WHILE/DO/FOR/CATCH control structures + `case` jump targets + `?:`, `&&`, `||` operator
//    calls, counting only nodes whose enclosing method is this method (nested lambdas excluded).
//    -> joern-metrics.jsonl
// joern-analyze-meta.json: per-query and per-rule counts and timings.

import java.io.{BufferedWriter, File, FileWriter}
import scala.util.Try
import io.joern.dataflowengineoss.language.*
import io.joern.dataflowengineoss.queryengine.{EngineConfig, EngineContext}
import io.joern.joerncli.{JoernDefaultArgumentProvider, JoernScan, Scan}
import io.shiftleft.codepropertygraph.generated.nodes.*
import io.shiftleft.semanticcpg.language.*

def esc(s: String): String = {
  if (s == null) return "null"
  val b = new StringBuilder("\"")
  s.foreach {
    case '"'          => b.append("\\\"")
    case '\\'         => b.append("\\\\")
    case '\n'         => b.append("\\n")
    case '\r'         => b.append("\\r")
    case '\t'         => b.append("\\t")
    case c if c < ' ' => b.append(f"\\u${c.toInt}%04x")
    case c            => b.append(c)
  }
  b.append('"').toString
}
def opt(i: Option[Int]): String = i.map(_.toString).getOrElse("null")
def writer(dir: String, name: String) = new BufferedWriter(new FileWriter(new File(dir, name)))

def fileOf(n: StoredNode): String = n match {
  case m: Method   => m.filename
  case t: TypeDecl => t.filename
  case c: CfgNode  => Try(c.method.filename).getOrElse("")
  case other       => Try(other.location.filename).getOrElse("")
}
def lineOf(n: StoredNode): Option[Int] = n match {
  case m: Method   => m.lineNumber
  case t: TypeDecl => t.lineNumber
  case c: CfgNode  => c.lineNumber
  case other       => Try(other.location.lineNumber).toOption.flatten
}

@main def exec(cpgFile: String, outDir: String, lang: String) = {
  new File(outDir).mkdirs()
  importCpg(cpgFile)
  given engineContext: EngineContext = EngineContext(config = EngineConfig(maxCallDepth = 2))
  val meta = new StringBuilder("{")

  // ---- 1. default query bundle ----------------------------------------------------------------
  val t1      = System.nanoTime()
  val all     = JoernScan.getQueriesFromQueryDb(new JoernDefaultArgumentProvider(2))
  val queries = all.filter(_.tags.contains(Scan.defaultTag))
  val wf      = writer(outDir, "joern-findings.jsonl")
  val perQuery = queries.map { q =>
    val ev = Try(q.traversal(cpg).l).getOrElse(Nil)
    ev.foreach { n =>
      wf.write(
        s"""{"rule":${esc(q.name)},"title":${esc(q.title)},"score":${q.score},"tags":${q.tags
            .map(esc)
            .mkString("[", ",", "]")},"file":${esc(fileOf(n))},"line":${opt(lineOf(n))},"code":${esc(
            Try(n.property("CODE").toString.take(120)).getOrElse("")
          )}}\n"""
      )
    }
    s"${esc(q.name)}:${ev.size}"
  }
  wf.close()
  meta.append(
    s""""scan":{"queriesInstalled":${all.size},"queriesDefaultTag":${queries.size},"ms":${(System
        .nanoTime() - t1) / 1000000},"perQuery":${perQuery.mkString("{", ",", "}")}},"""
  )

  // ---- 2. custom taint pass -------------------------------------------------------------------
  val t2 = System.nanoTime()
  def access = cpg.call.name("<operator>.(fieldAccess|indexAccess|indexAccess)")
  def nonReceiverArgs(cs: Iterator[Call]): List[CfgNode] = cs.argument.filter(_.argumentIndex != 0).l
  val sources: List[(String, List[CfgNode])] =
    if (lang == "py")
      List(
        "env"   -> (access.code("os\\.environ\\b.*").l ++ cpg.call.code("os\\.(getenv|environ\\.get)\\(.*").l),
        "argv"  -> access.code("sys\\.argv\\b.*").l,
        "input" -> cpg.call.nameExact("input").l,
        "request" -> (access
          .code("request\\.(args|form|json|data|values|files|cookies|headers|body|query_params|path_params|GET|POST)\\b.*")
          .l ++ cpg.call.code("request\\.(get_json|json|body|form)\\(.*").l)
      )
    else
      List(
        "env"  -> access.code("process\\.env\\b.*").l,
        "argv" -> access.code("process\\.argv\\b.*").l,
        "request" -> access
          .code(
            "(req|request|event|ctx\\.request|c\\.req)\\.(body|query|params|headers|queryStringParameters|pathParameters|multiValueQueryStringParameters)\\b.*"
          )
          .l,
        "json-parse" -> cpg.call.code("JSON\\.parse\\(.*").l
      )
  val sinks: List[(String, List[CfgNode])] =
    if (lang == "py")
      List(
        "code-exec" -> nonReceiverArgs(cpg.call.nameExact("eval", "exec")),
        "command" -> nonReceiverArgs(
          cpg.call.code("(subprocess\\.(run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|os\\.(system|popen|exec\\w*|spawn\\w*))\\(.*")
        ),
        "ssrf" -> nonReceiverArgs(
          cpg.call.code("(requests|httpx|aiohttp|urllib\\.request)\\.(get|post|put|patch|delete|head|request|stream|urlopen)\\(.*")
        ),
        "sql"        -> nonReceiverArgs(cpg.call.nameExact("execute", "executemany", "executescript")),
        "file-write" -> nonReceiverArgs(
          cpg.call.nameExact("open").where(_.argument.isLiteral.code("[rbfu]*['\"][rbt+]*[wax][rbt+]*['\"]"))
        )
      )
    else
      List(
        "code-exec" -> nonReceiverArgs(cpg.call.nameExact("eval", "Function")),
        "command" -> nonReceiverArgs(
          cpg.call.nameExact("execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork").l.iterator ++
            cpg.call.code("((child_process|childProcess|cp)\\.)?exec\\(.*")
        ),
        "ssrf" -> nonReceiverArgs(
          cpg.call.nameExact("fetch").l.iterator ++
            cpg.call.code("(axios|got|superagent|needle|undici)(\\.(get|post|put|patch|delete|head|request))?\\(.*")
        ),
        "sql"        -> nonReceiverArgs(cpg.call.nameExact("query", "execute", "$queryRawUnsafe", "$executeRawUnsafe")),
        "file-write" -> nonReceiverArgs(
          cpg.call.nameExact("writeFile", "writeFileSync", "appendFile", "appendFileSync", "createWriteStream")
        )
      )
  val srcKind = scala.collection.mutable.HashMap.empty[Long, String]
  sources.foreach { case (k, ns) => ns.foreach(n => srcKind.getOrElseUpdate(n.id(), k)) }
  val allSources = sources.flatMap(_._2).distinctBy(_.id())
  val wfl        = writer(outDir, "joern-flows.jsonl")
  var nFlows     = 0
  val perRule = sinks.map { case (sinkKind, sinkNodes) =>
    val tr = System.nanoTime()
    val paths =
      if (sinkNodes.isEmpty || allSources.isEmpty) Nil
      else Try(sinkNodes.iterator.reachableByFlows(allSources.iterator).l).getOrElse(Nil)
    val seen = scala.collection.mutable.HashSet.empty[String]
    paths.foreach { p =>
      val els = p.elements
      if (els.nonEmpty) {
        val s   = els.head
        val k   = els.last
        val sk  = srcKind.getOrElse(s.id(), "other")
        val key = s"${fileOf(s)}:${lineOf(s)}>${fileOf(k)}:${lineOf(k)}:$sk"
        if (seen.add(key)) {
          wfl.write(
            s"""{"rule":${esc(s"$sk->$sinkKind")},"source":{"file":${esc(fileOf(s))},"line":${opt(
                lineOf(s)
              )},"code":${esc(s.code.take(100))}},"sink":{"file":${esc(fileOf(k))},"line":${opt(
                lineOf(k)
              )},"code":${esc(k.code.take(100))}},"steps":${els.size}}\n"""
          )
          nFlows += 1
        }
      }
    }
    s"""${esc(sinkKind)}:{"sinks":${sinkNodes.size},"paths":${paths.size},"unique":${seen.size},"ms":${(System
        .nanoTime() - tr) / 1000000}}"""
  }
  wfl.close()
  meta.append(
    s""""taint":{"sources":${sources
        .map { case (k, ns) => s"${esc(k)}:${ns.size}" }
        .mkString("{", ",", "}")},"sinks":${perRule.mkString("{", ",", "}")},"flows":$nFlows,"ms":${(System
        .nanoTime() - t2) / 1000000}},"""
  )

  // ---- 3. cyclomatic complexity ---------------------------------------------------------------
  val t3        = System.nanoTime()
  val decisions = Set("IF", "WHILE", "DO", "FOR", "CATCH")
  val wm        = writer(outDir, "joern-metrics.jsonl")
  var nM        = 0
  cpg.method.isExternal(false).foreach { m =>
    val own = m.ast.filter(n => Try(n.asInstanceOf[CfgNode].method.id() == m.id()).getOrElse(false)).l
    val cs = own.collect { case c: ControlStructure if decisions(c.controlStructureType) => c }.size
    val cases = own.collect { case j: JumpTarget if j.name == "case" => j }.size
    val ops = own.collect {
      case c: Call if c.name == "<operator>.conditional" || c.name == "<operator>.logicalAnd" ||
            c.name == "<operator>.logicalOr" =>
        c
    }.size
    wm.write(
      s"""{"name":${esc(m.name)},"fullName":${esc(m.fullName)},"file":${esc(m.filename)},"line":${opt(
          m.lineNumber
        )},"cyclomatic":${1 + cs + cases + ops},"controlStructures":${m.controlStructure.size}}\n"""
    )
    nM += 1
  }
  wm.close()
  meta.append(s""""cyclomatic":{"methods":$nM,"ms":${(System.nanoTime() - t3) / 1000000}}}""")

  val wmeta = writer(outDir, "joern-analyze-meta.json")
  wmeta.write(meta.toString + "\n")
  wmeta.close()
  println(s"analyze: findings scan done, flows=$nFlows, metrics=$nM")
}
