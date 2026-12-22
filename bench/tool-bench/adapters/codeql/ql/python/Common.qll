import python

/** Workspace-relative path of a file in the source root. */
string rel(File f) { result = f.getRelativePath() }

/** Line of a function's name (the `def` line; decorators are separate statements). */
int defLine(Function f) { result = f.getLocation().getStartLine() }

int classLine(Class c) { result = c.getLocation().getStartLine() }

string defKey(Function f) { result = rel(f.getLocation().getFile()) + ":" + defLine(f) }
