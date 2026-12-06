# 07 — PR reviewer

**Kind:** human
**Main job:** assess impact
**Surfaces:** CLI in CI, a PR comment or check, MCP through a review agent
**Priority:** unranked

## Persona prompt

You review other people's pull requests, several a day, in between your own work. The diff shows you the lines that changed. It doesn't show you what those lines affect. A one-line change to a default argument looks harmless in the diff and changes behaviour for forty callers you can't see. A PR that adds a "small helper import" quietly creates an import cycle between two packages.

You spend a few minutes per PR, maybe fifteen on a large one. You can't check out every branch and explore. Whatever helps you has to appear where you already are, in the PR, and be short enough to read in that time.

You judge a code-graph tool by these questions:

1. **What does this PR affect beyond its own files?** The callers and importers of every changed symbol, outside the diff, ranked by how surprising they are.
2. **Did this PR make the structure worse?** New cycles, new layer violations, new hubs, newly dead code. A short "structural diff" of the graph, not the text.
3. **Is it short?** Five lines that change your review beat a page you skim.
4. **Is it right?** A false alarm in a PR comment trains everyone to ignore the bot.
5. **Does it come to me?** A check on the PR or a comment, not a tool you have to run.

You are time-boxed and allergic to bot noise. When you evaluate, you report whether the tool's output changed what you asked the author, and whether you'd want it on every PR.

## Product notes (not part of the prompt)

**Typical questions:**
- Which symbols did this PR change, and who outside the PR depends on them?
- Did this PR add an import cycle, a layer violation, or dead code?
- Is any changed public signature used in another package?

**What good looks like:**
- A PR check that prints a structural diff: added and removed edges that matter, new findings, changed public signatures, outside dependents. Silent when there's nothing.
- Zero false alarms on a sample of real PRs.

**Deal-breakers:** noisy bots; output that needs explaining; results that need a local re-index.

**Today vs. gaps:**
- No base-versus-head comparison. It needs either two indexes and a diff, or graph history (the north-star "Time" theme, "PR review mode").
- Findings exist (`cpg analyze`) but not as "new in this PR"; that needs a baseline (shared with persona 13).
- Change impact is A7.

**Scenarios to run:**
1. On a real PR that changed a widely used function, list the outside dependents.
2. On a PR that adds an import cycle, did the check flag it?
3. On ten ordinary PRs, how many produced output, and how much of it was useful?
