// tool-bench Joern adapter: export a Joern CPG as JSONL. Copied from bench/joern-diff/joern-export.sc;
// adds joern-counts.json (native node/edge totals per label) and overlays/root in joern-meta.json.
//
// Usage: joern --script export.sc --param cpgFile=<cpg.bin> --param outDir=<dir>
//
// Files written (one JSON object per line):
//   joern-files.jsonl     every FILE node (name)
//   joern-methods.jsonl   internal METHODs: name, fullName, file, line/col span, params, astParent
//   joern-types.jsonl     internal TYPE_DECLs: name, fullName, file, line/col, inheritsFrom
//   joern-calls.jsonl     non-operator CALLs: name, code, file, line/col, enclosing method,
//                         dispatch, methodFullName, and every resolved callee (fullName, file, line,
//                         isExternal)
//   joern-imports.jsonl   IMPORTs: importedEntity, importedAs, file, line, code
//   joern-meta.json       counts and the frontend language/version

import java.io.{BufferedWriter, FileWriter, File}
import scala.util.Try

def esc(s: String): String = {
  if (s == null) return "null"
  val b = new StringBuilder("\"")
  s.foreach {
    case '"'  => b.append("\\\"")
    case '\\' => b.append("\\\\")
    case '\n' => b.append("\\n")
    case '\r' => b.append("\\r")
    case '\t' => b.append("\\t")
    case c if c < ' ' => b.append(f"\\u${c.toInt}%04x")
    case c    => b.append(c)
  }
  b.append('"').toString
}
def opt(i: Option[Int]): String = i.map(_.toString).getOrElse("null")
def arr(xs: Iterable[String]): String = xs.mkString("[", ",", "]")

def writer(dir: String, name: String) = new BufferedWriter(new FileWriter(new File(dir, name)))

@main def exec(cpgFile: String, outDir: String) = {
  new File(outDir).mkdirs()
  val t0 = System.nanoTime()
  importCpg(cpgFile)
  val tLoad = (System.nanoTime() - t0) / 1000000

  val wf = writer(outDir, "joern-files.jsonl")
  var nFiles = 0
  cpg.file.foreach { f =>
    wf.write(s"""{"name":${esc(f.name)}}\n"""); nFiles += 1
  }
  wf.close()

  val wm = writer(outDir, "joern-methods.jsonl")
  var nMethods = 0
  cpg.method.isExternal(false).foreach { m =>
    val params = m.parameter.l.sortBy(_.index).map(p => esc(p.name))
    val parentType = Try(m.astParentType).getOrElse("")
    val parentName = Try(m.astParentFullName).getOrElse("")
    wm.write(
      s"""{"name":${esc(m.name)},"fullName":${esc(m.fullName)},"file":${esc(m.filename)},"line":${opt(
          m.lineNumber
        )},"col":${opt(m.columnNumber)},"lineEnd":${opt(m.lineNumberEnd)},"colEnd":${opt(
          m.columnNumberEnd
        )},"params":${arr(params)},"astParentType":${esc(parentType)},"astParentFullName":${esc(
          parentName
        )},"signature":${esc(m.signature)}}\n"""
    )
    nMethods += 1
  }
  wm.close()

  val wt = writer(outDir, "joern-types.jsonl")
  var nTypes = 0
  cpg.typeDecl.isExternal(false).foreach { t =>
    wt.write(
      s"""{"name":${esc(t.name)},"fullName":${esc(t.fullName)},"file":${esc(t.filename)},"line":${opt(
          t.lineNumber
        )},"col":${opt(t.columnNumber)},"inheritsFrom":${arr(
          t.inheritsFromTypeFullName.map(esc)
        )},"astParentType":${esc(t.astParentType)},"alias":${esc(
          t.aliasTypeFullName.getOrElse("")
        )},"code":${esc(t.code.take(80))}}\n"""
    )
    nTypes += 1
  }
  wt.close()

  val wc = writer(outDir, "joern-calls.jsonl")
  var nCalls = 0
  cpg.call.filterNot(_.name.startsWith("<operator")).foreach { c =>
    val m = Try(c.method).toOption
    // Internal callees are kept whole; external ones (often dozens of name-matched stubs) are
    // capped at 5, with the full count kept in nExternal.
    val all = Try(c.callee.l).getOrElse(Nil)
    val (internalC, externalC) = all.partition(!_.isExternal)
    val callees = (internalC ++ externalC.take(5)).map { t =>
      s"""{"fullName":${esc(t.fullName)},"name":${esc(t.name)},"file":${esc(
          t.filename
        )},"line":${opt(t.lineNumber)},"isExternal":${t.isExternal}}"""
    }
    val code = if (c.code.length > 200) c.code.take(200) else c.code
    wc.write(
      s"""{"name":${esc(c.name)},"code":${esc(code)},"file":${esc(
          m.map(_.filename).getOrElse("")
        )},"line":${opt(c.lineNumber)},"col":${opt(c.columnNumber)},"method":${esc(
          m.map(_.fullName).getOrElse("")
        )},"dispatch":${esc(c.dispatchType)},"methodFullName":${esc(
          c.methodFullName
        )},"importCall":${Try(c.outE("IS_CALL_FOR_IMPORT").hasNext).getOrElse(false)},"nExternal":${externalC.size},"callees":${arr(callees)}}\n"""
    )
    nCalls += 1
  }
  wc.close()

  val wi = writer(outDir, "joern-imports.jsonl")
  var nImports = 0
  cpg.imports.foreach { i =>
    val file = Try(i.call.method.filename.headOption.getOrElse("")).getOrElse("")
    wi.write(
      s"""{"importedEntity":${esc(i.importedEntity.getOrElse(""))},"importedAs":${esc(
          i.importedAs.getOrElse("")
        )},"file":${esc(file)},"line":${opt(i.lineNumber)},"code":${esc(i.code.take(200))}}\n"""
    )
    nImports += 1
  }
  wi.close()

  // Native graph size: every node and every edge in the CPG, by label.
  val nodeKinds = scala.collection.mutable.TreeMap.empty[String, Long]
  val edgeKinds = scala.collection.mutable.TreeMap.empty[String, Long]
  var nNodes    = 0L
  var nEdges    = 0L
  cpg.graph.allNodes.foreach { n =>
    nNodes += 1
    nodeKinds(n.label) = nodeKinds.getOrElse(n.label, 0L) + 1
    n.outE.foreach { e =>
      nEdges += 1
      edgeKinds(e.label) = edgeKinds.getOrElse(e.label, 0L) + 1
    }
  }
  def kinds(m: scala.collection.Map[String, Long]): String =
    m.map { case (k, v) => s"${esc(k)}:$v" }.mkString("{", ",", "}")
  val wcount = writer(outDir, "joern-counts.json")
  wcount.write(
    s"""{"nodes":$nNodes,"edges":$nEdges,"nodeKinds":${kinds(nodeKinds)},"edgeKinds":${kinds(edgeKinds)}}\n"""
  )
  wcount.close()

  val meta = cpg.metaData.l.headOption
  val wmeta = writer(outDir, "joern-meta.json")
  wmeta.write(
    s"""{"language":${esc(meta.map(_.language).getOrElse(""))},"version":${esc(
        meta.map(_.version).getOrElse("")
      )},"root":${esc(meta.map(_.root).getOrElse(""))},"overlays":${arr(
        meta.map(_.overlays.map(esc)).getOrElse(Nil)
      )},"loadMs":$tLoad,"exportMs":${(System.nanoTime() - t0) / 1000000 - tLoad},"files":$nFiles,"methods":$nMethods,"types":$nTypes,"calls":$nCalls,"imports":$nImports,"totalNodes":${cpg.graph.nodeCount}}\n"""
  )
  wmeta.close()
  println(s"exported methods=$nMethods types=$nTypes calls=$nCalls imports=$nImports")
}
