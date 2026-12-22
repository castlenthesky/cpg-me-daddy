import javascript

/** Workspace-relative path of a file in the source root. */
string rel(File f) { result = f.getRelativePath() }

/** The node naming a function: its identifier, the class member key, the variable or property it is assigned to. */
Locatable nameNode(Function f) {
  result = f.getIdentifier()
  or
  not exists(f.getIdentifier()) and
  (
    exists(MemberDeclaration m | m.getInit() = f | result = m.getNameExpr())
    or
    not exists(MemberDeclaration m | m.getInit() = f) and
    (
      exists(VarDef vd | f = vd.getSource() | result = vd.getTarget().(VarRef))
      or
      exists(Property p | f = p.getInit() | result = p.getNameExpr())
      or
      exists(AssignExpr assign | f = assign.getRhs().getUnderlyingValue() | result = assign.getLhs())
    )
  )
}

/** Line of the function's name, falling back to the function's own start line. */
int defLine(Function f) {
  result = min(int l | l = nameNode(f).getLocation().getStartLine())
  or
  not exists(nameNode(f)) and result = f.getLocation().getStartLine()
}

/** A function the export treats as a definition: it has a (declared or inferred) name. */
predicate isDef(Function f) { exists(f.getName()) and exists(rel(f.getFile())) }

predicate isMethod(Function f) { exists(MemberDeclaration m | m.getInit() = f) }

string defKey(Function f) { result = rel(f.getFile()) + ":" + defLine(f) }
